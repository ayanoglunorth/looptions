// Renders the app's logo images from the extension's own geometry (scripts/make-icons.js and the .mark SVG in popup/popup.html).
// Output: launcher background + foreground (dark 1A logo, adaptive icon layers) and the in-app light mark (Light B, square: the UI clips it to 25%).
// Usage: node android/scripts/make-logo.js     No dependencies.
const fs = require('fs'), zlib = require('zlib'), path = require('path');
const OUT = path.join(__dirname, '..', 'app', 'src', 'main', 'res', 'drawable-nodpi');
const SS = 4;

const hex = h => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const lerp = (a, b, t) => { const k = Math.max(0, Math.min(1, t)); return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k]; };
const sdRect = (px, py, x, y, w, h, r) => {
  const qx = Math.abs(px - x - w / 2) - (w / 2 - r);
  const qy = Math.abs(py - y - h / 2) - (h / 2 - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
};
const inside = (x, y, rx, ry, rw, rh, r) => sdRect(x, y, rx, ry, rw, rh, r) <= 0;

// ---- dark 1A (launcher) ----
const BG_A = hex('#3E2854'), BG_B = hex('#1E132B'), GLOW = hex('#F27A36');
const BACK_A = hex('#FF9B54'), BACK_B = hex('#E85E24');
const CARD = hex('#FFFDFB'), INK = hex('#2D2134'), ORANGE = hex('#F27A36'), LILAC = hex('#9D8CE0');

const darkBg = (x, y) => {
  const t = ((x - 15.36) * 97.28 + (y - 7.68) * 115.2) / (97.28 * 97.28 + 115.2 * 115.2);
  let col = lerp(BG_A, BG_B, t);
  const gd = Math.hypot(x - 104.96, y - 23.04) / 74.24;
  if (gd < 1) col = lerp(col, GLOW, 0.28 * (1 - gd));
  return [...col, 1];
};
// Cards and pills only; transparent elsewhere, and the back card is cut out around the front card like in the icon.
const darkFg = (x, y) => {
  let col = null;
  if (!inside(x, y, 16, 38, 74, 74, 22) && inside(x, y, 44, 22, 62, 62, 17)) col = lerp(BACK_A, BACK_B, ((x - 44) + (y - 22)) / 124);
  if (inside(x, y, 22, 44, 62, 62, 17)) {
    col = CARD;
    if (inside(x, y, 33, 64, 21, 9.5, 4.75)) col = INK;
    else if (inside(x, y, 57.5, 64, 15.5, 9.5, 4.75)) col = ORANGE;
    else if (inside(x, y, 33, 78, 31, 9.5, 4.75)) col = LILAC;
  }
  return col ? [...col, 1] : [0, 0, 0, 0];
};

// ---- light B (in-app mark; same as .mark in popup.html) ----
const L_BG_A = hex('#FFFBF8'), L_BG_B = hex('#F1E9FA'), L_BK_A = hex('#A694EA'), L_BK_B = hex('#7B65D4');
const L_FR_A = hex('#FF9048'), L_FR_B = hex('#E3591E'), W = [255, 255, 255], PALE = hex('#FFE29E');
const light = (x, y) => {
  let col = lerp(L_BG_A, L_BG_B, (x + y) / 256);
  if (!inside(x, y, 16, 38, 74, 74, 22) && inside(x, y, 44, 22, 62, 62, 17)) col = lerp(L_BK_A, L_BK_B, ((x - 44) + (y - 22)) / 124);
  if (inside(x, y, 22, 44, 62, 62, 17)) {
    col = lerp(L_FR_A, L_FR_B, ((x - 22) + (y - 44)) / 124);
    if (inside(x, y, 33, 64, 21, 9.5, 4.75)) col = W;
    else if (inside(x, y, 57.5, 64, 15.5, 9.5, 4.75)) col = PALE;
    else if (inside(x, y, 33, 78, 31, 9.5, 4.75)) col = lerp(col, W, 0.76);
  }
  return [...col, 1];
};

// Supersampled render. `scale` px per logo unit, `off` px of margin around the 128 grid.
const render = (size, fn, scale, off) => {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let j = 0; j < size; j++) {
    raw[j * (size * 4 + 1)] = 0;
    for (let i = 0; i < size; i++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sj = 0; sj < SS; sj++) for (let si = 0; si < SS; si++) {
        const c = fn((i + (si + 0.5) / SS - off) / scale, (j + (sj + 0.5) / SS - off) / scale);
        r += c[0] * c[3]; g += c[1] * c[3]; b += c[2] * c[3]; a += c[3];
      }
      const o = j * (size * 4 + 1) + 1 + i * 4;
      raw[o] = a ? Math.round(r / a) : 0; raw[o + 1] = a ? Math.round(g / a) : 0; raw[o + 2] = a ? Math.round(b / a) : 0;
      raw[o + 3] = Math.round(255 * a / (SS * SS));
    }
  }
  return png(size, raw);
};

const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = buf => { let c = ~0; for (const x of buf) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; };
const chunk = (t, d) => { const b = Buffer.concat([Buffer.from(t), d]), o = Buffer.alloc(4), c = Buffer.alloc(4); o.writeUInt32BE(d.length); c.writeUInt32BE(crc(b)); return Buffer.concat([o, b, c]); };
const png = (size, raw) => {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
};

fs.mkdirSync(OUT, { recursive: true });
// Adaptive icon: 432 px canvas (108 dp @ 4x). The art (cards span 16..106 of the 128 grid) must sit inside the 66 dp safe circle (264 px),
// so the whole 128 grid is drawn at 300 px (art about half the canvas, like other launcher icons), centred. The background layer simply continues the gradient to the canvas edge.
const fgScale = 300 / 128, fgOff = (432 - 300) / 2;
fs.writeFileSync(path.join(OUT, 'ic_launcher_bg.png'), render(432, darkBg, fgScale, fgOff));
fs.writeFileSync(path.join(OUT, 'ic_launcher_fg.png'), render(432, darkFg, fgScale, fgOff));
fs.writeFileSync(path.join(OUT, 'logo_light.png'), render(256, light, 2, 0));
console.log('Logo images written to', OUT);
