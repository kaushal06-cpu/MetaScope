import type { BinaryAnalysisReport, BinarySectionInfo } from '../../src/types/metadata';

const PE_MACHINE: Record<number, { arch: string; bits: 32 | 64 }> = {
  0x014c: { arch: 'x86 (i386)', bits: 32 },
  0x8664: { arch: 'x86-64 (AMD64)', bits: 64 },
  0xaa64: { arch: 'ARM64 (AArch64)', bits: 64 },
  0x01c0: { arch: 'ARM', bits: 32 },
};

const ELF_MACHINE: Record<number, string> = {
  0x03: 'x86 (i386)',
  0x28: 'ARM',
  0x3e: 'x86-64',
  0xb7: 'AArch64 (ARM64)',
  0xf3: 'RISC-V',
};

const PACKER_SIGNATURES = ['UPX0', 'UPX1', 'UPX!', '.aspack', '.adata', 'Themida', 'VMProtect', '.petite', '.MPRESS'];

function sectionEntropy(buf: Buffer): number {
  if (buf.length === 0) return 0;
  const counts = new Uint32Array(256);
  for (let i = 0; i < buf.length; i += 1) counts[buf[i]] += 1;
  let h = 0;
  for (let i = 0; i < 256; i += 1) {
    if (counts[i] > 0) {
      const p = counts[i] / buf.length;
      h -= p * Math.log2(p);
    }
  }
  return Number(h.toFixed(2));
}

export function isBinaryExecutableHeader(buf: Buffer): boolean {
  if (buf.length < 4) return false;
  // PE (MZ)
  if (buf[0] === 0x4d && buf[1] === 0x5a) return true;
  // ELF
  if (buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) return true;
  // Mach-O 32/64 LE/BE & Fat binary
  const m = buf.readUInt32BE(0);
  if (m === 0xfeedface || m === 0xfeedfacf || m === 0xcefaedfe || m === 0xcffaedfe || m === 0xcafebabe) {
    return true;
  }
  return false;
}

function analyzePe(buf: Buffer): BinaryAnalysisReport {
  const peOffset = buf.length >= 0x40 ? buf.readUInt32LE(0x3c) : 0;
  if (peOffset + 24 > buf.length || buf.subarray(peOffset, peOffset + 4).toString('ascii') !== 'PE\0\0') {
    return {
      format: 'PE',
      architecture: 'DOS / MZ executable (no PE header)',
      bitness: 16 as unknown as 32,
      endianness: 'Little-Endian',
      compileTimestamp: null,
      entryPoint: null,
      subsystemOrOs: 'MS-DOS / Legacy Windows',
      isDotNet: false,
      hasDebugInfo: false,
      hasSignature: false,
      packerIndicators: [],
      sections: [],
      importsSample: [],
      versionDetail: null,
      manifestSummary: null,
    };
  }

  const machine = buf.readUInt16LE(peOffset + 4);
  const numSections = buf.readUInt16LE(peOffset + 6);
  const ts = buf.readUInt32LE(peOffset + 8);
  const optHeaderSize = buf.readUInt16LE(peOffset + 20);
  const optOffset = peOffset + 24;
  const optMagic = optOffset + 2 <= buf.length ? buf.readUInt16LE(optOffset) : 0;
  const isPe32Plus = optMagic === 0x020b;

  const entryPoint =
    optOffset + 20 <= buf.length ? `0x${buf.readUInt32LE(optOffset + 16).toString(16).toUpperCase()}` : null;

  let subsystemOrOs = 'Windows PE';
  let hasSignature = false;
  let hasDebugInfo = false;
  let isDotNet = false;
  if (optOffset + optHeaderSize <= buf.length) {
    const subOffset = optOffset + 68;
    if (subOffset + 2 <= buf.length) {
      const sub = buf.readUInt16LE(subOffset);
      subsystemOrOs =
        sub === 2 ? 'Windows GUI' : sub === 3 ? 'Windows Console' : sub === 1 ? 'Native Driver' : `Subsystem ${sub}`;
    }
    const ddOffset = isPe32Plus ? optOffset + 112 : optOffset + 96;
    // Security directory (index 4), Debug (index 6), CLR/.NET (index 14)
    if (ddOffset + 40 <= buf.length) {
      hasSignature = buf.readUInt32LE(ddOffset + 4 * 8) > 0;
    }
    if (ddOffset + 56 <= buf.length) {
      hasDebugInfo = buf.readUInt32LE(ddOffset + 6 * 8) > 0;
    }
    if (ddOffset + 120 <= buf.length) {
      isDotNet = buf.readUInt32LE(ddOffset + 14 * 8) > 0;
    }
  }

  const sections: BinarySectionInfo[] = [];
  const packerSet = new Set<string>();
  const secBase = optOffset + optHeaderSize;
  for (let i = 0; i < Math.min(numSections, 32); i += 1) {
    const sOff = secBase + i * 40;
    if (sOff + 40 > buf.length) break;
    const name = buf.subarray(sOff, sOff + 8).toString('ascii').replace(/\0/g, '');
    const virtualSize = buf.readUInt32LE(sOff + 8);
    const rawSize = buf.readUInt32LE(sOff + 16);
    const rawPtr = buf.readUInt32LE(sOff + 20);
    const ent =
      rawPtr > 0 && rawSize > 0 && rawPtr < buf.length
        ? sectionEntropy(buf.subarray(rawPtr, Math.min(buf.length, rawPtr + Math.min(rawSize, 65536))))
        : undefined;
    sections.push({ name: name || '(unnamed)', virtualSize, rawSize, entropy: ent });
    if (PACKER_SIGNATURES.some((sig) => name.toLowerCase().includes(sig.toLowerCase()))) {
      packerSet.add(`Section ${name}`);
    }
    if (ent !== undefined && ent > 7.4 && rawSize > 4096) {
      packerSet.add(`High-entropy section ${name} (${ent} bits/byte)`);
    }
  }

  const ascii = buf.toString('latin1');
  const importsSample = Array.from(
    new Set(ascii.match(/\b[A-Za-z0-9_-]{3,28}\.(?:dll|DLL)\b/g) ?? [])
  ).slice(0, 25);

  const mInfo = PE_MACHINE[machine];
  return {
    format: 'PE',
    architecture: mInfo?.arch ?? `Machine 0x${machine.toString(16)}`,
    bitness: mInfo?.bits ?? (isPe32Plus ? 64 : 32),
    endianness: 'Little-Endian',
    compileTimestamp: ts > 0 && ts < 4_102_444_800 ? new Date(ts * 1000).toISOString() : null,
    entryPoint,
    subsystemOrOs,
    isDotNet,
    hasDebugInfo,
    hasSignature,
    packerIndicators: Array.from(packerSet),
    sections,
    importsSample,
    versionDetail: isDotNet ? '.NET / CLR Assembly' : isPe32Plus ? 'PE32+ (64-bit)' : 'PE32 (32-bit)',
    manifestSummary: null,
  };
}

