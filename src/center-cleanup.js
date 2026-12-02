// Temporary operations entrypoint. Cloudflare service bindings select it by name.
// Public HTTP traffic uses the default Worker, which does not forward /maintenance.
import { WorkerEntrypoint } from 'cloudflare:workers';
import { SIZE, initialRow } from '../public/board.js';

export class CenterMaintenance extends WorkerEntrypoint {
  fetch(request) {
    const stub = this.env.BOARD.getByName('public-canvas-v2');
    return stub.fetch(new Request('https://board/maintenance/center' + new URL(request.url).search, request));
  }
}

export function centerCleanup(history, request) {
  const db = history.db;
  const frames = () => db.exec("SELECT id,taken,kind FROM archive_frames WHERE kind IN ('Before center cleanup','After center cleanup') ORDER BY id").toArray();
  if (request.method === 'POST' && frames().length === 0) {
    // Read the center and write both restore points in the same uninterrupted DO turn.
    const start = (SIZE - 500) / 2, end = start + 500;
    const saved = new Map();
    for (const { y, pixels } of db.exec('SELECT y,pixels FROM stripes WHERE y>=? AND y<?', start, end)) {
      saved.set(y, new Uint8Array(pixels));
    }
    history.replace('center cleanup', write => {
      for (let y = start; y < end; y++) {
        const row = new Uint8Array(SIZE);
        row.set((saved.get(y) ?? initialRow(y)).subarray(start, end), start);
        if (row.some(c => c !== 0)) write(y, row);
      }
    });
  }
  const saved = frames();
  const which = new URL(request.url).searchParams.get('copy');
  if (request.method === 'GET' && which) {
    const frame = saved.find(f => f.kind === which + ' center cleanup');
    if (!frame) return new Response('No such restore point', { status: 404 });
    return history.handle(new Request('https://board/api/admin/frames/' + frame.id));
  }
  return Response.json(saved);
}
