import { SIZE } from './board.js';

// Walk every cell between pointer samples, even when the pointer moves faster than the display.
export function rasterStroke(tool, from, to, emit) {
  const dx = to.x - from.x, dy = to.y - from.y;
  const distance = Math.max(Math.abs(dx), Math.abs(dy));
  const mark = (x, y) => {
    if (x >= 0 && x < SIZE && y >= 0 && y < SIZE) emit(y * SIZE + x);
  };
  const steps = tool === 'spray' ? Math.ceil(distance / 3) : distance;
  for (let i = steps ? 1 : 0; i <= steps; i++) {
    const t = steps ? i / steps : 0;
    const x = from.x + Math.round(dx * t), y = from.y + Math.round(dy * t);
    if (tool === 'spray') {
      for (let dot = 0; dot < 4; dot++) {
        const theta = Math.random() * Math.PI * 2, radius = Math.sqrt(Math.random()) * 4;
        mark(x + Math.round(radius * Math.cos(theta)), y + Math.round(radius * Math.sin(theta)));
      }
    } else {
      mark(x, y);
      if (tool === 'pen' || tool === 'eraser') {
        mark(x - 1, y); mark(x + 1, y); mark(x, y - 1); mark(x, y + 1);
      }
    }
  }
}
