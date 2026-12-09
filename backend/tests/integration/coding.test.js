// Coding practice end to end on a real PostgreSQL: seeding and verification, the SQL sandbox (real),
// hidden tests, the graph-first rule, first-pass write-back, and generation.
// Python runs through a TEST DOUBLE (the local interpreter, in a child process) because the WebAssembly
// runtime is installed separately; coding-python-runtime.test.js covers the real runtime when present.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import request from 'supertest';
import { startEmbeddedPg, migrate } from '../helpers/embeddedPg.js';

const require = createRequire(import.meta.url);
let server;
let ok = false;
let app;
let pool;
let m;
let coding;
let seed;
let fixture;
const flags = { graphDown: false, graphWriteDown: false, llm: null };
const graphWrites = [];

const stubModule = (rel, exports) => {
  const id = require.resolve(rel);
  require.cache[id] = { id, filename: id, loaded: true, exports };
};

const freshFixture = () => ({
  user: { name: 'Ada' },
  target: { roleTitle: 'Data Engineer', seniority: 'mid' },
  required: [
    { name: 'sql', display: 'SQL', category: 'language', importance: 'must_have' },
    { name: 'python', display: 'Python', category: 'language', importance: 'nice_to_have' },
  ],
  claimed: [], selfRated: [], demonstrated: [], evidence: [], prerequisites: [],
});

// Test double for the Python sandbox: same contract as pythonRunner.runPython, executed by the local Python.
const PY = `
import sys, json
spec = json.load(sys.stdin)
ns = {}
try:
    exec(compile(spec['code'], '<solution>', 'exec'), ns)
except BaseException as e:
    print(json.dumps({'phase': 'load', 'error': type(e).__name__ + ': ' + str(e)})); sys.exit(0)
fn = ns.get(spec['entrypoint'])
if not callable(fn):
    print(json.dumps({'phase': 'load', 'error': "Define a function named '%s'." % spec['entrypoint']})); sys.exit(0)
for i, c in enumerate(spec['cases']):
    try:
        print(json.dumps({'i': i, 'ok': True, 'value': fn(*c['args'])}), flush=True)
    except BaseException as e:
        print(json.dumps({'i': i, 'ok': False, 'error': type(e).__name__ + ': ' + str(e)}), flush=True)
`;
const fakeRunPython = async ({ code, entrypoint, cases, timeoutMs = 4000 }) => {
  const started = Date.now();
  const r = spawnSync('python', ['-I', '-c', PY], { input: JSON.stringify({ code, entrypoint, cases }), encoding: 'utf8', timeout: Math.min(timeoutMs, 4000), maxBuffer: 5_000_000 });
  const results = [];
  let loadError = null;
  for (const line of (r.stdout || '').split('\n')) {
    if (!line.trim()) continue;
    try {
      const o = JSON.parse(line);
      if (o.phase === 'load') loadError = o.error;
      else results.push(o);
    } catch { /* partial line from a killed process */ }
  }
  return { loadError, results, timedOut: r.error?.code === 'ETIMEDOUT', killed: null, ms: Date.now() - started };
};

beforeAll(async () => {
  try {
    server = await startEmbeddedPg();
    Object.assign(process.env, server.env);
    await migrate(server.databaseUrl, 'up');

    stubModule('../../src/graph/queries.js', {
      fetchRows: async (userId, jdId) => {
        if (flags.graphDown) throw new Error('ServiceUnavailable');
        return { ...fixture, target: jdId ? fixture.target : null, required: jdId ? fixture.required : [] };
      },
      writeSelfRatings: async () => {}, writeUserGoals: async () => {}, setTarget: async () => {}, syncOntology: async () => {},
    });
    stubModule('../../src/db/neo4j.js', { driver: { session: () => ({ run: async () => ({ records: [] }), executeWrite: async () => {}, close: async () => {} }) }, testConnection: async () => {}, close: async () => {} });

    const gu = require('../../src/services/graphUpdate.service.js');
    gu.recordSkillScores = async (userId, payload) => {
      if (flags.graphWriteDown) throw new Error('neo4j write failed');
      graphWrites.push({ userId, ...payload });
      return { skills_updated: payload.scores.length };
    };
    stubModule('../../src/coding/sandbox/pythonRunner.js', { runPython: fakeRunPython, available: () => true, LIMITS: {}, RUNTIME_DIR: '' });
    stubModule('../../src/llm/index.js', { generateJson: async (args) => (flags.llm ? flags.llm(args) : (() => { throw new Error('no llm configured for this test'); })()) });

    app = require('../../src/app.js');
    pool = require('../../src/db/postgres.js').pool;
    coding = require('../../src/coding');
    seed = require('../../src/coding/problems.seed.js');
    m = { users: require('../../src/models/user.js'), auth: require('../../src/services/auth.js') };
    await coding.seedAuthored(seed);
    ok = true;
  } catch (err) {
    process.stderr.write(`[integration] coding setup failed — skipping: ${err.stack || err.message}\n`);
  }
}, 180_000);

