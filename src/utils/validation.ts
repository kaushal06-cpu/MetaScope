export const MAX_FILE_SIZE_GB = 2;
export const MAX_FILE_SIZE_MB = MAX_FILE_SIZE_GB * 1024;
export const MAX_FILE_SIZE_BYTES = MAX_FILE_SIZE_GB * 1024 * 1024 * 1024;

export const SUPPORTED_IMAGE_FORMATS = ['JPG', 'PNG', 'HEIC', 'AVIF', 'WEBP', 'TIFF', 'GIF', 'BMP', 'CR2', 'NEF', 'ARW', 'DNG'] as const;
export const SUPPORTED_VIDEO_FORMATS = ['MP4', 'MOV', 'AVI', 'MKV', 'WEBM', '3GP'] as const;
export const SUPPORTED_AUDIO_FORMATS = ['MP3', 'WAV', 'FLAC', 'M4A', 'OGG'] as const;
export const SUPPORTED_DOC_FORMATS = ['PDF', 'DOCX', 'XLSX', 'PPTX', 'ODT', 'ODS', 'ODP', 'EML'] as const;
export const SUPPORTED_CODE_FORMATS = [
  'PY', 'JS/TS', 'JAVA', 'C/C++', 'CS/FS', 'GO', 'RS', 'ZIG', 'RB', 'PHP',
  'SWIFT', 'KT', 'SCALA', 'DART', 'EX/ERL', 'HS', 'LUA', 'R', 'JL', 'PL',
  'SOL', 'SH/PS1', 'SQL', 'JSON/YAML/TOML', 'TF/NIX', 'ANY TEXT CODE',
] as const;
export const SUPPORTED_ARCHIVE_FORMATS = ['ZIP', 'JAR', 'APK', 'WHL', 'TAR', 'TAR.GZ', '7Z', 'RAR'] as const;
export const SUPPORTED_BINARY_FORMATS = ['EXE/DLL', 'ELF', 'MACH-O', 'CLASS', 'PYC', 'SQLITE', 'PEM/CRT', 'TTF/OTF/WOFF2'] as const;

export const ACCEPTED_EXTENSIONS = [
  'jpg', 'jpeg', 'png', 'heic', 'heif', 'avif', 'webp', 'tiff', 'tif', 'gif', 'bmp',
  'cr2', 'nef', 'arw', 'dng',
  'mp4', 'mov', 'avi', 'mkv', 'webm', '3gp',
  'mp3', 'wav', 'flac', 'm4a', 'ogg',
  'pdf', 'docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'eml',
  'py', 'pyw', 'pyi', 'ipynb', 'js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'mts', 'cts', 'coffee',
  'java', 'kt', 'kts', 'scala', 'sc', 'groovy', 'clj', 'cljs', 'gradle',
  'c', 'h', 'cpp', 'cc', 'cxx', 'hpp', 'hxx', 'ino',
  'cs', 'fs', 'fsx', 'vb', 'vbs', 'go', 'rs', 'zig', 'nim', 'cr', 'd', 'asm', 's', 'f90', 'cob', 'ada', 'pas', 'wat',
  'v', 'sv', 'vhd', 'vhdl', 'glsl', 'vert', 'frag', 'hlsl', 'wgsl', 'cu', 'cuh',
  'php', 'rb', 'erb', 'pl', 'pm', 'swift', 'm', 'mm', 'dart', 'lua', 'r', 'rmd', 'jl',
  'ex', 'exs', 'erl', 'hrl', 'hs', 'lhs', 'ml', 'mli', 'elm', 'purs', 'lisp', 'scm', 'rkt', 'el', 'pro', 'tcl',
  'sh', 'bash', 'zsh', 'fish', 'bat', 'cmd', 'ps1', 'psm1', 'awk', 'sed',
  'sql', 'graphql', 'gql', 'proto', 'prisma', 'sol', 'vy', 'move', 'cairo',
  'html', 'htm', 'css', 'scss', 'sass', 'less', 'vue', 'svelte', 'astro',
  'json', 'jsonc', 'yaml', 'yml', 'xml', 'toml', 'ini', 'cfg', 'conf', 'properties', 'env',
  'tf', 'tfvars', 'hcl', 'nix', 'cmake', 'mk', 'bzl', 'md', 'mdx', 'rst', 'tex', 'typ', 'mod', 'sum', 'work',
  'zip', 'jar', 'apk', 'whl', 'tar', 'gz', 'tgz', '7z', 'rar',
  'exe', 'dll', 'so', 'dylib', 'elf', 'class', 'pyc', 'sqlite', 'db', 'pem', 'crt', 'cer', 'ttf', 'otf', 'woff2',
];

export const FILE_INPUT_ACCEPT = '*/*';

export interface ClientValidationResult {
  valid: boolean;
  error?: string;
}

export function validateClientFile(
  file: { name: string; size: number; type: string },
  options?: { allowGeneric?: boolean; maxSizeBytes?: number }
): ClientValidationResult {
  if (!file || file.size <= 0) {
    return {
      valid: false,
      error: 'The selected file is empty (0 bytes). Please choose a valid file.',
    };
  }

  const maxBytes = options?.maxSizeBytes ?? MAX_FILE_SIZE_BYTES;
  if (file.size > maxBytes) {
    return {
      valid: false,
      error: `File is too large (${formatBytesClient(file.size)}). Maximum allowed size is ${formatBytesClient(maxBytes)}.`,
    };
  }

  if (options?.allowGeneric !== false) {
    return { valid: true };
  }

  const ext = file.name.includes('.') ? file.name.split('.').pop()?.toLowerCase() ?? '' : '';
  if (!ACCEPTED_EXTENSIONS.includes(ext)) {
    return {
      valid: false,
      error: 'Unsupported file extension.',
    };
  }

  return { valid: true };
}

export function formatBytesClient(bytes: number): string {
  if (bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / 1024 ** idx;
  return `${value >= 10 || idx === 0 ? value.toFixed(0) : value.toFixed(2)} ${units[idx]}`;
}
