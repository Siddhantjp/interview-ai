'use strict';

/* global WebAssembly */

/**
 * Runs inside a worker thread: instantiates CPython-on-WASI and runs the harness.
 *
 * What the guest can touch: two preopened directories (a scratch directory for this run, and a copy of
 * the standard library), standard streams, the clock and random numbers. There is no network, no
 * environment beyond what we pass, and no bridge into JavaScript. Symlinks and hard links are refused
 * because Node's WASI does not stop them leaving a preopened directory.
 */
const { workerData, parentPort } = require('node:worker_threads');
const { WASI } = require('node:wasi');
const fs = require('node:fs');

const ERRNO_PERM = 63;

(async () => {
  const { module, workDir, libDir, stdoutFile, stderrFile } = workerData;
  const out = fs.openSync(stdoutFile, 'w');
  const err = fs.openSync(stderrFile, 'w');
  // The null device, as an empty standard input. On Windows a bare "NUL" is looked up as a file in the current folder.
  const nul = fs.openSync(process.platform === 'win32' ? '\\\\.\\NUL' : '/dev/null', 'r');
  try {
    const wasi = new WASI({
      version: 'preview1',
      args: ['python', '-I', '-S', '/work/harness.py'],
      env: { PYTHONHOME: '/usr/local', PYTHONPATH: '/usr/local/lib/python312.zip', PYTHONDONTWRITEBYTECODE: '1', PYTHONHASHSEED: '0' },
      preopens: { '/work': workDir, '/usr': libDir },
      stdin: nul,
      stdout: out,
      stderr: err,
      returnOnExit: true,
    });
    const imports = wasi.getImportObject();
    for (const name of ['path_symlink', 'path_link']) imports.wasi_snapshot_preview1[name] = () => ERRNO_PERM;
    const instance = await WebAssembly.instantiate(module, imports);
    const exitCode = wasi.start(instance);
    parentPort.postMessage({ ok: true, exitCode });
  } catch (e) {
    parentPort.postMessage({ ok: false, message: String(e?.message || e).slice(0, 300) });
  } finally {
    for (const fd of [out, err, nul]) {
      try {
        fs.closeSync(fd);
      } catch {
        /* already closed */
      }
    }
  }
})();
