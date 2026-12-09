// Learning from real use, end to end on a real PostgreSQL: attempts, reports, retirement, restoration,
// observed difficulty, selection and the admin API.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createRequire } from 'node:module';
import request from 'supertest';
import { startEmbeddedPg, migrate } from '../helpers/embeddedPg.js';

const require = createRequire(import.meta.url);
let server;
let ok = false;
let pool;
let app;
let m;
let calibration;
let questions;
let sweeper;

beforeAll(async () => {
  try {
    server = await startEmbeddedPg();
    Object.assign(process.env, server.env);
    await migrate(server.databaseUrl, 'up');
    const id = require.resolve('../../src/db/neo4j.js');
    require.cache[id] = { id, filename: id, loaded: true, exports: { driver: { session: () => ({ run: async () => ({ records: [] }), executeWrite: async () => {}, close: async () => {} }) }, testConnection: async () => {}, close: async () => {} } };
    app = require('../../src/app.js');
    pool = require('../../src/db/postgres.js').pool;
    calibration = require('../../src/calibration');
    questions = require('../../src/models/question.js');
    sweeper = require('../../src/maintenance/sweeper.js');
    m = { users: require('../../src/models/user.js'), auth: require('../../src/services/auth.js') };
    ok = true;
  } catch (err) {
    process.stderr.write(`[integration] calibration setup failed — skipping: ${err.stack || err.message}\n`);
  }
}, 120_000);

afterAll(async () => {
  await pool?.end().catch(() => {});
  await server?.stop();
});

const itDb = (name, fn) => it(name, async (ctx) => (ok ? fn(ctx) : ctx.skip()), 60_000);

let n = 0;
const newUser = () => m.users.create({ email: `c${++n}-${Date.now()}@x.com`, name: 'T', passwordHash: 'h' });

async function newQuestion({ skill = 'go', difficulty = 'medium', text } = {}) {
  const t = text || `Question ${++n} about ${skill}`;
  const { rows } = await pool.query(
    `INSERT INTO questions (skill_name, type, difficulty, question_text, correct_answer, grounded, text_hash)
     VALUES ($1,'short_answer',$2,$3,'a',false,$4) RETURNING id`,
    [skill, difficulty, t, questions.textHash(t)]
  );
  return rows[0].id;
}

/**
 * A finished test for `user`: the bank question with `score`, plus three other answered questions at
 * `ability` (so the person's average elsewhere is `ability`).
 */
async function takeTest(user, qid, score, { ability = 5, blank = false, lowConfidence = false } = {}) {
  const items = [
    { index: 0, question_id: qid, difficulty: 'medium' },
    { index: 1 }, { index: 2 }, { index: 3 },
  ];
  const { rows } = await pool.query(
    `INSERT INTO tests (user_id, questions, correct_answers, status, mode) VALUES ($1,$2::jsonb,'[]'::jsonb,'completed','test') RETURNING id`,
    [user.id, JSON.stringify(items)]
  );
  const testId = rows[0].id;
  const rowsToInsert = [[0, score, lowConfidence, blank ? '' : 'my answer'], [1, ability, false, 'x'], [2, ability, false, 'x'], [3, ability, false, 'x']];
  for (const [idx, sc, lc, ans] of rowsToInsert) {
    await pool.query("INSERT INTO test_scores (test_id, question_index, skill, question_type, raw_score, low_confidence) VALUES ($1,$2,'go','short_answer',$3,$4)", [testId, idx, sc, lc]);
    await pool.query('INSERT INTO test_answers (test_id, question_index, user_answer) VALUES ($1,$2,$3)', [testId, idx, ans]);
  }
  return testId;
}

const row = async (id) => (await pool.query('SELECT * FROM questions WHERE id = $1', [id])).rows[0];
const report = async (qid, user, reason) => {
  await questions.report({ questionId: qid, userId: user.id, reason });
  return calibration.recalibrate([qid]);
};
const crowd = async (count) => Promise.all(Array.from({ length: count }, newUser));

