// Jobs live only in this document. The Worker receives ordinary small strokes and never a job.
export function createDrawingQueue({ colorAt, state, sendBatch }) {
  const list = document.querySelector('#queue-status');
  const jobs = [];
  let timer;
  function wake() {
    if (jobs.length && timer === undefined) timer = setTimeout(pump, 0);
  }
  function remove(job) {
    const i = jobs.indexOf(job);
    if (i >= 0) jobs.splice(i, 1);
    job.row.remove();
    wake();
  }
  function pump() {
    timer = undefined;
    const current = state();
    const job = jobs[0];
    if (!job) return;
    const { marks, progress } = job;
    // Only advance past the confirmed board, including after a partial turn or reconnect.
    if (current.ready && !current.busy) {
      while (job.done < marks.length && colorAt(marks[job.done].index) === marks[job.done].color) job.done++;
      progress.value = job.done;
    }
    const status = !current.ready ? 'Offline' : !current.drawing ? 'Paused in Classic' :
      current.available === 0 ? 'Refill in ' + current.seconds + 's' : '';
    job.output.textContent = 'Queued drawing · ' + job.done + '/' + marks.length + (status ? ' · ' + status : '');
    if (job.done === marks.length) {
      job.row.querySelector('button').hidden = true;
      job.output.textContent = 'Queued drawing complete';
      jobs.shift();
      setTimeout(() => job.row.remove(), 2500);
      wake();
      return;
    }
    if (!current.ready || !current.drawing || current.busy || !current.available) return;
    const batch = [], color = marks[job.done].color;
    for (let i = job.done; i < marks.length && batch.length < Math.min(current.available, 16); i++) {
      const mark = marks[i];
      if (mark.color !== color) break;
      batch.push(mark);
    }
    sendBatch(batch, processed => {
      if (jobs[0] === job) job.done += processed;
    });
  }
  function add(marks) {
    if (!marks.length) return;
    const row = document.createElement('div'), output = document.createElement('output');
    const progress = document.createElement('progress'), cancel = document.createElement('button');
    row.className = 'queue-job';
    output.textContent = 'Queued drawing · 0/' + marks.length;
    progress.max = marks.length; progress.value = 0;
    progress.setAttribute('aria-label', 'Queued drawing progress');
    cancel.type = 'button'; cancel.className = 'standard'; cancel.textContent = 'Cancel';
    row.append(output, progress, cancel);
    const job = { marks, done: 0, row, output, progress };
    cancel.onclick = () => remove(job);
    jobs.push(job); list.append(row); wake();
  }
  function clear() {
    jobs.length = 0;
    list.replaceChildren();
    clearTimeout(timer); timer = undefined;
  }
  window.addEventListener('pagehide', clear);
  return { add, wake, clear };
}
