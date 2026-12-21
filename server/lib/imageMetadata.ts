import fs from 'node:fs/promises';
import exifr from 'exifr';
import type { GpsMetadata, ImageExifMetadata, ImageMetadata } from '../../src/types/metadata';
import { parseImageHeader } from './imageHeader';

function cleanValue(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (typeof value === 'string') {
    const trimmed = value.replace(/\0/g, '').trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : null;
  }
  if (typeof value === 'boolean') {
    return value ? 'Yes' : 'No';
  }
  if (Array.isArray(value)) {
    const items = value
      .map((item) => cleanValue(item))
      .filter((item): item is string => Boolean(item));
    return items.length > 0 ? items.slice(0, 12).join(', ') : null;
  }
  if (value instanceof Uint8Array || Buffer.isBuffer(value)) {
    return `Binary (${value.byteLength} bytes)`;
  }
  if (typeof value === 'object') {
    try {
      const json = JSON.stringify(value);
      return json.length > 180 ? `${json.slice(0, 177)}...` : json;
    } catch {
      return null;
    }
  }
  return null;
}

function formatShutterSpeed(exposureTime: unknown): string | null {
  if (typeof exposureTime !== 'number' || !Number.isFinite(exposureTime) || exposureTime <= 0) {
    return cleanValue(exposureTime);
  }
  if (exposureTime >= 1) {
    return `${exposureTime.toFixed(exposureTime % 1 === 0 ? 0 : 1)} s`;
  }
  const denom = Math.round(1 / exposureTime);
  return `1/${denom} s`;
}

function formatAperture(fNumber: unknown): string | null {
  if (typeof fNumber !== 'number' || !Number.isFinite(fNumber) || fNumber <= 0) {
    return cleanValue(fNumber);
  }
  return `f/${fNumber.toFixed(fNumber % 1 === 0 ? 1 : 2).replace(/\.?0+$/, '')}`;
}

function formatFocalLength(focalLength: unknown): string | null {
  if (typeof focalLength !== 'number' || !Number.isFinite(focalLength) || focalLength <= 0) {
    return cleanValue(focalLength);
  }
  return `${focalLength.toFixed(focalLength % 1 === 0 ? 0 : 1)} mm`;
}

function formatDms(decimal: number, positiveRef: string, negativeRef: string): string {
  const ref = decimal >= 0 ? positiveRef : negativeRef;
  const abs = Math.abs(decimal);
  const deg = Math.floor(abs);
  const minFloat = (abs - deg) * 60;
  const min = Math.floor(minFloat);
  const sec = (minFloat - min) * 60;
  return `${deg}° ${min}' ${sec.toFixed(2)}" ${ref}`;
}

function formatAspectRatio(width: number | null, height: number | null): string | null {
  if (!width || !height || width <= 0 || height <= 0) return null;
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  const d = gcd(Math.round(width), Math.round(height));
  const w = Math.round(width) / d;
  const h = Math.round(height) / d;
  if (w > 40 || h > 40) {
    return `${(width / height).toFixed(2)}:1`;
  }
  return `${w}:${h}`;
}

function normalizeOrientation(raw: unknown): string | null {
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  const map: Record<number, string> = {
    1: 'Normal (Horizontal)',
    2: 'Mirrored Horizontal',
    3: 'Rotated 180°',
    4: 'Mirrored Vertical',
    5: 'Mirrored Horizontal & Rotated 270° CW',
    6: 'Rotated 90° CW',
    7: 'Mirrored Horizontal & Rotated 90° CW',
    8: 'Rotated 270° CW',
  };
  if (typeof raw === 'number' && map[raw]) return map[raw];
  return null;
}

function normalizeColorSpace(raw: unknown): string | null {
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  if (raw === 1) return 'sRGB';
  if (raw === 2) return 'Adobe RGB';
  if (raw === 65535) return 'Uncalibrated';
  return null;
}

function flattenSegment(segment: unknown): Record<string, string> | null {
  if (!segment || typeof segment !== 'object') return null;
  const out: Record<string, string> = {};
  for (const [key, val] of Object.entries(segment as Record<string, unknown>)) {
    if (key === 'MakerNote' || key === 'UserComment' || key === 'Thumbnail') continue;
    const cleaned = cleanValue(val);
    if (cleaned !== null && cleaned.length <= 400) {
      out[key] = cleaned;
    }
  }
  return Object.keys(out).length > 0 ? out : null;
}

