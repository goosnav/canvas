import { Output, Mp4OutputFormat, BufferTarget, CanvasSource, canEncodeVideo, Quality } from 'mediabunny';

export async function exportVideo(frames, draw, signal, progress) {
  const fps = 6, size = 1080;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const quality = new Quality({ bitrate: 4_000_000 });
  for (const codec of ['avc', 'vp9']) {
    signal.throwIfAborted();
    if (!await canEncodeVideo(codec, { width: size, height: size, frameRate: fps, quality })) continue;
    const target = new BufferTarget();
    const output = new Output({ format: new Mp4OutputFormat(), target });
    const source = new CanvasSource(canvas, { codec, quality });
    output.addVideoTrack(source, { frameRate: fps });
    let encoding = true;
    let count = 0;
    try {
      await output.start();
      encoding = false;
      for await (const frame of frames()) {
        signal.throwIfAborted();
        await draw(canvas, frame);
        encoding = true;
        await source.add(count / fps, 1 / fps);
        encoding = false;
        progress(++count);
      }
      signal.throwIfAborted();
      if (!count) throw new Error('Take a capture first.');
      encoding = true;
      await output.finalize();
      return new Blob([target.buffer], { type: 'video/mp4' });
    } catch (error) {
      await output.cancel().catch(() => {});
      signal.throwIfAborted();
      if (!encoding) throw error;
    }
  }
  throw new Error('MP4 encoding is unavailable in this browser. Try an updated Chrome, Edge, or Safari browser.');
}
