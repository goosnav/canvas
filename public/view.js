import { SIZE, palette, initialRow } from './board.js';

import { island } from './island.js';
import { createNavigator } from './navigator.js';

const surface = document.querySelector('#surface');
const viewLock = document.querySelector('#lock-canvas');
const ctx = surface.getContext('2d');
const bitmap = document.createElement('canvas');
bitmap.width = bitmap.height = SIZE;
const paint = bitmap.getContext('2d');
const pixels = new Uint8Array(SIZE * SIZE);
const rgb = palette.map(([, hex]) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)));
const center = { x: SIZE / 2, y: SIZE / 2 };
let width = 1, height = 1, scale = 1, frame = 0, fitted = false;
let selected = null, hover = null, grid = true, pencil = true, ink = 3;
let drawing = false, tool = 'pencil', strokePointer = null, strokeCell = null, sprayTimer;
const preview = new Map();
export function boardColor(index) { return pixels[index]; }
export let pickingCenter = false;
const confirmCenter = document.querySelector('#confirm-center');
function setPicking(value) {
  pickingCenter = value;
  confirmCenter.hidden = !value;
  selected = value ? {
    x: clamp(Math.floor(center.x), 0, SIZE - 1),
    y: clamp(Math.floor(center.y), 0, SIZE - 1)
  } : null;
  invalidate();
  document.querySelector('#queue-tool').setAttribute('aria-pressed', value);
  document.getElementById(tool).setAttribute('aria-pressed', pencil && !value);
  resetTaps();
  changed();
}
function chooseCenter(cell) {
  if (!cell) return;
  setPicking(false);
  viewEvents.dispatchEvent(new CustomEvent('queue-center', { detail: cell }));
}
confirmCenter.onclick = () => chooseCenter(selected);
export function inkAt(index) { return preview.get(index) ?? pixels[index]; }
export function previewCell(index, color) {
  if (color === undefined) preview.delete(index);
  else preview.set(index, color);
  invalidate();
}
export let singleClick = false;
let moving = false, lastPoint, startPoint;
const contacts = new Map();
let lastTap = null, mousePair = false, revision = 0;
const updateNavigator = createNavigator(bitmap, {
  centerOn(x, y) {
    if (viewLock.checked) return;
    center.x = x; center.y = y; boundCenter(); fitted = false; invalidate();
  },
  zoomTo: zoomAt,
  invalidate
});
export const viewEvents = new EventTarget();
const changed = () => viewEvents.dispatchEvent(new Event('selection'));
const clamp = (n, low, high) => Math.max(low, Math.min(high, n));
const fitScale = () => Math.min(width, height) * .94 / SIZE;
const left = () => width / 2 - center.x * scale;
const top = () => height / 2 - center.y * scale;

// Reuse a single scanline while decoding the nine-million-pixel board.
const scanline = paint.createImageData(SIZE, 1);
function paintRow(y, row) {
  pixels.set(row, y * SIZE);
  for (let x = 0; x < SIZE; x++) {
    const color = rgb[row[x]];
    scanline.data[x * 4] = color[0];
    scanline.data[x * 4 + 1] = color[1];
    scanline.data[x * 4 + 2] = color[2];
    scanline.data[x * 4 + 3] = 255;
  }
  paint.putImageData(scanline, 0, y);
}

