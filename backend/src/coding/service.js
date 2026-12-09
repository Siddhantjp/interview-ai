'use strict';

/**
 * Coding practice (Python functions and SQL queries) checked by really running the candidate's code.
 *
 * Knowledge-graph rule (docs/ARCHITECTURE.md section 8): choosing a problem (`recommend`, `generate`) and
 * serving one (`get`) each consult the graph first and fail closed (503) if it is unavailable. A first pass
 * of a problem is written back to the graph once, as DEMONSTRATED evidence with source "coding".
 */

const { AppError, notFound, badRequest } = require('../lib/errors');
const { compareSql, comparePython } = require('./compare');
const { textHash } = require('../models/coding');

const MAX_CODE = 20_000;
const ORDER = ['easy', 'medium', 'hard'];

// Graph skills that coding practice can exercise, and the kind of problem that exercises them.
const KIND_FOR_SKILL = {
  python: 'python', 'data structures': 'python', algorithms: 'python',
  sql: 'sql', postgresql: 'sql', mysql: 'sql', sqlite: 'sql', 'sql server': 'sql', 'oracle database': 'sql', 'database design': 'sql',
};
// What a first pass is worth as evidence: harder problems say more, and each extra attempt costs a little.
const PASS_SCORE = { easy: 7, medium: 8.5, hard: 9.5 };
const PER_RETRY = 0.5;
const MIN_SCORE = 5.5;

const passScore = (difficulty, attemptNo) => Math.max(MIN_SCORE, (PASS_SCORE[difficulty] ?? 7) - PER_RETRY * Math.max(0, attemptNo - 1));
const nearness = (want, have) => Math.abs(ORDER.indexOf(want) - ORDER.indexOf(have));

