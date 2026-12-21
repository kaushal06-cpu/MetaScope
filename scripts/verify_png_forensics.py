#!/usr/bin/env python3
"""
Pure-stdlib Python 3 reference verifier for MetaScope PNG forensics.
No third-party packages (e.g. numpy/Pillow) required.

Usage:
  python3 scripts/verify_png_forensics.py <path-to-png>
Prints a JSON object to stdout for direct comparison against MetaScope output.
"""

import json
import math
import struct
import sys
import zlib
from collections import Counter

PNG_SIG = b"\x89PNG\r\n\x1a\n"


def paeth(a: int, b: int, c: int) -> int:
    p = a + b - c
    pa = abs(p - a)
    pb = abs(p - b)
    pc = abs(p - c)
    if pa <= pb and pa <= pc:
        return a
    if pb <= pc:
        return b
    return c


def shannon_entropy_from_counts(counts, total: int) -> float:
    if total <= 0:
        return 0.0
    ent = 0.0
    for c in counts:
        if c == 0:
            continue
        p = c / total
        ent -= p * math.log2(p)
    return round(ent, 6)


def byte_entropy(data: bytes) -> float:
    if not data:
        return 0.0
    return shannon_entropy_from_counts(Counter(data).values(), len(data))


def pearson_neighbor(rgba: bytes, width: int, height: int, ch: int, horizontal: bool) -> float:
    max_y = height if horizontal else height - 1
    max_x = width - 1 if horizontal else width
    n = 0
    sx = sy = sxx = syy = sxy = 0.0
    for y in range(max_y):
        for x in range(max_x):
            ia = (y * width + x) * 4 + ch
            ib = (y * width + (x + 1)) * 4 + ch if horizontal else ((y + 1) * width + x) * 4 + ch
            vx = rgba[ia]
            vy = rgba[ib]
            n += 1
            sx += vx
            sy += vy
            sxx += vx * vx
            syy += vy * vy
            sxy += vx * vy
    if n < 2:
        return 0.0
    num = n * sxy - sx * sy
    den = math.sqrt(max(0.0, n * sxx - sx * sx) * max(0.0, n * syy - sy * sy))
    if den == 0.0:
        return 0.0
    return round(num / den, 6)


