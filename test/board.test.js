import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { PREVIEW, SIZE, initialRow } from '../public/board.js';

async function freePort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function startWorker(port, storage, rateLimit, adminKey) {
  const vars = rateLimit ? ['--var', 'PIXEL_RATE_LIMIT:' + rateLimit] : [];
  if (adminKey) vars.push('--var', 'CANVAS_ADMIN_KEY:' + adminKey);
  const proc = spawn(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'dev',
    '--local', '--ip', '127.0.0.1', '--port', String(port), '--persist-to', storage, ...vars],
    { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
  let log = '';
  proc.stdout.on('data', chunk => { log += chunk; });
  proc.stderr.on('data', chunk => { log += chunk; });
  const stop = async () => {
    if (proc.exitCode === null && proc.signalCode === null) {
      const exited = once(proc, 'exit');
      proc.kill('SIGTERM');
      await exited;
    }
  };
  for (let i = 0; i < 100; i++) {
    if (proc.exitCode !== null) break;
    try {
      const res = await fetch('http://127.0.0.1:' + port + '/api/live');
      if (res.status === 426) return stop;
    } catch { /* Worker is still starting. */ }
    await delay(100);
  }
  await stop();
  throw new Error('Local Worker failed to start. ' + log);
}

function client(port, path = 'live', id) {
  const headers = id ? { Cookie: 'canvas_browser=' + id } : {};
  const ws = new WebSocket('ws://127.0.0.1:' + port + '/api/' + path, { headers });
  ws.binaryType = 'arraybuffer';
  const messages = [];
  const readers = [];
  ws.onmessage = ({ data }) => {
    const msg = typeof data === 'string' ? JSON.parse(data) : new Uint8Array(data);
    if (readers.length) readers.shift()(msg);
    else messages.push(msg);
  };
  return {
    read: () => messages.length ? Promise.resolve(messages.shift()) : new Promise(r => readers.push(r)),
    stroke: (cells, color, receipt) => ws.send(JSON.stringify({ cells, color, receipt })),
    place: (x, y, color) => ws.send(JSON.stringify({ x, y, color })),
    close: () => ws.close(),
    closed: () => once(ws, 'close')
  };
}

test('IP mode shares seven placements across browsers and persists board and allowance', { timeout: 65_000 }, async t => {
  const storage = await mkdtemp(join(tmpdir(), 'canvas-test-'));
  const port = await freePort();
  let stop;
  const clients = [];
  const open = () => { const peer = client(port, 'live', randomUUID()); clients.push(peer); return peer; };
  t.after(async () => {
    for (const peer of clients) peer.close();
    if (stop) await stop();
    await rm(storage, { recursive: true, force: true });
  });

  assert.equal(SIZE, 3000);
  const key = randomUUID();
  stop = await startWorker(port, storage, 'ip', key);
  assert.ok((await fetch('http://127.0.0.1:' + port + '/api/admin/settings', {
    method: 'PUT', headers: { Authorization: 'Bearer ' + key },
    body: JSON.stringify({ style: 'classic', mode: 'ip', pixels: 7, seconds: 27 })
  })).ok);
  const a = open(), b = open();
  for (const peer of [a, b]) {
    assert.deepEqual(await peer.read(), new Uint8Array([2]));
    assert.deepEqual(await peer.read(), { type: 'ready', rules: { pixels: 7, seconds: 27, mode: 'ip', style: 'classic' }, remaining: 7, wait: 0 });
  }
  a.place(0, 0, 0);
  assert.deepEqual(await a.read(), { type: 'same' });
  const invalid = open();
  await invalid.read(); await invalid.read();
  const closed = invalid.closed();
  invalid.place(SIZE, 0, 1);
  assert.equal((await closed)[0].code, 1008);

  let previousWait = 27_000;
  for (let i = 0; i < 6; i++) {
    const author = i % 2 ? b : a;
    author.place(i, 2999, 6);
    for (const peer of [a, b]) {
      assert.deepEqual(await peer.read(), { type: 'pixel', x: i, y: 2999, color: 6 });
      const quota = await peer.read();
      assert.equal(quota.type, 'quota');
      assert.equal(quota.remaining, 6 - i);
      if (!i) assert.equal(quota.wait, 27_000);
      assert.ok(quota.wait > 0 && quota.wait <= previousWait);
      previousWait = quota.wait;
    }
    assert.deepEqual(await author.read(), { type: 'placed' });
    if (!i) await delay(100);
  }
  assert.ok(previousWait < 27_000);
  a.place(2999, 2999, 6);
  b.place(2999, 2999, 7);
  const update = await a.read();
  assert.equal(update.type, 'pixel');
  assert.deepEqual(await b.read(), update);
  for (const peer of [a, b]) {
    const quota = await peer.read();
    assert.equal(quota.remaining, 0);
    assert.ok(quota.wait <= previousWait);
  }
  const author = update.color === 6 ? a : b;
  assert.deepEqual(await author.read(), { type: 'placed' });
  const refused = await (author === a ? b : a).read();
  assert.equal(refused.type, 'limit');
  assert.equal(refused.remaining, 0);
  a.close(); b.close();

  await stop();
  stop = await startWorker(port, storage, 'ip');
  const fresh = open();
  const snapshot = await fresh.read();
  assert.equal(snapshot.length, 1 + 2 + SIZE);
  assert.equal((snapshot[1] << 8) + snapshot[2], 2999);
  assert.equal(snapshot[3 + 2999], update.color);
  const ready = await fresh.read();
  assert.equal(ready.type, 'ready');
  assert.equal(ready.remaining, 0);
  assert.ok(ready.wait > 0 && ready.wait <= previousWait);
  fresh.place(0, 0, 3);
  const blocked = await fresh.read();
  assert.equal(blocked.type, 'limit');
  await delay(blocked.wait + 50);
  fresh.place(0, 0, 3);
  assert.deepEqual(await fresh.read(), { type: 'pixel', x: 0, y: 0, color: 3 });
  assert.deepEqual(await fresh.read(), { type: 'quota', remaining: 6, wait: 27_000 });
});

test('browser mode separates allowances on one IP and shares them across tabs and reconnects', { timeout: 15_000 }, async t => {
  const storage = await mkdtemp(join(tmpdir(), 'canvas-browser-test-'));
  const port = await freePort();
  let stop;
  const clients = [];
  const open = async id => {
    const peer = client(port, 'live', id);
    clients.push(peer);
    const snapshot = await peer.read();
    const ready = await peer.read();
    assert.equal(ready.type, 'ready');
    return { peer, ready, snapshot };
  };
  t.after(async () => {
    for (const peer of clients) peer.close();
    if (stop) await stop();
    await rm(storage, { recursive: true, force: true });
  });

  stop = await startWorker(port, storage);
  const firstId = randomUUID(), secondId = randomUUID();
  const a = (await open(firstId)).peer;
  const tab = (await open(firstId)).peer;
  const b = (await open(secondId)).peer;
  for (let i = 0; i < 128; i++) {
    a.place(i, 0, 5);
    const pixel = { type: 'pixel', x: i, y: 0, color: 5 };
    for (const peer of [a, tab]) {
      assert.deepEqual(await peer.read(), pixel);
      const quota = await peer.read();
      assert.equal(quota.type, 'quota');
      assert.equal(quota.remaining, 127 - i);
    }
    assert.deepEqual(await b.read(), pixel);
    assert.deepEqual(await a.read(), { type: 'placed' });
  }
  tab.place(7, 0, 5);
  assert.equal((await tab.read()).type, 'limit');
  assert.equal((await open(firstId)).ready.remaining, 0);
  b.place(7, 0, 6);
  assert.deepEqual(await b.read(), { type: 'pixel', x: 7, y: 0, color: 6 });
  assert.deepEqual(await b.read(), { type: 'quota', remaining: 127, wait: 60_000 });

  const fallback = (await open()).peer;
  const malformed = (await open('invalid')).peer;
  fallback.place(8, 0, 6);
  assert.deepEqual(await malformed.read(), { type: 'pixel', x: 8, y: 0, color: 6 });
  assert.deepEqual(await malformed.read(), { type: 'quota', remaining: 127, wait: 60_000 });

  for (const peer of clients) peer.close();
  await stop();
  stop = await startWorker(port, storage, 'ip');
  const restored = await open(firstId);
  assert.equal(restored.ready.remaining, 127);
  assert.deepEqual(restored.snapshot.slice(3, 12), new Uint8Array([5, 5, 5, 5, 5, 5, 5, 6, 6]));
  assert.equal((await open(secondId)).ready.remaining, 127);
});

test('the sidebar receives a cropped snapshot and in-crop updates on a read-only socket', { timeout: 10000 }, async t => {
  const storage = await mkdtemp(join(tmpdir(), 'canvas-preview-test-'));
  const port = await freePort();
  const stop = await startWorker(port, storage);
  const peers = [];
  const open = path => {
    const peer = client(port, path);
    peers.push(peer);
    return peer;
  };
  t.after(async () => {
    for (const peer of peers) peer.close();
    await stop();
    await rm(storage, { recursive: true, force: true });
  });

  const editor = open('live'), viewer = open('preview');
  await editor.read(); await editor.read();
  const { x, y, width, height } = PREVIEW;
  const snapshot = await viewer.read();
  assert.equal(snapshot.length, width * height);
  const initialColor = initialRow(y)[x];
  assert.equal(snapshot[0], initialColor);

  editor.place(0, 0, 5);
  assert.equal((await editor.read()).type, 'pixel');
  const color = (initialColor + 1) % 32;
  editor.place(x, y, color);
  assert.deepEqual(await viewer.read(), { type: 'pixel', x, y, color });
  assert.equal((await open('preview').read())[0], color);

  const brush = open('live?strokes=1');
  await brush.read(); await brush.read();
  const index = y * SIZE + x;
  brush.stroke([0, index, index, index + 1], 13);
  const batch = await brush.read();
  assert.deepEqual(batch, { type: 'stroke', cells: [0, index, index + 1], color: 13 });
  for (const px of [x, x + 1]) assert.deepEqual(await viewer.read(), { type: 'pixel', x: px, y, color: 13 });
  const invalid = open('live?strokes=1');
  await invalid.read(); await invalid.read();
  const rejected = invalid.closed();
  invalid.stroke([index, SIZE * SIZE], 12);
  assert.equal((await rejected)[0].code, 1008);

  const closed = viewer.closed();
  viewer.place(x, y, initialColor);
  assert.equal((await closed)[0].code, 1008);
  assert.equal((await open('preview').read())[0], 13);
});

test('admin settings update connected browsers, protect writes, and survive restart', { timeout: 30_000 }, async t => {
  const storage = await mkdtemp(join(tmpdir(), 'canvas-admin-test-'));
  const port = await freePort();
  const url = 'http://127.0.0.1:' + port + '/api/admin/settings';
  const key = randomUUID();
  const clients = [];
  let stop;
  t.after(async () => {
    for (const peer of clients) peer.close();
    if (stop) await stop();
    await rm(storage, { recursive: true, force: true });
  });
  const open = async () => {
    const peer = client(port, 'live', randomUUID());
    clients.push(peer);
    return { peer, snapshot: await peer.read(), ready: await peer.read() };
  };
  const request = (method, token, data, extra = {}) => fetch(url, {
    method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', ...extra },
    body: data && JSON.stringify(data)
  });

  stop = await startWorker(port, storage);
  assert.equal((await request('GET', key)).status, 503);
  await stop();
  stop = await startWorker(port, storage, 'browser', key);
  const a = (await open()).peer, b = (await open()).peer;
  const shared = { style: 'classic', pixels: 1, seconds: 2, mode: 'ip' };
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await request('PUT', 'wrong', shared)).status, 401);
  assert.equal((await request('PUT', key, shared, { Origin: 'https://elsewhere.example' })).status, 403);
  for (const invalid of [{ pixels: 0 }, { pixels: 2.5 }, { seconds: 3601 }, { mode: 'unknown' }]) {
    assert.equal((await request('PUT', key, { ...shared, ...invalid })).status, 400);
  }
  const initial = await (await request('GET', key)).json();
  assert.equal(initial.style, 'drawing');
  assert.deepEqual(initial.profiles, { classic: { pixels: 7, seconds: 27 }, drawing: { pixels: 128, seconds: 60 } });
  const { profiles, ...applied } = await (await request('PUT', key, shared)).json();
  assert.deepEqual(applied, shared);
  assert.deepEqual(profiles.classic, { pixels: 1, seconds: 2 });
  for (const peer of [a, b]) {
    assert.deepEqual(await peer.read(), { type: 'quota', rules: shared, remaining: 1, wait: 0 });
  }
  a.stroke([99, 100], 5);
  assert.deepEqual(await a.read(), { type: 'strokeEnd' });
  a.place(3, 0, 6);
  for (const peer of [a, b]) {
    assert.equal((await peer.read()).type, 'pixel');
    assert.deepEqual(await peer.read(), { type: 'quota', remaining: 0, wait: 2000 });
  }
  assert.equal((await a.read()).type, 'placed');
  await request('PUT', key, shared);
  b.place(4, 0, 6);
  const limited = await b.read();
  assert.equal(limited.type, 'limit');
  assert.ok(limited.wait > 0 && limited.wait <= 2000);

  const separate = { style: 'drawing', pixels: 2, seconds: 35, mode: 'browser' };
  await request('PUT', key, separate);
  for (const peer of [a, b]) assert.deepEqual((await peer.read()).rules, separate);
  for (const [i, author] of [a, b].entries()) {
    author.place(4 + i, 0, 6);
    for (const peer of [a, b]) assert.equal((await peer.read()).type, 'pixel');
    assert.deepEqual(await author.read(), { type: 'quota', remaining: 1, wait: 35000 });
    assert.equal((await author.read()).type, 'placed');
  }
  a.close(); b.close();
  await stop();
  stop = await startWorker(port, storage, 'ip', key);
  const restored = await open();
  assert.deepEqual(restored.ready.rules, separate);
  assert.deepEqual([...restored.snapshot.slice(6, 9)], [6, 6, 6]);
  const brush = restored.peer;
  brush.stroke([3, 3, 8, 9, 10], 6, true);
  for (const x of [8, 9]) assert.deepEqual(await brush.read(), { type: 'pixel', x, y: 0, color: 6 });
  assert.deepEqual(await brush.read(), { type: 'quota', remaining: 0, wait: 35000 });
  assert.deepEqual(await brush.read(), { type: 'strokeEnd', processed: 4 });
  brush.stroke([8, 9], 0);
  assert.equal((await brush.read()).remaining, 0);
  const eraser = (await open()).peer;
  eraser.stroke([2, 3, 3, 4, 5], 0);
  for (const x of [3, 4]) assert.deepEqual(await eraser.read(), { type: 'pixel', x, y: 0, color: 0 });
  assert.equal((await eraser.read()).remaining, 0);
  assert.equal((await eraser.read()).type, 'strokeEnd');
  const final = await open();
  assert.deepEqual([...final.snapshot.slice(6, 14)], [0, 0, 6, 0, 0, 6, 6, 0]);
  assert.deepEqual((await (await request('GET', key)).json()).profiles, {
    classic: { pixels: 1, seconds: 2 }, drawing: { pixels: 2, seconds: 35 }
  });
});

