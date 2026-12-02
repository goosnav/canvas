import { SIZE } from './board.js';

// Each archived scanline is either raw palette indices or a sequence of (run length, color) triples.
export function packRow(row) {
  const runs = [];
  for (let x = 0; x < SIZE;) {
    const start = x, color = row[x++];
    while (x < SIZE && row[x] === color) x++;
    const length = x - start;
    runs.push(length >> 8, length & 255, color);
    if (runs.length >= SIZE) return row;
  }
  return Uint8Array.from(runs);
}

export function unpackRow(bytes) {
  if (bytes.length === SIZE) return bytes;
  const row = new Uint8Array(SIZE);
  let x = 0;
  for (let i = 0; i < bytes.length; i += 3) {
    const end = x + (bytes[i] << 8) + bytes[i + 1];
    row.fill(bytes[i + 2], x, end);
    x = end;
  }
  return row;
}

export function* readFrame(buffer) {
  const bytes = new Uint8Array(buffer);
  let i = 0;
  while (i < bytes.length) {
    const y = bytes[i] * 256 + bytes[i + 1], length = bytes[i + 2] * 256 + bytes[i + 3];
    i += 4;
    if (y >= SIZE || !length || length > SIZE || i + length > bytes.length) throw new Error('Incomplete frame.');
    yield [y, unpackRow(bytes.subarray(i, i + length))];
    i += length;
  }
}