describe('learning from answers', () => {
  itDb('records one attempt per answered question, once, relative to how the person did elsewhere', async () => {
    const q = await newQuestion();
    const u = await newUser();
    const testId = await takeTest(u, q, 8, { ability: 6 });
    expect((await calibration.recordAttempts(testId)).recorded).toBe(1);
    expect((await calibration.recordAttempts(testId)).recorded).toBe(0); // idempotent
    const a = (await pool.query('SELECT score, rest_avg FROM question_attempts WHERE question_id = $1', [q])).rows[0];
    expect(Number(a.score)).toBe(8);
    expect(Number(a.rest_avg)).toBe(6);
  });

  itDb('skips blank answers and ignores low-confidence grades in the statistics', async () => {
    const q = await newQuestion();
    const [a, b, c] = await crowd(3);
    await calibration.recordAttempts(await takeTest(a, q, 0, { blank: true }));
    await calibration.recordAttempts(await takeTest(b, q, 2, { lowConfidence: true }));
    await calibration.recordAttempts(await takeTest(c, q, 7));
    const all = (await pool.query('SELECT low_confidence FROM question_attempts WHERE question_id = $1', [q])).rows;
    expect(all).toHaveLength(2); // the blank answer is not evidence
    const [e] = await require('../../src/models/calibration.js').evidenceFor([q]);
    expect(e.attempts).toBe(1); // the low-confidence grade is kept but not counted
  });

  itDb('a question that is hard for everyone, strong or weak, is relabelled hard but kept', async () => {
    const q = await newQuestion({ difficulty: 'medium' });
    const users = await crowd(18);
    for (const [i, u] of users.entries()) {
      const ability = 4 + (i % 6); // 4..9
      await calibration.recordAttempts(await takeTest(u, q, Math.max(0, ability - 3), { ability }));
    }
    const r = await row(q);
    expect(r.status).toBe('active');
    expect(r.calibrated_difficulty).toBe('hard');
    expect(Number(r.discrimination)).toBeGreaterThan(0.9); // better candidates still do better on it
    expect(Number(r.relative_gap)).toBeLessThan(-0.1);
  });

  itDb('a question that strong candidates get wrong more than weak ones is flagged, with the evidence logged', async () => {
    const q = await newQuestion();
    const users = await crowd(24);
    for (const [i, u] of users.entries()) {
      const ability = 2 + (i % 8); // 2..9
      await calibration.recordAttempts(await takeTest(u, q, 10 - ability, { ability }));
    }
    const r = await row(q);
    expect(r.status).toBe('flagged');
    expect(r.status_source).toBe('stats');
    expect(r.status_reason).toMatch(/stronger candidates do worse/);
    const log = (await pool.query('SELECT * FROM question_moderation WHERE question_id = $1', [q])).rows;
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ from_status: 'active', to_status: 'flagged', source: 'stats' });
    expect(log[0].evidence.attempts).toBeGreaterThanOrEqual(20); // flagged as soon as a correlation is reliable, not after the last attempt
  });

  itDb('selection uses the observed difficulty, and never serves a flagged question', async () => {
    const q = await newQuestion({ skill: 'rust', difficulty: 'easy' });
    const users = await crowd(20);
    for (const [i, u] of users.entries()) {
      const ability = 4 + (i % 6);
      await calibration.recordAttempts(await takeTest(u, q, Math.max(0, ability - 4), { ability }));
    }
    expect((await row(q)).calibrated_difficulty).toBe('hard');
    const viewer = await newUser();
    const find = (difficulty) => questions.findCandidates({ skill: 'rust', type: 'short_answer', difficulty, userId: viewer.id, limit: 5 });
    expect((await find('easy')).map((x) => x.id)).not.toContain(q);
    expect((await find('hard')).map((x) => x.id)).toContain(q);
    await pool.query("UPDATE questions SET status = 'flagged' WHERE id = $1", [q]);
    expect((await find('hard')).map((x) => x.id)).not.toContain(q);
  });
});

describe('learning from reports', () => {
  itDb('two users reporting a wrong or ambiguous question flags it, across users (even under row-level security)', async () => {
    const q = await newQuestion();
    const [a, b] = await crowd(2);
    expect((await report(q, a, 'incorrect'))[0].status).toBe('active'); // one report is not enough
    expect((await report(q, b, 'ambiguous'))[0]).toMatchObject({ status: 'flagged', source: 'reports', changed: true });
    expect((await row(q)).status).toBe('flagged');
    // the same user reporting again does not count twice
    expect((await report(q, a, 'incorrect'))[0].status).toBe('flagged');
    expect(Number((await row(q)).report_count)).toBe(2);
  });

  itDb('three "incorrect" reports retire it for good', async () => {
    const q = await newQuestion();
    const users = await crowd(3);
    for (const u of users) await report(q, u, 'incorrect');
    expect((await row(q)).status).toBe('retired');
  });

  itDb('"too easy" reports never remove a question, only shift its difficulty', async () => {
    const q = await newQuestion();
    for (const u of await crowd(6)) await report(q, u, 'too_easy');
    expect((await row(q)).status).toBe('active');
  });

  itDb('reports the answer data contradicts are lifted automatically', async () => {
    const q = await newQuestion();
    const [a, b] = await crowd(2);
    await report(q, a, 'incorrect');
    await report(q, b, 'ambiguous');
    expect((await row(q)).status).toBe('flagged');
    // plenty of healthy evidence arrives: people answer it sensibly, better candidates do better
    const users = await crowd(60);
    const exposures = users.map((u) => pool.query('INSERT INTO question_exposure (user_id, question_id) VALUES ($1,$2)', [u.id, q]));
    await Promise.all(exposures);
    for (const [i, u] of users.entries()) {
      const ability = 3 + (i % 7);
      await calibration.recordAttempts(await takeTest(u, q, Math.min(10, ability + 1), { ability }));
    }
    const r = await row(q);
    expect(r.status).toBe('active');
    expect((await pool.query('SELECT reason FROM question_moderation WHERE question_id = $1 ORDER BY id', [q])).rows.map((x) => x.reason).pop()).toMatch(/not borne out/);
  });
});

