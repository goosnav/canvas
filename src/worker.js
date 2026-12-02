export { CenterMaintenance } from './center-cleanup.js';
import { centerCleanup } from './center-cleanup.js';
import { CanvasHistory } from './history.js';
import { DurableObject } from 'cloudflare:workers';
import { browserId, SIZE, COOLDOWN, PIXELS_PER_TURN, DRAWING_DEFAULTS, STROKE_BATCH, initialRow, palette, PREVIEW } from '../public/board.js';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    const origin = request.headers.get('Origin');
    if (origin && origin !== url.origin) return new Response('Wrong origin', { status: 403 });
    if (url.pathname.startsWith('/api/admin/')) {
      if (!env.CANVAS_ADMIN_KEY) return reply({ error: 'Set CANVAS_ADMIN_KEY on the Worker to enable login.' }, 503);
      const authorization = request.headers.get('Authorization') || '';
      const encode = value => new TextEncoder().encode(value);
      const [expected, supplied] = await Promise.all([env.CANVAS_ADMIN_KEY, authorization.slice(7)]
        .map(value => crypto.subtle.digest('SHA-256', encode(value))));
      if (!authorization.startsWith('Bearer ') || !crypto.subtle.timingSafeEqual(expected, supplied)) {
        return reply({ error: 'Incorrect API key.' }, 401);
      }
      if (url.pathname === '/api/admin/settings' && !['GET', 'PUT'].includes(request.method)) return reply({ error: 'Unsupported method.' }, 405);
    } else {
      if (url.pathname !== '/api/live' && url.pathname !== '/api/preview') return new Response('Unknown route', { status: 404 });
      if (request.method !== 'GET' || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
        return new Response('WebSocket required', { status: 426 });
      }
    }
    return env.BOARD.getByName('public-canvas-v2').fetch(request);
  }
};

function reply(data, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
}

function send(socket, message) {
  try {
    socket.send(message);
  } catch {
    // Other viewers should still receive their updates after a peer disconnects.
    socket.close(1011, 'Reconnect');
  }
}

