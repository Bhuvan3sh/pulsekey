import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');

/* -------------------------------------------------------------------------- */
/* Minimal zero-dependency PNG encoder (RGBA, 8-bit, DEFLATE via node:zlib)   */
/* -------------------------------------------------------------------------- */

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter type None
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

/* -------------------------------------------------------------------------- */
/* Signed-distance helpers for crisp anti-aliased matte hardware rendering    */
/* -------------------------------------------------------------------------- */

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function sdRoundedBox(px, py, cx, cy, hw, hh, r) {
  const qx = Math.abs(px - cx) - (hw - r);
  const qy = Math.abs(py - cy) - (hh - r);
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r;
}

function blendPixel(buf, idx, r, g, b, alpha) {
  const a = clamp01(alpha);
  if (a <= 0) return;
  const dstA = buf[idx + 3] / 255;
  const outA = a + dstA * (1 - a);
  if (outA <= 0) return;
  const dr = buf[idx];
  const dg = buf[idx + 1];
  const db = buf[idx + 2];
  buf[idx] = Math.round((r * a + dr * dstA * (1 - a)) / outA);
  buf[idx + 1] = Math.round((g * a + dg * dstA * (1 - a)) / outA);
  buf[idx + 2] = Math.round((b * a + db * dstA * (1 - a)) / outA);
  buf[idx + 3] = Math.round(outA * 255);
}

// Analogue studio palette (matches src/ui/popup/tokens.css)
const CHASSIS = [22, 21, 19]; // #161513 warm anodized graphite
const FACEPLATE = [29, 27, 24]; // #1d1b18 recessed matte face
const BORDER = [74, 68, 60]; // subtle warm hairline bezel
const IVORY = [239, 233, 223]; // #efe9df ivory meter bars
const MUTED_BAR = [120, 112, 100]; // muted brass-pewter bar
const AMBER = [226, 164, 82]; // #e2a452 tungsten-amber peak accent
const AMBER_SOFT = [184, 128, 56]; // deeper warm amber

/**
 * Render square Pulsekey hardware icon:
 * Matte graphite rounded chassis, recessed hairline inner plate,
 * five calibrated vertical pulse bars (central amber peak bar).
 */