function createCodingService({ repo, graph, runSql, runPython, pythonAvailable, recordSkillScores, generator = null, log = console }) {
  // ── running code ───────────────────────────────────────────────────────────────

  /** Run `code` against the given test cases. Never throws for a problem with the candidate's code. */
  async function execute(problem, code, cases) {
    const started = Date.now();
    const labelled = cases.map((c, i) => ({ ...c, label: c.visible ? c.name : `Hidden test ${i + 1}` }));

    if (problem.kind === 'sql') {
      const results = [];
      for (const c of labelled) {
        const out = await runSql({ setup: `${problem.schema_sql}\n${c.data || ''}`, query: code });
        if (!out.ok) {
          if (out.error.kind === 'timeout') return { status: 'timeout', message: out.error.message, results: labelled.map((x) => ({ name: x.label, visible: x.visible, passed: false, message: out.error.message })), runtimeMs: Date.now() - started };
          if (out.error.kind !== 'internal') {
            // The query itself is wrong (syntax, unknown column ...): no point repeating it on every dataset.
            return { status: 'error', message: out.error.message, results: labelled.map((x) => ({ name: x.label, visible: x.visible, passed: false, message: out.error.message })), runtimeMs: Date.now() - started };
          }
          throw new AppError(502, 'SANDBOX_FAILED', 'The code runner failed. Please try again.');
        }
        const verdict = compareSql(out, c.expected, { ordered: problem.tests.ordered, checkColumns: problem.tests.check_columns, visible: c.visible });
        results.push({ name: c.label, visible: c.visible, passed: verdict.passed, message: verdict.message, ...(c.visible && { columns: out.columns, rows: out.rows.slice(0, 20), truncated: out.truncated }) });
      }
      return { status: results.every((r) => r.passed) ? 'passed' : 'failed', results, runtimeMs: Date.now() - started };
    }

    // Python
    if (!pythonAvailable()) throw new AppError(503, 'PYTHON_RUNTIME_MISSING', 'Python practice is not available on this server yet.');
    const out = await runPython({ code, entrypoint: problem.entrypoint, cases: labelled.map((c) => ({ args: c.args })) });
    if (out.loadError) {
      return { status: 'error', message: out.loadError, results: labelled.map((x) => ({ name: x.label, visible: x.visible, passed: false, message: out.loadError })), runtimeMs: out.ms };
    }
    const byIndex = new Map(out.results.map((r) => [r.i, r]));
    const results = labelled.map((c, i) => {
      const r = byIndex.get(i);
      if (!r) {
        const why = out.killed === 'output' ? 'Your code printed too much output.' : out.killed === 'disk' ? 'Your code wrote too much data.' : 'Your code took too long (or stopped) before this test finished.';
        return { name: c.label, visible: c.visible, passed: false, message: why };
      }
      if (!r.ok) return { name: c.label, visible: c.visible, passed: false, message: c.visible ? r.error : 'Your code raised an error on a hidden test.', ...(c.visible && r.stdout && { stdout: r.stdout }) };
      const verdict = comparePython(r.value, c.expected, { mode: problem.tests.mode, visible: c.visible, args: c.visible ? c.args : undefined });
      return { name: c.label, visible: c.visible, passed: verdict.passed, message: verdict.message, ...(c.visible && r.stdout && { stdout: r.stdout }) };
    });
    const status = results.every((r) => r.passed) ? 'passed' : out.timedOut ? 'timeout' : 'failed';
    return { status, results, runtimeMs: out.ms };
  }

  const checkCode = (code) => {
    if (typeof code !== 'string' || !code.trim()) throw badRequest('Write some code first.');
    if (code.length > MAX_CODE) throw new AppError(413, 'CODE_TOO_LARGE', 'That solution is too long.');
  };

  // ── problems ───────────────────────────────────────────────────────────────────

  async function load(problemId) {
    const p = await repo.findById(problemId);
    if (!p || p.status !== 'active') throw notFound('Problem not found');
    return p;
  }

  /** What a candidate may see: the statement, the visible examples and the counts, never the reference. */
  function view(p) {
    const visible = p.tests.cases.filter((c) => c.visible);
    return {
      id: p.id, kind: p.kind, skill: p.skill_name, difficulty: p.difficulty, title: p.title, statement: p.statement,
      starter_code: p.starter_code, entrypoint: p.entrypoint, schema: p.schema_sql, hints: p.hints, source: p.source,
      examples: visible.map((c) => (p.kind === 'sql' ? { name: c.name, data: c.data, expected: c.expected } : { name: c.name, args: c.args, expected: c.expected })),
      hidden_tests: p.tests.cases.length - visible.length,
      ordered: p.kind === 'sql' ? !!p.tests.ordered : undefined,
    };
  }

  async function syncPending(userId) {
    let pending;
    try {
      pending = await repo.pendingGraphSync(userId);
    } catch {
      return;
    }
    for (const a of pending) {
      try {
        await recordSkillScores(userId, { source: 'coding', sessionId: a.id, scores: [{ name: a.skill_name, score: passScore(a.difficulty, a.attempt_no), questionCount: 1 }] });
        await repo.setGraphSync(a.id, 'done');
      } catch (err) {
        log.warn?.({ err: err.message }, 'coding result could not be written to the graph yet; will retry');
        return;
      }
    }
  }

  async function catalogue(userId) {
    await syncPending(userId);
    return { python_available: pythonAvailable(), problems: await repo.catalogue(userId) };
  }

  /** The graph decides what to practise; the catalogue supplies a problem for it. */
  async function recommend({ userId, jdId = null }) {
    const ctx = await graph.consultGraph({ userId, purpose: 'coding.practice', jdId });
    const consultationId = graph.assertGraphContext(ctx, { userId, purposes: ['coding.practice'] });
    const available = pythonAvailable();

    const wants = ctx.focus.filter((f) => KIND_FOR_SKILL[f.name] && (KIND_FOR_SKILL[f.name] !== 'python' || available));
    const picks = [];
    for (const f of wants) {
      const kind = KIND_FOR_SKILL[f.name];
      let options = await repo.candidates({ userId, kind, skill: kind === 'sql' ? 'sql' : f.name === 'python' ? 'python' : f.name });
      if (!options.length) options = await repo.candidates({ userId, kind });
      if (!options.length) continue;
      options.sort((a, b) => nearness(f.difficulty, a.difficulty) - nearness(f.difficulty, b.difficulty) || a.my_attempts - b.my_attempts);
      picks.push({ problem: options[0], skill: f.display, reason: f.reason, graph_status: f.status, level: f.level });
      if (picks.length >= 3) break;
    }
    if (!picks.length) {
      // Nothing in the graph points at a coding skill: offer general practice, and say so.
      for (const kind of available ? ['python', 'sql'] : ['sql']) {
        const [first] = await repo.candidates({ userId, kind });
        if (first) picks.push({ problem: first, skill: kind === 'sql' ? 'SQL' : 'Python', reason: 'general practice: your target role does not single out a coding skill', graph_status: null, level: null });
      }
    }
    return {
      consultation_id: consultationId, python_available: available,
      recommendations: picks.map((p) => ({ problem_id: p.problem.id, title: p.problem.title, kind: p.problem.kind, difficulty: p.problem.difficulty, skill: p.skill, reason: p.reason, graph_status: p.graph_status, level: p.level })),
    };
  }

  async function get(userId, problemId) {
    const p = await load(problemId);
    const ctx = await graph.consultGraph({ userId, purpose: 'coding.practice', refId: p.id });
    const consultationId = graph.assertGraphContext(ctx, { userId, purposes: ['coding.practice'] });
    if (p.kind === 'python' && !pythonAvailable()) throw new AppError(503, 'PYTHON_RUNTIME_MISSING', 'Python practice is not available on this server yet.');
    await syncPending(userId);
    const [stats, last, history] = await Promise.all([repo.attemptStats(userId, p.id), repo.lastCode(userId, p.id), repo.history(userId, p.id)]);
    const node = ctx.skills.get(p.skill_name);
    return {
      ...view(p), my_attempts: stats.attempts, solved: stats.passes > 0, last_code: last, history,
      graph: { consultation_id: consultationId, skill_status: node?.status ?? 'missing', level: node?.mastery.level ?? null },
    };
  }

  /** Fast feedback: the visible tests only, nothing stored. */
  async function run(userId, problemId, code) {
    checkCode(code);
    const p = await load(problemId);
    const out = await execute(p, code, p.tests.cases.filter((c) => c.visible));
    return { status: out.status, message: out.message ?? null, results: out.results, runtime_ms: out.runtimeMs };
  }

  /** Every test, hidden ones included. Stored, and a first pass is written to the knowledge graph. */
  async function submit(userId, problemId, code) {
    checkCode(code);
    const p = await load(problemId);
    const before = await repo.attemptStats(userId, p.id);
    const out = await execute(p, code, p.tests.cases);
    const passed = out.results.filter((r) => r.passed).length;
    const firstPass = out.status === 'passed' && before.passes === 0;

    const attempt = await repo.insertAttempt({
      userId, problemId: p.id, code, status: out.status, passed, total: out.results.length,
      results: out.results.map(({ name, visible, passed: ok, message }) => ({ name, visible, passed: ok, message })),
      runtimeMs: out.runtimeMs, graphSync: firstPass ? 'pending' : 'none',
    });
    if (firstPass) await syncPending(userId);

    const attemptNo = before.attempts + 1;
    const reveal = out.status === 'passed' || attemptNo >= 3;
    return {
      attempt_id: attempt.id, status: out.status, message: out.message ?? null, passed, total: out.results.length,
      results: out.results, runtime_ms: out.runtimeMs, attempt_no: attemptNo,
      evidence: firstPass ? { skill: p.skill_name, score: passScore(p.difficulty, attemptNo) } : null,
      explanation: reveal ? p.explanation : null,
      hints_unlocked: attemptNo >= 2,
    };
  }

  /** Write a new, execution-verified problem on demand (the graph picks what to practise if not given). */
  async function generate({ userId, kind = null, skill = null, difficulty = null, jdId = null }) {
    if (!generator) throw new AppError(503, 'GENERATION_UNAVAILABLE', 'Problem generation is not configured.');
    const ctx = await graph.consultGraph({ userId, purpose: 'coding.practice', jdId });
    const consultationId = graph.assertGraphContext(ctx, { userId, purposes: ['coding.practice'] });

    let focus = null;
    if (!kind || !skill) {
      const f = ctx.focus.find((x) => KIND_FOR_SKILL[x.name] && (pythonAvailable() || KIND_FOR_SKILL[x.name] === 'sql'));
      if (f) {
        kind = kind || KIND_FOR_SKILL[f.name];
        skill = skill || (kind === 'sql' ? 'sql' : f.name);
        difficulty = difficulty || f.difficulty;
        focus = f.reason;
      }
    }
    kind = kind || 'sql';
    if (kind === 'python' && !pythonAvailable()) throw new AppError(503, 'PYTHON_RUNTIME_MISSING', 'Python practice is not available on this server yet.');
    skill = skill || (kind === 'sql' ? 'sql' : 'python');
    difficulty = difficulty || 'medium';

    const existing = (await repo.candidates({ userId, kind, skill, limit: 30 })).map((x) => x.title);
    let spec;
    try {
      spec = await generator.generate({ kind, skill, difficulty, focus, avoid: existing, userId });
    } catch (err) {
      log.warn?.({ err: err.message }, 'problem generation failed');
      throw new AppError(502, 'GENERATION_FAILED', 'Could not produce a verified problem right now. Please try another one or try again.');
    }
    const row = await repo.insert(spec);
    if (!row) throw new AppError(409, 'DUPLICATE_PROBLEM', 'That problem already exists. Try again for a different one.');
    return { consultation_id: consultationId, problem_id: row.id, title: row.title, kind, difficulty, skill };
  }

  // ── authored problems ──────────────────────────────────────────────────────────

  /** Build the stored tests for an authored SQL problem by RUNNING its reference query on each dataset. */
  async function buildSqlTests(seed) {
    const cases = [];
    for (const d of seed.datasets) {
      const out = await runSql({ setup: `${seed.schema}\n${d.data}`, query: seed.solution });
      if (!out.ok) throw new Error(`reference query fails on "${d.name}": ${out.error.message}`);
      cases.push({ name: d.name, visible: d.visible, data: d.data, expected: { columns: out.columns, rows: out.rows } });
    }
    return { ordered: seed.ordered, check_columns: seed.checkColumns, cases };
  }

  /** Does the reference solution pass its own tests? Returns an error string, or null. */
  async function verifyAuthored(spec) {
    if (spec.kind === 'sql') return null; // expected values were computed from the reference itself
    if (!pythonAvailable()) return 'the Python runner is not installed, so the reference cannot be checked yet';
    const out = await runPython({ code: spec.referenceSolution, entrypoint: spec.entrypoint, cases: spec.tests.cases.map((c) => ({ args: c.args })) });
    if (out.loadError) return `the reference solution does not load: ${out.loadError}`;
    const bad = spec.tests.cases.filter((c, i) => {
      const r = out.results.find((x) => x.i === i);
      return !r || !r.ok || !comparePython(r.value, c.expected, { mode: spec.tests.mode }).passed;
    });
    return bad.length ? `the reference solution fails ${bad.length} of its own tests` : null;
  }

  /** Idempotent: add or refresh the hand-written problems. A problem is only 'active' once its reference is verified. */
  async function seedAuthored({ sql, python }) {
    const summary = { added: 0, updated: 0, unchanged: 0, drafts: 0, rejected: [] };
    const specs = [];
    for (const s of sql) {
      try {
        specs.push({ kind: 'sql', slug: s.slug, skill: s.skill, difficulty: s.difficulty, title: s.title, statement: s.statement, starterCode: '-- Write your query here\nSELECT ',
          schemaSql: s.schema, referenceSolution: s.solution, tests: await buildSqlTests(s), hints: s.hints, explanation: s.explanation });
      } catch (err) {
        summary.rejected.push(`${s.slug}: ${err.message}`);
      }
    }
    for (const s of python) {
      specs.push({ kind: 'python', slug: s.slug, skill: s.skill, difficulty: s.difficulty, title: s.title, statement: s.statement, starterCode: s.starter, entrypoint: s.entrypoint,
        referenceSolution: s.solution, tests: { mode: s.mode, cases: s.cases.map((c, i) => ({ name: `Example ${i + 1}`, visible: c.visible, args: c.args, expected: c.expected })) }, hints: s.hints, explanation: s.explanation });
    }

    for (const spec of specs) {
      const problem = { ...spec, source: 'authored', textHash: textHash(spec.statement) };
      const problemWithHash = { ...problem, testsHash: textHash(JSON.stringify(spec.tests) + spec.referenceSolution) };
      const existing = await repo.findBySlug(spec.slug);
      const same = existing && existing.verification?.tests_hash === problemWithHash.testsHash && existing.text_hash === problem.textHash;
      if (same && existing.status !== 'draft') {
        summary.unchanged += 1;
        continue;
      }
      const problem_error = await verifyAuthored(spec);
      const verified = !problem_error;
      const status = verified ? 'active' : problem_error.includes('not installed') ? 'draft' : 'retired';
      if (!verified && status === 'retired') summary.rejected.push(`${spec.slug}: ${problem_error}`);
      if (status === 'draft') summary.drafts += 1;
      const record = { ...problem, status, verification: { verified_at: verified ? new Date().toISOString() : null, tests_hash: problemWithHash.testsHash, runtime: spec.kind === 'sql' ? 'sqlite-wasm' : 'cpython-wasi', note: problem_error } };
      if (existing) {
        await repo.update(existing.id, record);
        summary.updated += 1;
      } else {
        await repo.insert(record);
        summary.added += 1;
      }
    }
    return summary;
  }

  return { catalogue, recommend, get, run, submit, generate, seedAuthored, execute, view, passScore, KIND_FOR_SKILL };
}

module.exports = { createCodingService, passScore, KIND_FOR_SKILL };
