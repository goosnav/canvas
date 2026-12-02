import { SIZE, initialRow, palette } from '../public/board.js';
import { island } from '../public/island.js';
import { packRow, unpackRow } from '../public/archive-image.js';

const asBytes = blob => new Uint8Array(blob);
// One indexed lookup per used scanline, independent of the number of saved frames.
const rowsAt = `SELECT r.y,r.pixels FROM archive_lines l JOIN archive_rows r ON r.rowid=(
  SELECT rowid FROM archive_rows WHERE y=l.y AND first<=? ORDER BY first DESC LIMIT 1
) WHERE r.until IS NULL OR r.until>?`;
const result = (data, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
const error = (message, status) => result({ error: message }, status);

export class CanvasHistory {
  constructor(ctx) {
    this.ctx = ctx;
    this.db = ctx.storage.sql;
    const db = this.db;
    db.exec('CREATE TABLE IF NOT EXISTS archive_clock (id INTEGER PRIMARY KEY, minutes INTEGER NOT NULL, due INTEGER, generation INTEGER NOT NULL DEFAULT 0)');
    db.exec('CREATE TABLE IF NOT EXISTS archive_frames (id INTEGER PRIMARY KEY, taken INTEGER NOT NULL, kind TEXT NOT NULL, image INTEGER NOT NULL)');
    db.exec('CREATE TABLE IF NOT EXISTS archive_rows (y INTEGER NOT NULL, first INTEGER NOT NULL, until INTEGER, pixels BLOB NOT NULL, PRIMARY KEY(y,first))');
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS archive_current ON archive_rows(y) WHERE until IS NULL');
    db.exec('CREATE TABLE IF NOT EXISTS archive_lines (y INTEGER PRIMARY KEY)');
    db.exec('CREATE TABLE IF NOT EXISTS archive_dirty (y INTEGER PRIMARY KEY)');
    if (!this.clock()) {
      ctx.storage.transactionSync(() => {
        db.exec('INSERT INTO archive_clock(id,minutes,due) VALUES (1,15,?)', Date.now() + 15 * 60000);
        db.exec('INSERT INTO archive_dirty SELECT y FROM stripes');
        this.markIsland();
        this.capture('Capture');
      });
    }
    ctx.blockConcurrencyWhile(async () => {
      const due = this.clock().due;
      if (due !== await ctx.storage.getAlarm()) await this.arm(due);
    });
  }
  clock() { return this.db.exec('SELECT minutes,due,generation FROM archive_clock WHERE id=1').toArray()[0]; }
  arm(due) { return due == null ? this.ctx.storage.deleteAlarm() : this.ctx.storage.setAlarm(due); }
  dirty(y) { this.db.exec('INSERT OR IGNORE INTO archive_dirty VALUES (?)', y); }
  markIsland() {
    for (let y = island.y; y < island.y + island.rows.length; y++) this.dirty(y);
  }

  // Called inside the transaction that records the capture time. White rows are implicit.
  capture(kind) {
    const db = this.db;
    const last = db.exec('SELECT id,image FROM archive_frames ORDER BY id DESC LIMIT 1').toArray()[0];
    const id = (last?.id ?? 0) + 1, taken = Date.now();
    let image = last?.image ?? id;
    for (const { y, pixels } of db.exec('SELECT d.y,s.pixels FROM archive_dirty d LEFT JOIN stripes s ON s.y=d.y')) {
      const row = pixels ? asBytes(pixels) : initialRow(y);
      const packed = row.some(c => c !== 0) ? packRow(row) : null;
      const previous = db.exec('SELECT pixels FROM archive_rows WHERE y=? AND until IS NULL', y).toArray()[0];
      if (!previous && !packed) continue;
      if (previous && packed && previous.pixels.byteLength === packed.length &&
          asBytes(previous.pixels).every((c,i) => c === packed[i])) continue;
      if (previous) db.exec('UPDATE archive_rows SET until=? WHERE y=? AND until IS NULL', id, y);
      if (packed) {
        db.exec('INSERT OR IGNORE INTO archive_lines VALUES (?)', y);
        db.exec('INSERT INTO archive_rows VALUES (?,?,NULL,?)', y, id, packed);
      }
      image = id;
    }
    db.exec('DELETE FROM archive_dirty');
    db.exec('INSERT INTO archive_frames VALUES (?,?,?,?)', id, taken, kind, image);
    return id;
  }
  async alarm() {
    const { minutes, due } = this.clock();
    if (due === null) return;
    if (due > Date.now()) return this.arm(due);
    const next = Date.now() + minutes * 60000;
    this.ctx.storage.transactionSync(() => {
      this.capture('Capture');
      this.db.exec('UPDATE archive_clock SET due=? WHERE id=1', next);
    });
    await this.arm(next);
  }
  page(url) {
    const after = url.searchParams.get('after');
    const before = Number(url.searchParams.get('before') ?? Number.MAX_SAFE_INTEGER);
    const until = Number(url.searchParams.get('until') ?? Number.MAX_SAFE_INTEGER);
    const frames = after === null
      ? this.db.exec('SELECT * FROM archive_frames WHERE id < ? ORDER BY id DESC LIMIT 100', before)
      : this.db.exec("SELECT * FROM archive_frames WHERE id > ? AND id <= ? AND kind='Capture' ORDER BY id LIMIT 100", Number(after), until);
    return result({ ...this.clock(), frames: frames.toArray() });
  }
  replace(kind, writeRows) {
    const db = this.db;
    this.ctx.storage.transactionSync(() => {
      this.capture('Before ' + kind);
      db.exec('INSERT OR IGNORE INTO archive_dirty SELECT y FROM stripes');
      db.exec('DELETE FROM stripes');
      // Explicit white overrides keep the starter island erased on legacy clients too.
      for (let y = island.y; y < island.y + island.rows.length; y++) {
        db.exec('INSERT INTO stripes VALUES (?,zeroblob(?))', y, SIZE);
        this.dirty(y);
      }
      const save = (y, row) => {
        db.exec('INSERT OR REPLACE INTO stripes VALUES (?,?)', y, row);
        this.dirty(y);
      };
      writeRows(save);
      const generation = this.capture('After ' + kind);
      db.exec('UPDATE archive_clock SET generation=? WHERE id=1', generation);
    });
    for (const socket of this.ctx.getWebSockets()) socket.close(4001, 'Canvas replaced');
    return result({ ok: true });
  }
  async handle(request) {
    const url = new URL(request.url), path = url.pathname.slice('/api/admin/'.length);
    const method = request.method;
    if (path === 'history' && method === 'GET') return this.page(url);
    if (path === 'history' && method === 'PUT') {
      const data = await request.json().catch(() => null);
      if (!Number.isInteger(data?.minutes) || data.minutes < 1 || data.minutes > 1440 || typeof data.paused !== 'boolean') {
        return error('Choose an interval from 1 to 1440 minutes.', 400);
      }
      const clock = this.clock();
      if (data.minutes !== clock.minutes || data.paused !== (clock.due === null)) {
        const due = data.paused ? null : Date.now() + data.minutes * 60000;
        this.db.exec('UPDATE archive_clock SET minutes=?,due=? WHERE id=1', data.minutes, due);
        await this.arm(due);
      }
      return result(this.clock());
    }
    if (path === 'capture' && method === 'POST') {
      const id = this.ctx.storage.transactionSync(() => this.capture('Capture'));
      return result({ id });
    }
    const match = /^(frames|restore)\/(\d+)$/.exec(path);
    if (match && ((match[1] === 'frames' && method === 'GET') || (match[1] === 'restore' && method === 'POST'))) {
      const frame = this.db.exec('SELECT image FROM archive_frames WHERE id=?', Number(match[2])).toArray()[0];
      if (!frame) return error('Saved canvas not found.', 404);
      if (match[1] === 'restore') return this.replace('restore', save => {
        for (const { y, pixels } of this.db.exec(rowsAt, frame.image, frame.image)) save(y, unpackRow(asBytes(pixels)));
      });
      const parts = [];
      for (const { y, pixels } of this.db.exec(rowsAt, frame.image, frame.image)) {
        const len = pixels.byteLength;
        parts.push(Uint8Array.of(y >> 8, y & 255, len >> 8, len & 255), pixels);
      }
      return new Response(new Blob(parts), { headers: { 'Cache-Control': 'no-store', 'Content-Type': 'application/octet-stream' } });
    }
    if (path === 'canvas' && method === 'DELETE') return this.replace('clear', () => {});
    if (path === 'canvas' && method === 'PUT') {
      const length = request.headers.get('Content-Length'), expected = SIZE * SIZE;
      if (!request.body || (length !== null && Number(length) !== expected)) return error('Expected a full 3000 × 3000 canvas.', 400);
      const image = new Uint8Array(expected);
      let offset = 0;
      for await (const chunk of request.body) {
        if (offset + chunk.length > expected) return error('Canvas is too large.', 400);
        image.set(chunk, offset);
        offset += chunk.length;
      }
      if (offset !== expected || image.some(c => c >= palette.length)) return error('Invalid canvas pixels.', 400);
      return this.replace('upload', save => {
        for (let y = 0; y < SIZE; y++) {
          const row = image.subarray(y * SIZE, (y + 1) * SIZE);
          if (row.some(c => c !== 0)) save(y, row);
        }
      });
    }
    return error('Unknown archive action.', 404);
  }
}
