// Gambar ikon sumber 1024x1024 (wajah hamster) sebagai PNG, tanpa dependensi.
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
const S = 1024, px = Buffer.alloc(S * S * 4);
const FUR = [242, 168, 60], BELLY = [255, 241, 216], EAR = [246, 179, 166], LINE = [58, 42, 30], EYE = [42, 29, 21], NOSE = [233, 118, 122], CHEEK = [255, 170, 150];
const ell = (x, y, cx, cy, rx, ry) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2;
function color(x, y) {
  let c = null;
  for (const ex of [250, 774]) {
    if (ell(x, y, ex, 250, 175, 175) < 1) c = LINE;
    if (ell(x, y, ex, 250, 150, 150) < 1) c = FUR;
    if (ell(x, y, ex, 250, 85, 85) < 1) c = EAR;
  }
  if (ell(x, y, 512, 580, 470, 420) < 1) c = LINE;
  if (ell(x, y, 512, 580, 440, 390) < 1) c = FUR;
  if (ell(x, y, 512, 760, 280, 200) < 1) c = BELLY;
  for (const ex of [330, 694]) if (ell(x, y, ex, 660, 75, 45) < 1) c = CHEEK;
  for (const ex of [370, 654]) {
    if (ell(x, y, ex, 540, 52, 56) < 1) c = EYE;
    if (ell(x, y, ex + 16, 520, 17, 17) < 1) c = [255, 255, 255];
  }
  if (ell(x, y, 512, 625, 28, 20) < 1) c = NOSE;
  return c;
}
for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
  const c = color(x, y), i = (y * S + x) * 4;
  if (c) { px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2]; px[i + 3] = 255; }
}
const raw = Buffer.alloc((S * 4 + 1) * S);
for (let y = 0; y < S; y++) px.copy(raw, y * (S * 4 + 1) + 1, y * S * 4, (y + 1) * S * 4);
const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b) => { let c = 0xffffffff; for (const v of b) c = crcT[(c ^ v) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(S, 0); ihdr.writeUInt32BE(S, 4); ihdr[8] = 8; ihdr[9] = 6;
writeFileSync('tools/icon-src.png', Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
console.log('tools/icon-src.png dibuat');
