#!/usr/bin/env python3
"""Generate assets/icon.png (1024x1024) using pure Python + zlib."""
import math
import os
import struct
import zlib

SIZE = 1024


def clamp(v, lo=0.0, hi=1.0):
    return max(lo, min(hi, v))


def aa(dist, px=1.2):
    """Smooth coverage from signed distance (negative = inside)."""
    return clamp(0.5 - dist / px)


def rounded_rect_sdf(x, y, x0, y0, x1, y1, r):
    cx = (x0 + x1) / 2
    cy = (y0 + y1) / 2
    hx = (x1 - x0) / 2 - r
    hy = (y1 - y0) / 2 - r
    qx = abs(x - cx) - hx
    qy = abs(y - cy) - hy
    return math.hypot(max(qx, 0), max(qy, 0)) + min(max(qx, qy), 0) - r


def segment_dist(x, y, x0, y0, x1, y1):
    dx, dy = x1 - x0, y1 - y0
    l2 = dx * dx + dy * dy
    t = clamp(((x - x0) * dx + (y - y0) * dy) / l2) if l2 else 0
    return math.hypot(x - (x0 + t * dx), y - (y0 + t * dy))


def blend(dst, src, alpha):
    a = clamp(alpha)
    return (
        dst[0] * (1 - a) + src[0] * a,
        dst[1] * (1 - a) + src[1] * a,
        dst[2] * (1 - a) + src[2] * a,
        clamp(dst[3] + a * (1 - dst[3])),
    )


def render():
    rows = []
    for py in range(SIZE):
        y = py + 0.5
        row = bytearray([0])
        for px in range(SIZE):
            x = px + 0.5
            color = (0, 0, 0, 0)

            # Background rounded square with vertical gradient
            bg_d = rounded_rect_sdf(x, y, 48, 48, 976, 976, 210)
            bg_a = aa(bg_d)
            if bg_a > 0:
                t = y / SIZE
                bg = (46 - 18 * t, 128 - 54 * t, 245 - 40 * t, 1)
                color = blend(color, bg, bg_a)

            # White notepad page
            page_d = rounded_rect_sdf(x, y, 246, 196, 778, 828, 38)
            page_a = aa(page_d)
            if page_a > 0:
                color = blend(color, (255, 255, 255, 1), page_a)

            # Text rule lines on page
            for ly in (350, 452, 554):
                d = segment_dist(x, y, 320, ly, 704, ly) - 13
                a = aa(d)
                if a > 0:
                    color = blend(color, (70, 120, 200, 1), a)
            d = segment_dist(x, y, 320, 656, 560, 656) - 13
            if aa(d) > 0:
                color = blend(color, (70, 120, 200, 1), aa(d))

            # Cyan "+" badge in bottom-right
            badge_d = math.hypot(x - 742, y - 742) - 104
            badge_a = aa(badge_d)
            if badge_a > 0:
                color = blend(color, (38, 198, 218, 1), badge_a)
            plus_h = segment_dist(x, y, 702, 742, 782, 742) - 13
            plus_v = segment_dist(x, y, 742, 702, 742, 782) - 13
            plus_a = aa(min(plus_h, plus_v))
            if plus_a > 0:
                color = blend(color, (255, 255, 255, 1), plus_a)

            row.extend(bytes((
                int(round(clamp(color[0] / 255) * 255)),
                int(round(clamp(color[1] / 255) * 255)),
                int(round(clamp(color[2] / 255) * 255)),
                int(round(clamp(color[3]) * 255)),
            )))
        rows.append(bytes(row))

    return b''.join(rows)


def png_chunk(tag, data):
    return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data) & 0xffffffff)


def encode_png(size, raw):
    png = b'\x89PNG\r\n\x1a\n'
    png += png_chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 6, 0, 0, 0))
    png += png_chunk(b'IDAT', zlib.compress(raw, 9))
    png += png_chunk(b'IEND', b'')
    return png


def downsample_raw(raw, src_size, dst_size):
    """Premultiplied-alpha box downsample from filtered RGBA rows (filter byte 0)."""
    stride = 1 + src_size * 4
    out = []
    for dy in range(dst_size):
        y0 = dy * src_size // dst_size
        y1 = max(y0 + 1, (dy + 1) * src_size // dst_size)
        row = bytearray([0])
        for dx in range(dst_size):
            x0 = dx * src_size // dst_size
            x1 = max(x0 + 1, (dx + 1) * src_size // dst_size)
            sr = sg = sb = sa = n = 0
            for y in range(y0, y1):
                base = y * stride + 1 + x0 * 4
                for x in range(x0, x1):
                    i = base + (x - x0) * 4
                    a = raw[i + 3]
                    sr += raw[i] * a
                    sg += raw[i + 1] * a
                    sb += raw[i + 2] * a
                    sa += a
                    n += 1
            if sa:
                row.extend((sr // sa, sg // sa, sb // sa, sa // n))
            else:
                row.extend((0, 0, 0, 0))
        out.append(bytes(row))
    return b''.join(out)


def make_ico(sizes=(16, 32, 48, 256)):
    """Build a PNG-compressed Windows ICO from the generated 1024x1024 RGBA buffer."""
    raw = render()
    images = []
    for size in sizes:
        small = raw if size == SIZE else downsample_raw(raw, SIZE, size)
        images.append((size, encode_png(size, small)))
    header = struct.pack('<HHH', 0, 1, len(images))
    offset = 6 + 16 * len(images)
    entries = b''
    payload = b''
    for size, data in images:
        dim = 0 if size >= 256 else size
        entries += struct.pack('<BBBBHHII', dim, dim, 0, 0, 1, 32, len(data), offset)
        payload += data
        offset += len(data)
    return header + entries + payload


if __name__ == '__main__':
    assets = os.path.join(os.path.dirname(__file__), '..', 'assets')
    os.makedirs(assets, exist_ok=True)
    png_path = os.path.join(assets, 'icon.png')
    with open(png_path, 'wb') as f:
        f.write(encode_png(SIZE, render()))
    print('wrote', png_path)
    ico_path = os.path.join(assets, 'icon.ico')
    with open(ico_path, 'wb') as f:
        f.write(make_ico())
    print('wrote', ico_path)
