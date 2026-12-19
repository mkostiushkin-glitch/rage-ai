import fs from 'node:fs';
import zlib from 'node:zlib';

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const name = Buffer.from(type);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([length, name, data, checksum]);
}

function makeIcon(size) {
  const pixels = Buffer.alloc(size * size * 4);
  const margin = Math.round(size * 0.08);
  const radius = Math.round(size * 0.19);
  const dark = [13, 15, 18, 255];
  const lime = [195, 243, 107, 255];
  const glyph = ['111110', '100011', '100011', '111110', '101100', '100110', '100011', '100011'];
  const cell = Math.floor(size * 0.105);
  const glyphWidth = cell * 6;
  const glyphHeight = cell * glyph.length;
  const left = Math.floor((size - glyphWidth) / 2);
  const top = Math.floor((size - glyphHeight) / 2);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const cx = Math.max(margin + radius, Math.min(x, size - margin - radius - 1));
      const cy = Math.max(margin + radius, Math.min(y, size - margin - radius - 1));
      const inside = x >= margin && x < size - margin && y >= margin && y < size - margin && (x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2;
      let color = inside ? lime : dark;
      const gx = Math.floor((x - left) / cell);
      const gy = Math.floor((y - top) / cell);
      if (gx >= 0 && gx < 6 && gy >= 0 && gy < glyph.length && glyph[gy][gx] === '1' && inside) color = dark;
      pixels.set(color, (y * size + x) * 4);
    }
  }

  const scanlines = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) pixels.copy(scanlines, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 6;
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(scanlines)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  fs.mkdirSync('icons', { recursive: true });
  fs.writeFileSync(`icons/rage-${size}.png`, png);
}

makeIcon(192);
makeIcon(512);