afterAll(async () => {
  await pool?.end().catch(() => {});
  await server?.stop();
});

beforeEach(() => {
  fixture = freshFixture();
  flags.graphDown = false;
  flags.graphWriteDown = false;
  flags.llm = null;
  graphWrites.length = 0;
});

const itDb = (name, fn) => it(name, async (ctx) => (ok ? fn(ctx) : ctx.skip()), 120_000);

let n = 0;
async function newUser() {
  const user = await m.users.create({ email: `k${++n}-${Date.now()}@x.com`, name: 'T', passwordHash: 'h' });
  const { rows: r } = await pool.query("INSERT INTO resumes (user_id, original_filename, status, structured_data, graph_ingested, graph_ingested_at) VALUES ($1,'cv.pdf','parsed','{}'::jsonb,true,NOW()) RETURNING id", [user.id]);
  const { rows: j } = await pool.query("INSERT INTO job_descriptions (user_id, resume_id, raw_text, role_title, structured_data, status) VALUES ($1,$2,$3,'Data Engineer','{}'::jsonb,'ready') RETURNING id", [user.id, r[0].id, 'x'.repeat(80)]);
  return { user, jdId: j[0].id, token: m.auth.signAccessToken({ id: user.id, role: 'user' }) };
}
const api = (method, url, token) => request(app)[method](url).set('Authorization', `Bearer ${token}`);
const bySlug = async (slug) => (await pool.query('SELECT * FROM coding_problems WHERE slug = $1', [slug])).rows[0];
const submit = (u, id, code) => api('post', `/api/coding/problems/${id}/submit`, u.token).send({ code });
const run = (u, id, code) => api('post', `/api/coding/problems/${id}/run`, u.token).send({ code });
const consults = async (userId, purpose) => (await pool.query('SELECT * FROM graph_consultations WHERE user_id = $1 AND purpose = $2 ORDER BY created_at', [userId, purpose])).rows;

describe('seeding the hand-written problems', () => {
  itDb('adds every problem, runs each reference solution against its own tests, and is idempotent', async () => {
    const { rows } = await pool.query("SELECT kind, status, count(*)::int AS n FROM coding_problems WHERE source = 'authored' GROUP BY 1, 2 ORDER BY 1");
    expect(rows).toEqual([{ kind: 'python', status: 'active', n: 12 }, { kind: 'sql', status: 'active', n: 8 }]);
    const again = await coding.seedAuthored(seed);
    expect(again).toMatchObject({ added: 0, updated: 0, unchanged: 20, rejected: [] });
  });

  itDb('refuses to serve a problem whose reference solution fails its own tests', async () => {
    const broken = { ...seed, python: [{ ...seed.python[0], slug: 'py-broken', statement: 'A deliberately broken problem about adding numbers together, used by the tests.', solution: 'def two_sum(nums, target):\n    return [0, 0]\n' }] };
    const out = await coding.seedAuthored({ sql: [], python: broken.python });
    expect(out.rejected.join()).toMatch(/py-broken: the reference solution fails/);
    expect((await bySlug('py-broken')).status).toBe('retired');
  });

  itDb('keeps Python problems as drafts while the Python runner is unavailable, and promotes them later', async () => {
    const { createCodingService } = require('../../src/coding/service.js');
    const svc = createCodingService({
      repo: require('../../src/models/coding.js'), graph: {}, runSql: require('../../src/coding/sandbox/sqlRunner.js').runSql,
      runPython: async () => { throw new Error('not installed'); }, pythonAvailable: () => false, recordSkillScores: async () => {},
    });
    const draftSeed = { sql: [], python: [{ ...seed.python[0], slug: 'py-draft', statement: 'A draft problem waiting for the Python runner to be installed on this server.' }] };
    const out = await svc.seedAuthored(draftSeed);
    expect(out.drafts).toBe(1);
    expect((await bySlug('py-draft')).status).toBe('draft');
    const promoted = await coding.seedAuthored(draftSeed);
    expect(promoted.updated).toBe(1);
    expect((await bySlug('py-draft')).status).toBe('active');
  });
});