function analyzeElf(buf: Buffer): BinaryAnalysisReport {
  const is64 = buf[4] === 2;
  const isLE = buf[5] === 1;
  const u16 = (off: number) => (isLE ? buf.readUInt16LE(off) : buf.readUInt16BE(off));
  const u32 = (off: number) => (isLE ? buf.readUInt32LE(off) : buf.readUInt32BE(off));
  const eType = buf.length >= 18 ? u16(16) : 0;
  const eMachine = buf.length >= 20 ? u16(18) : 0;
  const osAbi = buf[7];
  const entry = is64 && buf.length >= 32
    ? `0x${(isLE ? buf.readBigUInt64LE(24) : buf.readBigUInt64BE(24)).toString(16).toUpperCase()}`
    : buf.length >= 28
      ? `0x${u32(24).toString(16).toUpperCase()}`
      : null;

  const ascii = buf.toString('latin1');
  const packerIndicators = PACKER_SIGNATURES.filter((sig) => ascii.includes(sig)).map((s) => `Signature ${s}`);
  const hasDebugInfo = /\.debug_info|\.symtab/.test(ascii);
  const importsSample = Array.from(
    new Set(ascii.match(/\blib[A-Za-z0-9_+-]{1,24}\.so(?:\.\d+)?\b/g) ?? [])
  ).slice(0, 20);

  return {
    format: 'ELF',
    architecture: ELF_MACHINE[eMachine] ?? `ELF Machine 0x${eMachine.toString(16)}`,
    bitness: is64 ? 64 : 32,
    endianness: isLE ? 'Little-Endian' : 'Big-Endian',
    compileTimestamp: null,
    entryPoint: entry,
    subsystemOrOs: osAbi === 3 ? 'Linux' : osAbi === 9 ? 'FreeBSD' : osAbi === 0 ? 'UNIX System V ABI' : `OS/ABI ${osAbi}`,
    isDotNet: false,
    hasDebugInfo,
    hasSignature: false,
    packerIndicators,
    sections: [],
    importsSample,
    versionDetail:
      eType === 2 ? 'Executable (ET_EXEC)' : eType === 3 ? 'Shared / PIE (ET_DYN)' : eType === 1 ? 'Relocatable (ET_REL)' : `Type ${eType}`,
    manifestSummary: null,
  };
}

