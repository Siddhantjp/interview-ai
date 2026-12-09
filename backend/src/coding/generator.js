'use strict';

/**
 * Writing NEW practice problems with the LLM, then refusing to serve any that have not been proven by
 * running them:
 *   - the reference solution must pass every test (so the expected answers are right);
 *   - every deliberately buggy solution must FAIL at least one test (so the tests really discriminate);
 *   - SQL: the reference query must run on every dataset, return data on at least one, and not give the same
 *     answer on all of them (so the datasets actually exercise the query).
 * The LLM supplies the ideas; execution decides.
 */

const { z } = require('zod');
const { compareSql, comparePython } = require('./compare');
const { textHash } = require('../models/coding');

const hint = z.string().trim().min(5).max(300);

const PythonSpec = z.object({
  title: z.string().trim().min(3).max(80),
  statement: z.string().trim().min(40).max(1800),
  entrypoint: z.string().regex(/^[a-z_][a-z0-9_]{1,40}$/),
  starter_code: z.string().trim().min(10).max(600),
  reference_solution: z.string().trim().min(20).max(3000),
  compare: z.enum(['exact', 'unordered', 'unordered_nested']).default('exact'),
  tests: z.array(z.object({ args: z.array(z.any()).max(6), expected: z.any() })).min(6).max(14),
  buggy_solutions: z.array(z.string().trim().min(10).max(3000)).min(1).max(3),
  hints: z.array(hint).min(2).max(3),
  explanation: z.string().trim().min(40).max(1500),
});

const SqlSpec = z.object({
  title: z.string().trim().min(3).max(80),
  statement: z.string().trim().min(40).max(1800),
  schema_sql: z.string().trim().min(20).max(1500),
  datasets: z.array(z.object({ name: z.string().trim().min(2).max(60), data_sql: z.string().max(4000) })).min(3).max(5),
  reference_solution: z.string().trim().min(10).max(2000),
  ordered: z.boolean().default(false),
  buggy_solutions: z.array(z.string().trim().min(10).max(2000)).min(1).max(3),
  hints: z.array(hint).min(2).max(3),
  explanation: z.string().trim().min(40).max(1500),
});

const SYSTEM = `You write coding-interview practice problems that are checked by really running code. Be precise: the reference solution must be correct, and every expected value must be exactly what it returns.
Rules:
- One clear problem with unambiguous requirements, including tie-breaking and edge cases. No randomness, no I/O, no external libraries.
- Test cases: a few simple ones, then edge cases (empty input, single element, duplicates, negatives, large-ish input) and cases that catch common wrong approaches.
- "buggy_solutions" are plausible WRONG attempts a candidate might make (off-by-one, ignoring an edge case, wrong tie-break). Each must really be wrong on at least one of your test cases.
- Return ONLY the JSON object described.`;

const PY_SHAPE = `{"title":"...","statement":"markdown, with one example","entrypoint":"snake_case_function","starter_code":"def f(...):\\n    pass\\n","compare":"exact|unordered|unordered_nested","reference_solution":"def f(...): ...","tests":[{"args":[...],"expected":...}],"buggy_solutions":["def f(...): ..."],"hints":["..",".."],"explanation":"..."}`;
const SQL_SHAPE = `{"title":"...","statement":"markdown stating the exact output columns and ordering","schema_sql":"CREATE TABLE ...;","datasets":[{"name":"example","data_sql":"INSERT INTO ... VALUES ...;"},{"name":"edge case","data_sql":"..."}],"reference_solution":"SELECT ...","ordered":true,"buggy_solutions":["SELECT ..."],"hints":["..",".."],"explanation":".."}`;

function buildPrompt({ kind, skill, difficulty, focus, avoid }) {
  const lines = [
    kind === 'python'
      ? `Write a Python function problem about "${skill}" at ${difficulty} difficulty. Arguments and return values must be JSON-serialisable (numbers, strings, booleans, lists, dicts, null).`
      : `Write a SQL (SQLite dialect) query problem about "${skill}" at ${difficulty} difficulty. The candidate writes one SELECT. Provide 3 to 5 datasets for the same schema: an example first, then edge cases (empty table, NULLs, ties, duplicates).`,
  ];
  if (focus) lines.push(`The candidate needs to practise: ${focus}`);
  if (avoid?.length) lines.push(`Do NOT repeat these existing problems: ${avoid.slice(0, 12).join('; ')}`);
  lines.push('', `JSON shape: ${kind === 'python' ? PY_SHAPE : SQL_SHAPE}`);
  return lines.join('\n');
}

