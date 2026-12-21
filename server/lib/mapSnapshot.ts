function latLonToTile(lat: number, lon: number, zoom: number): { x: number; y: number } {
  const n = 2 ** zoom;
  const x = Math.floor(((lon + 180) / 360) * n);
  const latRad = (lat * Math.PI) / 180;
  const y = Math.floor(
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n
  );
  return {
    x: Math.max(0, Math.min(n - 1, x)),
    y: Math.max(0, Math.min(n - 1, y)),
  };
}

export interface TileSnapshot {
  buffer: Buffer;
  pinOffsetX: number; // 0..1 within the tile
  pinOffsetY: number; // 0..1 within the tile
}

/**
 * Fetches a single OpenStreetMap tile PNG from the hardcoded tile host (never user-supplied URLs).
 * Returns null if outbound network is unavailable, so PDFKit can draw a crisp vector grid fallback.
 */
export async function fetchMapTileSnapshot(
  latitude: number,
  longitude: number,
  zoom = 13
): Promise<TileSnapshot | null> {
  if (
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    latitude < -85 ||
    latitude > 85 ||
    longitude < -180 ||
    longitude > 180
  ) {
    return null;
  }

  const n = 2 ** zoom;
  const exactX = ((longitude + 180) / 360) * n;
  const latRad = (latitude * Math.PI) / 180;
  const exactY =
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;

  const { x, y } = latLonToTile(latitude, longitude, zoom);
  const url = `https://tile.openstreetmap.org/${zoom}/${x}/${y}.png`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);

  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'MetaScope/1.0 (Metadata Inspection PDF Report)',
        Accept: 'image/png',
      },
    });
    if (!response.ok) return null;

    const arrayBuffer = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    // Verify PNG signature and reasonable size
    const isPng =
      buffer.length > 200 &&
      buffer.length < 1_000_000 &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47;
    if (!isPng) return null;

    return {
      buffer,
      pinOffsetX: Math.max(0.1, Math.min(0.9, exactX - x)),
      pinOffsetY: Math.max(0.1, Math.min(0.9, exactY - y)),
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
