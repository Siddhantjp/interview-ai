'use strict';

/**
 * Run a user's SQL query against a fresh database built from `setup`.
 *
 * A small fixed pool of worker threads does the work (spawning a worker per run exhausted the process after a few
 * hundred runs: each carries its own WebAssembly memory). Properties that keep it safe:
 *   - every run gets a brand-new in-memory database inside the worker, discarded afterwards;
 *   - a run that exceeds its time is killed along with its worker, and a fresh worker replaces it;
 *   - workers are also replaced after RECYCLE_AFTER runs, so memory cannot creep up;
 *   - at most POOL_SIZE queries run at once; the rest wait their turn (up to QUEUE_WAIT_MS) rather than overload the server.
 */
const { Worker } = require('node:worker_threads');
const path = require('node:path');
const { AppError } = require('../../lib/errors');

const WORKER = path.join(__dirname, 'sqlWorker.js');
const DEFAULTS = { timeoutMs: 3000, maxRows: 500, memoryMb: 128 };
const POOL_SIZE = 3;
const RECYCLE_AFTER = 150;
const QUEUE_WAIT_MS = 15_000;
const MAX_QUEUE = 200;

const slots = []; // { worker, ready: Promise, runs, busy }
const waiting = [];
let nextId = 1;

function spawn(memoryMb) {
  const worker = new Worker(WORKER, { resourceLimits: { maxOldGenerationSizeMb: memoryMb, maxYoungGenerationSizeMb: 16, stackSizeMb: 4 } });
  const slot = { worker, runs: 0, busy: false, dead: false, current: null };
  slot.ready = new Promise((resolve, reject) => {
    const onMsg = (m) => {
      if (m.ready) resolve();
      else if (m.fatal) reject(new Error(m.fatal));
    };
    worker.on('message', (m) => {
      if (m.id !== undefined && slot.current?.id === m.id) slot.current.done(m.result);
      else onMsg(m);
    });
    worker.on('error', (err) => {
      slot.dead = true;
      if (slot.current) slot.current.fail(err);
      reject(err);
    });
    worker.on('exit', () => {
      slot.dead = true;
      if (slot.current) slot.current.fail(new Error('the sandbox stopped unexpectedly'));
    });
  });
  slot.ready.catch(() => {}); // surfaced through the run that needs it
  return slot;
}

function retire(slot) {
  slot.dead = true;
  slot.worker.terminate().catch(() => {});
  const i = slots.indexOf(slot);
  if (i >= 0) slots.splice(i, 1);
}

function pump(memoryMb) {
  while (waiting.length) {
    let slot = slots.find((s) => !s.busy && !s.dead);
    if (!slot && slots.length < POOL_SIZE) {
      slot = spawn(memoryMb);
      slots.push(slot);
    }
    if (!slot) return;
    const job = waiting.shift();
    clearTimeout(job.queueTimer);
    slot.busy = true;
    job.start(slot);
  }
}

/**
 * @param {{ setup: string, query: string, timeoutMs?: number, maxRows?: number, memoryMb?: number }} p
 * @returns {Promise<{ ok: true, columns: string[], rows: any[][], truncated: boolean, ms: number }
 *                 | { ok: false, error: { kind: 'invalid'|'sql'|'timeout'|'resource'|'internal', message: string }, ms: number }>}
 */
function runSql({ setup, query, timeoutMs = DEFAULTS.timeoutMs, maxRows = DEFAULTS.maxRows, memoryMb = DEFAULTS.memoryMb }) {
  const started = Date.now();
  if (waiting.length >= MAX_QUEUE) throw new AppError(503, 'SANDBOX_BUSY', 'The code runner is busy. Please try again in a moment.');

  return new Promise((resolve, reject) => {
    const job = {
      queueTimer: setTimeout(() => {
        const i = waiting.indexOf(job);
        if (i >= 0) waiting.splice(i, 1);
        reject(new AppError(503, 'SANDBOX_BUSY', 'The code runner is busy. Please try again in a moment.'));
      }, QUEUE_WAIT_MS),
      start: async (slot) => {
        let settled = false;
        const clock = { timer: null };
        const finish = (result, replace) => {
          if (settled) return;
          settled = true;
          clearTimeout(clock.timer);
          slot.current = null;
          slot.busy = false;
          slot.runs += 1;
          if (replace || slot.dead || slot.runs >= RECYCLE_AFTER) retire(slot);
          resolve({ ...result, ms: Date.now() - started });
          pump(memoryMb);
        };
        slot.current = {
          id: nextId++,
          done: (result) => finish(result, false),
          fail: (err) => finish({ ok: false, error: /memory|heap/i.test(String(err?.code || err?.message)) ? { kind: 'resource', message: 'The query used too much memory.' } : { kind: 'internal', message: 'The query could not be run.' } }, true),
        };
        try {
          await slot.ready;
        } catch {
          return finish({ ok: false, error: { kind: 'internal', message: 'The query could not be run.' } }, true);
        }
        if (settled) return;
        clock.timer = setTimeout(
          () => finish({ ok: false, error: { kind: 'timeout', message: `The query took longer than ${timeoutMs / 1000} seconds. Check for a missing join condition or an endless recursion.` } }, true),
          timeoutMs
        );
        slot.worker.postMessage({ id: slot.current.id, setup, query: String(query ?? ''), maxRows });
      },
    };
    waiting.push(job);
    pump(memoryMb);
  });
}

/** Stop every worker (used when shutting down, and by tests). */
async function shutdown() {
  while (slots.length) retire(slots[0]);
}

module.exports = { runSql, shutdown, DEFAULTS, POOL_SIZE };
