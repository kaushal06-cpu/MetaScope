import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import AdmZip from 'adm-zip';
import { PDFDocument } from 'pdf-lib';
import { formatSizeLimit } from '../config';
import { detectFileTypeFromPath, detectRestrictedSignature, extensionsEquivalent } from './fileType';
import { buildIntegrityReport } from './integrityEngine';
import {
  validateJpegStructure,
  validateOfficeContainer,
  validatePdfStructure,
  validatePngStructure,
} from './validity';
import type { FileInfoMetadata, ForensicsReport, IntegrityReport } from '../../src/types/metadata';

const VALID_TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

function makeBaseFile(overrides: Partial<FileInfoMetadata> = {}): FileInfoMetadata {
  return {
    name: 'sample.jpg',
    sizeBytes: 1024,
    sizeFormatted: '1.00 KB',
    mimeType: 'image/jpeg',
    declaredMimeType: 'image/jpeg',
    declaredExtension: 'jpg',
    detectedExtension: 'jpg',
    signatureLabel: 'JPEG image',
    extensionMismatch: false,
    category: 'image',
    createdAt: null,
    modifiedAt: null,
    md5: '0'.repeat(32),
    sha1: '0'.repeat(40),
    sha256: '0'.repeat(64),
    ...overrides,
  };
}

test('formatSizeLimit formats MB and GB accurately', () => {
  assert.equal(formatSizeLimit(8 * 1024 * 1024), '8 MB');
  assert.equal(formatSizeLimit(512 * 1024 * 1024), '512 MB');
  assert.equal(formatSizeLimit(2 * 1024 * 1024 * 1024), '2 GB');
  assert.equal(formatSizeLimit(100 * 1024 * 1024 * 1024), '100 GB');
});