export function buildGpsMetadata(
  latitude: number,
  longitude: number,
  altitude: number | null,
  timestamp: string | null = null,
  speed: string | null = null,
  direction: string | null = null
): GpsMetadata | null {
  if (
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    latitude < -90 ||
    latitude > 90 ||
    longitude < -180 ||
    longitude > 180
  ) {
    return null;
  }

  const latFixed = latitude.toFixed(6);
  const lonFixed = longitude.toFixed(6);
  const latRef = latitude >= 0 ? 'N' : 'S';
  const lonRef = longitude >= 0 ? 'E' : 'W';
  const dms = `${formatDms(latitude, 'N', 'S')}, ${formatDms(longitude, 'E', 'W')}`;

  return {
    latitude: Number(latFixed),
    longitude: Number(lonFixed),
    altitudeMeters:
      typeof altitude === 'number' && Number.isFinite(altitude)
        ? Math.round(altitude * 10) / 10
        : null,
    latitudeRef: latRef,
    longitudeRef: lonRef,
    formattedDms: dms,
    formattedDecimal: `${latFixed}, ${lonFixed}`,
    googleMapsUrl: `https://www.google.com/maps?q=${encodeURIComponent(`${latFixed},${lonFixed}`)}`,
    openStreetMapUrl: `https://www.openstreetmap.org/?mlat=${encodeURIComponent(latFixed)}&mlon=${encodeURIComponent(lonFixed)}#map=14/${encodeURIComponent(latFixed)}/${encodeURIComponent(lonFixed)}`,
    timestamp,
    speed,
    direction,
  };
}

export interface ExtractedImageResult {
  image: ImageMetadata;
  gps: GpsMetadata | null;
  exifWarning: string | null;
}

