// The assessment engine end to end: real PostgreSQL + real Express app + real engine/grader/bank.
// Neo4j reads and the LLM are stubbed so behaviour is deterministic and observable.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createRequire } from 'node:module';
import request from 'supertest';
import { startEmbeddedPg, migrate } from '../helpers/embeddedPg.js';

const require = createRequire(import.meta.url);

let server;
let ok = false;
let app;
let pool;
let m;
let fixture;
let graphDown = false;
let llmDown = false;
let gradeCalls = 0;
let questionSeq = 0;

const stubModule = (rel, exports) => {
  const id = require.resolve(rel);
  require.cache[id] = { id, filename: id, loaded: true, exports };
};
const daysAgo = (n) => new Date(Date.now() - n * 86_400_000).toISOString();

const freshFixture = () => ({
  user: { name: 'Ada' },
  target: { roleTitle: 'Backend Engineer', seniority: 'senior' },
  required: [
    { name: 'kubernetes', display: 'Kubernetes', category: 'devops', importance: 'must_have' },
    { name: 'node.js', display: 'Node.js', category: 'framework', importance: 'must_have' },
    { name: 'postgresql', display: 'PostgreSQL', category: 'database', importance: 'must_have' },
    { name: 'go', display: 'Go', category: 'language', importance: 'nice_to_have' },
  ],
  claimed: [
    { name: 'node.js', display: 'Node.js', years: 4 },
    { name: 'postgresql', display: 'PostgreSQL', years: 3 },
    { name: 'python', display: 'Python', years: 6 },
  ],
  selfRated: [],
  demonstrated: [],
  evidence: [],
  prerequisites: [],
});

beforeAll(async () => {
  try {
    server = await startEmbeddedPg();
    Object.assign(process.env, server.env);
    await migrate(server.databaseUrl, 'up');

    stubModule('../../src/graph/queries.js', {
      fetchRows: async (userId, jdId) => {
        if (graphDown) throw new Error('ServiceUnavailable');
        return { ...fixture, target: jdId ? fixture.target : null, required: jdId ? fixture.required : [] };
      },
      writeSelfRatings: async () => {}, writeUserGoals: async () => {}, setTarget: async () => {}, syncOntology: async () => {},
    });
    const fakeSession = { run: async () => ({ records: [] }), executeWrite: async (fn) => fn({ run: async () => ({ records: [] }) }), close: async () => {} };
    stubModule('../../src/db/neo4j.js', { driver: { session: () => fakeSession }, testConnection: async () => {}, close: async () => {} });

    stubModule('../../src/llm/index.js', {
      generateJson: async ({ purpose, prompt, schema }) => {
        const { AppError } = require('../../src/lib/errors.js');
        if (purpose === 'question.write_ungrounded') {
          const [, skill, format, difficulty] = /Skill: (.+)\nFormat: (\w+)\nDifficulty: (\w+)/.exec(prompt);
          const mc = format === 'multiple_choice';
          return {
            data: schema.parse({
              question_text: `(${++questionSeq}) Explain a core ${difficulty} concept of ${skill} in practice?`,
              options: mc ? ['Alpha', 'Beta', 'Gamma', 'Delta'] : null,
              correct_answer: mc ? 'Beta' : `A good answer about ${skill} covers the fundamentals and the trade-offs.`,
              explanation: 'because the reference says so',
              key_points: mc ? null : [`explains the fundamentals of ${skill}`, 'discusses trade-offs'],
            }),
          };
        }
        if (purpose === 'answer.grade') {
          gradeCalls += 1;
          if (llmDown) throw new AppError(502, 'LLM_ERROR', 'The AI service failed to respond.');
          const n = [...prompt.matchAll(/^ {2}(\d+)\. /gm)].length;
          const answer = /<<<CANDIDATE_ANSWER\n([\s\S]*?)\nCANDIDATE_ANSWER>>>/.exec(prompt)[1];
          const statuses = Array.from({ length: n }, (_, i) =>
            answer.includes('GOOD') ? 'yes' : answer.includes('MEH') ? (i % 2 === 0 ? 'yes' : 'no') : 'no'
          );
          return {
            data: schema.parse({
              criteria: statuses.map((status, index) => ({ index, status, evidence: status === 'no' ? '' : 'quoted' })),
              contradictions: answer.includes('WRONG') ? ['says something false'] : [],
              feedback: 'Cover the trade-offs as well.',
            }),
          };
        }
        throw new Error(`unexpected llm purpose ${purpose}`);
      },
    });

    app = require('../../src/app.js');
    require('../../src/workers/handlers.js'); // as server.js does: background jobs run inline
    pool = require('../../src/db/postgres.js').pool;
    m = {
      users: require('../../src/models/user.js'),
      auth: require('../../src/services/auth.js'),
      assess: require('../../src/assessment/index.js'),
      repo: require('../../src/models/assessment.js'),
    };
    ok = true;
  } catch (err) {
    process.stderr.write(`[integration] assessment setup failed â€” skipping: ${err.stack || err.message}\n`);
  }
}, 120_000);