def analyze_png(path: str) -> dict:
    with open(path, "rb") as f:
        data = f.read()

    sig_valid = data[:8] == PNG_SIG
    offset = 8
    chunks = []
    idat_parts = []
    ihdr = None
    iend_offset = None
    crc_errors = 0

    while offset + 12 <= len(data):
        length = struct.unpack(">I", data[offset : offset + 4])[0]
        ctype = data[offset + 4 : offset + 8].decode("latin1")
        chunk_data_start = offset + 8
        chunk_data_end = chunk_data_start + length
        if chunk_data_end + 4 > len(data):
            break
        chunk_data = data[chunk_data_start:chunk_data_end]
        actual_crc = struct.unpack(">I", data[chunk_data_end : chunk_data_end + 4])[0]
        expected_crc = zlib.crc32(data[offset + 4 : chunk_data_end]) & 0xFFFFFFFF
        valid = actual_crc == expected_crc
        if not valid:
            crc_errors += 1

        chunks.append(
            {
                "offset": offset,
                "type": ctype,
                "length": length,
                "crcValid": valid,
                "crcExpectedHex": f"0x{expected_crc:08X}",
                "crcActualHex": f"0x{actual_crc:08X}",
            }
        )

        if ctype == "IHDR" and length == 13:
            w, h, bit_depth, color_type, comp, filt, interlace = struct.unpack(">IIBBBBB", chunk_data)
            ihdr = {
                "width": w,
                "height": h,
                "bitDepth": bit_depth,
                "colorType": color_type,
                "compression": comp,
                "filter": filt,
                "interlace": interlace,
            }
        elif ctype == "IDAT":
            idat_parts.append(chunk_data)
        elif ctype == "IEND":
            iend_offset = offset
            offset = chunk_data_end + 4
            break

        offset = chunk_data_end + 4

    trailing_bytes = len(data) - offset if iend_offset is not None else 0

    result = {
        "signatureValid": sig_valid,
        "ihdr": ihdr,
        "chunkCount": len(chunks),
        "idatCount": len(idat_parts),
        "crcErrors": crc_errors,
        "iendOffset": iend_offset,
        "trailingBytesCount": trailing_bytes,
        "wholeFileEntropy": byte_entropy(data),
    }

    if ihdr and ihdr["bitDepth"] == 8 and ihdr["colorType"] == 6 and ihdr["interlace"] == 0:
        w, h = ihdr["width"], ihdr["height"]
        bpp = 4
        stride = w * bpp
        raw_decompressed = zlib.decompress(b"".join(idat_parts))
        rgba = bytearray(w * h * 4)

        for y in range(h):
            ftype = raw_decompressed[y * (1 + stride)]
            src_start = y * (1 + stride) + 1
            dst_start = y * stride
            for i in range(stride):
                x = raw_decompressed[src_start + i]
                a = rgba[dst_start + i - bpp] if i >= bpp else 0
                b = rgba[dst_start - stride + i] if y > 0 else 0
                c = rgba[dst_start - stride + i - bpp] if (y > 0 and i >= bpp) else 0
                if ftype == 0:
                    val = x
                elif ftype == 1:
                    val = (x + a) & 0xFF
                elif ftype == 2:
                    val = (x + b) & 0xFF
                elif ftype == 3:
                    val = (x + ((a + b) >> 1)) & 0xFF
                elif ftype == 4:
                    val = (x + paeth(a, b, c)) & 0xFF
                else:
                    val = x
                rgba[dst_start + i] = val

        total_px = w * h
        rgba_bytes = bytes(rgba)
        unique_rgba = len({rgba_bytes[i * 4 : i * 4 + 4] for i in range(total_px)})
        opaque = 0
        transparent = 0
        ch_stats = {}
        rgb_hist = Counter()

        for ci, name in enumerate(["R", "G", "B", "A"]):
            hist = [0] * 256
            s = 0
            mn = 255
            mx = 0
            for px in range(total_px):
                v = rgba_bytes[px * 4 + ci]
                hist[v] += 1
                s += v
                if v < mn:
                    mn = v
                if v > mx:
                    mx = v
                if ci < 3:
                    rgb_hist[v] += 1
                else:
                    if v == 255:
                        opaque += 1
                    if v == 0:
                        transparent += 1
            ch_stats[name] = {
                "min": mn,
                "max": mx,
                "mean": round(s / total_px, 4),
                "entropy": shannon_entropy_from_counts(hist, total_px),
            }

        # Combined RGB LSB monobit check (matches R/G/B concatenated bits or per-channel R)
        lsb_stats = {}
        r_bits = []
        for ci, name in enumerate(["R", "G", "B"]):
            ones = 0
            for px in range(total_px):
                bit = rgba_bytes[px * 4 + ci] & 1
                ones += bit
                if ci == 0:
                    r_bits.append(bit)
            zeros = total_px - ones
            lsb_stats[name] = {
                "zerosPercent": round((zeros / total_px) * 100, 4),
                "onesPercent": round((ones / total_px) * 100, 4),
            }

        n_bits = len(r_bits)
        s_sum = sum(1 if b == 1 else -1 for b in r_bits)
        s_obs = abs(s_sum) / math.sqrt(n_bits)
        nist_freq_p = round(math.erfc(s_obs / math.sqrt(2.0)), 6)

        result["color"] = {
            "uniqueRgbaCount": unique_rgba,
            "fullyOpaquePixels": opaque,
            "fullyTransparentPixels": transparent,
            "channels": ch_stats,
            "combinedRgbEntropy": shannon_entropy_from_counts(rgb_hist.values(), total_px * 3),
            "compressedIdatBytes": sum(len(p) for p in idat_parts),
            "decompressedBytes": len(raw_decompressed),
        }
        result["lsb"] = lsb_stats
        result["nistFrequencyPValueR"] = nist_freq_p
        result["neighborCorrelation"] = {
            "horizontalR": pearson_neighbor(rgba_bytes, w, h, 0, True),
            "verticalR": pearson_neighbor(rgba_bytes, w, h, 0, False),
            "horizontalG": pearson_neighbor(rgba_bytes, w, h, 1, True),
            "verticalG": pearson_neighbor(rgba_bytes, w, h, 1, False),
            "horizontalB": pearson_neighbor(rgba_bytes, w, h, 2, True),
            "verticalB": pearson_neighbor(rgba_bytes, w, h, 2, False),
        }

    return result


def main() -> None:
    if len(sys.argv) < 2:
        print("Usage: verify_png_forensics.py <png_path>", file=sys.stderr)
        sys.exit(2)
    print(json.dumps(analyze_png(sys.argv[1]), indent=2))


if __name__ == "__main__":
    main()
