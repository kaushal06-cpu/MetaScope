import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { detectLanguage } from './codeAnalyzer';
import {
  detectFileTypeFromBuffer,
  detectFileTypeFromPath,
  extensionsEquivalent,
  normalizeExtension,
} from './fileType';
import { computeHashesFromBuffer } from './hash';

test('detects JPEG magic bytes even without extension', () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
  const res = detectFileTypeFromBuffer(jpeg);
  assert.equal(res?.mimeType, 'image/jpeg');
  assert.equal(res?.extension, 'jpg');
  assert.equal(res?.category, 'image');
});

test('detects PNG, GIF, BMP, TIFF, WEBP, FLAC, OGG, WAV, and AVI signatures', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
  assert.equal(detectFileTypeFromBuffer(png)?.mimeType, 'image/png');

  const gif = Buffer.from('GIF89a\x01\x00\x01\x00', 'binary');
  assert.equal(detectFileTypeFromBuffer(gif)?.mimeType, 'image/gif');

  const bmp = Buffer.from([
    0x42, 0x4d, 0x36, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x36, 0x00, 0x00, 0x00,
  ]);
  assert.equal(detectFileTypeFromBuffer(bmp)?.mimeType, 'image/bmp');

  const tiff = Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00]);
  assert.equal(detectFileTypeFromBuffer(tiff)?.mimeType, 'image/tiff');

  const webp = Buffer.from('RIFF\x24\x00\x00\x00WEBP', 'binary');
  assert.equal(detectFileTypeFromBuffer(webp)?.mimeType, 'image/webp');

  const avi = Buffer.from('RIFF\x24\x00\x00\x00AVI ', 'binary');
  assert.equal(detectFileTypeFromBuffer(avi)?.mimeType, 'video/x-msvideo');

  const wav = Buffer.from('RIFF\x24\x00\x00\x00WAVE', 'binary');
  assert.equal(detectFileTypeFromBuffer(wav)?.mimeType, 'audio/wav');
  assert.equal(detectFileTypeFromBuffer(wav)?.category, 'audio');

  const flac = Buffer.from('fLaC\x00\x00\x00\x22', 'binary');
  assert.equal(detectFileTypeFromBuffer(flac)?.mimeType, 'audio/flac');

  const ogg = Buffer.from('OggS\x00\x02\x00\x00', 'binary');
  assert.equal(detectFileTypeFromBuffer(ogg)?.mimeType, 'audio/ogg');

  const mp3 = Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x10', 'binary');
  assert.equal(detectFileTypeFromBuffer(mp3)?.mimeType, 'audio/mpeg');
});

test('detects PDF document magic bytes', () => {
  const pdf = Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'binary');
  const res = detectFileTypeFromBuffer(pdf);
  assert.equal(res?.mimeType, 'application/pdf');
  assert.equal(res?.category, 'document');
  assert.equal(res?.extension, 'pdf');
});

test('detects ISO BMFF containers: HEIC, AVIF, M4A, 3GP, MP4, and MOV', () => {
  const heic = Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x18]),
    Buffer.from('ftypheic\x00\x00\x00\x00heicmif1', 'ascii'),
  ]);
  assert.equal(detectFileTypeFromBuffer(heic)?.mimeType, 'image/heic');

  const avif = Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x18]),
    Buffer.from('ftypavif\x00\x00\x00\x00avifmif1', 'ascii'),
  ]);
  assert.equal(detectFileTypeFromBuffer(avif)?.mimeType, 'image/avif');

  const m4a = Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x18]),
    Buffer.from('ftypM4A \x00\x00\x00\x00M4A ', 'ascii'),
  ]);
  assert.equal(detectFileTypeFromBuffer(m4a)?.mimeType, 'audio/mp4');

  const tgp = Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x18]),
    Buffer.from('ftyp3gp4\x00\x00\x00\x003gp4', 'ascii'),
  ]);
  assert.equal(detectFileTypeFromBuffer(tgp)?.mimeType, 'video/3gpp');

  const mp4 = Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x18]),
    Buffer.from('ftypisom\x00\x00\x02\x00isommp42', 'ascii'),
  ]);
  assert.equal(detectFileTypeFromBuffer(mp4)?.mimeType, 'video/mp4');

  const mov = Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x14]),
    Buffer.from('ftypqt  \x00\x00\x00\x00qt  ', 'ascii'),
  ]);
  assert.equal(detectFileTypeFromBuffer(mov)?.mimeType, 'video/quicktime');
});