afterAll(async () => {
  await pool?.end().catch(() => {});
  await server?.stop();
});

beforeEach(() => {
  fixture = freshFixture();
  graphDown = false;
  llmDown = false;
  gradeCalls = 0;
});

const itDb = (name, fn) => it(name, async (ctx) => (ok ? fn(ctx) : ctx.skip()), 45_000);

let n = 0;
async function newUser() {
  const user = await m.users.create({ email: `a${++n}-${Date.now()}@x.com`, name: 'T', passwordHash: 'h' });
  const { rows: r } = await pool.query(
    "INSERT INTO resumes (user_id, original_filename, status, structured_data, graph_ingested, graph_ingested_at) VALUES ($1,'cv.pdf','parsed','{}'::jsonb,true,NOW()) RETURNING id",
    [user.id]
  );
  const { rows: j } = await pool.query(
    "INSERT INTO job_descriptions (user_id, resume_id, raw_text, role_title, structured_data, status) VALUES ($1,$2,$3,'Backend Engineer','{}'::jsonb,'ready') RETURNING id",
    [user.id, r[0].id, 'x'.repeat(80)]
  );
  const token = m.auth.signAccessToken({ id: user.id, role: 'user' });
  return { user, resumeId: r[0].id, jdId: j[0].id, token };
}
const api = (method, url, token) => request(app)[method](url).set('Authorization', `Bearer ${token}`);
const generate = (u, body = {}) => api('post', '/api/test/generate', u.token).send({ jd_id: u.jdId, ...body });
const answer = (u, id, i, text) => api('post', `/api/test/${id}/answer`, u.token).send({ question_index: i, user_answer: text });
const consultCount = async (userId, refId) =>
  (await pool.query("SELECT count(*)::int AS n FROM graph_consultations WHERE user_id = $1 AND purpose = 'question.generate' AND ($2::uuid IS NULL OR ref_id = $2)", [userId, refId ?? null])).rows[0].n;

