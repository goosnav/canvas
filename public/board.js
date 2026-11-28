import { island } from './island.js';

export const SIZE = 3000;
export const COOLDOWN = 27_000;
export const PIXELS_PER_TURN = 7;
export const DRAWING_DEFAULTS = { pixels: 128, seconds: 60 };
export const STROKE_BATCH = 64;
export function browserId(cookies) {
  return /(?:^|;\s*)canvas_browser=([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})(?:;|$)/.exec(cookies)?.[1];
}
// Keep each stored index in its original color family when revising swatches.
export const palette = [
  ['White', '#ffffff'], ['Silver', '#c0c0c0'], ['Gray', '#808080'], ['Black', '#000000'],
  ['Maroon', '#800000'], ['Red', '#ff0000'], ['Vermilion', '#ff3300'], ['Orange', '#ff9900'],
  ['Olive', '#808000'], ['Gold', '#ffcc00'], ['Yellow', '#ffff00'], ['Lemon', '#ffff66'],
  ['Forest', '#003300'], ['Green', '#008000'], ['Grass', '#33cc00'], ['Lime', '#00ff00'],
  ['Chartreuse', '#99ff00'], ['Teal', '#008080'], ['Spring green', '#00cc99'], ['Aqua', '#00ffff'],
  ['Navy', '#000080'], ['Blue', '#0000ff'], ['Azure', '#0066ff'], ['Sky', '#00ccff'],
  ['Ice', '#99ffff'], ['Purple', '#800080'], ['Violet', '#9933ff'], ['Fuchsia', '#ff00ff'],
  ['Umber', '#663300'], ['Sienna', '#993300'], ['Copper', '#cc6600'], ['Amber', '#ff9933']
];
export function initialRow(y) {
  const row = new Uint8Array(SIZE);
  const pixels = island.rows[y - island.y];
  if (pixels) {
    for (let x = 0; x < pixels.length; x++) row[island.x + x] = parseInt(pixels[x], 32);
  }
  return row;
}

// Keep the sidebar at pixel-art scale around the starter island.
export const PREVIEW = { x: 1428, y: 1450, width: 144, height: 100 };