test('detects EBML containers: WebM and MKV', () => {
  const webm = Buffer.from([
    0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d, 0x00, 0x00, 0x00, 0x00,
  ]);
  assert.equal(detectFileTypeFromBuffer(webm)?.mimeType, 'video/webm');

  const mkv = Buffer.from([
    0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x82, 0x88, ...Buffer.from('matroska', 'ascii'),
  ]);
  assert.equal(detectFileTypeFromBuffer(mkv)?.mimeType, 'video/x-matroska');
});

test('returns null for plain text disguised as JPEG', () => {
  const fakeJpg = Buffer.from('not really an image, just plain text payload');
  assert.equal(detectFileTypeFromBuffer(fakeJpg), null);
});

test('normalizes extensions and recognizes equivalent pairs', () => {
  assert.equal(normalizeExtension('C:\\photos\\IMG_01.JPEG'), 'jpeg');
  assert.equal(extensionsEquivalent('jpeg', 'jpg'), true);
  assert.equal(extensionsEquivalent('tif', 'tiff'), true);
  assert.equal(extensionsEquivalent('heif', 'heic'), true);
  assert.equal(extensionsEquivalent('png', 'jpg'), false);
});

test('detects newly added programming language files and special filenames', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'metascope-lang-'));
  try {
    const samples: Array<{ name: string; content: string; expectedLang: string }> = [
      { name: 'Main.scala', content: 'object Main { def main(args: Array[String]): Unit = println("hi") }\n', expectedLang: 'Scala' },
      { name: 'main.zig', content: 'const std = @import("std");\npub fn main() void {}\n', expectedLang: 'Zig' },
      { name: 'script.lua', content: 'local function greet(name) print("hi " .. name) end\n', expectedLang: 'Lua' },
      { name: 'server.ex', content: 'defmodule App do\n  def start, do: :ok\nend\n', expectedLang: 'Elixir' },
      { name: 'app.dart', content: 'void main() { print("hello"); }\n', expectedLang: 'Dart' },
      { name: 'Token.sol', content: 'pragma solidity ^0.8.20;\ncontract Token {}\n', expectedLang: 'Solidity' },
      { name: 'Dockerfile', content: 'FROM node:22-alpine\nWORKDIR /app\n', expectedLang: 'Dockerfile' },
      { name: '.env', content: 'PORT=3000\nNODE_ENV=production\n', expectedLang: 'Dotenv' },
    ];

    for (const sample of samples) {
      const filePath = path.join(dir, sample.name);
      await fs.writeFile(filePath, sample.content, 'utf8');
      const detected = await detectFileTypeFromPath(filePath, {
        allowGeneric: true,
        originalName: sample.name,
      });
      assert.equal(detected?.category, 'code', `Expected ${sample.name} to be detected as code`);

      const lang = detectLanguage(sample.name, sample.content);
      assert.equal(lang.language, sample.expectedLang, `Expected ${sample.name} language to be ${sample.expectedLang}`);
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('computes expanded cryptographic and CRC-32 hashes from buffer', () => {
  const hashes = computeHashesFromBuffer(Buffer.from('hello world', 'utf8'));
  assert.equal(hashes.crc32, '0d4a1185');
  assert.equal(hashes.md5.length, 32);
  assert.equal(hashes.sha1.length, 40);
  assert.equal(hashes.sha256.length, 64);
  assert.equal(hashes.sha384?.length, 96);
  assert.equal(hashes.sha512.length, 128);
  assert.equal(hashes.sha3_256?.length, 64);
  assert.equal(hashes.sha3_512?.length, 128);
  assert.equal(hashes.blake2b512?.length, 128);
  assert.equal(hashes.blake3.length, 64);
});