describe('modes and validation', () => {
  itDb('lists every mode with its rules', async () => {
    const u = await newUser();
    const res = await api('get', '/api/test/modes', u.token);
    expect(res.status).toBe(200);
    expect(res.body.data.map((x) => x.id)).toEqual(['quiz', 'test', 'exam', 'adaptive', 'review']);
    expect(JSON.stringify(res.body.data)).not.toMatch(/timed|time_limit/); // no mode is timed
  });

  itDb('rejects bad requests clearly', async () => {
    const u = await newUser();
    expect((await generate(u, { mode: 'marathon' })).status).toBe(422);
    const range = await generate(u, { mode: 'quiz', count: 99 });
    expect(range.status).toBe(422);
    expect(range.body.error.code).toBe('INVALID_COUNT');
    const unknown = await generate(u, { mode: 'quiz', skills: ['cobol'] });
    expect(unknown.body.error.code).toBe('UNKNOWN_SKILL');
    expect((await generate(u, { mode: 'quiz', skills: ['kubernetes', 'node.js', 'go'] })).body.error.code).toBe('TOO_MANY_SKILLS');
    expect((await api('post', '/api/test/generate', u.token).send({})).status).toBe(422); // jd_id required
  });

  itDb('every mode consults the knowledge graph first, and none works when it is down', async () => {
    const u = await newUser();
    for (const mode of ['quiz', 'test', 'exam', 'adaptive']) {
      const before = await consultCount(u.user.id);
      const res = await generate(u, { mode });
      expect(res.status, `${mode}: ${JSON.stringify(res.body)}`).toBe(201);
      expect(await consultCount(u.user.id)).toBe(before + 1);
      expect(res.body.questions.every((q) => q.graph_basis?.reason)).toBe(true);
    }
    graphDown = true;
    for (const mode of ['quiz', 'test', 'exam', 'adaptive', 'review']) {
      const res = await generate(u, { mode });
      expect(res.status, mode).toBe(503);
      expect(res.body.error.code).toBe('GRAPH_UNAVAILABLE');
    }
  });
});

describe('quiz: instant feedback', () => {
  itDb('covers only the chosen skill and gives locked, explained feedback after each answer', async () => {
    const u = await newUser();
    const res = await generate(u, { mode: 'quiz', count: 4, skills: ['kubernetes'] });
    expect(res.status).toBe(201);
    expect(res.body.mode).toBe('quiz');
    expect(res.body.config).toMatchObject({ feedback: 'instant', count: 4 });
    expect(res.body.questions).toHaveLength(4);
    expect(new Set(res.body.questions.map((q) => q.skill))).toEqual(new Set(['Kubernetes']));
    const id = res.body.test_id;

    const mc = res.body.questions.find((q) => q.type === 'multiple_choice');
    await answer(u, id, mc.index, 'Alpha');
    const fb = await api('post', `/api/test/${id}/check/${mc.index}`, u.token).send({});
    expect(fb.status).toBe(200);
    expect(fb.body.data).toMatchObject({ score: 0, is_correct: false, correct_answer: 'Beta', explanation: 'because the reference says so' });

    // the answer is locked once checked; checking again returns the same result without re-grading
    const edit = await answer(u, id, mc.index, 'Beta');
    expect(edit.status).toBe(409);
    expect(edit.body.error.code).toBe('ANSWER_LOCKED');
    expect((await api('post', `/api/test/${id}/check/${mc.index}`, u.token).send({})).body.data.score).toBe(0);

    const sa = res.body.questions.find((q) => q.type === 'short_answer');
    if (sa) {
      const before = gradeCalls;
      const out = await api('post', `/api/test/${id}/check/${sa.index}`, u.token).send({ answer: 'GOOD answer covering everything' });
      expect(out.status).toBe(200);
      expect(out.body.data.score).toBe(10);
      expect(out.body.data.criteria.every((c) => c.status === 'yes')).toBe(true);
      expect(out.body.data.feedback).toBeTruthy();
      expect(gradeCalls).toBe(before + 1);
      await api('post', `/api/test/${id}/check/${sa.index}`, u.token).send({});
      expect(gradeCalls).toBe(before + 1); // not graded twice
    }

    const state = (await api('get', `/api/test/${id}`, u.token)).body.data;
    expect(state.checked).toContain(mc.index);
    expect(JSON.stringify(state)).not.toMatch(/correct_answer/);
  });

  itDb('standard tests and exams do not reveal answers early', async () => {
    const u = await newUser();
    for (const mode of ['test', 'exam']) {
      const t = await generate(u, { mode });
      const res = await api('post', `/api/test/${t.body.test_id}/check/0`, u.token).send({ answer: 'x' });
      expect(res.status, mode).toBe(403);
      expect(res.body.error.code).toBe('FEEDBACK_NOT_ALLOWED');
    }
  });
});