function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const scale = size / 128;
  const half = size / 2;

  // Bar specs in 128x128 design coordinates: [centerX, height, color]
  const bars = [
    [34, 30, MUTED_BAR],
    [49, 50, IVORY],
    [64, 72, AMBER],
    [79, 44, IVORY],
    [94, 24, MUTED_BAR],
  ];

  // Simplified bolder 3-bar geometry at 16px so silhouette stays crisp
  const barsSmall = [
    [34, 42, IVORY],
    [64, 76, AMBER],
    [94, 52, IVORY],
  ];

  const activeBars = size <= 16 ? barsSmall : bars;
  const barW = (size <= 16 ? 16 : 9.5) * scale;
  const barRadius = Math.max(0.8, (size <= 16 ? 2.5 : 2.2) * scale);
  const baselineY = size <= 16 ? 100 * scale : 97 * scale;

  const outerPad = Math.max(0.5, 4 * scale);
  const outerHw = half - outerPad;
  const outerR = Math.max(2.5, 22 * scale);

  const innerPad = Math.max(1.5, 11 * scale);
  const innerHw = half - innerPad;
  const innerR = Math.max(2, 16 * scale);

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const px = x + 0.5;
      const py = y + 0.5;
      const idx = (y * size + x) * 4;

      // Outer anodized chassis
      const dOuter = sdRoundedBox(px, py, half, half, outerHw, outerHw, outerR);
      if (dOuter < 0.75) {
        const cov = clamp01(0.5 - dOuter);
        // Very subtle top-to-bottom matte luminance shift
        const shade = 1 + (0.5 - y / size) * 0.08;
        blendPixel(
          rgba,
          idx,
          Math.min(255, CHASSIS[0] * shade),
          Math.min(255, CHASSIS[1] * shade),
          Math.min(255, CHASSIS[2] * shade),
          cov,
        );
      }

      // Subtle hairline outer bezel (visible at >= 32px)
      if (size >= 32) {
        const dRim = Math.abs(dOuter + 0.9 * scale);
        if (dRim < 1.1) {
          const rimCov = clamp01(1.0 - dRim / Math.max(0.8, 1.0 * scale)) * 0.55;
          blendPixel(rgba, idx, BORDER[0], BORDER[1], BORDER[2], rimCov);
        }
      }

      // Recessed inner faceplate
      if (size >= 24) {
        const dInner = sdRoundedBox(px, py, half, half, innerHw, innerHw, innerR);
        if (dInner < 0.75) {
          const cov = clamp01(0.5 - dInner);
          blendPixel(rgba, idx, FACEPLATE[0], FACEPLATE[1], FACEPLATE[2], cov);
        }
      }

      // Calibrated baseline hairline tick rule (visible at >= 48px)
      if (size >= 48) {
        const lineY = baselineY + 4.5 * scale;
        const distLine = Math.abs(py - lineY);
        if (px >= 26 * scale && px <= 102 * scale && distLine < 1.0) {
          const cov = clamp01(1 - distLine) * 0.35;
          blendPixel(rgba, idx, IVORY[0], IVORY[1], IVORY[2], cov);
        }
      }

      // Vertical pulse bars rising from bottom baseline
      for (let i = 0; i < activeBars.length; i += 1) {
        const [bx, bh, col] = activeBars[i];
        const barH = bh * scale;
        const cx = bx * scale;
        const cy = baselineY - barH / 2;
        const dBar = sdRoundedBox(px, py, cx, cy, barW / 2, barH / 2, barRadius);
        if (dBar < 0.75) {
          const cov = clamp01(0.5 - dBar);
          blendPixel(rgba, idx, col[0], col[1], col[2], cov);
        }
      }

      // Small amber jewel LED indicator at top-right of faceplate (>= 48px)
      if (size >= 48) {
        const jx = 96 * scale;
        const jy = 29 * scale;
        const jr = 3.2 * scale;
        const dJewel = Math.hypot(px - jx, py - jy) - jr;
        if (dJewel < 0.75) {
          const cov = clamp01(0.5 - dJewel);
          blendPixel(rgba, idx, AMBER_SOFT[0], AMBER_SOFT[1], AMBER_SOFT[2], cov);
        }
      }
    }
  }

  return encodePng(size, size, rgba);
}

/**
 * Render 440x280 Chrome Web Store small promo tile matching the matte studio aesthetic.
 */