test('detectFileType flags shell script renamed .png as mismatch and detects restricted signatures', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ms-hardening-'));
  try {
    const scriptPath = path.join(dir, 'script.png');
    await fs.writeFile(scriptPath, '#!/bin/bash\necho pwned\n', 'utf8');

    const detectedStrict = await detectFileTypeFromPath(scriptPath, { allowGeneric: false, originalName: 'script.png' });
    assert.equal(detectedStrict, null);

    const detectedInspect = await detectFileTypeFromPath(scriptPath, { allowGeneric: true, originalName: 'script.png' });
    assert.ok(detectedInspect);
    assert.equal(detectedInspect.extension, 'sh');
    assert.equal(extensionsEquivalent('png', detectedInspect.extension), false);
    assert.ok(await detectRestrictedSignature(scriptPath));

    // ELF disguised as .jpg
    const elfPath = path.join(dir, 'fake_elf.jpg');
    await fs.writeFile(elfPath, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00, ...Buffer.alloc(32)]));
    assert.match((await detectRestrictedSignature(elfPath)) ?? '', /ELF/i);

    // PE/MZ disguised as .pdf
    const mzPath = path.join(dir, 'fake_mz.pdf');
    await fs.writeFile(mzPath, Buffer.from([0x4d, 0x5a, 0x90, 0x00, ...Buffer.alloc(60)]));
    assert.match((await detectRestrictedSignature(mzPath)) ?? '', /PE|MZ/i);

    // 3-byte magic-only JPEG
    const magicJpg = path.join(dir, 'magic_only.jpg');
    await fs.writeFile(magicJpg, Buffer.from([0xff, 0xd8, 0xff]));
    const magicDetected = await detectFileTypeFromPath(magicJpg, { allowGeneric: false, originalName: 'magic_only.jpg' });
    assert.ok(magicDetected);
    assert.equal(magicDetected.extension, 'jpg');
    assert.equal(magicDetected.mimeType, 'image/jpeg');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('structural validity gate validates JPEG, PNG, PDF, and DOCX containers', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ms-validity-'));
  try {
    // Magic-only JPEG -> unreadable
    const magicJpg = path.join(dir, 'magic_only.jpg');
    await fs.writeFile(magicJpg, Buffer.from([0xff, 0xd8, 0xff]));
    const vMagic = await validateJpegStructure(magicJpg, 3);
    assert.equal(vMagic.status, 'unreadable');
    assert.ok(vMagic.reasons.length > 0);

    // PNG missing IEND / bad CRC
    const badPng = {
      png: {
        signatureValid: true,
        ihdr: { width: 1, height: 1, bitDepth: 8, colorType: 6, colorTypeLabel: 'RGBA', compression: 0, filter: 0, interlace: 0 },
        crcErrors: 1,
        idatCount: 1,
        iendOffset: null,
        colorAnalysis: { decoded: false },
      },
    } as unknown as ForensicsReport;
    const vBadPng = validatePngStructure(badPng);
    assert.equal(vBadPng.status, 'unreadable');
    assert.ok(vBadPng.reasons.length >= 2);

    // Valid PNG
    const goodPng = {
      png: {
        signatureValid: true,
        ihdr: { width: 1, height: 1, bitDepth: 8, colorType: 6, colorTypeLabel: 'RGBA', compression: 0, filter: 0, interlace: 0 },
        crcErrors: 0,
        idatCount: 1,
        iendOffset: VALID_TINY_PNG.length - 12,
        colorAnalysis: { decoded: true },
      },
    } as unknown as ForensicsReport;
    assert.equal(validatePngStructure(goodPng).status, 'valid');

    // PDF validation
    assert.equal(validatePdfStructure({ loaded: false, hasEof: false, hasXref: false, error: 'Invalid PDF' }).status, 'unreadable');
    assert.equal(validatePdfStructure({ loaded: true, hasEof: false, hasXref: true, error: null }).status, 'damaged');
    assert.equal(validatePdfStructure({ loaded: true, hasEof: true, hasXref: true, error: null }).status, 'valid');

    // Valid vs corrupt DOCX
    const validDocx = path.join(dir, 'ok.docx');
    const zip = new AdmZip();
    zip.addFile('[Content_Types].xml', Buffer.from('<Types/>'));
    zip.addFile('word/document.xml', Buffer.from('<document/>'));
    zip.writeZip(validDocx);
    assert.equal(validateOfficeContainer(validDocx, 'docx').status, 'valid');

    const corruptDocx = path.join(dir, 'corrupt.docx');
    await fs.writeFile(corruptDocx, Buffer.from('PK\x03\x04not-a-real-zip'));
    assert.equal(validateOfficeContainer(corruptDocx, 'docx').status, 'unreadable');

    // Valid PDF sanity check via pdf-lib
    const pdfDoc = await PDFDocument.create();
    pdfDoc.addPage([200, 200]);
    const pdfBytes = await pdfDoc.save();
    assert.ok(Buffer.from(pdfBytes).includes(Buffer.from('%%EOF')));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('integrityEngine caps score for unreadable (0), damaged (<=40), and extension mismatch (<=40)', () => {
  const dummyIntegrity = (args: {
    validity: { status: 'valid' | 'damaged' | 'unreadable'; reasons: string[] };
    extensionMismatch?: boolean;
  }): IntegrityReport =>
    buildIntegrityReport({
      file: makeBaseFile({ extensionMismatch: Boolean(args.extensionMismatch) }),
      image: null,
      document: null,
      forensics: null,
      conflicts: [],
      sampleBuf: Buffer.from('sample'),
      validity: args.validity,
      extensionMismatch: args.extensionMismatch,
    });

  const unreadable = dummyIntegrity({ validity: { status: 'unreadable', reasons: ['Broken header'] } });
  assert.equal(unreadable.score, 0);
  assert.ok(!/high confidence/i.test(unreadable.grade));
  assert.ok(unreadable.checks.some((c) => c.status === 'fail'));

  const damaged = dummyIntegrity({ validity: { status: 'damaged', reasons: ['Missing %%EOF'] } });
  assert.ok(damaged.score <= 40, `Expected damaged score <= 40, got ${damaged.score}`);
  assert.ok(!/high confidence/i.test(damaged.grade));
  assert.ok(damaged.checks.some((c) => c.id === 'structure' && c.status === 'fail'));

  const mismatch = dummyIntegrity({ validity: { status: 'valid', reasons: [] }, extensionMismatch: true });
  assert.ok(mismatch.score <= 40, `Expected mismatch score <= 40, got ${mismatch.score}`);
  assert.ok(!/high confidence/i.test(mismatch.grade));
  assert.ok(mismatch.checks.some((c) => c.id === 'extension_match' && c.status === 'fail'));
});