describe('checking solutions', () => {
  itDb('every reference solution passes every one of its own tests, hidden included', async () => {
    const u = await newUser();
    for (const p of [...seed.sql, ...seed.python]) {
      const row = await bySlug(p.slug);
      const res = await submit(u, row.id, p.solution);
      expect(res.status, p.slug).toBe(200);
      expect(res.body.data, `${p.slug}: ${JSON.stringify(res.body.data.results.filter((r) => !r.passed))}`).toMatchObject({ status: 'passed' });
      expect(res.body.data.passed).toBe(res.body.data.total);
    }
  });

  itDb('a hard-coded answer passes the visible example but fails the hidden datasets', async () => {
    const u = await newUser();
    const row = await bySlug('sql-duplicate-emails');
    const cheat = "SELECT 'a@x.com' AS email UNION SELECT 'c@x.com'";
    const ran = await run(u, row.id, cheat);
    expect(ran.body.data.results).toHaveLength(1); // "run" uses only the visible example
    expect(ran.body.data.status).toBe('passed');
    const sub = await submit(u, row.id, cheat);
    expect(sub.body.data.status).toBe('failed');
    expect(sub.body.data.results.filter((r) => !r.passed).map((r) => r.name)).toEqual(['Hidden test 2', 'Hidden test 3']);
  });

  itDb('tells you what differed on visible tests and reveals nothing about hidden data', async () => {
    const u = await newUser();
    const row = await bySlug('sql-duplicate-emails');
    const res = await submit(u, row.id, 'SELECT email FROM users GROUP BY email HAVING COUNT(*) > 1'); // forgets NULLs
    const body = JSON.stringify(res.body.data);
    expect(res.body.data.status).toBe('failed');
    expect(res.body.data.results[0]).toMatchObject({ name: 'example', visible: true, passed: true });
    expect(res.body.data.results[2]).toMatchObject({ name: 'Hidden test 3', visible: false, passed: false });
    expect(body).not.toContain('A@x.com'); // data from the hidden dataset
    expect(body).not.toContain('nulls and case'); // its name
    expect(res.body.data.results[2].message).toMatch(/hidden dataset/);
  });

  itDb('reports syntax errors and runaway queries without running every dataset', async () => {
    const u = await newUser();
    const row = await bySlug('sql-duplicate-emails');
    const syn = await submit(u, row.id, 'SELECT email FORM users');
    expect(syn.body.data).toMatchObject({ status: 'error', passed: 0 });
    expect(syn.body.data.message).toMatch(/syntax error/i);
    const slow = await submit(u, row.id, 'WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM r) SELECT count(*) AS email FROM r');
    expect(slow.body.data.status).toBe('timeout');
  });

  itDb('rejects empty and oversized code and malformed ids', async () => {
    const u = await newUser();
    const row = await bySlug('sql-duplicate-emails');
    expect((await submit(u, row.id, '')).status).toBe(422);
    expect((await submit(u, row.id, 'x'.repeat(20_001))).status).toBe(422);
    expect((await submit(u, 'not-a-uuid', 'SELECT 1')).status).toBe(422);
    expect((await submit(u, '00000000-0000-0000-0000-000000000000', 'SELECT 1')).status).toBe(404);
  });

  itDb('Python: wrong answers, runtime errors, a missing function and an infinite loop are all reported', async () => {
    const u = await newUser();
    const row = await bySlug('py-valid-parentheses');
    const wrong = await submit(u, row.id, 'def is_valid(s):\n    return True\n');
    expect(wrong.body.data.status).toBe('failed');
    const visibleFail = wrong.body.data.results.find((r) => r.visible && !r.passed);
    expect(visibleFail.message).toMatch(/Input: "\(\]"\. Expected false but got true\./);
    expect(JSON.stringify(wrong.body.data)).not.toMatch(/Input: "\(\[\)\]"/); // hidden inputs stay hidden

    const boom = await submit(u, row.id, 'def is_valid(s):\n    return 1 / 0\n');
    expect(boom.body.data.results[0].message).toMatch(/ZeroDivisionError/);
    expect(boom.body.data.results.find((r) => !r.visible).message).toBe('Your code raised an error on a hidden test.');

    const missing = await submit(u, row.id, 'def other(s):\n    return True\n');
    expect(missing.body.data).toMatchObject({ status: 'error', message: "Define a function named 'is_valid'." });

    const loop = await submit(u, row.id, 'def is_valid(s):\n    while True:\n        pass\n');
    expect(loop.body.data.status).toBe('timeout');
  }, 60_000);

  itDb('only your own submissions are stored, and run() stores nothing', async () => {
    const a = await newUser();
    const b = await newUser();
    const row = await bySlug('sql-duplicate-emails');
    await run(a, row.id, 'SELECT 1 AS email');
    expect((await pool.query('SELECT 1 FROM coding_attempts WHERE user_id = $1', [a.user.id])).rowCount).toBe(0);
    await submit(a, row.id, 'SELECT 1 AS email');
    const detailA = await api('get', `/api/coding/problems/${row.id}`, a.token);
    const detailB = await api('get', `/api/coding/problems/${row.id}`, b.token);
    expect(detailA.body.data.history).toHaveLength(1);
    expect(detailA.body.data.last_code).toBe('SELECT 1 AS email');
    expect(detailB.body.data.history).toEqual([]);
    expect(detailB.body.data.last_code).toBeNull();
  });

  itDb('never sends the reference solution or hidden tests to the client', async () => {
    const u = await newUser();
    const row = await bySlug('py-coin-change');
    const res = await api('get', `/api/coding/problems/${row.id}`, u.token);
    const text = JSON.stringify(res.body);
    expect(text).not.toContain('dp[a - c]'); // the reference
    expect(text).not.toContain('6249'); // a hidden test input
    expect(res.body.data).toMatchObject({ kind: 'python', entrypoint: 'coin_change', hidden_tests: 3 });
    expect(res.body.data.examples).toHaveLength(3);
    expect(res.body.data).not.toHaveProperty('reference_solution');
    expect(res.body.data).not.toHaveProperty('tests');
  });
});

