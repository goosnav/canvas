import { SIZE, palette } from './board.js';

export const TRANSPARENT = 255;
const colors = palette.map(([, hex]) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)));

export function placement(center, width, height) {
  return {
    x: Math.max(0, Math.min(SIZE - width, center.x - Math.floor(width / 2))),
    y: Math.max(0, Math.min(SIZE - height, center.y - Math.floor(height / 2)))
  };
}

// Floyd–Steinberg error diffusion across opaque pixels in the shared palette.
export function dither(data, width, height) {
  const rgb = Float32Array.from(data);
  const result = new Uint8Array(width * height).fill(TRANSPARENT);
  for (let i = 0; i < result.length; i++) {
    const offset = i * 4;
    if (data[offset + 3] < 128) continue;
    let nearest = 0, best = Infinity;
    colors.forEach(([r, g, b], index) => {
      const distance = (rgb[offset] - r) ** 2 + (rgb[offset + 1] - g) ** 2 + (rgb[offset + 2] - b) ** 2;
      if (distance < best) { nearest = index; best = distance; }
    });
    result[i] = nearest;
    const x = i % width;
    for (let c = 0; c < 3; c++) {
      const error = (rgb[offset + c] - colors[nearest][c]) / 16;
      if (x + 1 < width) rgb[offset + 4 + c] += error * 7;
      if (i + width < result.length) {
        const below = offset + width * 4 + c;
        if (x > 0) rgb[below - 4] += error * 3;
        rgb[below] += error * 5;
        if (x + 1 < width) rgb[below + 4] += error;
      }
    }
  }
  return result;
}

// Group each ink together so a dithered image can use bounded, single-color stroke batches.
export function drawingMarks(center, width, height, pixels) {
  const origin = placement(center, width, height);
  const inks = palette.map(() => []);
  pixels.forEach((color, i) => {
    if (color !== TRANSPARENT) inks[color].push((origin.y + Math.floor(i / width)) * SIZE + origin.x + i % width);
  });
  return inks.flatMap((indices, color) => indices.map(index => ({ index, color })));
}