export function loadSnapshot(buffer, first) {
  const bytes = new Uint8Array(buffer);
  if (bytes[0] !== 2 || (bytes.length - 1) % (SIZE + 2)) throw new Error('Invalid snapshot');
  if (first) {
    pixels.fill(0);
    paint.fillStyle = palette[0][1];
    paint.fillRect(0, 0, SIZE, SIZE);
    for (let y = island.y; y < island.y + island.rows.length; y++) paintRow(y, initialRow(y));
  }
  for (let i = 1; i < bytes.length; i += SIZE + 2) {
    const y = (bytes[i] << 8) + bytes[i + 1];
    paintRow(y, bytes.subarray(i + 2, i + 2 + SIZE));
  }
  revision++; invalidate();
}
export function setPixel({ x, y, color }) {
  pixels[y * SIZE + x] = color;
  paint.fillStyle = palette[color][1];
  paint.fillRect(x, y, 1, 1);
  revision++; invalidate();
}
export function canvasPNG() {
  return new Promise((resolve, reject) => {
    bitmap.toBlob(blob => {
      if (blob) resolve(blob);
      else reject(new Error('Could not encode the canvas'));
    }, 'image/png');
  });
}
export function chosen() { return selected; }
export function sameColor() { return selected && pixels[selected.y * SIZE + selected.x] === ink; }
export function setInk(color) { ink = color; invalidate(); }
function invalidate() {
  if (!frame) frame = requestAnimationFrame(draw);
}
function backing(canvas, w, h) {
  const dpr = devicePixelRatio || 1;
  const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
  if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
  const context = canvas.getContext('2d');
  context.setTransform(dpr, 0, 0, dpr, 0, 0);
  return context;
}
function ruler(id, horizontal) {
  const canvas = document.querySelector(id);
  const w = canvas.clientWidth, h = canvas.clientHeight;
  const c = backing(canvas, w, h);
  c.clearRect(0, 0, w, h);
  const step = [1, 2, 5, 10, 20, 50, 100, 200, 500].find(n => n * scale >= 55) || 1000;
  const origin = horizontal ? left() : top();
  const length = horizontal ? w : h;
  c.fillStyle = '#5f665e';
  c.font = '10px Tahoma, sans-serif';
  for (let i = 0; i <= SIZE; i += step / 5) {
    const p = Math.round(origin + i * scale);
    if (p < 0 || p > length) continue;
    const major = Math.abs(i / step - Math.round(i / step)) < .00001;
    const tick = major ? 6 : 3;
    if (horizontal) {
      c.fillRect(p, h - tick, 1, tick);
      if (major) c.fillText(Math.round(i), p + 3, 11);
    } else {
      c.fillRect(w - tick, p, tick, 1);
      if (major) {
        c.save(); c.translate(w - 8, p - 3); c.rotate(-Math.PI / 2);
        c.fillText(Math.round(i), 0, 0); c.restore();
      }
    }
  }
  c.fillStyle = '#c2c5ba';
  if (horizontal) c.fillRect(0, h - 1, w, 1);
  else c.fillRect(w - 1, 0, 1, h);
}
function drawCenterPin(x, y) {
  ctx.save();
  ctx.translate(x, y);
  // Point in from the visible side when the center is near a screen edge.
  ctx.scale(x < 22 ? -1 : 1, y < 26 ? -1 : 1);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(-15, -6);
  ctx.lineTo(-10, -9);
  ctx.lineTo(-18, -19);
  ctx.lineTo(-13, -23);
  ctx.lineTo(-5, -13);
  ctx.lineTo(-1, -18);
  ctx.closePath();
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'white'; ctx.lineWidth = 4; ctx.stroke();
  ctx.strokeStyle = '#104123'; ctx.lineWidth = 2; ctx.stroke();
  ctx.fillStyle = '#45dc68'; ctx.fill();
  ctx.restore();
}
function draw() {
  frame = 0;
  backing(surface, width, height);
  const ox = left(), oy = top(), side = SIZE * scale;
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, width, height);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(bitmap, ox, oy, side, side);
  ctx.save();
  ctx.beginPath(); ctx.rect(ox, oy, side, side); ctx.clip();
  if (grid && scale >= 2) {
    const step = scale < 3 ? scale * 10 : scale < 8 ? scale * 5 : scale;
    ctx.fillStyle = scale < 8 ? 'rgba(71,99,128,.075)' : 'rgba(71,99,128,.12)';
    for (let x = ox % step; x < width; x += step) ctx.fillRect(Math.round(x), 0, 1, height);
    for (let y = oy % step; y < height; y += step) ctx.fillRect(0, Math.round(y), width, 1);
  }
  for (const cell of pickingCenter ? [] : [pencil ? hover : null, selected]) {
    if (!cell) continue;
    const x = ox + cell.x * scale, y = oy + cell.y * scale;
    const s = Math.max(scale, 5);
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 3; ctx.strokeRect(x - 1, y - 1, s + 2, s + 2);
    ctx.strokeStyle = '#18212b'; ctx.lineWidth = 1; ctx.strokeRect(x - 1, y - 1, s + 2, s + 2);
    if (cell === selected && !drawing) {
      ctx.globalAlpha = .68; ctx.fillStyle = palette[ink][1];
      ctx.fillRect(x, y, s, s); ctx.globalAlpha = 1;
    }
  }
  for (const [index, color] of preview) {
    ctx.fillStyle = palette[color][1];
    ctx.fillRect(ox + index % SIZE * scale, oy + Math.floor(index / SIZE) * scale, scale, scale);
  }
  ctx.restore();
  if (pickingCenter && selected) drawCenterPin(ox + (selected.x + .5) * scale, oy + (selected.y + .5) * scale);
  ruler('#top-ruler', true); ruler('#left-ruler', false);
  updateNavigator({
    x: center.x, y: center.y, width: width / scale, height: height / scale,
    scale, minimum: fitScale()
  }, revision);
  const cell = selected || hover;
  document.querySelector('#coords').textContent = cell ? cell.x + ', ' + cell.y : '—, —';
}
function boundCenter() {
  center.x = clamp(center.x, 0, SIZE);
  center.y = clamp(center.y, 0, SIZE);
}
function zoomAt(next, p = { x: width / 2, y: height / 2 }) {
  if (viewLock.checked) return;
  resetTaps();
  const value = clamp(next, fitScale(), 64);
  center.x += (p.x - width / 2) * (1 / scale - 1 / value);
  center.y += (p.y - height / 2) * (1 / scale - 1 / value);
  scale = value; fitted = false; boundCenter(); invalidate();
}
function fit() {
  if (viewLock.checked) return;
  center.x = center.y = SIZE / 2; scale = fitScale(); fitted = true; invalidate();
}
function endStroke() {
  clearInterval(sprayTimer);
  strokePointer = null;
  strokeCell = null;
}
function resetGesture() {
  endStroke();
  resetTaps();
  contacts.clear();
  moving = false;
  hover = null;
  surface.classList.remove('drag');
  invalidate();
}
function drawSegment(to) {
  if (to) {
    const color = tool === 'eraser' ? 0 : ink;
    viewEvents.dispatchEvent(new CustomEvent('stroke', { detail: { tool, from: strokeCell ?? to, to, color } }));
  }
  strokeCell = to;
}
function mode(isPencil, nextTool = tool) {
  endStroke();
  if (pickingCenter) setPicking(false);
  pencil = isPencil;
  tool = nextTool;
  surface.classList.toggle('pan', !pencil);
  for (const id of ['pencil', 'pen', 'spray', 'eraser']) {
    document.getElementById(id).setAttribute('aria-pressed', pencil && tool === id);
  }
  document.querySelector('#hand').setAttribute('aria-pressed', !pencil);
  invalidate();
}
export function setDrawing(enabled) {
  resetGesture();
  if (enabled === drawing) return;
  drawing = enabled;
  document.body.classList.toggle('drawing', drawing);
  mode(true, 'pencil');
}
for (const id of ['pencil', 'pen', 'spray', 'eraser']) {
  document.getElementById(id).onclick = () => mode(true, id);
}
document.querySelector('#queue-tool').onclick = () => {
  const enable = !pickingCenter;
  mode(true);
  setPicking(enable);
  if (enable) surface.focus({ preventScroll: true });
};
document.querySelector('#hand').onclick = () => mode(false);
document.querySelector('#single-click').onchange = event => {
  singleClick = event.currentTarget.checked;
  if (singleClick) mode(true);
  resetTaps();
  changed();
};
viewLock.onchange = () => {
  resetGesture();
  if (viewLock.checked) mode(true);
  for (const control of document.querySelectorAll('#hand, .navigator button, #zoom-slider')) {
    control.disabled = viewLock.checked;
  }
  document.querySelector('#map').inert = viewLock.checked;
};
document.querySelector('#grid').onclick = e => {
  grid = !grid; e.currentTarget.setAttribute('aria-pressed', grid); invalidate();
};
document.querySelector('#plus').onclick = () => zoomAt(scale * 2);
document.querySelector('#minus').onclick = () => zoomAt(scale / 2);
document.querySelector('#fit').onclick = fit;
function point(event, rect = surface.getBoundingClientRect()) {
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}
function cellAt(p) {
  const x = Math.floor((p.x - left()) / scale), y = Math.floor((p.y - top()) / scale);
  return x >= 0 && x < SIZE && y >= 0 && y < SIZE ? { x, y } : null;
}
function gesture() {
  const [a, b] = contacts.values();
  if (!b) return { ...a, distance: 0 };
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, distance: Math.hypot(a.x - b.x, a.y - b.y) };
}
surface.addEventListener('pointerdown', event => {
  if (event.button !== 0 && event.button !== 1) return;
  event.preventDefault(); surface.focus({ preventScroll: true });
  surface.setPointerCapture(event.pointerId);
  contacts.set(event.pointerId, point(event));
  startPoint = lastPoint = gesture();
  moving = contacts.size > 1 || !pencil || event.button === 1;
  endStroke();
  if (drawing && !pickingCenter && !moving && event.isPrimary) {
    strokePointer = event.pointerId;
    selected = null;
    hover = cellAt(startPoint);
    drawSegment(hover);
    if (tool === 'spray') sprayTimer = setInterval(() => drawSegment(strokeCell), 85);
    invalidate();
  } else if (!drawing && singleClick && !moving && event.isPrimary) {
    selected = cellAt(startPoint);
    changed();
    invalidate();
    if (selected) viewEvents.dispatchEvent(new Event('place'));
  }
});
surface.addEventListener('pointermove', event => {
  const rect = surface.getBoundingClientRect();
  const p = point(event, rect);
  if (!contacts.has(event.pointerId)) { hover = cellAt(p); invalidate(); return; }
  contacts.set(event.pointerId, p);
  if (event.pointerId === strokePointer) {
    for (const sample of event.getCoalescedEvents?.() ?? []) {
      extendStroke(point(sample, rect));
    }
    extendStroke(p);
    invalidate();
    return;
  }
  const next = gesture();
  if (Math.hypot(next.x - startPoint.x, next.y - startPoint.y) > 4) moving = true;
  if (moving && !viewLock.checked) {
    surface.classList.add('drag'); hover = null;
    center.x -= (next.x - lastPoint.x) / scale; center.y -= (next.y - lastPoint.y) / scale;
    if (next.distance && lastPoint.distance) zoomAt(scale * next.distance / lastPoint.distance, next);
    boundCenter(); invalidate(); lastPoint = next;
  }
});
function extendStroke(p) {
  hover = cellAt(p);
  if (hover?.x !== strokeCell?.x || hover?.y !== strokeCell?.y) drawSegment(hover);
}
function release(event, commit) {
  if (!contacts.has(event.pointerId)) return;
  if (event.pointerId === strokePointer) {
    const end = cellAt(point(event));
    if (commit && end && (end.x !== strokeCell?.x || end.y !== strokeCell?.y)) drawSegment(end);
    endStroke();
  }
  if (pickingCenter && commit && !moving && event.isPrimary) {
    const cell = cellAt(point(event));
    if (cell) { selected = cell; changed(); }
  }
  if (commit && !drawing && !moving && pencil && !singleClick) {
    const p = point(event);
    selected = cellAt(p);
    const previous = lastTap;
    const isMouse = event.pointerType === 'mouse';
    const paired = selected && previous && previous.type === event.pointerType &&
      Math.hypot(previous.x - p.x, previous.y - p.y) <= (isMouse ? 4 : 10);
    mousePair = isMouse && paired && selected.x === previous.cell.x && selected.y === previous.cell.y;
    if (!isMouse && paired && event.timeStamp - previous.time <= 450) {
      selected = previous.cell;
      lastTap = null;
      changed();
      viewEvents.dispatchEvent(new Event('place'));
    } else {
      lastTap = selected && { ...p, type: event.pointerType, time: event.timeStamp, cell: selected };
      changed();
    }
  } else {
    resetTaps();
  }
  contacts.delete(event.pointerId);
  if (contacts.size) { startPoint = lastPoint = gesture(); moving = true; }
  else { moving = false; surface.classList.remove('drag'); }
  hover = null; invalidate();
}
function resetTaps() {
  lastTap = null;
  mousePair = false;
}
document.addEventListener('pointerdown', event => {
  if (event.target !== surface) resetTaps();
});
surface.addEventListener('dblclick', event => {
  if (!drawing && !singleClick && mousePair && pencil && event.button === 0) viewEvents.dispatchEvent(new Event('place'));
  resetTaps();
});
window.addEventListener('blur', resetGesture);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) resetGesture();
});
surface.addEventListener('pointerup', e => release(e, true));
surface.addEventListener('lostpointercapture', e => release(e, false));
surface.addEventListener('pointercancel', e => release(e, false));
surface.addEventListener('pointerleave', () => { hover = null; invalidate(); });
surface.addEventListener('wheel', e => {
  e.preventDefault();
  const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? height : 1);
  zoomAt(scale * Math.exp(-clamp(delta, -300, 300) * .004), point(e));
}, { passive: false });
surface.addEventListener('keydown', e => {
  resetTaps();
  const dirs = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    if (pickingCenter) chooseCenter(selected ?? { x: clamp(Math.floor(center.x), 0, SIZE - 1), y: clamp(Math.floor(center.y), 0, SIZE - 1) });
    else if (!drawing) viewEvents.dispatchEvent(new Event('place'));
    else if (selected && pencil) {
      endStroke();
      drawSegment(selected);
      endStroke();
    }
    return;
  }
  if (e.key === 'Escape') { setPicking(false); selected = null; changed(); invalidate(); return; }
  if (!dirs[e.key]) return;
  e.preventDefault();
  const [dx, dy] = dirs[e.key];
  const base = selected || { x: Math.floor(center.x), y: Math.floor(center.y) };
  const next = { x: clamp(base.x + dx, 0, SIZE - 1), y: clamp(base.y + dy, 0, SIZE - 1) };
  if (viewLock.checked) {
    // Keep keyboard selection within the visible part of the board.
    next.x = clamp(next.x, Math.max(0, Math.floor(-left() / scale)), Math.min(SIZE - 1, Math.ceil((width - left()) / scale) - 1));
    next.y = clamp(next.y, Math.max(0, Math.floor(-top() / scale)), Math.min(SIZE - 1, Math.ceil((height - top()) / scale) - 1));
  } else {
    if (scale < 3) zoomAt(8);
    if (Math.abs(next.x + .5 - center.x) * scale > width / 2 - scale) center.x = next.x + .5;
    if (Math.abs(next.y + .5 - center.y) * scale > height / 2 - scale) center.y = next.y + .5;
  }
  selected = next;
  changed(); invalidate();
});
let firstSize = true;
new ResizeObserver(() => {
  width = surface.clientWidth; height = surface.clientHeight;
  if (firstSize) { scale = clamp(Math.floor(Math.min(width / 155, height / 102)), 2, 8); firstSize = false; }
  else if (fitted) fit();
  invalidate();
}).observe(surface);