describe('the knowledge graph', () => {
  itDb('is consulted (coding.practice) when a problem is served and when one is recommended', async () => {
    const u = await newUser();
    const row = await bySlug('sql-duplicate-emails');
    const res = await api('get', `/api/coding/problems/${row.id}`, u.token);
    expect(res.status).toBe(200);
    const c = await consults(u.user.id, 'coding.practice');
    expect(c).toHaveLength(1);
    expect(c[0].ref_id).toBe(row.id);
    expect(res.body.data.graph).toMatchObject({ consultation_id: c[0].id, skill_status: 'missing' });
    await api('get', `/api/coding/recommend?jd_id=${u.jdId}`, u.token);
    expect(await consults(u.user.id, 'coding.practice')).toHaveLength(2);
  });

  itDb('fails closed: with the graph down nothing is served, recommended or generated', async () => {
    const u = await newUser();
    const row = await bySlug('sql-duplicate-emails');
    flags.graphDown = true;
    expect((await api('get', `/api/coding/problems/${row.id}`, u.token)).status).toBe(503);
    expect((await api('get', '/api/coding/recommend', u.token)).status).toBe(503);
    expect((await api('post', '/api/coding/generate', u.token).send({})).body.error.code).toBe('GRAPH_UNAVAILABLE');
  });

  itDb('recommends what the graph says to practise: a missing must-have SQL skill leads', async () => {
    const u = await newUser();
    const res = await api('get', `/api/coding/recommend?jd_id=${u.jdId}`, u.token);
    expect(res.status).toBe(200);
    const recs = res.body.data.recommendations;
    expect(recs[0]).toMatchObject({ kind: 'sql', skill: 'SQL', graph_status: 'missing' });
    expect(recs[0].reason).toMatch(/must-have/);
    expect(recs.some((r) => r.kind === 'python')).toBe(true);
    const solved = await submit(u, recs[0].problem_id, (await pool.query('SELECT reference_solution FROM coding_problems WHERE id = $1', [recs[0].problem_id])).rows[0].reference_solution);
    expect(solved.body.data.status).toBe('passed');
    const next = await api('get', `/api/coding/recommend?jd_id=${u.jdId}`, u.token);
    expect(next.body.data.recommendations.map((r) => r.problem_id)).not.toContain(recs[0].problem_id); // already solved
  });

  itDb('writes a first pass back once, scored by difficulty and attempts', async () => {
    const u = await newUser();
    const row = await bySlug('sql-above-department-average'); // medium
    const fail = await submit(u, row.id, 'SELECT name, department FROM employees');
    expect(fail.body.data).toMatchObject({ status: 'failed', evidence: null, attempt_no: 1 });
    expect(graphWrites).toHaveLength(0);

    const pass = await submit(u, row.id, row.reference_solution);
    expect(pass.body.data).toMatchObject({ status: 'passed', attempt_no: 2, evidence: { skill: 'sql', score: 8 } });
    expect(graphWrites).toHaveLength(1);
    expect(graphWrites[0]).toMatchObject({ userId: u.user.id, source: 'coding', scores: [{ name: 'sql', score: 8, questionCount: 1 }] });

    await submit(u, row.id, row.reference_solution); // passing again adds no new evidence
    expect(graphWrites).toHaveLength(1);
    const states = (await pool.query('SELECT graph_sync FROM coding_attempts WHERE user_id = $1 ORDER BY created_at', [u.user.id])).rows.map((r) => r.graph_sync);
    expect(states).toEqual(['none', 'done', 'none']);
  });

  itDb('keeps the result and retries the graph write later if the graph was unavailable', async () => {
    const u = await newUser();
    const row = await bySlug('sql-customers-without-orders');
    flags.graphWriteDown = true;
    const pass = await submit(u, row.id, row.reference_solution);
    expect(pass.body.data.status).toBe('passed'); // the user is not punished for a graph outage
    expect(graphWrites).toHaveLength(0);
    expect((await pool.query("SELECT graph_sync FROM coding_attempts WHERE user_id = $1", [u.user.id])).rows[0].graph_sync).toBe('pending');
    flags.graphWriteDown = false;
    await api('get', '/api/coding/problems', u.token); // any later visit retries
    expect(graphWrites).toHaveLength(1);
    expect(graphWrites[0].scores[0]).toMatchObject({ name: 'sql', score: 7 });
    expect((await pool.query("SELECT graph_sync FROM coding_attempts WHERE user_id = $1", [u.user.id])).rows[0].graph_sync).toBe('done');
  });

  itDb('shows the explanation after a pass or the third attempt, and unlocks hints after the second', async () => {
    const u = await newUser();
    const row = await bySlug('sql-running-total');
    const one = (await submit(u, row.id, 'SELECT 1 AS day')).body.data;
    expect(one).toMatchObject({ explanation: null, hints_unlocked: false });
    const two = (await submit(u, row.id, 'SELECT 1 AS day')).body.data;
    expect(two).toMatchObject({ explanation: null, hints_unlocked: true });
    const three = (await submit(u, row.id, 'SELECT 1 AS day')).body.data;
    expect(three.explanation).toMatch(/running total/i);
  });
});

