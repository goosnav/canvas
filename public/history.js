import { captureTime, createRenderer, importCanvas } from './history-render.js';

const dialog = document.querySelector('#history');
const $ = id => dialog.querySelector('#' + id);
const list = $('frame-list'), preview = $('frame-preview'), message = $('history-message');
const form = $('recording'), stamp = $('frame-stamp');
let token, clock, frames = [], pages = [], job, render, refreshTimer;

async function api(path, { method = 'GET', body, signal } = {}) {
  const response = await fetch('/api/admin/' + path, {
    method, body, signal, redirect: 'error', cache: 'no-store',
    headers: { Authorization: 'Bearer ' + token(), ...(typeof body === 'string' && { 'Content-Type': 'application/json' }) }
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || 'Canvas request failed. Try again.');
  }
  return path.startsWith('frames/') ? response.arrayBuffer() : response.json();
}

function controls(busy, stoppable) {
  for (const control of dialog.querySelectorAll('button,input,select')) {
    if (control.id !== 'history-close' && control.id !== 'stop-history') control.disabled = busy;
  }
  $('stop-history').hidden = !stoppable;
  if (!busy) {
    $('older-frames').disabled = !frames.length || frames.at(-1).id <= 1;
    $('newer-frames').disabled = pages.length === 0;
    $('restore-frame').disabled = !list.value;
  }
}

async function run(action, stoppable = false) {
  if (job || !dialog.open) return;
  const controller = new AbortController();
  job = controller;
  clearTimeout(refreshTimer);
  controls(true, stoppable);
  message.textContent = '';
  try {
    await action(controller.signal);
  } catch (error) {
    if (!controller.signal.aborted) message.textContent = error.message || 'Canvas request failed.';
  } finally {
    if (job === controller) {
      job = null;
      controls(false, false);
      // Refresh new captures while the moderator is looking at the newest page.
      if (dialog.open && clock?.due && !pages.length) {
        refreshTimer = setTimeout(() => run(s => refresh(s, Number(list.value))), Math.max(3000, clock.due - Date.now() + 1500));
      }
    }
  }
}
function selected() { return frames.find(frame => frame.id === Number(list.value)); }
async function showFrame(signal) {
  if (selected()) await render(preview, selected(), stamp.checked, signal);
}
async function refresh(signal, keep) {
  const data = await api('history' + (pages.length ? '?before=' + pages.at(-1) : ''), { signal });
  signal.throwIfAborted();
  clock = data; frames = data.frames;
  form.elements.minutes.value = clock.minutes;
  $('pause-recording').textContent = clock.due ? 'Pause' : 'Resume';
  $('clock-status').textContent = clock.due ? 'Next capture · ' + captureTime(clock.due) : 'Recording paused';
  list.replaceChildren(...frames.map(frame => new Option(captureTime(frame.taken) + ' · ' + frame.kind, frame.id)));
  if (frames.some(f => f.id === keep)) list.value = String(keep);
  await showFrame(signal);
}
async function schedule(paused, signal) {
  if (!form.reportValidity()) return;
  await api('history', { method: 'PUT', body: JSON.stringify({ minutes: form.elements.minutes.valueAsNumber, paused }), signal });
  await refresh(signal, Number(list.value));
}
async function* timeline(signal, until) {
  // Pin the end before playback so new captures cannot extend an export already underway.
  until ??= (await api('history', { signal })).frames[0]?.id ?? 0;
  let after = 0;
  while (after < until) {
    const page = await api('history?after=' + after + '&until=' + until, { signal });
    for (const frame of page.frames) { signal.throwIfAborted(); yield frame; after = frame.id; }
    if (page.frames.length < 100) break;
  }
}
function download(blob, ext) {
  const url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = 'goosnav-timelapse.' + ext;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
async function replace(path, method, body, signal) {
  await api(path, { method, body, signal });
  pages = [];
  await refresh(signal);
  message.textContent = 'Live canvas replaced. Previous artwork saved.';
}
export function openHistory(getToken) {
  token = getToken; pages = [];
  render = createRenderer((id, signal) => api('frames/' + id, { signal }));
  dialog.showModal();
  run(refresh);
}
$('history-close').onclick = () => dialog.close();
dialog.onclose = () => {
  job?.abort(); job = null;
  clearTimeout(refreshTimer);
  token = null; render = null; clock = null; frames = []; list.replaceChildren();
};
$('stop-history').onclick = () => job?.abort();
form.onsubmit = event => { event.preventDefault(); run(s => schedule(!clock?.due, s)); };
$('pause-recording').onclick = () => run(s => schedule(Boolean(clock?.due), s));
$('capture-now').onclick = () => run(async signal => {
  await api('capture', { method: 'POST', signal }); pages = []; await refresh(signal);
});
$('older-frames').onclick = () => run(s => { pages.push(frames.at(-1).id); return refresh(s); });
$('newer-frames').onclick = () => run(s => { pages.pop(); return refresh(s); });
list.onchange = stamp.onchange = () => run(showFrame);
$('play-history').onclick = () => run(async signal => {
  try {
    for await (const frame of timeline(signal)) {
      await render(preview, frame, stamp.checked, signal);
      message.textContent = captureTime(frame.taken);
      await new Promise(resolve => setTimeout(resolve, 165));
    }
  } finally {
    if (dialog.open && job?.signal === signal) {
      await showFrame(new AbortController().signal);
      message.textContent = '';
    }
  }
}, true);
$('export-history').onclick = () => run(async signal => {
  message.textContent = 'Preparing video…';
  const { exportVideo } = await import('./generated/timelapse-video.js');
  const until = (await api('history', { signal })).frames[0]?.id ?? 0;
  const video = await exportVideo(() => timeline(signal, until), (target, frame) => render(target, frame, stamp.checked, signal),
    signal, n => { message.textContent = 'Encoding frame ' + n + '…'; });
  signal.throwIfAborted();
  download(video, 'mp4');
  message.textContent = 'Timelapse exported.';
}, true);
$('restore-frame').onclick = () => {
  const frame = selected();
  if (frame && confirm('Replace the live canvas with the artwork from ' + captureTime(frame.taken) + '?')) {
    run(s => replace('restore/' + frame.id, 'POST', undefined, s));
  }
};
$('clear-canvas').onclick = () => {
  if (confirm('Clear all artwork and start with a white canvas?')) run(s => replace('canvas', 'DELETE', undefined, s));
};
$('upload-canvas').onclick = () => $('canvas-file').click();
$('canvas-file').onchange = event => {
  const file = event.target.files[0]; event.target.value = '';
  if (!file || !confirm('Replace the live canvas with “' + file.name + '”? The image will fit inside the board using the canvas palette.')) return;
  run(async signal => {
    message.textContent = 'Preparing image…';
    const pixels = await importCanvas(file);
    signal.throwIfAborted();
    await replace('canvas', 'PUT', pixels, signal);
  });
};