function renderPromoTile() {
  const width = 440;
  const height = 280;
  const rgba = Buffer.alloc(width * height * 4);

  // Fill matte graphite background with subtle vertical tonal slope
  for (let y = 0; y < height; y += 1) {
    const shade = 1 + (0.5 - y / height) * 0.1;
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      rgba[idx] = Math.min(255, Math.round(CHASSIS[0] * shade));
      rgba[idx + 1] = Math.min(255, Math.round(CHASSIS[1] * shade));
      rgba[idx + 2] = Math.min(255, Math.round(CHASSIS[2] * shade));
      rgba[idx + 3] = 255;
    }
  }

  // Subtle recessed instrument faceplate frame
  const plateHw = 194;
  const plateHh = 114;
  const cx = width / 2;
  const cy = height / 2;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const px = x + 0.5;
      const py = y + 0.5;
      const idx = (y * width + x) * 4;

      const dPlate = sdRoundedBox(px, py, cx, cy, plateHw, plateHh, 14);
      if (dPlate < 0.75) {
        blendPixel(rgba, idx, FACEPLATE[0], FACEPLATE[1], FACEPLATE[2], clamp01(0.5 - dPlate));
      }
      const dRim = Math.abs(dPlate + 0.6);
      if (dRim < 1.0) {
        blendPixel(rgba, idx, BORDER[0], BORDER[1], BORDER[2], clamp01(1 - dRim) * 0.65);
      }

      // Calibrated horizontal VU ticks across lower meter band
      const meterY = 202;
      if (px >= 68 && px <= 372 && Math.abs(py - meterY) < 0.75) {
        blendPixel(rgba, idx, IVORY[0], IVORY[1], IVORY[2], 0.18);
      }
    }
  }

  // Tick marks along bottom calibrated scale
  const tickCount = 25;
  for (let t = 0; t < tickCount; t += 1) {
    const tx = 68 + (t / (tickCount - 1)) * 304;
    const isMajor = t % 4 === 0;
    const th = isMajor ? 10 : 5;
    const col = t >= 20 ? AMBER : IVORY;
    const alpha = isMajor ? 0.55 : 0.25;
    for (let y = 202; y <= 202 + th; y += 1) {
      const x0 = Math.round(tx);
      if (x0 >= 0 && x0 < width && y >= 0 && y < height) {
        blendPixel(rgba, (y * width + x0) * 4, col[0], col[1], col[2], alpha);
      }
    }
  }

  // Centered pulse-bar emblem (9 calibrated vertical bars)
  const bars = [
    [-112, 24, MUTED_BAR],
    [-84, 38, MUTED_BAR],
    [-56, 62, IVORY],
    [-28, 86, IVORY],
    [0, 114, AMBER],
    [28, 76, IVORY],
    [56, 52, IVORY],
    [84, 34, MUTED_BAR],
    [112, 20, MUTED_BAR],
  ];
  const baseline = 178;
  for (let i = 0; i < bars.length; i += 1) {
    const [dx, bh, col] = bars[i];
    const bx = cx + dx;
    const by = baseline - bh / 2;
    for (let y = Math.floor(baseline - bh - 3); y <= Math.ceil(baseline + 3); y += 1) {
      for (let x = Math.floor(bx - 10); x <= Math.ceil(bx + 10); x += 1) {
        if (x < 0 || x >= width || y < 0 || y >= height) continue;
        const dBar = sdRoundedBox(x + 0.5, y + 0.5, bx, by, 7.5, bh / 2, 2.5);
        if (dBar < 0.75) {
          blendPixel(rgba, (y * width + x) * 4, col[0], col[1], col[2], clamp01(0.5 - dBar));
        }
      }
    }
  }

  // Subtle amber status jewel in upper right corner of faceplate
  const jx = 384;
  const jy = 58;
  for (let y = jy - 8; y <= jy + 8; y += 1) {
    for (let x = jx - 8; x <= jx + 8; x += 1) {
      const d = Math.hypot(x + 0.5 - jx, y + 0.5 - jy) - 4.5;
      if (d < 0.75) {
        blendPixel(rgba, (y * width + x) * 4, AMBER[0], AMBER[1], AMBER[2], clamp01(0.5 - d));
      }
    }
  }

  return encodePng(width, height, rgba);
}

/* -------------------------------------------------------------------------- */
/* Write all PNG assets                                                       */
/* -------------------------------------------------------------------------- */

const iconsDir = resolve(rootDir, 'public/icons');
const storeDir = resolve(rootDir, 'store-assets');
mkdirSync(iconsDir, { recursive: true });
mkdirSync(storeDir, { recursive: true });

const sizes = [16, 32, 48, 128];
const generated = [];

for (const size of sizes) {
  const png = renderIcon(size);
  const outPath = resolve(iconsDir, `${size}.png`);
  writeFileSync(outPath, png);
  generated.push(`public/icons/${size}.png (${size}x${size}, ${png.length} bytes)`);
}

const promoPng = renderPromoTile();
const promoPath = resolve(storeDir, 'promo-tile-440x280.png');
writeFileSync(promoPath, promoPng);
generated.push(`store-assets/promo-tile-440x280.png (440x280, ${promoPng.length} bytes)`);

console.log('Generated Pulsekey PNG assets:');
for (const line of generated) {
  console.log(`  - ${line}`);
}