describe('generating problems', () => {
  const sqlSpec = {
    title: 'Count adults', statement: 'Return how many people in `people` are 18 or older, as a column named `n`.',
    schema_sql: 'CREATE TABLE people (id INTEGER, age INTEGER);',
    datasets: [{ name: 'example', data_sql: 'INSERT INTO people VALUES (1,20),(2,10),(3,18);' }, { name: 'none', data_sql: 'INSERT INTO people VALUES (1,5);' }, { name: 'boundary', data_sql: 'INSERT INTO people VALUES (1,18),(2,17);' }],
    reference_solution: 'SELECT COUNT(*) AS n FROM people WHERE age >= 18', ordered: false,
    buggy_solutions: ['SELECT COUNT(*) AS n FROM people WHERE age > 18'], hints: ['Count rows.', 'Use >=.'],
    explanation: 'Count the rows with age at least 18; the boundary at exactly 18 is the common mistake.',
  };

  itDb('writes a problem for the skill the graph picks, proves it by running it, and makes it playable', async () => {
    const u = await newUser();
    flags.llm = async () => ({ data: require('../../src/coding/generator.js').SqlSpec.parse(sqlSpec) });
    const res = await api('post', '/api/coding/generate', u.token).send({ jd_id: u.jdId });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data).toMatchObject({ kind: 'sql', skill: 'sql', title: 'Count adults' });
    const row = (await pool.query('SELECT * FROM coding_problems WHERE id = $1', [res.body.data.problem_id])).rows[0];
    expect(row).toMatchObject({ source: 'generated', status: 'active' });
    expect(row.verification).toMatchObject({ buggy_rejected: 1, datasets: 3 });
    expect((await consults(u.user.id, 'coding.practice')).length).toBeGreaterThan(0);

    const played = await submit(u, row.id, 'SELECT COUNT(*) AS n FROM people WHERE age >= 18');
    expect(played.body.data.status).toBe('passed');
    const wrong = await submit(u, row.id, 'SELECT COUNT(*) AS n FROM people WHERE age > 18');
    expect(wrong.body.data.status).toBe('failed');

    flags.llm = async () => ({ data: require('../../src/coding/generator.js').SqlSpec.parse(sqlSpec) });
    expect((await api('post', '/api/coding/generate', u.token).send({ jd_id: u.jdId })).body.error.code).toBe('DUPLICATE_PROBLEM');
  });

  itDb('refuses, with a clear error, when the model cannot produce a problem that survives verification', async () => {
    const u = await newUser();
    flags.llm = async () => ({ data: require('../../src/coding/generator.js').SqlSpec.parse({ ...sqlSpec, buggy_solutions: [sqlSpec.reference_solution] }) });
    const res = await api('post', '/api/coding/generate', u.token).send({ kind: 'sql' });
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('GENERATION_FAILED');
    expect((await pool.query("SELECT 1 FROM coding_problems WHERE source = 'generated' AND title = 'Count adults' AND status = 'active'")).rowCount).toBeLessThanOrEqual(1);
  });
});

describe('the catalogue', () => {
  itDb('lists active problems with your progress and no solutions', async () => {
    const u = await newUser();
    const row = await bySlug('sql-duplicate-emails');
    await submit(u, row.id, row.reference_solution);
    const res = await api('get', '/api/coding/problems', u.token);
    expect(res.body.data.python_available).toBe(true);
    const mine = res.body.data.problems.find((p) => p.id === row.id);
    expect(mine).toMatchObject({ my_attempts: 1, my_passed: true, difficulty: 'easy', kind: 'sql' });
    expect(res.body.data.problems.length).toBeGreaterThanOrEqual(20);
    expect(JSON.stringify(res.body)).not.toContain('reference');
    const other = await newUser();
    const theirs = (await api('get', '/api/coding/problems', other.token)).body.data.problems.find((p) => p.id === row.id);
    expect(theirs).toMatchObject({ my_attempts: 0, my_passed: false });
  });
});
