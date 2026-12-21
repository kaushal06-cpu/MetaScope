import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import AdmZip from 'adm-zip';
import { exiftool } from 'exiftool-vendored';
import { PDFDocument, StandardFonts } from 'pdf-lib';

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function makePngWithTextChunks(
  width: number,
  height: number,
  textChunks: Array<{ key: string; value: string }>
): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rawRows: Buffer[] = [];
  for (let y = 0; y < height; y += 1) {
    const row = Buffer.alloc(1 + width * 3);
    row[0] = 0;
    for (let x = 0; x < width; x += 1) {
      row[1 + x * 3] = (x * 7 + y * 3) % 256;
      row[1 + x * 3 + 1] = (x * 3 + y * 9) % 256;
      row[1 + x * 3 + 2] = (x * 5 + y * 5) % 256;
    }
    rawRows.push(row);
  }
  const idat = zlib.deflateSync(Buffer.concat(rawRows));

  const chunks = [
    sig,
    pngChunk('IHDR', ihdr),
    ...textChunks.map((t) =>
      pngChunk('tEXt', Buffer.concat([Buffer.from(t.key, 'latin1'), Buffer.from([0]), Buffer.from(t.value, 'latin1')]))
    ),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ];
  return Buffer.concat(chunks);
}

function makeValidJpeg(width: number, height: number, quality = 3): Buffer {
  return execFileSync('ffmpeg', [
    '-v', 'error',
    '-f', 'lavfi',
    '-i', `testsrc=size=${width}x${height}:rate=1`,
    '-frames:v', '1',
    '-q:v', String(quality),
    '-f', 'image2pipe',
    '-vcodec', 'mjpeg',
    'pipe:1',
  ]);
}

function injectApp1BeforeSos(jpeg: Buffer, app1Payload: Buffer): Buffer {
  const segLen = Buffer.alloc(2);
  segLen.writeUInt16BE(app1Payload.length + 2, 0);
  const seg = Buffer.concat([Buffer.from([0xff, 0xe1]), segLen, app1Payload]);
  return Buffer.concat([jpeg.subarray(0, 2), seg, jpeg.subarray(2)]);
}

function makeWav(durationSec = 1): Buffer {
  const sampleRate = 8000;
  const numChannels = 1;
  const bitsPerSample = 16;
  const numSamples = sampleRate * durationSec;
  const dataSize = numSamples * numChannels * (bitsPerSample / 8);
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * numChannels * (bitsPerSample / 8), 28);
  buf.writeUInt16LE(numChannels * (bitsPerSample / 8), 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < numSamples; i += 1) {
    const sample = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 8000);
    buf.writeInt16LE(sample, 44 + i * 2);
  }
  return buf;
}