describe('answers', () => {
  itDb('validates answers, indexes and ownership', async () => {
    const u = await newUser();
    const t = await generate(u, { mode: 'test' });
    const id = t.body.test_id;
    const mc = t.body.questions.find((q) => q.type === 'multiple_choice');

    expect((await answer(u, id, mc.index, 'not an option')).status).toBe(422);
    expect((await answer(u, id, 99, 'x')).status).toBe(404);
    expect((await answer(u, id, mc.index, mc.options[0])).status).toBe(200);
    expect((await answer(u, id, mc.index, mc.options[1])).status).toBe(200); // editable until checked/submitted

    const other = await newUser();
    expect((await answer(other, id, mc.index, mc.options[0])).status).toBe(404);
    expect((await api('get', `/api/test/${id}`, other.token)).status).toBe(404);
    expect((await api('post', `/api/test/${id}/submit`, other.token)).status).toBe(404);
  });
});

describe('submit, rubric grading and results', () => {
  itDb('grades the whole assessment: deterministic MC, rubric short answers, zero for unanswered', async () => {
    const u = await newUser();
    const t = await generate(u, { mode: 'test' });
    const id = t.body.test_id;
    const qs = t.body.questions;
    const mc = qs.filter((q) => q.type === 'multiple_choice');
    const sa = qs.filter((q) => q.type === 'short_answer');
    expect(mc.length).toBeGreaterThan(0);
    expect(sa.length).toBeGreaterThan(1);

    await answer(u, id, mc[0].index, 'Beta'); // correct
    await answer(u, id, sa[0].index, 'GOOD answer with everything');
    await answer(u, id, sa[1].index, 'MEH answer, half right'); // borderline â†’ second opinion
    // everything else unanswered

    const res = await api('post', `/api/test/${id}/submit`, u.token);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('completed');
    expect(res.body.question_scores).toHaveLength(qs.length);

    const byIdx = Object.fromEntries(res.body.question_scores.map((s) => [s.question_index, s]));
    expect(byIdx[mc[0].index]).toMatchObject({ score: 10, graded_by: 'deterministic' });
    expect(byIdx[sa[0].index]).toMatchObject({ score: 10, graded_by: 'llm' });
    expect(byIdx[sa[1].index].graded_by).toBe('llm-x2');
    expect(byIdx[sa[1].index].criteria.length).toBeGreaterThan(0);
    for (const q of qs.filter((x) => ![mc[0].index, sa[0].index, sa[1].index].includes(x.index))) {
      expect(byIdx[q.index], `unanswered Q${q.index}`).toMatchObject({ score: 0, graded_by: 'deterministic' });
    }
    // unanswered short answers cost no LLM calls: 1 pass (GOOD) + 2 passes (MEH)
    expect(gradeCalls).toBe(3);

    expect(res.body.per_skill.length).toBeGreaterThan(0);
    expect(res.body.answers_scored).toHaveLength(qs.length);
    expect(res.body.graph.consultation_id).toBeTruthy();
    expect(res.body.overall_score).toBeGreaterThan(0);

    // idempotent
    const again = await api('post', `/api/test/${id}/submit`, u.token);
    expect(again.body.message).toBe('Already scored');
    expect(gradeCalls).toBe(3);

    const results = await api('get', `/api/test/${id}/results`, u.token);
    expect(results.status).toBe(200);
    expect(results.body.data.question_scores).toHaveLength(qs.length);
  });

  itDb('multiple choice is graded against the options the candidate saw, even if the bank question changes meanwhile', async () => {
    const u = await newUser();
    const t = await generate(u, { mode: 'test' });
    const id = t.body.test_id;
    const mc = t.body.questions.find((q) => q.type === 'multiple_choice');
    // a moderator edits the bank question while the test is open (restored after: the bank is shared by other tests)
    const before = (await pool.query('SELECT options, correct_answer FROM questions WHERE id = $1', [mc.question_id])).rows[0];
    await pool.query("UPDATE questions SET options = '[\"One\",\"Two\",\"Three\",\"Four\"]'::jsonb, correct_answer = 'Two' WHERE id = $1", [mc.question_id]);
    try {
      await answer(u, id, mc.index, 'Beta'); // correct for the options shown
      const res = await api('post', `/api/test/${id}/submit`, u.token);
      const scored = res.body.question_scores.find((s) => s.question_index === mc.index);
      expect(scored).toMatchObject({ score: 10, graded_by: 'deterministic' });
    } finally {
      await pool.query('UPDATE questions SET options = $2::jsonb, correct_answer = $3 WHERE id = $1', [mc.question_id, JSON.stringify(before.options), before.correct_answer]);
    }
  });

  itDb('a grader outage fails the submit, keeps the test open, fabricates nothing, and a retry finishes without re-grading', async () => {
    const u = await newUser();
    const t = await generate(u, { mode: 'test' });
    const id = t.body.test_id;
    const sa = t.body.questions.filter((q) => q.type === 'short_answer');
    await answer(u, id, sa[0].index, 'GOOD answer');
    await answer(u, id, sa[1].index, 'GOOD answer too');

    llmDown = true;
    const failed = await api('post', `/api/test/${id}/submit`, u.token);
    expect(failed.status).toBe(502);
    const row = (await pool.query('SELECT status FROM tests WHERE id = $1', [id])).rows[0];
    expect(row.status).toBe('in_progress');
    const saved = (await pool.query("SELECT question_index FROM test_scores WHERE test_id = $1 AND graded_by = 'llm'", [id])).rows;
    expect(saved).toHaveLength(0); // no LLM-derived score was invented

    llmDown = false;
    const before = gradeCalls;
    const ok2 = await api('post', `/api/test/${id}/submit`, u.token);
    expect(ok2.status).toBe(200);
    expect(gradeCalls - before).toBe(2); // each answered short answer graded once
  });

  itDb('results are refused while an untimed assessment is still open', async () => {
    const u = await newUser();
    const t = await generate(u, { mode: 'test' });
    const res = await api('get', `/api/test/${t.body.test_id}/results`, u.token);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('TEST_IN_PROGRESS');
  });

  itDb('answers are refused after submission', async () => {
    const u = await newUser();
    const t = await generate(u, { mode: 'test' });
    await api('post', `/api/test/${t.body.test_id}/submit`, u.token);
    const res = await answer(u, t.body.test_id, 0, t.body.questions[0].options?.[0] ?? 'x');
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('TEST_COMPLETED');
  });
});

