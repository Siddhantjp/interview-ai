'use strict';

/* global WebAssembly */

/**
 * Run a candidate's Python function against test inputs in a WebAssembly sandbox.
 *
 * Every run: a fresh scratch directory, a fresh worker thread and a fresh interpreter, all discarded
 * afterwards, so nothing one submission does can affect another. A wall-clock limit kills the worker;
 * output and scratch-directory sizes are policed; WebAssembly memory is capped when the runtime is
 * installed (see wasmPatch.js).
 */
const { Worker } = require('node:worker_threads');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AppError } = require('../../lib/errors');

const RUNTIME_DIR = path.resolve(__dirname, '../../../runtime/python');
const WASM = path.join(RUNTIME_DIR, 'python.wasm');
const STDLIB = path.join(RUNTIME_DIR, 'python312.zip');
const HARNESS = path.join(__dirname, 'harness.py');
const WORKER = path.join(__dirname, 'pythonWorker.js');

const LIMITS = { timeoutMs: 8000, maxCodeBytes: 50_000, maxInputBytes: 1_000_000, maxOutputBytes: 1_000_000, maxScratchBytes: 5_000_000, concurrency: 2, queueWaitMs: 30_000 };

const available = () => fs.existsSync(WASM) && fs.existsSync(STDLIB);

let compiled; // WebAssembly.Module, compiled once and shared with every worker
async function loadModule() {
  if (!compiled) compiled = WebAssembly.compile(fs.readFileSync(WASM));
  return compiled;
}

// A small counting semaphore: Python runs are heavy, so only a few at a time.
let running = 0;
const waiting = [];
async function acquire() {
  if (running < LIMITS.concurrency) {
    running += 1;
    return;
  }
  await new Promise((resolve, reject) => {
    const entry = () => {
      clearTimeout(t);
      resolve();
    };
    const t = setTimeout(() => {
      waiting.splice(waiting.indexOf(entry), 1);
      reject(new AppError(503, 'SANDBOX_BUSY', 'The code runner is busy. Please try again in a moment.'));
    }, LIMITS.queueWaitMs);
    waiting.push(entry);
  });
  running += 1;
}
function release() {
  running -= 1;
  const next = waiting.shift();
  if (next) next();
}

const dirSize = (dir) => {
  let total = 0;
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    total += st.isDirectory() ? dirSize(p) : st.size;
  }
  return total;
};

/**
 * @param {{ code: string, entrypoint: string, cases: { args: any[] }[], timeoutMs?: number }} p
 * @returns {Promise<{ loadError: string|null, results: { i:number, ok:boolean, value?:any, error?:string, stdout?:string }[], timedOut: boolean, killed: string|null, ms: number }>}
 */
async function runPython({ code, entrypoint, cases, timeoutMs = LIMITS.timeoutMs }) {
  if (!available()) {
    throw new AppError(503, 'PYTHON_RUNTIME_MISSING', 'The Python runner is not installed on this server (run: npm run runtime:python).');
  }
  const input = JSON.stringify({ code: String(code), entrypoint, cases });
  if (Buffer.byteLength(String(code)) > LIMITS.maxCodeBytes) throw new AppError(413, 'CODE_TOO_LARGE', 'That solution is too long.');
  if (input.length > LIMITS.maxInputBytes) throw new AppError(413, 'INPUT_TOO_LARGE', 'The test data is too large.');

  await acquire();
  const started = Date.now();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'iai-py-'));
  try {
    const workDir = path.join(root, 'work');
    const libDir = path.join(root, 'usr');
    fs.mkdirSync(workDir);
    fs.mkdirSync(path.join(libDir, 'local', 'lib'), { recursive: true });
    fs.copyFileSync(STDLIB, path.join(libDir, 'local', 'lib', 'python312.zip')); // a private copy: the guest cannot alter the real one
    fs.copyFileSync(HARNESS, path.join(workDir, 'harness.py'));
    fs.writeFileSync(path.join(workDir, 'input.json'), input);
    const stdoutFile = path.join(root, 'stdout.txt');
    const stderrFile = path.join(root, 'stderr.txt');

    const module = await loadModule();
    let killed = null;
    let timedOut = false;
    let workerNote = null; // what the worker thread itself reported (an error starting the interpreter, say)
    const worker = new Worker(WORKER, { workerData: { module, workDir, libDir, stdoutFile, stderrFile }, resourceLimits: { maxOldGenerationSizeMb: 128 } });
    await new Promise((resolve) => {
      let done = false;
      const stop = (why) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        clearInterval(police);
        if (why) worker.terminate().catch(() => {});
        resolve();
      };
      const timer = setTimeout(() => {
        timedOut = true;
        stop('time');
      }, timeoutMs);
      const police = setInterval(() => {
        try {
          if (fs.existsSync(stdoutFile) && fs.statSync(stdoutFile).size > LIMITS.maxOutputBytes) killed = 'output';
          else if (dirSize(workDir) > LIMITS.maxScratchBytes) killed = 'disk';
        } catch {
          /* the directory is being written to; check again next tick */
        }
        if (killed) stop(killed);
      }, 100);
      worker.once('message', (m) => {
        if (m && m.ok === false) workerNote = m.message;
        stop(null);
      });
      worker.once('error', (e) => {
        workerNote = String(e?.message || e).slice(0, 300);
        stop(null);
      });
      worker.once('exit', () => stop(null));
    });
    await worker.terminate().catch(() => {});

    const file = path.join(workDir, 'output.jsonl');
    const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n') : [];
    const results = [];
    let loadError = null;
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const o = JSON.parse(line);
        if (o.phase === 'load') loadError = o.error;
        else if (typeof o.i === 'number') results.push(o);
      } catch {
        /* a half-written line from a killed run */
      }
    }
    // Only when nothing came back: the interpreter's own error output, to say why.
    let diagnostic = null;
    if (results.length === 0 && !loadError && !timedOut && !killed) {
      const err = fs.existsSync(stderrFile) ? fs.readFileSync(stderrFile, 'utf8').slice(0, 500) : '';
      diagnostic = [workerNote, err].filter(Boolean).join(' | ') || 'the interpreter produced no output';
    }
    return { loadError, results, timedOut, killed, diagnostic, ms: Date.now() - started };
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    release();
  }
}

module.exports = { runPython, available, LIMITS, RUNTIME_DIR };
