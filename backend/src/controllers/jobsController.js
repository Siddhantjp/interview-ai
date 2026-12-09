'use strict';

const jobs = require('../models/processingJob');
const { notFound } = require('../lib/errors');

const POLL_MS = 700;
const HEARTBEAT_MS = 15_000;
const MAX_STREAM_MS = 10 * 60_000;

const view = (r) => ({
  id: r.id,
  kind: r.kind,
  status: r.status,
  stage: r.stage,
  progress: r.progress,
  result: r.status === 'succeeded' ? r.result : null,
  error: r.status === 'failed' ? r.error : null,
  attempts: r.attempts,
  createdAt: r.created_at,
  finishedAt: r.finished_at,
});

const terminal = (r) => r.status === 'succeeded' || r.status === 'failed';

/** GET /api/jobs/:id — current state of a background job. */
async function getJob(req, res, next) {
  try {
    const row = await jobs.findByIdForUser(req.params.id, req.user.id);
    if (!row) throw notFound('Job not found');
    res.json({ data: view(row) });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/jobs/:id/events — Server-Sent Events stream of job progress.
 *
 * The job row in Postgres is the source of truth (workers may be separate
 * processes), so the stream polls that one row and emits only changes. It ends
 * on a terminal state, client disconnect, or after MAX_STREAM_MS.
 */
async function streamJob(req, res, next) {
  let row;
  try {
    row = await jobs.findByIdForUser(req.params.id, req.user.id);
    if (!row) throw notFound('Job not found');
  } catch (err) {
    return next(err);
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no', // disable proxy buffering
  });
  res.write('retry: 3000\n\n');

  let closed = false;
  let lastSig = '';
  let busy = false;
  const timers = [];
  const close = () => {
    if (closed) return;
    closed = true;
    timers.forEach(clearInterval);
    res.end();
  };
  req.on('close', close);

  const send = (event, data) => !closed && res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  const emit = (r) => {
    const v = view(r);
    const sig = JSON.stringify([v.status, v.stage, v.progress, v.error]);
    if (sig !== lastSig) {
      lastSig = sig;
      send('progress', v);
    }
    if (terminal(r)) {
      send('done', v);
      close();
    }
  };

  emit(row);
  if (closed) return;

  timers.push(
    setInterval(async () => {
      if (busy || closed) return;
      busy = true;
      try {
        const latest = await jobs.findByIdForUser(req.params.id, req.user.id);
        if (!latest) {
          send('error', { message: 'Job not found' });
          close();
        } else emit(latest);
      } catch {
        /* transient DB error: try again on the next tick */
      } finally {
        busy = false;
      }
    }, POLL_MS)
  );
  timers.push(setInterval(() => !closed && res.write(': keep-alive\n\n'), HEARTBEAT_MS));
  setTimeout(close, MAX_STREAM_MS).unref();
}

module.exports = { getJob, streamJob };
