import { SIZE, palette } from './board.js';
import { readFrame } from './archive-image.js';

const colors = palette.map(([, hex]) => parseInt(hex.slice(1), 16));
const rgba = colors.map(c => Uint8Array.of(c >> 16, c >> 8, c, 255));
export const captureTime = ms => new Date(ms).toISOString().replace('T', ' ').replace('Z', ' UTC');

export function createRenderer(load) {
  const bitmap = document.createElement('canvas');
  bitmap.width = bitmap.height = SIZE;
  const ctx = bitmap.getContext('2d', { alpha: false });
  const scan = ctx.createImageData(SIZE, 1);
  const words = new Uint32Array(scan.data.buffer);
  const inks = rgba.map(pixel => new Uint32Array(pixel.buffer)[0]);
  let image;
  return async (target, frame, stamp, signal) => {
    if (image !== frame.image) {
      const bytes = await load(frame.id, signal);
      signal.throwIfAborted();
      ctx.fillStyle = 'white';
      ctx.fillRect(0, 0, SIZE, SIZE);
      for (const [y, row] of readFrame(bytes)) {
        for (let x = 0; x < SIZE; x++) words[x] = inks[row[x]];
        ctx.putImageData(scan, 0, y);
      }
      image = frame.image;
    }
    const paint = target.getContext('2d', { alpha: false }), side = target.width;
    paint.imageSmoothingEnabled = target.width < SIZE;
    paint.imageSmoothingQuality = 'high';
    paint.drawImage(bitmap, 0, 0, side, side);
    if (stamp) {
      paint.font = Math.round(side * .024) + 'px "Times New Roman", Times, serif';
      paint.textAlign = 'right';
      paint.textBaseline = 'bottom';
      paint.lineJoin = 'round';
      paint.strokeStyle = 'white';
      paint.lineWidth = Math.max(1, side / 900);
      paint.fillStyle = '#0000ff';
      const label = captureTime(frame.taken), edge = side - Math.round(side * .014);
      paint.strokeText(label, edge, edge);
      paint.fillText(label, edge, edge);
    }
  };
}

export async function importCanvas(file) {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const sheet = document.createElement('canvas');
    sheet.width = sheet.height = SIZE;
    const ctx = sheet.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = 'white'; ctx.fillRect(0, 0, SIZE, SIZE);
    const fit = Math.min(SIZE / image.naturalWidth, SIZE / image.naturalHeight);
    const w = Math.max(1, Math.round(image.naturalWidth * fit)), h = Math.max(1, Math.round(image.naturalHeight * fit));
    ctx.imageSmoothingEnabled = fit < 1;
    ctx.drawImage(image, Math.floor((SIZE - w) / 2), Math.floor((SIZE - h) / 2), w, h);
    const result = new Uint8Array(SIZE * SIZE);
    const lookup = new Int16Array(32768).fill(-1);
    const exact = new Map(colors.map((c,i) => [c,i]));
    for (let y = 0; y < SIZE; y += 100) {
      const { data } = ctx.getImageData(0, y, SIZE, Math.min(100, SIZE - y));
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i], g = data[i+1], b = data[i+2];
        let ink = exact.get(r << 16 | g << 8 | b);
        if (ink === undefined) {
          const bin = (r >> 3) << 10 | (g >> 3) << 5 | (b >> 3);
          ink = lookup[bin];
          if (ink < 0) {
            let best = Infinity;
            const red = (r & 248) + 4, green = (g & 248) + 4, blue = (b & 248) + 4;
            for (let j = 0; j < rgba.length; j++) {
              const rgb = rgba[j], dist = (red-rgb[0])**2 + (green-rgb[1])**2 + (blue-rgb[2])**2;
              if (dist < best) { best = dist; ink = j; }
            }
            lookup[bin] = ink;
          }
        }
        result[y * SIZE + i / 4] = ink;
      }
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    return result;
  } finally { URL.revokeObjectURL(url); }
}