test('admin history captures exact frames, restores across replacement and restart, and preserves paused settings', { timeout: 35_000 }, async t => {
  const { readFrame } = await import('../public/archive-image.js');
  const port = await freePort(), key = randomUUID();
  const storage = await mkdtemp(join(tmpdir(), 'canvas-history-test-'));
  let stop = await startWorker(port, storage, 'browser', key);
  const peers = [];
  t.after(async () => {
    for (const peer of peers) peer.close();
    await stop();
    await rm(storage, { recursive: true, force: true });
  });
  const api = (path, method = 'GET', body, token = key) => fetch('http://127.0.0.1:' + port + '/api/admin/' + path, {
    method, body, headers: { Authorization: 'Bearer ' + token }
  });
  const json = async (...args) => {
    const res = await api(...args);
    assert.equal(res.status, 200, await res.clone().text());
    return res.json();
  };
  const frame = async id => new Map(readFrame(await (await api('frames/' + id)).arrayBuffer()));
  for (const [path, method] of [['history','GET'],['capture','POST'],['frames/1','GET'],['restore/1','POST'],['canvas','DELETE'],['canvas','PUT']]) {
    assert.equal((await api(path,method,undefined,'wrong')).status, 401);
  }
  const first = await json('history');
  assert.equal(first.minutes, 15);
  assert.equal(first.frames.length, 1);
  assert.ok(first.due > Date.now());
  assert.equal((await api('history','PUT',JSON.stringify({ minutes: 0, paused: false }))).status, 400);
  const paused = await json('history','PUT',JSON.stringify({ minutes: 7, paused: true }));
  assert.equal(paused.due, null);
  const peer = client(port,'live',randomUUID());
  peers.push(peer); await peer.read(); await peer.read();
  peer.place(10, 0, 3); await peer.read(); await peer.read(); await peer.read();
  const drawn = await json('capture','POST');
  assert.equal((await frame(drawn.id)).get(0)[10], 3);
  assert.equal((await frame(first.frames[0].id)).has(0), false);
  const unchanged = await json('capture','POST');
  const newest = (await json('history')).frames;
  assert.equal(newest[0].image, newest[1].image);
  const closing = peer.closed();
  await json('canvas','DELETE');
  assert.equal((await closing)[0].code, 4001);
  const cleared = (await json('history')).frames;
  assert.equal((await frame(cleared[0].id)).size, 0);
  assert.equal((await frame(cleared[1].id)).get(0)[10], 3);
  assert.equal((await api('canvas','PUT',new Uint8Array(1))).status, 400);
  assert.equal((await api('restore/9999999','POST')).status, 404);
  const upload = new Uint8Array(SIZE * SIZE);
  upload[SIZE * SIZE - 1] = 255;
  assert.equal((await api('canvas','PUT',upload)).status, 400);
  assert.equal((await json('history')).frames[0].id, cleared[0].id);
  upload[SIZE * SIZE - 1] = 21;
  await json('canvas','PUT',upload);
  const uploaded = (await json('history')).frames[0];
  assert.equal((await frame(uploaded.id)).get(SIZE - 1)[SIZE - 1], 21);
  await json('restore/' + drawn.id,'POST');
  const restored = (await json('history')).frames[0];
  assert.deepEqual(await frame(restored.id), await frame(drawn.id));
  const viewer = client(port,'preview');
  peers.push(viewer);
  const crop = await viewer.read(), source = await frame(restored.id);
  for (let y = 0; y < PREVIEW.height; y++) {
    const row = source.get(y + PREVIEW.y) ?? new Uint8Array(SIZE);
    assert.deepEqual(crop.slice(y * PREVIEW.width,(y+1)*PREVIEW.width), row.slice(PREVIEW.x,PREVIEW.x+PREVIEW.width));
  }
  viewer.close();
  const sequence = await json('history?after=0&until=' + unchanged.id);
  assert.deepEqual(sequence.frames.map(f => f.id), [first.frames[0].id,drawn.id,unchanged.id]);
  await stop();
  stop = await startWorker(port,storage,'browser',key);
  const restart = await json('history');
  assert.equal(restart.minutes, 7); assert.equal(restart.due, null);
  assert.deepEqual(await frame(restored.id), source);
  assert.ok((await json('history','PUT',JSON.stringify({ minutes: 3, paused: false }))).due > Date.now());
});
