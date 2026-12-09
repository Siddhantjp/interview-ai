'use strict';

/* global fetch */

/**
 * Installs the Python sandbox runtime (CPython 3.12 compiled to WebAssembly/WASI) into backend/runtime/python.
 *
 *   npm run runtime:python
 *
 * What it does, in order:
 *   1. downloads the pinned release archive from GitHub (vmware-labs/webassembly-language-runtimes);
 *   2. REFUSES to continue unless its SHA-256 matches the value pinned below (so a changed or tampered
 *      download is never used);
 *   3. extracts only python.wasm and the standard-library zip;
 *   4. caps the WebAssembly memory the interpreter may ever use (see src/coding/sandbox/wasmPatch.js);
 *   5. runs a smoke test through the real sandbox and fails loudly if it does not work.
 *
 * The runtime is a third-party binary. It runs only inside the sandbox in src/coding/sandbox, which gives
 * it no network, no host files and no way back into JavaScript.
 */
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { capMemory, readMemoryLimits, PAGE } = require('../src/coding/sandbox/wasmPatch');

const RELEASE = {
  url: 'https://github.com/vmware-labs/webassembly-language-runtimes/releases/download/python%2F3.12.0%2B20231211-040d5a6/python-3.12.0-wasi-sdk-20.0.tar.gz',
  sha256: '6c1cddbb69ae09e87eee2906bdc70539bff5f2969818a6f8457d4e6a6eb67d4d',
  wasm: 'bin/python-3.12.0.wasm',
  stdlib: 'usr/local/lib/python312.zip',
};
const MAX_MEMORY_MB = 256;
const DEST = path.resolve(__dirname, '../runtime/python');

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'iai-pyrt-'));
  try {
    console.log('Downloading the Python runtime...');
    const res = await fetch(RELEASE.url, { redirect: 'follow' });
    if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
    const archive = Buffer.from(await res.arrayBuffer());
    const got = sha(archive);
    if (got !== RELEASE.sha256) throw new Error(`the download does not match the pinned checksum.\n  expected ${RELEASE.sha256}\n  got      ${got}\nNothing was installed.`);
    console.log(`  ${(archive.length / 1e6).toFixed(1)} MB, checksum verified`);

    fs.writeFileSync(path.join(tmp, 'runtime.tar.gz'), archive);
    // Relative names from inside the folder: GNU tar reads a Windows path such as C:\x as a remote host.
    const x = spawnSync('tar', ['-xzf', 'runtime.tar.gz', RELEASE.wasm, RELEASE.stdlib], { encoding: 'utf8', cwd: tmp });
    if (x.status !== 0) throw new Error(`could not extract the archive (needs the "tar" command): ${x.stderr || x.error}`);

    const wasm = fs.readFileSync(path.join(tmp, RELEASE.wasm));
    const before = readMemoryLimits(wasm);
    const capped = capMemory(wasm, (MAX_MEMORY_MB * 1048576) / PAGE);
    console.log(`  memory: starts at ${Math.round((before.initial * PAGE) / 1048576)} MB, now capped at ${MAX_MEMORY_MB} MB`);

    fs.mkdirSync(DEST, { recursive: true });
    fs.writeFileSync(path.join(DEST, 'python.wasm'), capped);
    fs.copyFileSync(path.join(tmp, RELEASE.stdlib), path.join(DEST, 'python312.zip'));
    fs.writeFileSync(
      path.join(DEST, 'manifest.json'),
      JSON.stringify({ source: RELEASE.url, archive_sha256: RELEASE.sha256, wasm_sha256: sha(capped), max_memory_mb: MAX_MEMORY_MB, installed_at: new Date().toISOString() }, null, 2)
    );

    console.log('Running a smoke test in the sandbox...');
    const { runPython } = require('../src/coding/sandbox/pythonRunner');
    const out = await runPython({
      code: 'def add(a, b):\n    return a + b\n',
      entrypoint: 'add',
      cases: [{ args: [2, 3] }],
      timeoutMs: 20000,
    });
    if (out.loadError || out.results.length !== 1 || out.results[0].value !== 5) {
      throw new Error(`the sandbox smoke test failed: ${JSON.stringify(out).slice(0, 400)}`);
    }
    console.log(`  ok (${out.ms} ms)\nPython practice is ready.`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

main().catch((err) => {
  console.error(`\nInstall failed: ${err.message}`);
  process.exit(1);
});
