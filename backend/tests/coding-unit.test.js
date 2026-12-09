// Coding practice building blocks: result comparison, the SQL sandbox (real), the memory-cap patcher,
// the problem generator's verification, and score maths. The Python runtime itself is tested in
// coding-python-runtime.test.js, which only runs when the runtime is installed.
import { describe, it, expect, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { compareSql, comparePython } = require('../src/coding/compare.js');
const { runSql } = require('../src/coding/sandbox/sqlRunner.js');
const { capMemory, readMemoryLimits } = require('../src/coding/sandbox/wasmPatch.js');
const { createGenerator, PythonSpec } = require('../src/coding/generator.js');
const { passScore } = require('../src/coding/service.js');
const seed = require('../src/coding/problems.seed.js');

const rs = (columns, rows) => ({ columns, rows });

describe('comparing SQL results', () => {
  it('ignores row order unless the problem requires it', () => {
    const a = rs(['x'], [[2], [1]]);
    const b = rs(['x'], [[1], [2]]);
    expect(compareSql(a, b, { ordered: false }).passed).toBe(true);
    const ordered = compareSql(a, b, { ordered: true });
    expect(ordered.passed).toBe(false);
    expect(ordered.message).toMatch(/not in the required order/);
  });

  it('checks column count, and names only when asked', () => {
    expect(compareSql(rs(['a', 'b'], []), rs(['a'], [])).message).toMatch(/Expected 1 column/);
    expect(compareSql(rs(['n'], [[1]]), rs(['count'], [[1]])).passed).toBe(true);
    expect(compareSql(rs(['n'], [[1]]), rs(['count'], [[1]]), { checkColumns: true }).message).toMatch(/Use AS to rename/);
    expect(compareSql(rs(['COUNT'], [[1]]), rs(['count'], [[1]]), { checkColumns: true }).passed).toBe(true);
  });

  it('treats close floats, integers-as-floats and booleans sensibly', () => {
    expect(compareSql(rs(['x'], [[0.30000000000000004]]), rs(['x'], [[0.3]])).passed).toBe(true);
    expect(compareSql(rs(['x'], [[2.0]]), rs(['x'], [[2]])).passed).toBe(true);
    expect(compareSql(rs(['x'], [[null]]), rs(['x'], [[null]])).passed).toBe(true);
    expect(compareSql(rs(['x'], [[1]]), rs(['x'], [[null]])).passed).toBe(false);
  });

  it('shows what differed on visible tests, and reveals nothing about hidden ones', () => {
    const visible = compareSql(rs(['x'], [[1]]), rs(['x'], [[2]]), { visible: true });
    expect(visible.message).toMatch(/Yours: \(1\)\. Expected: \(2\)/);
    const hidden = compareSql(rs(['x'], [[1]]), rs(['x'], [[2]]), { visible: false });
    expect(hidden.message).not.toMatch(/[12]/);
    expect(compareSql(rs(['x'], [[1], [2]]), rs(['x'], [[1]]), { visible: false }).message).not.toMatch(/\d/);
  });
});

describe('comparing Python values', () => {
  it('compares exactly by default, including order', () => {
    expect(comparePython([1, 2], [1, 2]).passed).toBe(true);
    expect(comparePython([2, 1], [1, 2]).passed).toBe(false);
    expect(comparePython({ a: 1, b: 2 }, { b: 2, a: 1 }).passed).toBe(true);
    expect(comparePython(1.0000000001, 1).passed).toBe(true);
    expect(comparePython('1', 1).passed).toBe(false);
    expect(comparePython(true, 1).passed).toBe(false);
  });

  it('supports unordered and unordered-nested comparison', () => {
    expect(comparePython([3, 1, 2], [1, 2, 3], { mode: 'unordered' }).passed).toBe(true);
    expect(comparePython([['b', 'a'], ['c']], [['c'], ['a', 'b']], { mode: 'unordered_nested' }).passed).toBe(true);
    expect(comparePython([['b', 'a'], ['c']], [['c'], ['a', 'b']], { mode: 'unordered' }).passed).toBe(false);
  });

  it('explains visible failures with the input, and hides hidden ones', () => {
    const v = comparePython(3, 4, { args: [[1, 2], 3] });
    expect(v.message).toBe('Input: [1,2], 3. Expected 4 but got 3.');
    expect(comparePython(3, 4, { visible: false }).message).toBe('Wrong answer on a hidden test.');
  });
});

describe('the SQL sandbox', () => {
  const setup = "CREATE TABLE t (id INTEGER, name TEXT); INSERT INTO t VALUES (1,'a'),(2,'b'),(3,'c');";

  it('runs a query against a fresh database and returns columns and rows', async () => {
    const r = await runSql({ setup, query: 'SELECT name FROM t WHERE id > 1 ORDER BY id' });
    expect(r).toMatchObject({ ok: true, columns: ['name'], rows: [['b'], ['c']], truncated: false });
  });

  it('reports SQL errors in plain words', async () => {
    const r = await runSql({ setup, query: 'SELECT nope FROM t' });
    expect(r).toMatchObject({ ok: false, error: { kind: 'sql' } });
    expect(r.error.message).toMatch(/no such column/);
  });

  it('accepts only one read query: no writes, no multiple statements, no PRAGMA, no extensions', async () => {
    for (const q of ['DELETE FROM t', 'DROP TABLE t', "INSERT INTO t VALUES (9,'z')", 'PRAGMA table_info(t)', 'SELECT 1; SELECT 2', '', '  -- just a comment', 'ATTACH DATABASE "x.db" AS x']) {
      const r = await runSql({ setup, query: q });
      expect(r.ok, q).toBe(false);
      expect(r.error.kind, q).toBe('invalid');
    }
    const ext = await runSql({ setup, query: "SELECT load_extension('x')" });
    expect(ext.ok).toBe(false);
    expect(ext.error.message).toMatch(/no such function/);
  });

  it('accepts WITH and VALUES, and comments before the statement', async () => {
    expect((await runSql({ setup, query: '-- note\nWITH x AS (SELECT 1 AS a) SELECT a FROM x' })).rows).toEqual([[1]]);
    expect((await runSql({ setup, query: 'VALUES (1),(2)' })).rows).toEqual([[1], [2]]);
  });

  it('stops a runaway query at the time limit', async () => {
    const r = await runSql({ setup, query: 'WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM r) SELECT count(*) FROM r', timeoutMs: 600 });
    expect(r).toMatchObject({ ok: false, error: { kind: 'timeout' } });
    expect(r.ms).toBeLessThan(2500);
  });

  it('caps the rows returned', async () => {
    const r = await runSql({ setup, query: 'WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM r LIMIT 5000) SELECT n FROM r', maxRows: 10 });
    expect(r.ok).toBe(true);
    expect(r.rows).toHaveLength(10);
    expect(r.truncated).toBe(true);
  });

  it('gives every run its own database: nothing leaks between runs or users', async () => {
    const first = await runSql({ setup: 'CREATE TABLE secret (v TEXT); INSERT INTO secret VALUES (\'one\');', query: 'SELECT v FROM secret' });
    expect(first.rows).toEqual([['one']]);
    const second = await runSql({ setup: 'CREATE TABLE other (v TEXT);', query: 'SELECT v FROM secret' });
    expect(second.ok).toBe(false);
    expect(second.error.message).toMatch(/no such table/);
  });

  it('survives a bad setup script without crashing the server', async () => {
    const r = await runSql({ setup: 'CREATE TABL oops', query: 'SELECT 1' });
    expect(r.ok).toBe(false);
  });
});

describe('capping WebAssembly memory', () => {
  const header = Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);
  const module_ = (memBytes) => Buffer.concat([header, Buffer.from([5, 1 + memBytes.length, 1, ...memBytes]), Buffer.from([7, 5, 1, 1, 0x61, 2, 0])]);

  it('sets a maximum where there was none, and the engine then refuses to grow past it', () => {
    const original = module_([0x00, 2]);
    const capped = capMemory(original, 8);
    expect(readMemoryLimits(original).max).toBeNull();
    expect(readMemoryLimits(capped)).toMatchObject({ initial: 2, max: 8 });
    const mem = new WebAssembly.Instance(new WebAssembly.Module(capped)).exports.a;
    mem.grow(6);
    expect(() => mem.grow(1)).toThrow(RangeError);
  });

  it('lowers an existing maximum but never raises one', () => {
    expect(readMemoryLimits(capMemory(module_([0x01, 2, 0x80, 0x80, 0x04]), 16)).max).toBe(16);
    expect(readMemoryLimits(capMemory(module_([0x01, 2, 6]), 16)).max).toBe(6);
  });

  it('refuses modules it cannot cap safely', () => {
    expect(() => capMemory(module_([0x00, 20]), 8)).toThrow(/needs 20 pages/);
    expect(() => capMemory(Buffer.from('not wasm at all'), 8)).toThrow(/not a WebAssembly module/);
    expect(() => readMemoryLimits(header)).toThrow(/no memory section/);
  });
});