function createGenerator({ gateway, model, runSql, runPython, log = console }) {
  // ── Python ───────────────────────────────────────────────────────────────────
  async function verifyPython(spec) {
    const cases = spec.tests.map((t) => ({ args: t.args }));
    const ref = await runPython({ code: spec.reference_solution, entrypoint: spec.entrypoint, cases });
    if (ref.loadError) return { ok: false, reason: `the reference solution does not load: ${ref.loadError}` };
    if (ref.timedOut || ref.results.length !== cases.length) return { ok: false, reason: 'the reference solution did not finish all the tests' };
    const wrong = ref.results.filter((r) => !r.ok || !comparePython(r.value, spec.tests[r.i].expected, { mode: spec.compare }).passed);
    if (wrong.length) return { ok: false, reason: `the reference solution disagrees with the expected values on test(s) ${wrong.map((w) => w.i + 1).join(', ')} (${wrong[0].ok ? 'got ' + JSON.stringify(wrong[0].value) : wrong[0].error}) - fix the expected values or the solution` };

    for (const [i, buggy] of spec.buggy_solutions.entries()) {
      const out = await runPython({ code: buggy, entrypoint: spec.entrypoint, cases });
      const passesAll = !out.loadError && !out.timedOut && out.results.length === cases.length &&
        out.results.every((r) => r.ok && comparePython(r.value, spec.tests[r.i].expected, { mode: spec.compare }).passed);
      if (passesAll) return { ok: false, reason: `buggy solution ${i + 1} passes every test, so the tests are too weak - add a case that catches it` };
    }
    return { ok: true, detail: { tests: cases.length, buggy_rejected: spec.buggy_solutions.length } };
  }

  // ── SQL ──────────────────────────────────────────────────────────────────────
  async function verifySql(original) {
    // A dataset the model wrote badly (a stray bracket in its INSERT) is dropped, as long as enough good ones remain.
    const expected = [];
    const datasets = [];
    let firstProblem = null;
    for (const d of original.datasets) {
      const out = await runSql({ setup: `${original.schema_sql}\n${d.data_sql}`, query: original.reference_solution });
      if (!out.ok) {
        firstProblem = firstProblem || `the reference query fails on dataset "${d.name}": ${out.error.message}`;
        continue;
      }
      expected.push({ columns: out.columns, rows: out.rows });
      datasets.push(d);
    }
    if (datasets.length < 3) return { ok: false, reason: firstProblem || 'fewer than 3 usable datasets' };
    const spec = { ...original, datasets };
    if (!expected.some((e) => e.rows.length > 0)) return { ok: false, reason: 'the reference query returns no rows on any dataset' };
    const keys = new Set(expected.map((e) => JSON.stringify(e.rows)));
    if (keys.size < 2) return { ok: false, reason: 'the reference query returns the same rows on every dataset, so the datasets do not exercise it' };

    for (const [i, buggy] of spec.buggy_solutions.entries()) {
      let differs = false;
      for (const [k, d] of spec.datasets.entries()) {
        const out = await runSql({ setup: `${spec.schema_sql}\n${d.data_sql}`, query: buggy });
        if (!out.ok || !compareSql(out, expected[k], { ordered: spec.ordered, checkColumns: true }).passed) differs = true;
      }
      if (!differs) return { ok: false, reason: `buggy query ${i + 1} gives the right answer on every dataset - add data that exposes it` };
    }
    return { ok: true, expected, datasets, detail: { datasets: datasets.length, dropped_datasets: original.datasets.length - datasets.length, buggy_rejected: spec.buggy_solutions.length } };
  }

  /**
   * @returns {Promise<object>} a problem ready for repo.insert (status 'active', verified)
   * @throws if no verified problem could be produced
   */
  async function generate({ kind, skill, difficulty, focus = null, avoid = [], userId = null, attempts = 4 }) {
    const schema = kind === 'python' ? PythonSpec : SqlSpec;
    let feedback = null;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const prompt = buildPrompt({ kind, skill, difficulty, focus, avoid }) + (feedback ? `\n\nYour previous attempt was rejected because ${feedback}. Fix that and return the complete JSON again.` : '');
      let spec;
      try {
        ({ data: spec } = await gateway.generateJson({
          model, purpose: 'coding.generate', promptVersion: 'coding-v1', schema, system: SYSTEM, prompt, temperature: 0.5, maxTokens: 3500, userId,
        }));
      } catch (err) {
        log.warn?.({ err: err.message, attempt }, 'problem generation call failed');
        feedback = err.details?.reason ? `it did not match the required JSON shape: ${err.details.reason}` : 'it was not valid JSON for the required shape';
        continue;
      }
      const verdict = kind === 'python' ? await verifyPython(spec) : await verifySql(spec);
      if (!verdict.ok) {
        log.info?.({ reason: verdict.reason, attempt, kind }, 'generated problem rejected');
        feedback = verdict.reason;
        continue;
      }
      const base = {
        kind, skill, difficulty, title: spec.title, statement: spec.statement, referenceSolution: spec.reference_solution,
        hints: spec.hints, explanation: spec.explanation, source: 'generated', status: 'active', textHash: textHash(spec.statement),
        verification: { verified_at: new Date().toISOString(), ...verdict.detail, runtime: kind === 'python' ? 'cpython-wasi' : 'sqlite-wasm', attempts: attempt },
      };
      if (kind === 'python') {
        return { ...base, entrypoint: spec.entrypoint, starterCode: spec.starter_code,
          tests: { mode: spec.compare, cases: spec.tests.map((t, i) => ({ name: `Test ${i + 1}`, visible: i < 3, args: t.args, expected: t.expected })) } };
      }
      return { ...base, schemaSql: spec.schema_sql, starterCode: '-- Write your query here\nSELECT ',
        tests: { ordered: spec.ordered, check_columns: true, cases: verdict.datasets.map((d, i) => ({ name: d.name, visible: i === 0, data: d.data_sql, expected: verdict.expected[i] })) } };
    }
    throw new Error(`could not produce a verified ${kind} problem (${feedback})`);
  }

  return { generate, verifyPython, verifySql, buildPrompt };
}

module.exports = { createGenerator, PythonSpec, SqlSpec };
