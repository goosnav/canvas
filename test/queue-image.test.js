import test from 'node:test';
import assert from 'node:assert/strict';
import { SIZE } from '../public/board.js';
import { dither, drawingMarks, TRANSPARENT } from '../public/queue-image.js';

test('dithering preserves transparency and spreads off-palette tones across multiple inks', () => {
  const data = Uint8ClampedArray.from(Array.from({length: 32}, () => [120, 102, 140, 255]).flat());
  data[3] = 0;
  const raster = dither(data, 8, 4);
  assert.equal(raster[0], TRANSPARENT);
  assert.ok(new Set(raster.slice(1)).size > 1);
  assert.ok(raster.slice(1).every(value => value < 32));
});

test('placement at the bottom-right keeps the entire image on the board and skips clear pixels', () => {
  const marks = drawingMarks({ x: SIZE - 1, y: SIZE - 1 }, 2, 2, [5, TRANSPARENT, 3, 5]);
  assert.deepEqual(marks, [
    { index: SIZE * SIZE - 2, color: 3 },
    { index: SIZE * (SIZE - 1) - 2, color: 5 },
    { index: SIZE * SIZE - 1, color: 5 }
  ]);
});