describe('verifying generated problems', () => {
  const good = {
    title: 'Sum of evens', statement: 'Return the sum of the even numbers in the list `nums`. Example: sum_evens([1,2,3,4]) is 6.',
    entrypoint: 'sum_evens', starter_code: 'def sum_evens(nums):\n    pass\n', compare: 'exact',
    reference_solution: 'def sum_evens(nums):\n    return sum(x for x in nums if x % 2 == 0)\n',
    tests: [[[1, 2, 3, 4]], [[]], [[2]], [[1, 3]], [[-2, 5]], [[2, 2, 2]]].map((args) => ({ args, expected: args[0].filter((x) => x % 2 === 0).reduce((a, b) => a + b, 0) })),
    buggy_solutions: ['def sum_evens(nums):\n    return sum(nums)\n'],
    hints: ['Filter first, then sum.', 'Use x % 2 == 0.'],
    explanation: 'Filter the even numbers with a modulo test and add them up; the empty list gives zero.',
  };

  // A scripted Python runner: evaluates the three solutions this test uses (it is a test double, not a sandbox).
  const fakePython = vi.fn(async ({ code, cases }) => {
    const impl = code.includes('sum(nums)') ? (a) => a[0].reduce((x, y) => x + y, 0) : code.includes('x % 2 == 0') ? (a) => a[0].filter((x) => x % 2 === 0).reduce((x, y) => x + y, 0) : null;
    if (!impl) return { loadError: 'SyntaxError', results: [], timedOut: false, ms: 1 };
    return { loadError: null, results: cases.map((c, i) => ({ i, ok: true, value: impl(c.args) })), timedOut: false, ms: 1 };
  });

  const make = (spec, extra = {}) => createGenerator({
    gateway: { generateJson: vi.fn(async () => ({ data: PythonSpec.parse(spec) })) }, model: 'm', runSql, runPython: fakePython, log: { info() {}, warn() {} }, ...extra,
  });

  it('accepts a problem whose reference passes and whose buggy attempt is caught', async () => {
    const out = await make(good).generate({ kind: 'python', skill: 'python', difficulty: 'easy' });
    expect(out).toMatchObject({ source: 'generated', status: 'active', kind: 'python', entrypoint: 'sum_evens' });
    expect(out.tests.cases).toHaveLength(6);
    expect(out.tests.cases.filter((c) => c.visible)).toHaveLength(3);
    expect(out.verification).toMatchObject({ tests: 6, buggy_rejected: 1, runtime: 'cpython-wasi' });
  });

  it('rejects a problem whose expected values are wrong', async () => {
    const wrong = { ...good, tests: good.tests.map((t, i) => (i === 0 ? { ...t, expected: 99 } : t)) };
    await expect(make(wrong).generate({ kind: 'python', skill: 'python', difficulty: 'easy', attempts: 1 })).rejects.toThrow(/disagrees with the expected values/);
  });

  it('rejects tests too weak to catch the buggy solution', async () => {
    const weak = { ...good, buggy_solutions: [good.reference_solution.replace('sum_evens', 'sum_evens')] };
    await expect(make(weak).generate({ kind: 'python', skill: 'python', difficulty: 'easy', attempts: 1 })).rejects.toThrow(/passes every test/);
  });

  it('retries once the rejection reason is fed back to the model', async () => {
    const wrong = { ...good, tests: good.tests.map((t, i) => (i === 0 ? { ...t, expected: 99 } : t)) };
    const generateJson = vi.fn().mockResolvedValueOnce({ data: PythonSpec.parse(wrong) }).mockResolvedValueOnce({ data: PythonSpec.parse(good) });
    const gen = createGenerator({ gateway: { generateJson }, model: 'm', runSql, runPython: fakePython, log: { info() {}, warn() {} } });
    const out = await gen.generate({ kind: 'python', skill: 'python', difficulty: 'easy' });
    expect(out.verification.attempts).toBe(2);
    expect(generateJson.mock.calls[1][0].prompt).toMatch(/previous attempt was rejected because the reference solution disagrees/);
  });

  it('verifies SQL problems by really running the queries on every dataset', async () => {
    const sqlSpec = {
      title: 'Count adults', statement: 'Return how many people in `people` are 18 or older, as a column named `n`.',
      schema_sql: 'CREATE TABLE people (id INTEGER, age INTEGER);',
      datasets: [{ name: 'example', data_sql: 'INSERT INTO people VALUES (1,20),(2,10),(3,18);' }, { name: 'none', data_sql: 'INSERT INTO people VALUES (1,5);' }, { name: 'boundary', data_sql: 'INSERT INTO people VALUES (1,18),(2,17);' }],
      reference_solution: 'SELECT COUNT(*) AS n FROM people WHERE age >= 18', ordered: false,
      buggy_solutions: ['SELECT COUNT(*) AS n FROM people WHERE age > 18'],
      hints: ['Count rows.', 'Use >=.'], explanation: 'Count the rows with age at least 18; the boundary at exactly 18 is the common mistake.',
    };
    const { SqlSpec } = require('../src/coding/generator.js');
    const gen = createGenerator({ gateway: { generateJson: vi.fn(async () => ({ data: SqlSpec.parse(sqlSpec) })) }, model: 'm', runSql, runPython: fakePython, log: { info() {}, warn() {} } });
    const out = await gen.generate({ kind: 'sql', skill: 'sql', difficulty: 'easy' });
    expect(out.tests.cases.map((c) => c.expected.rows)).toEqual([[[2]], [[0]], [[1]]]);
    expect(out.verification.buggy_rejected).toBe(1);

    const weakBug = { ...sqlSpec, buggy_solutions: ['SELECT COUNT(*) AS n FROM people WHERE age >= 18'] };
    const bad = createGenerator({ gateway: { generateJson: vi.fn(async () => ({ data: SqlSpec.parse(weakBug) })) }, model: 'm', runSql, runPython: fakePython, log: { info() {}, warn() {} } });
    await expect(bad.generate({ kind: 'sql', skill: 'sql', difficulty: 'easy', attempts: 1 })).rejects.toThrow(/right answer on every dataset/);

    const identical = { ...sqlSpec, datasets: [sqlSpec.datasets[0], { name: 'same', data_sql: sqlSpec.datasets[0].data_sql }, sqlSpec.datasets[0]] };
    const flat = createGenerator({ gateway: { generateJson: vi.fn(async () => ({ data: SqlSpec.parse(identical) })) }, model: 'm', runSql, runPython: fakePython, log: { info() {}, warn() {} } });
    await expect(flat.generate({ kind: 'sql', skill: 'sql', difficulty: 'easy', attempts: 1 })).rejects.toThrow(/same rows on every dataset/);
  });
});