export async function generateCorpus(outDir: string): Promise<string> {
  await fs.rm(outDir, { recursive: true, force: true });
  await fs.mkdir(outDir, { recursive: true });

  // 1. mp4_meta.mp4 with embedded metadata tags
  const mp4Path = path.join(outDir, 'mp4_meta.mp4');
  execFileSync('ffmpeg', [
    '-y',
    '-v', 'error',
    '-f', 'lavfi',
    '-i', 'testsrc=duration=2:size=320x240:rate=15',
    '-f', 'lavfi',
    '-i', 'sine=frequency=440:duration=2',
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-shortest',
    '-movflags', '+faststart',
    '-metadata', 'title=MetaScope E2E Test Clip',
    '-metadata', 'artist=MetaScope QA',
    '-metadata', 'comment=Synthetic verification video',
    '-metadata', 'creation_time=2026-05-01T12:00:00Z',
    mp4Path,
  ]);

  // 2. Corrupt/truncated/magic-only fixtures
  const validJpg = makeValidJpeg(320, 240);
  await fs.writeFile(path.join(outDir, 'corrupt.jpg'), Buffer.concat([validJpg.subarray(0, 64), Buffer.alloc(32, 0xaa)]));
  await fs.writeFile(path.join(outDir, 'magic_only.jpg'), Buffer.from([0xff, 0xd8, 0xff]));

  const mp4Buf = await fs.readFile(mp4Path);
  // Truncate to keep ftyp header but drop moov/media body (or truncate inside)
  const truncatedMp4 = Buffer.concat([
    mp4Buf.subarray(0, Math.min(48, mp4Buf.length)),
    Buffer.from([0x00, 0x00, 0x04, 0x00, 0x6d, 0x64, 0x61, 0x74]),
    Buffer.alloc(128, 0x11),
  ]);
  await fs.writeFile(path.join(outDir, 'truncated.mp4'), truncatedMp4);

  await fs.writeFile(path.join(outDir, 'corrupt.pdf'), Buffer.from('%PDF-1.7\n1 0 obj\n<< /Broken >>\n'));
  await fs.writeFile(path.join(outDir, 'corrupt.docx'), Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0xde, 0xad, 0xbe, 0xef]));

  // 3. Disguised executables, scripts, unsupported types
  await fs.writeFile(path.join(outDir, 'fake_elf.jpg'), Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00]), Buffer.alloc(128, 0x00)]));
  await fs.writeFile(path.join(outDir, 'fake_mz.pdf'), Buffer.concat([Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]), Buffer.alloc(128, 0x00)]));
  await fs.writeFile(path.join(outDir, 'script.png'), '#!/bin/sh\necho "not an image"\n', 'utf8');
  await fs.writeFile(path.join(outDir, 'malware.exe'), Buffer.concat([Buffer.from([0x4d, 0x5a, 0x90, 0x00]), Buffer.alloc(128, 0x90)]));
  await fs.writeFile(path.join(outDir, 'notes.xyz'), 'arbitrary unknown file format content\n', 'utf8');

  // 4. Empty file & 9 MB oversize file
  await fs.writeFile(path.join(outDir, 'empty.jpg'), Buffer.alloc(0));
  const base9mb = Buffer.alloc(9 * 1024 * 1024, 0x41);
  // Give it a JPEG SOI/EOI wrapper so extension check doesn't mask size limit
  base9mb[0] = 0xff;
  base9mb[1] = 0xd8;
  base9mb[2] = 0xff;
  base9mb[3] = 0xe0;
  base9mb[base9mb.length - 2] = 0xff;
  base9mb[base9mb.length - 1] = 0xd9;
  await fs.writeFile(path.join(outDir, 'oversize_9mb.jpg'), base9mb);

  // 5. Malformed EXIF JPEG (valid decodable JPEG + corrupted Exif\0\0 APP1 segment)
  const malformedApp1 = Buffer.concat([
    Buffer.from('Exif\0\0', 'ascii'),
    Buffer.from([0x49, 0x49, 0xff, 0xff, 0xde, 0xad, 0xbe, 0xef, 0x00, 0x01, 0x02, 0x03]),
  ]);
  await fs.writeFile(path.join(outDir, 'malformed_exif.jpg'), injectApp1BeforeSos(validJpg, malformedApp1));

  // 6. Camera EXIF JPEG with sentinel device/lens/serial/GPS fields
  const cameraPath = path.join(outDir, 'camera_exif.jpg');
  await fs.writeFile(cameraPath, validJpg);
  await exiftool.write(
    cameraPath,
    {
      Make: 'SENTINEL_MAKE_CANONX',
      Model: 'SENTINEL_MODEL_R99',
      SerialNumber: 'SENTINEL_BODY_SN_9001',
      LensMake: 'SENTINEL_LENS_MAKE_PRIME',
      LensModel: 'SENTINEL_LENS_MODEL_50MM_F12',
      LensSerialNumber: 'SENTINEL_LENS_SN_4002',
      GPSLatitude: 37.7749,
      GPSLatitudeRef: 'N',
      GPSLongitude: -122.4194,
      GPSLongitudeRef: 'W',
      DateTimeOriginal: '2026:05:10 14:22:10',
      Artist: 'SENTINEL_ARTIST_TEST',
    },
    ['-overwrite_original']
  );

  // 7. A1111 PNG & ComfyUI PNG
  const a1111Png = makePngWithTextChunks(128, 128, [
    {
      key: 'parameters',
      value:
        'a cinematic mountain sunrise\nNegative prompt: blurry, watermark\nSteps: 28, Sampler: Euler a, CFG scale: 7, Seed: 123456789, Size: 128x128, Model: sd_xl_base_1.0',
    },
  ]);
  await fs.writeFile(path.join(outDir, 'a1111.png'), a1111Png);

  const comfyPng = makePngWithTextChunks(128, 128, [
    {
      key: 'prompt',
      value: JSON.stringify({
        '1': { class_type: 'KSampler', inputs: { seed: 42, steps: 20, cfg: 7.5, sampler_name: 'euler' } },
        '2': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'flux1-dev.safetensors' } },
      }),
    },
  ]);
  await fs.writeFile(path.join(outDir, 'comfyui.png'), comfyPng);

  // 8. Forged conflict JPEG (camera EXIF + AI generator software/XMP markers)
  const conflictPath = path.join(outDir, 'forged_conflict.jpg');
  await fs.writeFile(conflictPath, validJpg);
  await exiftool.write(
    conflictPath,
    {
      Make: 'Nikon',
      Model: 'Z8',
      ExposureTime: '1/250',
      FNumber: 2.8,
      ISO: 100,
      FocalLength: '35 mm',
      DateTimeOriginal: '2026:05:10 11:15:00',
      Software: 'ComfyUI v0.3',
    },
    [
      '-overwrite_original',
      '-XMP-iptcExt:DigitalSourceType=http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia',
    ]
  );

  // 9. Stripped 1200x1200 JPEG (no EXIF/XMP/IPTC/ICC metadata)
  const strippedPath = path.join(outDir, 'stripped_1200.jpg');
  execFileSync('ffmpeg', [
    '-y',
    '-v', 'error',
    '-f', 'lavfi',
    '-i', 'testsrc=size=1200x1200:rate=1',
    '-frames:v', '1',
    '-map_metadata', '-1',
    '-q:v', '4',
    strippedPath,
  ]);
  await exiftool.write(strippedPath, {}, ['-all=', '-overwrite_original']);

  // 10. Caption mentioning Midjourney (should NOT trigger AI marker verdict!)
  const captionPath = path.join(outDir, 'caption_midjourney.jpg');
  await fs.writeFile(captionPath, validJpg);
  await exiftool.write(
    captionPath,
    {
      ImageDescription: 'Photo of a poster discussing Midjourney and Stable Diffusion art techniques at a museum.',
    },
    [
      '-overwrite_original',
      '-IPTC:Caption-Abstract=A documentary photo about Midjourney workshops in Lisbon.',
    ]
  );

  // 11. Valid WAV, DOCX, PDF, ZIP
  await fs.writeFile(path.join(outDir, 'sample.wav'), makeWav(1));

  const docxZip = new AdmZip();
  docxZip.addFile('[Content_Types].xml', Buffer.from('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>'));
  docxZip.addFile('word/document.xml', Buffer.from('<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>MetaScope sample DOCX</w:t></w:r></w:p></w:body></w:document>'));
  docxZip.addFile('docProps/core.xml', Buffer.from('<?xml version="1.0" encoding="UTF-8"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Sample Report</dc:title><dc:creator>QA Engineer</dc:creator></cp:coreProperties>'));
  docxZip.writeZip(path.join(outDir, 'sample.docx'));

  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle('MetaScope Sample PDF');
  pdfDoc.setAuthor('QA Engineer');
  const page = pdfDoc.addPage([400, 300]);
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  page.drawText('MetaScope E2E Sample PDF Document', { x: 40, y: 240, size: 14, font });
  await fs.writeFile(path.join(outDir, 'sample.pdf'), await pdfDoc.save());

  const plainZip = new AdmZip();
  plainZip.addFile('hello.txt', Buffer.from('hello from metascope zip fixture\n'));
  plainZip.addFile('sub/data.json', Buffer.from('{"ok":true}\n'));
  plainZip.writeZip(path.join(outDir, 'sample.zip'));

  // 12. Real QuickTime/MOV fixture from ExifTool t/images (Pentax:Make = "PENTAX DIGITAL CAMERA")
  const qtFixtureSrc = path.resolve(import.meta.dirname, '../tests/fixtures/x_QuickTime.mov');
  await fs.copyFile(qtFixtureSrc, path.join(outDir, 'x_QuickTime.mov'));

  return outDir;
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (invokedDirectly) {
  const outDir = path.resolve(process.argv[2] ?? 'tests/corpus');
  generateCorpus(outDir)
    .then((dir) => {
      console.log(`Generated MetaScope test corpus at ${dir}`);
    })
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await exiftool.end();
    });
}
