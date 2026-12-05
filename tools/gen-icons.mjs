/* Generates the PWA icons (RoVault logo, rotated square with hole)
 * as real PNGs using only node:zlib — no image dependencies.
 * Run: node tools/gen-icons.mjs                                       */
import zlib from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';

/* --- minimal PNG encoder ------------------------------------------ */
let crcTable = null;
function crc32(buf) {
  if (!crcTable) {
    crcTable = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c;
    }
  }
  let crc = -1;
  for (let i = 0; i < buf.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ buf[i]) & 0xff];
  return (crc ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
  return Buffer.concat([len, t, data, crc]);
}

function encodePNG(w, h, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const stride = w * 4 + 1;
  const raw = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    raw[y * stride] = 0; // filter: none
    rgba.copy(raw, y * stride + 1, y * w * 4, (y + 1) * w * 4);
  }
  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* --- drawing ------------------------------------------------------ */
function inRounded(px, py, cx, cy, half, r, ang) {
  const dx0 = px - cx;
  const dy0 = py - cy;
  const ca = Math.cos(-ang);
  const sa = Math.sin(-ang);
  const dx = dx0 * ca - dy0 * sa;
  const dy = dx0 * sa + dy0 * ca;
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (ax > half || ay > half) return false;
  const qx = ax - (half - r);
  const qy = ay - (half - r);
  if (qx > 0 && qy > 0) return qx * qx + qy * qy <= r * r;
  return true;
}

function render(size, padding) {
  const rgba = Buffer.alloc(size * size * 4);
  const c = size / 2;
  const outer = size * (0.5 - padding);
  const ang = (16 * Math.PI) / 180;
  const blue = [79, 140, 255];
  const dark = [11, 14, 20];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const px = x + 0.5;
      const py = y + 0.5;
      if (inRounded(px, py, c, c, outer, outer * 0.16, ang)) {
        if (inRounded(px, py, c, c, outer * 0.34, outer * 0.34 * 0.18, ang)) {
          rgba[i] = dark[0];
          rgba[i + 1] = dark[1];
          rgba[i + 2] = dark[2];
          rgba[i + 3] = 255;
        } else {
          rgba[i] = blue[0];
          rgba[i + 1] = blue[1];
          rgba[i + 2] = blue[2];
          rgba[i + 3] = 255;
        }
      } else {
        rgba[i + 3] = 0; // transparent
      }
    }
  }
  return encodePNG(size, size, rgba);
}

const outDir = path.join('public', 'icons');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'icon-192.png'), render(192, 0.1));
fs.writeFileSync(path.join(outDir, 'icon-512.png'), render(512, 0.08));
fs.writeFileSync(path.join(outDir, 'icon-maskable-512.png'), render(512, 0.18)); // extra safe-zone padding
console.log('icons written to', outDir);
