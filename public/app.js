import { createDrawingQueue } from './drawing-queue.js';
import { openEditor } from './queue-editor.js';
import { rasterStroke } from './strokes.js';
import { browserId, palette, SIZE, DRAWING_DEFAULTS, STROKE_BATCH } from './board.js';
import { canvasPNG, chosen, sameColor, loadSnapshot, setPixel, setInk, singleClick, viewEvents, setDrawing, inkAt, previewCell, pickingCenter, boardColor } from './view.js';

const $ = selector => document.querySelector(selector);
const doubleClickHint = matchMedia('(pointer: coarse)').matches ? 'Double-tap a pixel' : 'Double-click a pixel';
const place = $('#place'), hint = $('#hint'), connection = $('#connection');
const save = $('#save');
const saveLabel = save.lastElementChild;
let ink = 3, live = false, deadline = 0, pending = 0, retry = 500;
let saving = false;
let rules = { ...DRAWING_DEFAULTS };
let available = rules.pixels;
let boardGeneration;
let socket, responseTimer, retryTimer, tick;
// Keep one bounded batch in flight. Pending marks are a local overlay until the board confirms them.
let queued = [], inFlight = [], flushFrame = 0, strokeTimeout, onReceipt;
const drawingQueue = createDrawingQueue({
  colorAt: boardColor,
  state: () => ({
    ready: live && socket?.readyState === WebSocket.OPEN,
    drawing: rules.style === 'drawing',
    busy: Boolean(inFlight.length || queued.length || pending),
    available,
    seconds: Math.max(0, Math.ceil((deadline - performance.now()) / 1000))
  }),
  sendBatch: sendStroke
});
viewEvents.addEventListener('queue-center', event => {
  // Let the tap finish on the board before showing controls under the pointer.
  requestAnimationFrame(() => openEditor(event.detail, ink, drawingQueue.add));
});
function clearQueued() {
  for (const mark of [...queued, ...inFlight]) previewCell(mark.index, undefined);
  queued = [];
  cancelAnimationFrame(flushFrame);
  flushFrame = 0;
}
function flushStroke() {
  flushFrame = 0;
  if (!live || inFlight.length || !queued.length) return;
  if (!available || rules.style !== 'drawing') return clearQueued();
  const color = queued[0].color;
  let count = 1;
  while (count < Math.min(queued.length, available, STROKE_BATCH) && queued[count].color === color) count++;
  sendStroke(queued.splice(0, count));
}
function sendStroke(marks, confirm) {
  onReceipt = confirm;
  inFlight = marks;
  const color = marks[0].color;
  socket.send(JSON.stringify({ color, receipt: confirm ? true : undefined, cells: inFlight.map(mark => mark.index) }));
  strokeTimeout = setTimeout(() => socket.close(4000, 'Refresh drawing'), 8000);
}
viewEvents.addEventListener('stroke', ({ detail: { tool, from, to, color } }) => {
  if (!live || rules.style !== 'drawing' || socket.readyState !== WebSocket.OPEN) return;
  const limit = available - inFlight.length;
  if (queued.length >= limit) return;
  rasterStroke(tool, from, to, index => {
    if (queued.length >= limit || inkAt(index) === color) return;
    queued.push({ index, color });
    previewCell(index, color);
  });
  if (!flushFrame && !inFlight.length && queued.length) flushFrame = requestAnimationFrame(flushStroke);
});
function finishBatch(processed) {
  if (onReceipt && Number.isInteger(processed)) onReceipt(processed);
  onReceipt = undefined;
  clearTimeout(strokeTimeout);
  for (const mark of inFlight) previewCell(mark.index, undefined);
  inFlight = [];
  for (const mark of queued) previewCell(mark.index, mark.color);
  flushStroke();
}
const swatches = palette.map(([name, hex], index) => {
  const button = document.createElement('button');
  button.className = 'swatch';
  button.style.setProperty('--swatch', hex);
  button.title = name;
  button.setAttribute('aria-label', name);
  button.onclick = () => choose(index);
  $('#palette').append(button);
  return button;
});
function choose(index) {
  ink = index; setInk(index);
  const [name, hex] = palette[index];
  $('#sample').style.background = hex;
  $('#sample').parentElement.title = name;
  swatches.forEach((button, i) => button.setAttribute('aria-pressed', i === index));
  update();
}
function update() {
  const seconds = Math.max(0, Math.ceil((deadline - performance.now()) / 1000));
  if (!seconds) available = rules.pixels;
  const waiting = available === 0;
  place.disabled = !live || pending >= available || (!singleClick && pending > 0) || !chosen() || sameColor();
  const placementHint = singleClick ? 'Press a pixel' : doubleClickHint;
  place.textContent = pending ? 'Placing…' : waiting ? 'Wait ' + seconds + 's' : 'Place pixel';
  hint.textContent = !live ? '' : !chosen() ? placementHint : sameColor() ? 'Choose another color' : palette[ink][0];
  if (live && rules.style === 'drawing') {
    hint.textContent = waiting ? 'Refill in ' + seconds + 's' : 'Drag to draw';
  }
  if (pickingCenter) {
    const pin = chosen();
    hint.textContent = 'Tap to move center · ' + pin.x + ', ' + pin.y;
  }
  drawingQueue.wake();
  clearTimeout(tick);
  $('.turn').textContent = live ? available + '/' + rules.pixels + ' pixels' : rules.pixels + ' pixels / ' + rules.seconds + 's';
  if (seconds) tick = setTimeout(update, 250);
}
function setLive(value, message) {
  live = value;
  save.disabled = !live || saving;
  connection.classList.toggle('live', value);
  connection.lastElementChild.textContent = message;
  update();
}
function connect() {
  clearTimeout(retryTimer);
  try {
    if (!browserId(document.cookie) && crypto.randomUUID) {
      const secure = location.protocol === 'https:' ? '; Secure' : '';
      document.cookie = 'canvas_browser=' + crypto.randomUUID() + '; Path=/; Max-Age=31536000; SameSite=Lax' + secure;
    }
  } catch {
    // Browsers that block cookies use the IP-based allowance.
  }
  const url = new URL('/api/live?strokes=1', location.href);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(url);
  ws.binaryType = 'arraybuffer'; socket = ws;
  let snapshotReceived = false;
  ws.onmessage = ({ data }) => {
    if (ws !== socket) return;
    try {
      if (data instanceof ArrayBuffer) {
        loadSnapshot(data, !snapshotReceived); snapshotReceived = true; return;
      }
      const event = JSON.parse(data);
      if (event.rules) {
        clearQueued();
        rules = event.rules;
        setDrawing(rules.style === 'drawing');
        window.dispatchEvent(new CustomEvent("canvas-rules", { detail: rules }));
        $('#rule-help').textContent = `You can change ${rules.pixels} pixels per turn. The first placement starts a ${rules.seconds}-second timer. All placements refill together.`;
      }
      switch (event.type) {
        case 'ready':
          if (!snapshotReceived) throw new Error('Missing canvas');
          if (boardGeneration !== undefined && boardGeneration !== (event.generation ?? 0)) {
            drawingQueue.clear();
            document.querySelector('#queue-editor').close();
          }
          boardGeneration = event.generation ?? 0;
          retry = 500; available = event.remaining; deadline = performance.now() + event.wait;
          setLive(true, 'Live'); break;
        case 'pixel': setPixel(event); break;
        case 'stroke':
          for (const i of event.cells) setPixel({ x: i % SIZE, y: Math.floor(i / SIZE), color: event.color });
          break;
        case 'strokeEnd':
          if (event.remaining !== undefined) {
            available = event.remaining; deadline = performance.now() + event.wait;
          }
          finishBatch(event.processed);
          break;
        case 'quota':
        case 'limit':
          available = event.remaining; deadline = performance.now() + event.wait;
          if (event.type === 'quota') break;
          // A refused placement also acknowledges one request.
        case 'placed':
        case 'same':
          pending = Math.max(0, pending - 1);
          if (!pending) clearTimeout(responseTimer);
          break;
      }
      update();
    } catch { ws.close(4000, 'Resync'); }
  };
  ws.onclose = () => {
    if (ws !== socket) return;
    clearQueued(); inFlight = []; onReceipt = undefined; clearTimeout(strokeTimeout);
    setDrawing(false);
    pending = 0; clearTimeout(responseTimer); setLive(false, 'Reconnecting…');
    retryTimer = setTimeout(connect, retry + Math.random() * 250);
    retry = Math.min(12000, retry * 2);
  };
  ws.onerror = () => ws.close();
}
function placePixel() {
  if (place.disabled || socket.readyState !== WebSocket.OPEN) return;
  pending++; update();
  socket.send(JSON.stringify({ ...chosen(), color: ink }));
  clearTimeout(responseTimer);
  responseTimer = setTimeout(() => socket.close(4000, 'Refresh placement'), 8000);
}
place.onclick = placePixel;
save.onclick = async () => {
  saving = true;
  save.disabled = true;
  saveLabel.textContent = 'Saving…';
  try {
    const png = await canvasPNG();
    const url = URL.createObjectURL(png);
    const download = document.createElement('a');
    download.href = url;
    download.download = 'goosnav-canvas.png';
    document.body.append(download);
    download.click();
    download.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
    saveLabel.textContent = 'Save PNG';
  } catch {
    saveLabel.textContent = 'Retry PNG';
  } finally {
    saving = false;
    save.disabled = !live;
  }
};
viewEvents.addEventListener('place', placePixel);
viewEvents.addEventListener('selection', update);
$('#help').onclick = () => $('#guide').showModal();
window.addEventListener('online', () => { if (socket.readyState === WebSocket.CLOSED) connect(); });
window.addEventListener('pageshow', e => { if (e.persisted && socket.readyState === WebSocket.CLOSED) connect(); });
choose(3);
connect();