function analyzeMachOOrClass(buf: Buffer): BinaryAnalysisReport {
  const magic = buf.readUInt32BE(0);
  if (magic === 0xcafebabe && buf.length >= 8) {
    const minor = buf.readUInt16BE(4);
    const major = buf.readUInt16BE(6);
    if (major >= 45 && major <= 80) {
      const javaVer = major - 44;
      return {
        format: 'Java Class',
        architecture: 'JVM Bytecode',
        bitness: null,
        endianness: 'Big-Endian',
        compileTimestamp: null,
        entryPoint: null,
        subsystemOrOs: `Java ${javaVer} (class v${major}.${minor})`,
        isDotNet: false,
        hasDebugInfo: buf.toString('latin1').includes('LineNumberTable'),
        hasSignature: false,
        packerIndicators: [],
        sections: [],
        importsSample: [],
        versionDetail: `Major ${major}, Minor ${minor}`,
        manifestSummary: null,
      };
    }
  }

  const is64 = magic === 0xfeedfacf || magic === 0xcffaedfe;
  const isLE = magic === 0xcefaedfe || magic === 0xcffaedfe;
  const cpu = buf.length >= 8 ? (isLE ? buf.readUInt32LE(4) : buf.readUInt32BE(4)) : 0;
  const arch =
    cpu === 0x01000007 ? 'x86-64' : cpu === 0x0100000c ? 'ARM64 (Apple Silicon)' : cpu === 7 ? 'x86' : `CPU 0x${cpu.toString(16)}`;
  const ascii = buf.toString('latin1');
  return {
    format: 'Mach-O',
    architecture: arch,
    bitness: is64 ? 64 : 32,
    endianness: isLE ? 'Little-Endian' : 'Big-Endian',
    compileTimestamp: null,
    entryPoint: null,
    subsystemOrOs: 'macOS / iOS (Darwin)',
    isDotNet: false,
    hasDebugInfo: ascii.includes('__DWARF'),
    hasSignature: ascii.includes('LC_CODE_SIGNATURE') || ascii.includes('CSMAGIC'),
    packerIndicators: [],
    sections: [],
    importsSample: Array.from(new Set(ascii.match(/\/usr\/lib\/[A-Za-z0-9_.+-]+\.dylib/g) ?? [])).slice(0, 15),
    versionDetail: magic === 0xcafebabe ? 'Universal / Fat Mach-O' : is64 ? 'Mach-O 64-bit' : 'Mach-O 32-bit',
    manifestSummary: null,
  };
}

export function analyzeBinaryHeader(buf: Buffer, fileName?: string): BinaryAnalysisReport {
  const ext = fileName?.includes('.') ? fileName.split('.').pop()?.toLowerCase() ?? '' : '';

  if (ext === 'pyc' && buf.length >= 8) {
    const magicNum = buf.readUInt16LE(0);
    const ts = buf.length >= 12 ? buf.readUInt32LE(8) : 0;
    return {
      format: 'Python Bytecode',
      architecture: 'CPython VM',
      bitness: null,
      endianness: 'Little-Endian',
      compileTimestamp: ts > 1_000_000_000 && ts < 4_102_444_800 ? new Date(ts * 1000).toISOString() : null,
      entryPoint: null,
      subsystemOrOs: 'Python (.pyc)',
      isDotNet: false,
      hasDebugInfo: true,
      hasSignature: false,
      packerIndicators: [],
      sections: [],
      importsSample: [],
      versionDetail: `CPython bytecode magic ${magicNum}`,
      manifestSummary: null,
    };
  }

  if (buf.length >= 2 && buf[0] === 0x4d && buf[1] === 0x5a) return analyzePe(buf);
  if (buf.length >= 4 && buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) return analyzeElf(buf);
  if (buf.length >= 4) {
    const m = buf.readUInt32BE(0);
    if (m === 0xfeedface || m === 0xfeedfacf || m === 0xcefaedfe || m === 0xcffaedfe || m === 0xcafebabe) {
      return analyzeMachOOrClass(buf);
    }
  }

  return {
    format: 'Unknown Binary',
    architecture: 'Unknown',
    bitness: null,
    endianness: null,
    compileTimestamp: null,
    entryPoint: null,
    subsystemOrOs: null,
    isDotNet: false,
    hasDebugInfo: false,
    hasSignature: false,
    packerIndicators: [],
    sections: [],
    importsSample: [],
    versionDetail: null,
    manifestSummary: null,
  };
}