describe('a problem with one badly written dataset', () => {
  const { SqlSpec } = require('../src/coding/generator.js');
  const base = {
    title: 'Count adults', statement: 'Return how many people in `people` are 18 or older, as a column named `n`.',
    schema_sql: 'CREATE TABLE people (id INTEGER, age INTEGER);',
    reference_solution: 'SELECT COUNT(*) AS n FROM people WHERE age >= 18', ordered: false,
    buggy_solutions: ['SELECT COUNT(*) AS n FROM people WHERE age > 18'], hints: ['Count rows.', 'Use >=.'], explanation: 'Count the rows with age at least 18; the boundary at exactly 18 is the common mistake.',
  };
  const good = [{ name: 'example', data_sql: 'INSERT INTO people VALUES (1,20),(2,10),(3,18);' }, { name: 'none', data_sql: 'INSERT INTO people VALUES (1,5);' }, { name: 'boundary', data_sql: 'INSERT INTO people VALUES (1,18),(2,17);' }];
  const gen = (datasets) => createGenerator({ gateway: { generateJson: vi.fn(async () => ({ data: SqlSpec.parse({ ...base, datasets }) })) }, model: 'm', runSql, runPython: async () => ({}), log: { info() {}, warn() {} } });

  it('drops that dataset and keeps the problem when enough good ones remain', async () => {
    const out = await gen([...good, { name: 'broken', data_sql: 'INSERT INTO people VALUES (1,20),,;' }]).generate({ kind: 'sql', skill: 'sql', difficulty: 'easy', attempts: 1 });
    expect(out.tests.cases.map((c) => c.name)).toEqual(['example', 'none', 'boundary']);
    expect(out.verification).toMatchObject({ datasets: 3, dropped_datasets: 1 });
  });

  it('rejects the problem when too few good datasets remain, naming the first fault', async () => {
    await expect(gen([good[0], good[1], { name: 'broken', data_sql: 'INSERT INTO people VALUES (' }]).generate({ kind: 'sql', skill: 'sql', difficulty: 'easy', attempts: 1 })).rejects.toThrow(/fails on dataset "broken"/);
  });
});

