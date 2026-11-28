import { palette } from './board.js';
import { TRANSPARENT, dither, drawingMarks, placement } from './queue-image.js';

const MAX_SIDE = 256;
const $ = id => document.getElementById(id);
const dialog = $('queue-editor'), source = $('queue-source'), size = $('queue-size');
const file = $('queue-file'), paper = $('queue-paper'), ctx = paper.getContext('2d');
const start = $('queue-start'), info = $('queue-info'), erase = $('queue-erase');
let center, sketch, uploaded, image, color = 3, erasing = false;
let pointer = null, last, cursor, generation = 0, enqueue;

function blank(side) {
  return { width: side, height: side, pixels: new Uint8Array(side * side).fill(TRANSPARENT), count: 0 };
}
function sourceMode() { return source.querySelector(':checked').value; }
function current() { return sourceMode() === 'draw' ? sketch : uploaded; }
function describe() {
  const art = current();
  const centerInfo = $('queue-center-info');
  centerInfo.textContent = 'Center (' + center.x + ', ' + center.y + ')';
  start.disabled = !art?.count;
  if (!art) {
    info.textContent = image && sourceMode() === 'upload' ? `Use dimensions between 1 and ${MAX_SIDE} pixels.` : 'Choose an image to preview.';
    return;
  }
  const origin = placement(center, art.width, art.height);
  const actualX = origin.x + Math.floor(art.width / 2), actualY = origin.y + Math.floor(art.height / 2);
  if (actualX !== center.x || actualY !== center.y) centerInfo.textContent = 'Center (' + actualX + ', ' + actualY + ') · shifted to fit board edge';
  info.textContent = art.width + ' × ' + art.height + ' · ' + art.count + (art.count === 1 ? ' pixel' : ' pixels');
}
function paintCell(x, y, value) {
  if (value === TRANSPARENT) ctx.clearRect(x, y, 1, 1);
  else { ctx.fillStyle = palette[value][1]; ctx.fillRect(x, y, 1, 1); }
}
function render() {
  const art = current();
  paper.width = art?.width ?? 32;
  paper.height = art?.height ?? 32;
  // The long edge fills the editor. Keep rectangular imports in proportion.
  paper.style.width = 'min(' + (100 * paper.width / Math.max(paper.width, paper.height)) + '%, ' +
    (47 * paper.width / paper.height) + 'dvh)';
  if (art) art.pixels.forEach((value, i) => {
    if (value !== TRANSPARENT) paintCell(i % art.width, Math.floor(i / art.width), value);
  });
  describe();
}
function reducedSize(width, height, maxWidth, maxHeight) {
  const factor = Math.min(1, maxWidth / width, maxHeight / height);
  return { width: Math.max(1, Math.round(width * factor)), height: Math.max(1, Math.round(height * factor)) };
}
function convert() {
  const custom = size.value === 'custom';
  $('queue-bounds').hidden = !custom;
  const w = custom ? $('queue-width').valueAsNumber : Number(size.value);
  const h = custom ? $('queue-height').valueAsNumber : Number(size.value);
  if (!image || ![w,h].every(n => Number.isInteger(n) && n >= 1 && n <= MAX_SIDE)) { uploaded = null; return; }
  const dimensions = reducedSize(image.originalWidth, image.originalHeight, w, h);
  const canvas = document.createElement('canvas');
  canvas.width = dimensions.width;
  canvas.height = dimensions.height;
  const c = canvas.getContext('2d');
  c.drawImage(image.thumbnail, 0, 0, canvas.width, canvas.height);
  const pixels = dither(c.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height);
  uploaded = { width: canvas.width, height: canvas.height, pixels, count: pixels.reduce((n, v) => n + (v !== TRANSPARENT), 0) };
}
function changeSource() {
  const draw = sourceMode() === 'draw';
  $('queue-file-label').hidden = draw;
  $('queue-draw-tools').hidden = !draw;
  size.replaceChildren(...[16, 32, 64, 128, MAX_SIDE].map(n => new Option(n + ' px', n)));
  if (!draw) size.add(new Option('Custom…', 'custom'));
  $('queue-bounds').hidden = true;
  size.value = draw ? sketch.width : 64;
  if (!draw) convert();
  render();
}
source.onchange = changeSource;
size.onchange = () => {
  if (sourceMode() === 'upload') convert();
  else {
    const resized = blank(Number(size.value));
    for (let y = 0; y < resized.height; y++) for (let x = 0; x < resized.width; x++) {
      const value = sketch.pixels[Math.floor(y * sketch.height / resized.height) * sketch.width + Math.floor(x * sketch.width / resized.width)];
      resized.pixels[y * resized.width + x] = value;
      if (value !== TRANSPARENT) resized.count++;
    }
    sketch = resized;
    cursor = { x: 0, y: 0 };
  }
  render();
};
for (const field of [$('queue-width'), $('queue-height')]) {
  field.oninput = () => { convert(); render(); };
}
file.onchange = async () => {
  const selected = file.files[0];
  if (!selected) return;
  const version = ++generation;
  image = uploaded = null;
  render();
  info.textContent = 'Reading image…';
  const url = URL.createObjectURL(selected);
  try {
    const decoded = new Image();
    await new Promise((resolve, reject) => {
      decoded.onload = resolve; decoded.onerror = reject; decoded.src = url;
    });
    if (version !== generation || !dialog.open) return;
    // Keep only a small thumbnail after import. Prefer a decoder that can resize during decoding.
    const originalWidth = decoded.naturalWidth, originalHeight = decoded.naturalHeight;
    if (!originalWidth || !originalHeight) throw new Error('Missing image dimensions');
    const dimensions = reducedSize(originalWidth, originalHeight, MAX_SIDE, MAX_SIDE);
    const thumbnail = document.createElement('canvas');
    thumbnail.width = dimensions.width; thumbnail.height = dimensions.height;
    const context = thumbnail.getContext('2d');
    let bitmap;
    try {
      bitmap = await createImageBitmap(selected, { resizeWidth: thumbnail.width, resizeHeight: thumbnail.height, resizeQuality: 'high' });
      context.drawImage(bitmap, 0, 0, thumbnail.width, thumbnail.height);
    } catch {
      context.drawImage(decoded, 0, 0, thumbnail.width, thumbnail.height);
    } finally { bitmap?.close(); }
    if (version !== generation || !dialog.open) return;
    image = { thumbnail, originalWidth, originalHeight };
    if (sourceMode() === 'upload') { convert(); render(); }
  } catch {
    if (version === generation && sourceMode() === 'upload') info.textContent = 'Could not read this image. Try PNG or JPEG.';
  } finally { URL.revokeObjectURL(url); }
};
const swatches = palette.map(([name, hex], index) => {
  const button = document.createElement('button');
  button.className = 'swatch';
  button.setAttribute('aria-label', name);
  button.title = name;
  button.style.setProperty('--swatch', hex);
  button.onclick = () => { color = index; erasing = false; updateInk(); };
  $('queue-palette').append(button);
  return button;
});
function updateInk() {
  swatches.forEach((s, i) => s.setAttribute('aria-pressed', !erasing && color === i));
  erase.setAttribute('aria-pressed', erasing);
}
erase.onclick = () => { erasing = !erasing; updateInk(); };
function point(event) {
  const r = paper.getBoundingClientRect();
  return {
    x: Math.min(sketch.width - 1, Math.max(0, Math.floor((event.clientX - r.left) * sketch.width / r.width))),
    y: Math.min(sketch.height - 1, Math.max(0, Math.floor((event.clientY - r.top) * sketch.height / r.height)))
  };
}
function line(from, to) {
  const steps = Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y), 1);
  const radius = (Number($('queue-tip').value) - 1) / 2;
  const value = erasing ? TRANSPARENT : color;
  for (let n = 0; n <= steps; n++) {
    const cx = Math.round(from.x + (to.x - from.x) * n / steps), cy = Math.round(from.y + (to.y - from.y) * n / steps);
    for (let y = Math.max(0, cy-radius); y <= Math.min(sketch.height-1, cy+radius); y++) {
      for (let x = Math.max(0, cx-radius); x <= Math.min(sketch.width-1, cx+radius); x++) {
        const i = y * sketch.width + x, previous = sketch.pixels[i];
        if (previous === value) continue;
        sketch.pixels[i] = value;
        sketch.count += Number(previous === TRANSPARENT) - Number(value === TRANSPARENT);
        paintCell(x, y, value);
      }
    }
  }
  describe();
}
paper.onpointerdown = event => {
  if (sourceMode() !== 'draw' || event.button !== 0 || pointer !== null) return;
  pointer = event.pointerId;
  paper.setPointerCapture(pointer);
  last = cursor = point(event);
  line(last, last);
};
paper.onpointermove = event => {
  if (event.pointerId !== pointer) return;
  const next = point(event);
  line(last, next);
  last = cursor = next;
};
paper.onpointerup = event => {
  if (event.pointerId === pointer) { line(last, point(event)); pointer = null; }
};
paper.onpointercancel = paper.onlostpointercapture = event => { if (pointer === event.pointerId) pointer = null; };
paper.onkeydown = event => {
  if (sourceMode() !== 'draw') return;
  const delta = { ArrowLeft: [-1,0], ArrowRight: [1,0], ArrowUp: [0,-1], ArrowDown: [0,1] }[event.key];
  if (delta) {
    event.preventDefault();
    cursor.x = Math.min(sketch.width-1, Math.max(0, cursor.x+delta[0]));
    cursor.y = Math.min(sketch.height-1, Math.max(0, cursor.y+delta[1]));
    info.textContent = 'Pixel (' + cursor.x + ', ' + cursor.y + ')';
  } else if (event.key === ' ') { event.preventDefault(); line(cursor, cursor); }
};
start.onclick = () => {
  const art = current();
  if (!art?.count) return;
  enqueue(drawingMarks(center, art.width, art.height, art.pixels));
  dialog.close();
};
$('queue-close').onclick = () => dialog.close();
dialog.onclose = () => { generation++; pointer = null; image = uploaded = sketch = null; file.value = ''; paper.width = 1; };
export function openEditor(cell, ink, add) {
  center = cell; enqueue = add; color = ink; erasing = false;
  cursor = { x: 0, y: 0 };
  sketch = blank(32);
  source.querySelector('[value="draw"]').checked = true;
  updateInk(); changeSource();
  dialog.showModal();
}