describe('moderators', () => {
  const admin = () => m.users.create({ email: `a${++n}-${Date.now()}@x.com`, name: 'Admin', passwordHash: 'h' }).then((u) => ({ ...u, token: m.auth.signAccessToken({ id: u.id, role: 'admin' }) }));
  const api = (method, url, token) => request(app)[method](url).set('Authorization', `Bearer ${token}`);

  itDb('only administrators can use the admin API', async () => {
    const u = await newUser();
    const userToken = m.auth.signAccessToken({ id: u.id, role: 'user' });
    expect((await api('get', '/api/admin/questions', userToken)).status).toBe(403);
    expect((await request(app).get('/api/admin/questions')).status).toBe(401);
    const a = await admin();
    expect((await api('get', '/api/admin/questions', a.token)).status).toBe(200);
  });

  itDb('lists flagged questions with their reason, restores one, and the decision then sticks', async () => {
    const a = await admin();
    const q = await newQuestion();
    const [r1, r2, r3] = await crowd(3);
    await report(q, r1, 'incorrect');
    await report(q, r2, 'ambiguous');

    const list = await api('get', '/api/admin/questions?status=flagged', a.token);
    const item = list.body.data.find((x) => x.id === q);
    expect(item).toMatchObject({ status: 'flagged', status_source: 'reports' });
    expect(item.status_reason).toMatch(/incorrect or ambiguous/);

    const restore = await api('post', `/api/admin/questions/${q}/moderate`, a.token).send({ action: 'restore', note: 'checked the answer: it is right' });
    expect(restore.status).toBe(200);
    expect((await row(q)).status).toBe('active');
    expect((await row(q)).moderator_locked).toBe(true);

    // a later report does not override the moderator
    await report(q, r3, 'incorrect');
    expect((await row(q)).status).toBe('active');

    // handing it back to the rules applies the evidence again: three reports flag it once more
    await api('post', `/api/admin/questions/${q}/release`, a.token);
    await calibration.recalibrate([q]);
    expect((await row(q)).status).toBe('flagged');

    const history = await api('get', `/api/admin/questions/${q}/history`, a.token);
    expect(history.body.data.map((h) => `${h.source}:${h.to_status}`)).toEqual(['reports:flagged', 'moderator:active', 'reports:flagged']);
    expect(history.body.data[1].reason).toBe('checked the answer: it is right');
    expect(history.body.data[1].actor).toBe(a.id);
  });

  itDb('validates input and reports unknown questions', async () => {
    const a = await admin();
    expect((await api('post', '/api/admin/questions/not-a-uuid/moderate', a.token).send({ action: 'retire' })).status).toBe(422);
    const q = await newQuestion();
    expect((await api('post', `/api/admin/questions/${q}/moderate`, a.token).send({ action: 'delete' })).status).toBe(422);
    expect((await api('post', '/api/admin/questions/00000000-0000-0000-0000-000000000000/moderate', a.token).send({ action: 'retire' })).status).toBe(404);
  });

  itDb('shows how original labels compare with observed difficulty', async () => {
    const a = await admin();
    const res = await api('get', '/api/admin/questions/drift', a.token);
    expect(res.status).toBe(200);
    expect(res.body.data.some((d) => d.label === 'medium' && d.observed === 'hard')).toBe(true);
  });
});

describe('housekeeping', () => {
  itDb('re-judges questions that gained evidence since they were last judged, as part of the sweep', async () => {
    const q = await newQuestion();
    const [a, b] = await crowd(2);
    await questions.report({ questionId: q, userId: a.id, reason: 'incorrect' });
    await questions.report({ questionId: q, userId: b.id, reason: 'incorrect' });
    expect((await row(q)).status).toBe('active'); // reports alone do nothing until someone re-judges
    const out = await sweeper.sweepOnce(pool, undefined, undefined, { questions_recalibrated: () => calibration.recalibrateStale() });
    expect(out.questions_recalibrated.changed).toBeGreaterThanOrEqual(1);
    expect((await row(q)).status).toBe('flagged');
    expect((await calibration.recalibrateStale()).changed).toBe(0); // nothing new: nothing to do
  });
});
