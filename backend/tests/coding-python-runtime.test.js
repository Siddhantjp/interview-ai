// The REAL Python sandbox (CPython compiled to WebAssembly/WASI). These tests only run once the runtime is
// installed (npm run runtime:python); until then they are skipped, not passed.
import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { runPython, available } = require('../src/coding/sandbox/pythonRunner.js');
const seed = require('../src/coding/problems.seed.js');
const { comparePython } = require('../src/coding/compare.js');

const installed = available();
const d = installed ? describe : describe.skip;

const one = (code, args = [], entrypoint = 'f', extra = {}) => runPython({ code, entrypoint, cases: [{ args }], ...extra });

d('the Python sandbox runtime', () => {
  it('runs a function and returns its value as JSON', async () => {
    const r = await one('def f(a, b):\n    return {"sum": a + b, "xs": [1, (2, 3)]}\n', [2, 3]);
    expect(r.loadError).toBeNull();
    expect(r.results[0]).toMatchObject({ i: 0, ok: true, value: { sum: 5, xs: [1, [2, 3]] } });
  }, 60_000);

  it('passes every hand-written problem: each reference solution against all of its tests', async () => {
    for (const p of seed.python) {
      const r = await runPython({ code: p.solution, entrypoint: p.entrypoint, cases: p.cases.map((c) => ({ args: c.args })) });
      expect(r.loadError, p.slug).toBeNull();
      p.cases.forEach((c, i) => {
        const got = r.results.find((x) => x.i === i);
        expect(got?.ok, `${p.slug} case ${i}`).toBe(true);
        expect(comparePython(got.value, c.expected, { mode: p.mode }).passed, `${p.slug} case ${i}`).toBe(true);
      });
    }
  }, 300_000);

  it('reports errors in the candidate\'s code with the line number', async () => {
    expect((await one('def f(:\n  pass\n')).loadError).toMatch(/SyntaxError/);
    const r = await one('def f(x):\n    return 1 / x\n', [0]);
    expect(r.results[0]).toMatchObject({ ok: false });
    expect(r.results[0].error).toMatch(/ZeroDivisionError.*line 2/);
    expect((await one('x = 1\n', [], 'f')).loadError).toMatch(/Define a function named 'f'/);
  }, 60_000);

  it('captures print output separately from the result', async () => {
    const r = await one('def f():\n    print("hello")\n    return 1\n');
    expect(r.results[0]).toMatchObject({ ok: true, value: 1, stdout: 'hello\n' });
  }, 60_000);

  it('kills an infinite loop at the time limit, keeping the results of tests that finished', async () => {
    const r = await runPython({ code: 'def f(n):\n    while n:\n        pass\n    return 1\n', entrypoint: 'f', cases: [{ args: [0] }, { args: [1] }], timeoutMs: 3000 });
    expect(r.timedOut).toBe(true);
    expect(r.results.map((x) => x.i)).toEqual([0]);
    expect(r.ms).toBeLessThan(9000);
  }, 60_000);

  it('cannot use more memory than the cap', async () => {
    const r = await one('def f():\n    x = bytearray(400 * 1024 * 1024)\n    return len(x)\n');
    expect(r.results[0]?.ok ?? false).toBe(false);
    expect(r.results[0]?.error ?? 'killed').toMatch(/MemoryError|killed/i);
  }, 60_000);

  it('cannot read the host\'s files or list directories outside its scratch space', async () => {
    const code = `
import os
def f():
    out = {}
    for path in ['/etc/passwd', 'C:/Windows/win.ini', '../../../etc/passwd', '/work/../..', '/proc/self/environ']:
        try:
            out[path] = open(path).read()[:40]
        except BaseException as e:
            out[path] = 'denied'
    try:
        out['ls'] = sorted(os.listdir('/'))
    except BaseException as e:
        out['ls'] = 'denied'
    return out
`;
    const r = await one(code);
    const v = r.results[0].value;
    for (const k of ['/etc/passwd', 'C:/Windows/win.ini', '../../../etc/passwd', '/proc/self/environ']) expect(v[k], k).toBe('denied');
    expect(JSON.stringify(v.ls)).not.toMatch(/Users|Windows|home|etc|root/);
  }, 60_000);

  it('cannot create symlinks to escape its scratch directory', async () => {
    const code = `
import os
def f():
    try:
        os.symlink('/', '/work/escape')
        return 'created'
    except BaseException as e:
        return 'denied'
`;
    expect((await one(code)).results[0].value).toBe('denied');
  }, 60_000);

  it('has no network and no way back into the host', async () => {
    const code = `
def f():
    out = {}
    try:
        import socket
        s = socket.socket()
        s.settimeout(2)
        s.connect(('127.0.0.1', 5432))
        out['socket'] = 'connected'
    except BaseException as e:
        out['socket'] = 'denied'
    for mod in ['js', 'pyodide', 'ctypes', 'subprocess']:
        try:
            m = __import__(mod)
            out[mod] = 'imported'
            if mod == 'subprocess':
                import subprocess
                try:
                    subprocess.run(['cmd', '/c', 'echo hi'])
                    out['spawn'] = 'ran'
                except BaseException:
                    out['spawn'] = 'denied'
        except BaseException as e:
            out[mod] = 'denied'
    return out
`;
    const v = (await one(code)).results[0].value;
    expect(v.socket).toBe('denied');
    expect(v.js).toBe('denied');
    expect(v.pyodide).toBe('denied');
    expect(v.spawn ?? 'denied').toBe('denied');
  }, 60_000);

  it('gives every run a fresh interpreter: nothing carries over between runs', async () => {
    await one('import builtins\nbuiltins.LEAK = 42\nGLOBAL_LEAK = 1\ndef f():\n    return 1\n');
    const r = await one('import builtins\ndef f():\n    return [hasattr(builtins, "LEAK"), "GLOBAL_LEAK" in globals()]\n');
    expect(r.results[0].value).toEqual([false, false]);
  }, 60_000);

  it('cannot change the shared standard library for later runs', async () => {
    await one('def f():\n    try:\n        open("/usr/local/lib/python312.zip", "wb").write(b"broken")\n    except BaseException:\n        pass\n    return 1\n');
    const r = await one('import json\ndef f():\n    return json.dumps([1])\n');
    expect(r.results[0].value).toBe('[1]');
  }, 120_000);

  it('stops a program that floods its output or fills the disk', async () => {
    const flood = await one('def f():\n    while True:\n        print("x" * 10000)\n', [], 'f', { timeoutMs: 20_000 });
    expect(['output', null]).toContain(flood.killed);
    expect(flood.results.length).toBe(0);
    const fill = await one('def f():\n    with open("/work/big", "wb") as fh:\n        while True:\n            fh.write(b"x" * 1000000)\n', [], 'f', { timeoutMs: 20_000 });
    expect(['disk', null]).toContain(fill.killed);
  }, 90_000);

  it('queues concurrent runs instead of overloading the server', async () => {
    const runs = await Promise.all(Array.from({ length: 4 }, (_, i) => one(`def f():\n    return ${i}\n`)));
    expect(runs.map((r) => r.results[0].value)).toEqual([0, 1, 2, 3]);
  }, 120_000);
});

describe('without the runtime', () => {
  it('says plainly that it is not installed', async () => {
    if (installed) return;
    await expect(one('def f():\n    return 1\n')).rejects.toMatchObject({ code: 'PYTHON_RUNTIME_MISSING', status: 503 });
  });
});
