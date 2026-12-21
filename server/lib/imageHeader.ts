export interface ImageHeaderInfo {
  width: number | null;
  height: number | null;
  bitDepth: string | null;
  colorSpace: string | null;
  dpiX: number | null;
  dpiY: number | null;
  hasAlpha: boolean | null;
}

const EMPTY_HEADER: ImageHeaderInfo = {
  width: null,
  height: null,
  bitDepth: null,
  colorSpace: null,
  dpiX: null,
  dpiY: null,
  hasAlpha: null,
};

function parsePngHeader(buf: Buffer): ImageHeaderInfo {
  const info: ImageHeaderInfo = { ...EMPTY_HEADER };
  if (buf.length < 33) return info;

  let offset = 8;
  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;

    if (type === 'IHDR' && dataStart + 13 <= buf.length) {
      info.width = buf.readUInt32BE(dataStart);
      info.height = buf.readUInt32BE(dataStart + 4);
      const depth = buf[dataStart + 8];
      const colorType = buf[dataStart + 9];
      info.bitDepth = `${depth}-bit per channel`;
      switch (colorType) {
        case 0:
          info.colorSpace = 'Grayscale';
          info.hasAlpha = false;
          break;
        case 2:
          info.colorSpace = 'RGB';
          info.hasAlpha = false;
          break;
        case 3:
          info.colorSpace = 'Indexed RGB';
          info.hasAlpha = false;
          break;
        case 4:
          info.colorSpace = 'Grayscale + Alpha';
          info.hasAlpha = true;
          break;
        case 6:
          info.colorSpace = 'RGBA';
          info.hasAlpha = true;
          break;
        default:
          break;
      }
    } else if (type === 'pHYs' && dataStart + 9 <= buf.length) {
      const ppuX = buf.readUInt32BE(dataStart);
      const ppuY = buf.readUInt32BE(dataStart + 4);
      const unit = buf[dataStart + 8];
      if (unit === 1 && ppuX > 0 && ppuY > 0) {
        // Pixels per meter -> DPI
        info.dpiX = Math.round(ppuX * 0.0254);
        info.dpiY = Math.round(ppuY * 0.0254);
      }
    } else if (type === 'tRNS' && info.hasAlpha === false) {
      info.hasAlpha = true;
    } else if (type === 'IDAT' || type === 'IEND') {
      break;
    }

    offset = dataStart + length + 4;
  }

  return info;
}

function parseGifHeader(buf: Buffer): ImageHeaderInfo {
  if (buf.length < 13) return { ...EMPTY_HEADER };
  const width = buf.readUInt16LE(6);
  const height = buf.readUInt16LE(8);
  const packed = buf[10];
  const colorRes = ((packed >> 4) & 0x07) + 1;
  return {
    width,
    height,
    bitDepth: `${colorRes}-bit indexed`,
    colorSpace: 'Indexed RGB',
    dpiX: null,
    dpiY: null,
    hasAlpha: null,
  };
}

function parseJpegHeader(buf: Buffer): ImageHeaderInfo {
  const info: ImageHeaderInfo = { ...EMPTY_HEADER };
  let offset = 2;

  while (offset + 4 < buf.length) {
    if (buf[offset] !== 0xff) break;
    while (offset < buf.length && buf[offset] === 0xff) offset += 1;
    if (offset >= buf.length) break;

    const marker = buf[offset];
    offset += 1;

    if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > buf.length) break;

    const segmentLength = buf.readUInt16BE(offset);
    if (segmentLength < 2 || offset + segmentLength > buf.length) break;

    const dataStart = offset + 2;

    // APP0 JFIF segment for DPI
    if (marker === 0xe0 && segmentLength >= 16) {
      const id = buf.subarray(dataStart, dataStart + 5).toString('ascii');
      if (id === 'JFIF\0') {
        const units = buf[dataStart + 7];
        const xDensity = buf.readUInt16BE(dataStart + 8);
        const yDensity = buf.readUInt16BE(dataStart + 10);
        if (units === 1 && xDensity > 0 && yDensity > 0) {
          info.dpiX = xDensity;
          info.dpiY = yDensity;
        } else if (units === 2 && xDensity > 0 && yDensity > 0) {
          info.dpiX = Math.round(xDensity * 2.54);
          info.dpiY = Math.round(yDensity * 2.54);
        }
      }
    }

    // SOF0 / SOF1 / SOF2 / SOF3 markers for dimensions, precision, components
    if (
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    ) {
      if (dataStart + 6 <= buf.length) {
        const precision = buf[dataStart];
        info.height = buf.readUInt16BE(dataStart + 1);
        info.width = buf.readUInt16BE(dataStart + 3);
        const components = buf[dataStart + 5];
        info.bitDepth = `${precision}-bit per channel`;
        info.hasAlpha = false;
        if (components === 1) info.colorSpace = 'Grayscale';
        else if (components === 3) info.colorSpace = 'YCbCr / RGB';
        else if (components === 4) info.colorSpace = 'CMYK / YCCK';
      }
      break;
    }

    offset += segmentLength;
  }

  return info;
}

function parseWebpHeader(buf: Buffer): ImageHeaderInfo {
  const info: ImageHeaderInfo = { ...EMPTY_HEADER };
  if (buf.length < 30) return info;

  const chunkType = buf.subarray(12, 16).toString('ascii');
  if (chunkType === 'VP8X' && buf.length >= 30) {
    const flags = buf[20];
    info.hasAlpha = Boolean(flags & 0x10);
    info.width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
    info.height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
    info.colorSpace = info.hasAlpha ? 'RGBA (YUV+A)' : 'YUV 4:2:0';
    info.bitDepth = '8-bit per channel';
  } else if (chunkType === 'VP8L' && buf.length >= 25) {
    const b1 = buf[21];
    const b2 = buf[22];
    const b3 = buf[23];
    const b4 = buf[24];
    info.width = 1 + (((b2 & 0x3f) << 8) | b1);
    info.height = 1 + (((b4 & 0x0f) << 10) | (b3 << 2) | ((b2 & 0xc0) >> 6));
    info.hasAlpha = Boolean((b4 & 0x10) !== 0);
    info.colorSpace = info.hasAlpha ? 'RGBA' : 'RGB';
    info.bitDepth = '8-bit per channel';
  } else if (chunkType === 'VP8 ' && buf.length >= 30) {
    info.width = buf.readUInt16LE(26) & 0x3fff;
    info.height = buf.readUInt16LE(28) & 0x3fff;
    info.hasAlpha = false;
    info.colorSpace = 'YUV 4:2:0';
    info.bitDepth = '8-bit per channel';
  }

  return info;
}

export function parseImageHeader(buf: Buffer, mimeType: string): ImageHeaderInfo {
  try {
    switch (mimeType) {
      case 'image/png':
        return parsePngHeader(buf);
      case 'image/gif':
        return parseGifHeader(buf);
      case 'image/jpeg':
        return parseJpegHeader(buf);
      case 'image/webp':
        return parseWebpHeader(buf);
      default:
        return { ...EMPTY_HEADER };
    }
  } catch {
    return { ...EMPTY_HEADER };
  }
}