export class CanvasBoard extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    // Reconnect legacy editors once so they acquire both identity tags.
    for (const tag of ['rate:browser', 'rate:ip']) {
      for (const socket of ctx.getWebSockets(tag)) socket.close(1012, 'Refresh placement settings');
    }
    this.sql = ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS stripes (y INTEGER PRIMARY KEY, pixels BLOB NOT NULL)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS turns (visitor TEXT PRIMARY KEY, until INTEGER NOT NULL, remaining INTEGER NOT NULL)');
    this.sql.exec('CREATE INDEX IF NOT EXISTS expired ON turns(until)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY, salt BLOB NOT NULL)');
    this.sql.exec('INSERT OR IGNORE INTO settings VALUES (1, randomblob(32))');
    this.sql.exec('CREATE TABLE IF NOT EXISTS placement_rules (id INTEGER PRIMARY KEY, pixels INTEGER, seconds INTEGER, mode TEXT)');
    const classic = this.sql.exec('SELECT pixels, seconds, mode FROM placement_rules WHERE id = 1').toArray()[0] ??
      { pixels: PIXELS_PER_TURN, seconds: COOLDOWN / 1000, mode: env.PIXEL_RATE_LIMIT === 'browser' ? 'browser' : 'ip' };
    this.sql.exec('CREATE TABLE IF NOT EXISTS drawing_rules (id INTEGER PRIMARY KEY, active TEXT, pixels INTEGER, seconds INTEGER)');
    let drawing = this.sql.exec('SELECT active, pixels, seconds FROM drawing_rules WHERE id = 1').toArray()[0];
    if (!drawing) {
      // Keep the original pixel budget for the Classic option and start a fresh drawing turn once.
      drawing = { active: 'drawing', ...DRAWING_DEFAULTS };
      ctx.storage.transactionSync(() => {
        this.sql.exec('INSERT INTO drawing_rules VALUES (1, ?, ?, ?)', drawing.active, drawing.pixels, drawing.seconds);
        this.sql.exec('DELETE FROM turns');
      });
    }
    this.profiles = {
      classic: { pixels: classic.pixels, seconds: classic.seconds },
      drawing: { pixels: drawing.pixels, seconds: drawing.seconds }
    };
    this.rules = { style: drawing.active, mode: classic.mode, ...this.profiles[drawing.active] };
    this.history = new CanvasHistory(ctx);
    this.key = crypto.subtle.importKey('raw', this.sql.exec('SELECT salt FROM settings').one().salt,
      { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  }

  alarm() { return this.history.alarm(); }

  allowance(visitor, now) {
    const turn = this.sql.exec('SELECT until, remaining FROM turns WHERE visitor = ?', visitor).toArray()[0];
    if (turn && turn.until > now) return { remaining: turn.remaining, wait: turn.until - now };
    return { remaining: this.rules.pixels, wait: 0 };
  }

  async adminSettings(request) {
    if (request.method === 'GET') return reply({ ...this.rules, profiles: this.profiles });
    let data;
    try { data = await request.json(); } catch { return reply({ error: 'Invalid settings.' }, 400); }
    const { pixels, seconds, mode, style = this.rules.style } = data ?? {};
    if (!Number.isInteger(pixels) || pixels < 1 || pixels > 1000 ||
        !Number.isInteger(seconds) || seconds < 1 || seconds > 3600 || !['browser', 'ip'].includes(mode) || !['drawing', 'classic'].includes(style)) {
      return reply({ error: 'Use 1–1000 pixels, 1–3600 seconds, and a valid sharing mode.' }, 400);
    }
    if (this.rules.pixels !== pixels || this.rules.seconds !== seconds || this.rules.mode !== mode || this.rules.style !== style) {
      const profiles = { ...this.profiles, [style]: { pixels, seconds } };
      this.ctx.storage.transactionSync(() => {
        this.sql.exec('INSERT OR REPLACE INTO placement_rules VALUES (1, ?, ?, ?)', profiles.classic.pixels, profiles.classic.seconds, mode);
        this.sql.exec('UPDATE drawing_rules SET active = ?, pixels = ?, seconds = ? WHERE id = 1', style, profiles.drawing.pixels, profiles.drawing.seconds);
        this.sql.exec('DELETE FROM turns');
      });
      this.profiles = profiles;
      this.rules = { pixels, seconds, mode, style };
      const message = JSON.stringify({ type: 'quota', rules: this.rules, remaining: pixels, wait: 0 });
      for (const socket of this.ctx.getWebSockets('editor')) send(socket, message);
    }
    return reply({ ...this.rules, profiles: this.profiles });
  }

  async hashIdentity(value) {
    const hash = await crypto.subtle.sign('HMAC', await this.key, new TextEncoder().encode(value));
    return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
  }

  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === '/maintenance/center') return centerCleanup(this.history, request);
    if (path === '/api/admin/settings') return this.adminSettings(request);
    if (path.startsWith('/api/admin/')) return this.history.handle(request);
    if (path === '/api/preview') return this.preview();
    const address = request.headers.get('CF-Connecting-IP') || 'local';
    const id = browserId(request.headers.get('Cookie') ?? '');
    const ip = await this.hashIdentity(address);
    const browser = id ? await this.hashIdentity('browser:' + id) : ip;
    const identities = { browser, ip };
    const visitor = identities[this.rules.mode];
    const [client, server] = Object.values(new WebSocketPair());
    const tags = ['editor', 'ip:' + ip, 'browser:' + browser];
    if (new URL(request.url).searchParams.has('strokes')) tags.push('strokes');
    this.ctx.acceptWebSocket(server, tags);
    server.serializeAttachment(identities);

    // Snapshot and subscription use one synchronous turn, so no edit can fall between them.
    const rowWidth = SIZE + 2;
    const batch = new Uint8Array(1 + 64 * rowWidth);
    batch[0] = 2;
    let offset = 1;
    for (const { y, pixels } of this.sql.exec('SELECT y, pixels FROM stripes')) {
      batch[offset] = y >> 8;
      batch[offset + 1] = y & 255;
      batch.set(new Uint8Array(pixels), offset + 2);
      offset += rowWidth;
      if (offset === batch.length) {
        server.send(batch.slice());
        offset = 1;
      }
    }
    server.send(batch.slice(0, offset));
    const generation = this.history.clock().generation;
    server.send(JSON.stringify({ type: 'ready', ...(generation && { generation }), rules: this.rules, ...this.allowance(visitor, Date.now()) }));
    return new Response(null, { status: 101, webSocket: client });
  }

  preview() {
    const { x, y, width, height } = PREVIEW;
    const saved = new Map([...this.sql.exec('SELECT y,pixels FROM stripes WHERE y >= ? AND y < ?', y, y + height)]
      .map(row => [row.y, new Uint8Array(row.pixels)]));
    const pixels = new Uint8Array(width * height);
    for (let offset = 0; offset < height; offset++) {
      const row = saved.get(y + offset) ?? initialRow(y + offset);
      pixels.set(row.subarray(x, x + width), offset * width);
    }
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, ['preview']);
    server.send(pixels);
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(socket, data) {
    if (socket.readyState !== WebSocket.OPEN) return;
    const identities = socket.deserializeAttachment();
    if (typeof identities === 'string') return socket.close(1012, 'Refresh placement settings');
    const visitor = identities?.[this.rules.mode];
    if (!visitor) return socket.close(1008, 'Read-only preview');
    if (typeof data !== 'string' || data.length > 1024) return socket.close(1008, 'Invalid placement');
    let move;
    try { move = JSON.parse(data); } catch { return socket.close(1008, 'Invalid JSON'); }
    const { x, y, color, cells } = move ?? {};
    if (!Number.isInteger(color) || color < 0 || color >= palette.length) return socket.close(1008, 'Invalid color');
    const stroke = cells !== undefined;
    const receipt = stroke && move.receipt === true ? { processed: 0 } : {};
    if (stroke) {
      if (!Array.isArray(cells) || !cells.length || cells.length > STROKE_BATCH ||
          !cells.every(i => Number.isInteger(i) && i >= 0 && i < SIZE * SIZE)) return socket.close(1008, 'Invalid stroke');
      if (this.rules.style !== 'drawing') return send(socket, JSON.stringify({ type: 'strokeEnd', ...receipt }));
    } else if (![x, y].every(Number.isInteger) || x < 0 || y < 0 || x >= SIZE || y >= SIZE) {
      return socket.close(1008, 'Invalid pixel');
    }

    const now = Date.now();
    const quota = this.allowance(visitor, now);
    if (!quota.remaining) return send(socket, JSON.stringify({ type: stroke ? 'strokeEnd' : 'limit', ...receipt, ...quota }));
    const rows = new Map(), changed = [];
    let processed = 0;
    for (const index of stroke ? cells : [y * SIZE + x]) {
      processed++;
      const rowY = Math.floor(index / SIZE), col = index % SIZE;
      if (!rows.has(rowY)) {
        const saved = this.sql.exec('SELECT pixels FROM stripes WHERE y = ?', rowY).toArray()[0];
        rows.set(rowY, saved ? new Uint8Array(saved.pixels) : initialRow(rowY));
      }
      const row = rows.get(rowY);
      if (row[col] === color) continue;
      row[col] = color;
      changed.push(index);
      if (changed.length === quota.remaining) break;
    }
    if (stroke && move.receipt === true) receipt.processed = processed;
    if (!changed.length) return send(socket, JSON.stringify({ type: stroke ? 'strokeEnd' : 'same', ...receipt }));

    const remaining = quota.remaining - changed.length;
    const wait = quota.wait || this.rules.seconds * 1000;
    this.ctx.storage.transactionSync(() => {
      for (const rowY of new Set(changed.map(i => Math.floor(i / SIZE)))) {
        this.history.dirty(rowY);
        this.sql.exec('INSERT OR REPLACE INTO stripes VALUES (?, ?)', rowY, rows.get(rowY).buffer);
      }
      this.sql.exec('DELETE FROM turns WHERE until <= ?', now);
      this.sql.exec('INSERT OR REPLACE INTO turns VALUES (?, ?, ?)', visitor, now + wait, remaining);
    });

    const batch = JSON.stringify({ type: 'stroke', cells: changed, color });
    const updates = changed.map(i => {
      const x = i % SIZE, y = Math.floor(i / SIZE);
      const inPreview = x >= PREVIEW.x && x < PREVIEW.x + PREVIEW.width && y >= PREVIEW.y && y < PREVIEW.y + PREVIEW.height;
      return { inPreview, pixel: JSON.stringify({ type: 'pixel', x, y, color }) };
    });
    for (const peer of this.ctx.getWebSockets()) {
      const tags = this.ctx.getTags(peer);
      if (stroke && tags.includes('strokes')) {
        send(peer, batch);
        continue;
      }
      const previewOnly = tags.includes('preview');
      for (const update of updates) {
        if (update.inPreview || !previewOnly) send(peer, update.pixel);
      }
    }
    for (const peer of this.ctx.getWebSockets(this.rules.mode + ':' + visitor)) {
      send(peer, JSON.stringify({ type: 'quota', remaining, wait }));
    }
    send(socket, JSON.stringify({ type: stroke ? 'strokeEnd' : 'placed', ...receipt }));
  }

  webSocketClose(socket) { socket.close(1000, 'Disconnected'); }
}
