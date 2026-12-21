import crypto from 'node:crypto';
import type { ExtendedFormatReport } from '../../src/types/metadata';

/**
 * Phase 5 extended format metadata inspectors:
 * SQLite 3 database header, email (.eml) headers & Received chain, X.509 certificates (.pem/.crt), and OpenType/TrueType/WOFF2 fonts.
 */
export function inspectExtendedFormat(buf: Buffer, fileName: string): ExtendedFormatReport | null {
  if (buf.length < 16) return null;

  // 1. SQLite 3 header
  if (buf.subarray(0, 16).toString('ascii') === 'SQLite format 3\0' && buf.length >= 100) {
    const rawPageSize = buf.readUInt16BE(16);
    const pageSize = rawPageSize === 1 ? 65536 : rawPageSize;
    const writeVer = buf[18];
    const readVer = buf[19];
    const pageCount = buf.readUInt32BE(28);
    const textEnc = buf.readUInt32BE(56);
    const appId = buf.readUInt32BE(68);
    const encName = textEnc === 1 ? 'UTF-8' : textEnc === 2 ? 'UTF-16LE' : textEnc === 3 ? 'UTF-16BE' : `Code ${textEnc}`;
    return {
      kind: 'sqlite',
      title: 'SQLite 3 Database Header',
      fields: [
        { label: 'Format', value: 'SQLite format 3' },
        { label: 'Page size', value: `${pageSize.toLocaleString()} bytes`, mono: true },
        { label: 'Page count', value: pageCount.toLocaleString(), mono: true },
        { label: 'Journal mode', value: writeVer === 2 && readVer === 2 ? 'WAL' : 'Rollback' },
        { label: 'Text encoding', value: encName },
        { label: 'Application ID', value: `0x${appId.toString(16).toUpperCase()}`, mono: true },
      ],
    };
  }

  // 2. X.509 Certificate (.pem / .crt)
  const headText = buf.subarray(0, Math.min(buf.length, 8192)).toString('utf8');
  if (headText.includes('-----BEGIN CERTIFICATE-----')) {
    try {
      const cert = new crypto.X509Certificate(buf);
      return {
        kind: 'certificate',
        title: 'X.509 Certificate',
        fields: [
          { label: 'Subject', value: cert.subject.replace(/\n/g, ', ') },
          { label: 'Issuer', value: cert.issuer.replace(/\n/g, ', ') },
          { label: 'Serial number', value: cert.serialNumber, mono: true },
          { label: 'Valid from', value: cert.validFrom, mono: true },
          { label: 'Valid to', value: cert.validTo, mono: true },
          { label: 'SHA-256 fingerprint', value: cert.fingerprint256, mono: true },
          { label: 'Public key type', value: cert.publicKey.asymmetricKeyType ?? 'unknown' },
          { label: 'CA certificate', value: cert.ca ? 'Yes' : 'No' },
        ],
      };
    } catch {
      return null;
    }
  }

  // 3. OpenType / TrueType / WOFF2 Fonts
  const magic = buf.readUInt32BE(0);
  if (magic === 0x00010000 || magic === 0x4f54544f || magic === 0x774f4632 || magic === 0x774f4646) {
    const fmt =
      magic === 0x774f4632
        ? 'WOFF2'
        : magic === 0x774f4646
          ? 'WOFF'
          : magic === 0x4f54544f
            ? 'OpenType (CFF)'
            : 'TrueType (TTF)';
    const numTables = buf.length >= 12 ? buf.readUInt16BE(4) : 0;
    const tables: string[] = [];
    if (magic === 0x00010000 || magic === 0x4f54544f) {
      for (let i = 0; i < Math.min(numTables, 24); i += 1) {
        const off = 12 + i * 16;
        if (off + 4 <= buf.length) {
          tables.push(buf.subarray(off, off + 4).toString('ascii'));
        }
      }
    }
    return {
      kind: 'font',
      title: `Font Container (${fmt})`,
      fields: [
        { label: 'Format', value: fmt },
        { label: 'Table count', value: String(numTables), mono: true },
        ...(tables.length > 0 ? [{ label: 'Tables', value: tables.join(', '), mono: true }] : []),
      ],
    };
  }

  // 4. Email (.eml) headers & Received chain
  const ext = fileName.split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'eml' || (/^(?:Received|From|Return-Path|Delivered-To|MIME-Version):/im.test(headText.slice(0, 400)) && /\r?\nSubject:/i.test(headText))) {
    const headerEnd = headText.search(/\r?\n\r?\n/);
    const headerBlock = headerEnd > 0 ? headText.slice(0, headerEnd) : headText;
    const unfolded = headerBlock.replace(/\r?\n[ \t]+/g, ' ');
    const lines = unfolded.split(/\r?\n/);
    const fields: ExtendedFormatReport['fields'] = [];
    const receivedChain: string[] = [];
    for (const line of lines) {
      const idx = line.indexOf(':');
      if (idx <= 0) continue;
      const key = line.slice(0, idx).trim();
      const val = line.slice(idx + 1).trim();
      if (/^received$/i.test(key)) {
        receivedChain.push(val.slice(0, 180));
      } else if (/^(from|to|cc|subject|date|message-id|return-path|dkim-signature|authentication-results|received-spf)$/i.test(key)) {
        fields.push({ label: key, value: val.slice(0, 180), mono: /^(message-id|date)$/i.test(key) });
      }
    }
    if (fields.length > 0 || receivedChain.length > 0) {
      return {
        kind: 'email',
        title: 'Email Message Headers (.eml)',
        fields: fields.slice(0, 20),
        receivedChain: receivedChain.slice(0, 15),
      };
    }
  }

  return null;
}