describe('exam: full-length, no feedback, no clock', () => {
  itDb('has no time limit or expiry, and accepts answers whenever the user is ready', async () => {
    const u = await newUser();
    const t = await generate(u, { mode: 'exam', count: 12 });
    expect(t.status).toBe(201);
    expect(t.body.questions).toHaveLength(12);
    expect(t.body.config.feedback).toBe('end');
    // nothing about time anywhere in the payload
    expect(JSON.stringify(t.body)).not.toMatch(/time_limit|expires_at|remaining_seconds|deadline/);
    const cols = (await pool.query("SELECT column_name FROM information_schema.columns WHERE table_name = 'tests'")).rows.map((r) => r.column_name);
    expect(cols).not.toEqual(expect.arrayContaining(['expires_at']));
    expect(cols).not.toEqual(expect.arrayContaining(['time_limit_seconds']));

    const id = t.body.test_id;
    const mc = t.body.questions.find((q) => q.type === 'multiple_choice');
    // however long it has been open, answers are accepted and results wait for the user
    await pool.query("UPDATE tests SET created_at = NOW() - interval '3 days', started_at = NOW() - interval '3 days' WHERE id = $1", [id]);
    expect((await answer(u, id, mc.index, mc.options[0])).status).toBe(200);
    const state = (await api('get', `/api/test/${id}`, u.token)).body.data;
    expect(state.status).toBe('in_progress');
    expect(state).not.toHaveProperty('expired');
    expect(state).not.toHaveProperty('remaining_seconds');

    const early = await api('get', `/api/test/${id}/results`, u.token);
    expect(early.status).toBe(409); // never auto-finalised
    expect(early.body.error.code).toBe('TEST_IN_PROGRESS');
    expect((await api('post', `/api/test/${id}/submit`, u.token)).status).toBe(200);
  });

  itDb('does not reveal answers early', async () => {
    const u = await newUser();
    const t = await generate(u, { mode: 'exam', count: 12 });
    const res = await api('post', `/api/test/${t.body.test_id}/check/0`, u.token).send({ answer: 'x' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FEEDBACK_NOT_ALLOWED');
  });

  itDb('records focus-loss and paste events (informational), bounded, and only while open', async () => {
    const u = await newUser();
    const t = await generate(u, { mode: 'exam', count: 12 });
    const id = t.body.test_id;
    for (const type of ['blur', 'blur', 'hidden', 'paste']) {
      expect((await api('post', `/api/test/${id}/events`, u.token).send({ type, question_index: 1 })).status).toBe(202);
    }
    expect((await api('post', `/api/test/${id}/events`, u.token).send({ type: 'teleport' })).status).toBe(422);

    const done = await api('post', `/api/test/${id}/submit`, u.token);
    expect(done.body.integrity).toMatchObject({ blur: 2, hidden: 1, paste: 1 });
    expect(done.body).not.toHaveProperty('time_spent_seconds');
    const after = await api('post', `/api/test/${id}/events`, u.token).send({ type: 'blur' });
    expect(after.body.data.recorded).toBe(false);
  });
});

describe('adaptive', () => {
  itDb('serves one question at a time, never skips ahead, and consults the graph for every new question', async () => {
    const u = await newUser();
    const t = await generate(u, { mode: 'adaptive' });
    expect(t.status).toBe(201);
    expect(t.body.questions).toHaveLength(1);
    const id = t.body.test_id;
    expect(t.body.questions[0].graph_basis.adaptive).toBe(true);

    // unanswered â†’ the same question comes back
    const again = await api('post', `/api/test/${id}/next`, u.token);
    expect(again.body.data).toMatchObject({ done: false, repeated: true });
    expect(again.body.data.question.question_id).toBe(t.body.questions[0].question_id);

    const seen = new Set([t.body.questions[0].question_id]);
    let served = 1;
    let last = t.body.questions[0];
    let doneReason = null;
    for (let i = 0; i < 30 && !doneReason; i++) {
      await answer(u, id, last.index, last.type === 'multiple_choice' ? 'Beta' : 'GOOD answer');
      const before = await consultCount(u.user.id, id);
      const next = await api('post', `/api/test/${id}/next`, u.token);
      expect(next.status).toBe(200);
      expect(await consultCount(u.user.id, id)).toBe(before + 1); // graph consulted for the decision/question
      if (next.body.data.done) {
        doneReason = next.body.data.reason;
        break;
      }
      last = next.body.data.question;
      expect(last.index).toBe(served);
      expect(seen.has(last.question_id)).toBe(false); // never the same question twice
      seen.add(last.question_id);
      served += 1;
    }
    expect(['limit', 'confident', 'exhausted']).toContain(doneReason);
    expect(served).toBeLessThanOrEqual(12);
    if (doneReason === 'confident') expect(served).toBeGreaterThanOrEqual(5);

    const res = await api('post', `/api/test/${id}/submit`, u.token);
    expect(res.status).toBe(200);
    expect(res.body.question_scores).toHaveLength(served); // every served question is scored
    expect(res.body.mode).toBe('adaptive');
  });

  itDb('adapts: strong answers move to harder questions, weak answers to easier ones', async () => {
    const run = async (good) => {
      const u = await newUser();
      fixture = freshFixture();
      fixture.required = [{ name: 'kubernetes', display: 'Kubernetes', importance: 'must_have' }];
      fixture.claimed = [];
      const t = await generate(u, { mode: 'adaptive' });
      const id = t.body.test_id;
      let last = t.body.questions[0];
      const difficulties = [last.difficulty];
      for (let i = 0; i < 3; i++) {
        await answer(u, id, last.index, last.type === 'multiple_choice' ? (good ? 'Beta' : 'Alpha') : good ? 'GOOD answer' : 'nope');
        const next = await api('post', `/api/test/${id}/next`, u.token);
        if (next.body.data.done) break;
        last = next.body.data.question;
        difficulties.push(last.difficulty);
      }
      return difficulties;
    };
    const order = ['easy', 'medium', 'hard'];
    const strong = await run(true);
    const weak = await run(false);
    const avg = (d) => d.reduce((a, x) => a + order.indexOf(x), 0) / d.length;
    expect(avg(strong.slice(1))).toBeGreaterThan(avg(weak.slice(1)));
  });

  itDb('concurrent "next" calls append exactly one question', async () => {
    const u = await newUser();
    const t = await generate(u, { mode: 'adaptive' });
    const id = t.body.test_id;
    await answer(u, id, 0, t.body.questions[0].type === 'multiple_choice' ? 'Beta' : 'GOOD');
    const [a, b, c] = await Promise.all([1, 2, 3].map(() => api('post', `/api/test/${id}/next`, u.token)));
    for (const r of [a, b, c]) expect(r.status).toBe(200);
    const len = (await pool.query('SELECT jsonb_array_length(questions) AS n FROM tests WHERE id = $1', [id])).rows[0].n;
    expect(len).toBe(2);
    const ids = [a, b, c].map((r) => r.body.data.question?.question_id).filter(Boolean);
    expect(new Set(ids).size).toBe(1); // everyone was served the same new question
  });

  itDb('is only available for adaptive assessments', async () => {
    const u = await newUser();
    const t = await generate(u, { mode: 'test' });
    const res = await api('post', `/api/test/${t.body.test_id}/next`, u.token);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('NOT_ADAPTIVE');
  });
});

describe('review: spaced repetition', () => {
  itDb('has nothing to review at first', async () => {
    const u = await newUser();
    const res = await generate(u, { mode: 'review' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('NOTHING_DUE');
    const sum = await api('get', '/api/review/summary', u.token);
    expect(sum.body.data).toMatchObject({ scheduled: 0, due: 0 });
  });

  itDb('schedules missed questions, brings them back when due, and lengthens the gap after success', async () => {
    const u = await newUser();
    const t = await generate(u, { mode: 'test' });
    const id = t.body.test_id;
    for (const q of t.body.questions.filter((x) => x.type === 'multiple_choice')) await answer(u, id, q.index, 'Alpha'); // wrong
    await api('post', `/api/test/${id}/submit`, u.token); // everything missed â†’ 0

    const total = t.body.questions.length;
    let sum = (await api('get', '/api/review/summary', u.token)).body.data;
    expect(sum.scheduled).toBe(total);
    expect(sum.due).toBe(0); // due tomorrow, not now
    expect((await generate(u, { mode: 'review' })).body.error.code).toBe('NOTHING_DUE');

    // time passes
    await pool.query("UPDATE review_items SET due_at = NOW() - interval '1 hour' WHERE user_id = $1", [u.user.id]);
    sum = (await api('get', '/api/review/summary', u.token)).body.data;
    expect(sum.due).toBe(total);
    expect(sum.by_skill.length).toBeGreaterThan(0);

    const before = await consultCount(u.user.id);
    const rev = await generate(u, { mode: 'review', count: 3 });
    expect(rev.status).toBe(201);
    expect(await consultCount(u.user.id)).toBe(before + 1); // review questions are asked via the graph too
    expect(rev.body.config.feedback).toBe('instant');
    expect(rev.body.questions).toHaveLength(3);
    const originals = new Set(t.body.questions.map((q) => q.question_id));
    for (const q of rev.body.questions) {
      expect(originals.has(q.question_id)).toBe(true); // the very questions that were missed
      expect(q.graph_basis.review).toBe(true);
    }

    // answer one correctly (multiple choice), the rest wrongly
    const rid = rev.body.test_id;
    const target = rev.body.questions.find((q) => q.type === 'multiple_choice');
    if (target) {
      await answer(u, rid, target.index, 'Beta');
      const fb = await api('post', `/api/test/${rid}/check/${target.index}`, u.token).send({});
      expect(fb.body.data.score).toBe(10);
    }
    await api('post', `/api/test/${rid}/submit`, u.token);

    if (target) {
      const item = (await pool.query('SELECT * FROM review_items WHERE user_id = $1 AND question_id = $2', [u.user.id, target.question_id])).rows[0];
      expect(item.repetitions).toBe(1);
      expect(Number(item.interval_days)).toBe(3);
      expect(new Date(item.due_at) - Date.now()).toBeGreaterThan(2.5 * 86_400_000);
    }
    const missed = rev.body.questions.find((q) => q !== target);
    const stillMissed = (await pool.query('SELECT * FROM review_items WHERE user_id = $1 AND question_id = $2', [u.user.id, missed.question_id])).rows[0];
    expect(stillMissed.repetitions).toBe(0); // a lapse resets
    expect(Number(stillMissed.interval_days)).toBe(1);
  });

  itDb('questions that were answered correctly the first time are never scheduled', async () => {
    const u = await newUser();
    const t = await generate(u, { mode: 'quiz', count: 3, skills: ['postgresql'] });
    const id = t.body.test_id;
    for (const q of t.body.questions) {
      if (q.type === 'multiple_choice') await answer(u, id, q.index, 'Beta');
      else await answer(u, id, q.index, 'GOOD answer');
    }
    await api('post', `/api/test/${id}/submit`, u.token);
    expect((await api('get', '/api/review/summary', u.token)).body.data.scheduled).toBe(0);
  });
});

describe('prepare: the first test is written in the background', () => {
  const prepareStatus = (u, jdId = u.jdId) => api('get', `/api/test/prepare?jd_id=${jdId}`, u.token);
  const bankSize = async () => (await pool.query('SELECT count(*)::int AS n FROM questions')).rows[0].n;
  async function waitForJob(u) {
    for (let i = 0; i < 150; i++) {
      const { body } = await prepareStatus(u);
      if (body.data.status === 'succeeded' || body.data.status === 'failed') return body.data;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('prewarm job did not finish');
  }

  itDb('writes the whole default test ahead of time, after consulting the graph, so the test needs no new questions', async () => {
    const u = await newUser();
    expect((await prepareStatus(u)).body.data).toMatchObject({ status: 'none', job_id: null });

    const consultsBefore = await consultCount(u.user.id);
    const started = await api('post', '/api/test/prepare', u.token).send({ jd_id: u.jdId });
    expect(started.status).toBe(202);
    expect(['queued', 'running']).toContain(started.body.data.status);

    const done = await waitForJob(u);
    expect(done.status).toBe('succeeded');
    expect(done.result).toMatchObject({ planned: 10, ready: 10, failed: 0 });
    expect(await consultCount(u.user.id)).toBeGreaterThan(consultsBefore);

    // The test itself is now served entirely from the bank.
    const before = await bankSize();
    const res = await generate(u);
    expect(res.status).toBe(201);
    expect(res.body.questions).toHaveLength(10);
    expect(await bankSize()).toBe(before);
  });

  itDb('does not start a second job while one is running', async () => {
    const u = await newUser();
    const a = await api('post', '/api/test/prepare', u.token).send({ jd_id: u.jdId });
    const b = await api('post', '/api/test/prepare', u.token).send({ jd_id: u.jdId });
    expect(b.body.data.job_id).toBe(a.body.data.job_id);
    await waitForJob(u);
  });

  itDb('only for your own job descriptions', async () => {
    const u = await newUser();
    const other = await newUser();
    expect((await prepareStatus(u, other.jdId)).status).toBe(404);
    expect((await api('post', '/api/test/prepare', u.token).send({ jd_id: other.jdId })).status).toBe(404);
    expect((await api('post', '/api/test/prepare', u.token).send({ jd_id: 'nope' })).status).toBe(422);
  });
});