describe('scoring a first pass', () => {
  it('harder problems are worth more and each retry costs a little, down to a floor', () => {
    expect(passScore('easy', 1)).toBe(7);
    expect(passScore('medium', 1)).toBe(8.5);
    expect(passScore('hard', 1)).toBe(9.5);
    expect(passScore('hard', 3)).toBe(8.5);
    expect(passScore('easy', 20)).toBe(5.5);
  });
});

describe('the hand-written problems', () => {
  it('have unique slugs, a hidden test set and at least two hints', () => {
    const all = [...seed.sql, ...seed.python];
    expect(new Set(all.map((p) => p.slug)).size).toBe(all.length);
    expect(seed.sql).toHaveLength(8);
    expect(seed.python).toHaveLength(12);
    for (const p of seed.python) {
      expect(p.cases.filter((c) => c.visible).length, p.slug).toBeGreaterThanOrEqual(1);
      expect(p.cases.filter((c) => !c.visible).length, p.slug).toBeGreaterThanOrEqual(3);
      expect(p.hints.length, p.slug).toBeGreaterThanOrEqual(2);
      expect(p.starter, p.slug).toContain(`def ${p.entrypoint}(`);
    }
    for (const p of seed.sql) {
      expect(p.datasets.filter((d) => !d.visible).length, p.slug).toBeGreaterThanOrEqual(2);
      expect(p.hints.length, p.slug).toBeGreaterThanOrEqual(2);
    }
  });
});