export async function extractImageMetadata(
  filePath: string,
  mimeType: string
): Promise<ExtractedImageResult> {
  const fileBuffer = await fs.readFile(filePath);
  const header = parseImageHeader(fileBuffer, mimeType);

  let parsed: Record<string, unknown> | null = null;
  let exifWarning: string | null = null;
  const hasApp1Exif = fileBuffer.includes(Buffer.from('Exif\0\0', 'latin1'));
  try {
    parsed = (await exifr.parse(fileBuffer, {
      tiff: true,
      ifd0: {},
      exif: true,
      gps: true,
      iptc: true,
      xmp: true,
      icc: true,
      jfif: true,
      ihdr: true,
      mergeOutput: false,
      translateKeys: true,
      translateValues: true,
      reviveValues: true,
    })) as Record<string, unknown> | null;
    if (hasApp1Exif && !parsed?.ifd0 && !parsed?.exif) {
      exifWarning = 'An EXIF APP1 header was found, but its TIFF/IFD structure could not be parsed cleanly.';
    }
  } catch (err: unknown) {
    parsed = null;
    exifWarning = `Malformed EXIF metadata: ${err instanceof Error ? err.message : 'parse error'}`;
  }

  let gpsCoords: { latitude?: number; longitude?: number } | null = null;
  try {
    gpsCoords = (await exifr.gps(fileBuffer)) as { latitude?: number; longitude?: number } | null;
  } catch {
    gpsCoords = null;
  }

  const ifd0 = (parsed?.ifd0 ?? {}) as Record<string, unknown>;
  const exifRaw = (parsed?.exif ?? {}) as Record<string, unknown>;
  const gpsRaw = (parsed?.gps ?? {}) as Record<string, unknown>;
  const jfif = (parsed?.jfif ?? {}) as Record<string, unknown>;
  const icc = (parsed?.icc ?? {}) as Record<string, unknown>;
  const ihdr = (parsed?.ihdr ?? {}) as Record<string, unknown>;

  const width =
    (typeof header.width === 'number' && header.width > 0 ? header.width : null) ??
    (typeof ifd0.ImageWidth === 'number' ? ifd0.ImageWidth : null) ??
    (typeof exifRaw.ExifImageWidth === 'number' ? exifRaw.ExifImageWidth : null) ??
    (typeof ihdr.ImageWidth === 'number' ? ihdr.ImageWidth : null) ??
    null;

  const height =
    (typeof header.height === 'number' && header.height > 0 ? header.height : null) ??
    (typeof ifd0.ImageHeight === 'number' ? ifd0.ImageHeight : null) ??
    (typeof exifRaw.ExifImageHeight === 'number' ? exifRaw.ExifImageHeight : null) ??
    (typeof ihdr.ImageHeight === 'number' ? ihdr.ImageHeight : null) ??
    null;

  const dpiX =
    header.dpiX ??
    (typeof ifd0.XResolution === 'number' ? Math.round(ifd0.XResolution) : null) ??
    (typeof jfif.XResolution === 'number' ? Math.round(jfif.XResolution) : null) ??
    null;
  const dpiY =
    header.dpiY ??
    (typeof ifd0.YResolution === 'number' ? Math.round(ifd0.YResolution) : null) ??
    (typeof jfif.YResolution === 'number' ? Math.round(jfif.YResolution) : null) ??
    null;

  const bitsPerSample = Array.isArray(ifd0.BitsPerSample)
    ? `${ifd0.BitsPerSample[0]}-bit (${ifd0.BitsPerSample.join('/')})`
    : typeof ifd0.BitsPerSample === 'number'
      ? `${ifd0.BitsPerSample}-bit per channel`
      : null;

  const colorSpace =
    normalizeColorSpace(exifRaw.ColorSpace) ??
    cleanValue(icc.ProfileDescription) ??
    cleanValue(icc.ColorSpaceData) ??
    header.colorSpace ??
    null;

  const exif: ImageExifMetadata = {
    make: cleanValue(ifd0.Make),
    model: cleanValue(ifd0.Model),
    lensMake: cleanValue(exifRaw.LensMake),
    lensModel: cleanValue(exifRaw.LensModel),
    iso:
      typeof exifRaw.ISO === 'number'
        ? exifRaw.ISO
        : typeof exifRaw.PhotographicSensitivity === 'number'
          ? exifRaw.PhotographicSensitivity
          : cleanValue(exifRaw.ISO),
    aperture: formatAperture(exifRaw.FNumber ?? exifRaw.ApertureValue),
    shutterSpeed: formatShutterSpeed(exifRaw.ExposureTime),
    focalLength: formatFocalLength(exifRaw.FocalLength),
    focalLength35mm: exifRaw.FocalLengthIn35mmFormat
      ? `${exifRaw.FocalLengthIn35mmFormat} mm (35mm eq.)`
      : null,
    flash: cleanValue(exifRaw.Flash),
    exposureProgram: cleanValue(exifRaw.ExposureProgram),
    exposureMode: cleanValue(exifRaw.ExposureMode),
    exposureCompensation:
      typeof exifRaw.ExposureCompensation === 'number'
        ? `${exifRaw.ExposureCompensation >= 0 ? '+' : ''}${exifRaw.ExposureCompensation.toFixed(1)} EV`
        : null,
    meteringMode: cleanValue(exifRaw.MeteringMode),
    whiteBalance: cleanValue(exifRaw.WhiteBalance),
    software: cleanValue(ifd0.Software ?? exifRaw.ProcessingSoftware),
    artist: cleanValue(ifd0.Artist),
    copyright: cleanValue(ifd0.Copyright),
    bodySerialNumber: cleanValue(exifRaw.BodySerialNumber ?? exifRaw.SerialNumber),
    lensSerialNumber: cleanValue(exifRaw.LensSerialNumber),
    dateTimeOriginal: cleanValue(exifRaw.DateTimeOriginal),
    createDate: cleanValue(exifRaw.CreateDate ?? ifd0.CreateDate),
    modifyDate: cleanValue(ifd0.ModifyDate ?? exifRaw.ModifyDate),
    raw: flattenSegment({ ...ifd0, ...exifRaw }) ?? undefined,
  };

  const hasExifValues = Object.entries(exif).some(([k, v]) => k !== 'raw' && v !== null && v !== undefined);

  let gps: GpsMetadata | null = null;
  if (
    gpsCoords &&
    typeof gpsCoords.latitude === 'number' &&
    typeof gpsCoords.longitude === 'number'
  ) {
    const rawAlt = typeof gpsRaw.GPSAltitude === 'number' ? gpsRaw.GPSAltitude : null;
    const altRef = gpsRaw.GPSAltitudeRef === 1 ? -1 : 1;
    const altitude = rawAlt !== null ? rawAlt * altRef : null;
    const speed =
      typeof gpsRaw.GPSSpeed === 'number'
        ? `${gpsRaw.GPSSpeed.toFixed(1)} ${cleanValue(gpsRaw.GPSSpeedRef) ?? 'km/h'}`
        : null;
    const direction =
      typeof gpsRaw.GPSImgDirection === 'number'
        ? `${gpsRaw.GPSImgDirection.toFixed(1)}°`
        : null;
    gps = buildGpsMetadata(
      gpsCoords.latitude,
      gpsCoords.longitude,
      altitude,
      cleanValue(gpsRaw.GPSDateStamp),
      speed,
      direction
    );
  }

  const image: ImageMetadata = {
    width,
    height,
    megapixels:
      width && height ? `${((width * height) / 1_000_000).toFixed(2)} MP` : null,
    aspectRatio: formatAspectRatio(width, height),
    colorSpace,
    bitDepth: header.bitDepth ?? bitsPerSample,
    dpiX,
    dpiY,
    orientation: normalizeOrientation(ifd0.Orientation),
    hasAlpha: header.hasAlpha,
    frameCount: null,
    exif: hasExifValues ? exif : null,
    iptc: flattenSegment(parsed?.iptc),
    xmp: flattenSegment(parsed?.xmp),
    iccProfile: flattenSegment(parsed?.icc),
  };

  return { image, gps, exifWarning };
}