describe('the SQL sandbox under sustained use', () => {
  const setup = 'CREATE TABLE t (n INTEGER); INSERT INTO t VALUES (1),(2),(3);';

  it('survives hundreds of runs without a worker per run, in parallel and in a row', async () => {
    const first = Date.now();
    for (let round = 0; round < 25; round++) {
      const results = await Promise.all(Array.from({ length: 12 }, (_, i) => runSql({ setup, query: `SELECT n + ${i} AS v FROM t ORDER BY n` })));
      results.forEach((r, i) => expect(r.rows).toEqual([[1 + i], [2 + i], [3 + i]]));
    }
    expect(Date.now() - first).toBeLessThan(20_000); // 300 runs; a worker per run took ~100 ms each and then fell over
  }, 40_000);

  it('replaces a worker that was killed for running too long, and carries on', async () => {
    const slow = await runSql({ setup, query: 'WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM r) SELECT count(*) FROM r', timeoutMs: 400 });
    expect(slow.error.kind).toBe('timeout');
    const after = await Promise.all(Array.from({ length: 6 }, () => runSql({ setup, query: 'SELECT count(*) AS c FROM t' })));
    expect(after.every((r) => r.ok && r.rows[0][0] === 3)).toBe(true);
  });

  it('a bad or hostile query does not disturb the queries running beside it', async () => {
    const [bad, evil, good] = await Promise.all([runSql({ setup, query: 'SELECT nope FROM t' }), runSql({ setup, query: 'DROP TABLE t' }), runSql({ setup, query: 'SELECT count(*) FROM t' })]);
    expect(bad.ok).toBe(false);
    expect(evil.ok).toBe(false);
    expect(good.rows).toEqual([[3]]);
  });

  it('never lets one run see another run\'s data, even on the same worker', async () => {
    await runSql({ setup: "CREATE TABLE secret (v TEXT); INSERT INTO secret VALUES ('hush');", query: 'SELECT v FROM secret' });
    const results = await Promise.all(Array.from({ length: 12 }, () => runSql({ setup: 'CREATE TABLE other (v TEXT);', query: 'SELECT v FROM secret' })));
    expect(results.every((r) => !r.ok && /no such table/.test(r.error.message))).toBe(true);
  });
});
