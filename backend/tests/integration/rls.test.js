// Row-level security against a real PostgreSQL, with the application connected as an ordinary role and
// queries outside any user scope DENIED (the production default). Fixtures are inserted as the superuser.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createRequire } from 'node:module';
import pgmod from 'pg';
import request from 'supertest';
import { startEmbeddedPg, migrate } from '../helpers/embeddedPg.js';

const require = createRequire(import.meta.url);
let server;
let ok = false;
let admin; // superuser client: bypasses RLS, used for fixtures and ground truth
let pool; // the application pool (RLS applies)
let rls;
let app;
let m;

const stubModule = (rel, exports) => {
  const id = require.resolve(rel);
  require.cache[id] = { id, filename: id, loaded: true, exports };
};

const fixtureRows = () => ({
  user: { name: 'Ada' },
  target: { roleTitle: 'Backend Engineer', seniority: 'senior' },
  required: [{ name: 'node.js', display: 'Node.js', category: 'framework', importance: 'must_have' }],
  claimed: [{ name: 'node.js', display: 'Node.js', years: 4 }],
  selfRated: [], demonstrated: [], evidence: [], prerequisites: [],
});

beforeAll(async () => {
  try {
    server = await startEmbeddedPg();
    Object.assign(process.env, server.env, { RLS_UNSCOPED: 'deny' });
    await migrate(server.databaseUrl, 'up');
    admin = new pgmod.Client(server.databaseUrl);
    await admin.connect();

    stubModule('../../src/graph/queries.js', {
      fetchRows: async (userId, jdId) => ({ ...fixtureRows(), target: jdId ? fixtureRows().target : null, required: jdId ? fixtureRows().required : [] }),
      writeSelfRatings: async () => {}, writeUserGoals: async () => {}, setTarget: async () => {}, syncOntology: async () => {},
    });
    stubModule('../../src/db/neo4j.js', { driver: { session: () => ({ run: async () => ({ records: [] }), executeWrite: async () => {}, close: async () => {} }) }, testConnection: async () => {}, close: async () => {} });
    stubModule('../../src/llm/index.js', {
      generateJson: async ({ purpose, schema }) => {
        if (purpose === 'report.narrative') {
          return { data: schema.parse({ summary: 'x'.repeat(80), strengths: ['a strength'], priorities: ['a priority'], next_steps: ['a step'] }) };
        }
        throw new Error(`unexpected llm purpose ${purpose}`);
      },
    });
    stubModule('../../src/rag/index.js', { retriever: { retrieve: async () => ({ chunks: [] }) }, embedder: {}, writer: {}, tagger: {}, ingestor: {}, store: {} });

    app = require('../../src/app.js');
    pool = require('../../src/db/postgres.js').pool;
    rls = require('../../src/db/rls.js');
    m = { users: require('../../src/models/user.js'), auth: require('../../src/services/auth.js') };
    ok = true;
  } catch (err) {
    process.stderr.write(`[integration] rls setup failed — skipping: ${err.stack || err.message}\n`);
  }
}, 120_000);

afterAll(async () => {
  await admin?.end().catch(() => {});
  await pool?.end().catch(() => {});
  await server?.stop();
});

const itDb = (name, fn) => it(name, async (ctx) => (ok ? fn(ctx) : ctx.skip()), 60_000);

let n = 0;
async function seedUser() {
  const user = (await admin.query("INSERT INTO users (email, name, password_hash) VALUES ($1,'T','h') RETURNING id", [`rls${++n}-${Date.now()}@x.com`])).rows[0];
  const resume = (await admin.query("INSERT INTO resumes (user_id, original_filename, status, structured_data, graph_ingested, graph_ingested_at) VALUES ($1,'cv.pdf','parsed','{}'::jsonb,true,NOW()) RETURNING id", [user.id])).rows[0];
  const jd = (await admin.query("INSERT INTO job_descriptions (user_id, resume_id, raw_text, role_title, structured_data, status) VALUES ($1,$2,$3,'Backend Engineer','{}'::jsonb,'ready') RETURNING id", [user.id, resume.id, 'x'.repeat(80)])).rows[0];
  const test = (await admin.query("INSERT INTO tests (user_id, resume_id, jd_id, questions, correct_answers, status, mode) VALUES ($1,$2,$3,'[]'::jsonb,'[]'::jsonb,'in_progress','quiz') RETURNING id", [user.id, resume.id, jd.id])).rows[0];
  await admin.query("INSERT INTO test_answers (test_id, question_index, user_answer) VALUES ($1,0,'secret answer')", [test.id]);
  const iv = (await admin.query('INSERT INTO interviews (user_id, jd_id) VALUES ($1,$2) RETURNING id', [user.id, jd.id])).rows[0];
  await admin.query("INSERT INTO interview_turns (interview_id, idx, role, speaker, phase, content) VALUES ($1,0,'candidate','candidate','intro','private words')", [iv.id]);
  return { id: user.id, resumeId: resume.id, jdId: jd.id, testId: test.id, interviewId: iv.id, token: m.auth.signAccessToken({ id: user.id, role: 'user' }) };
}
const api = (method, url, token) => request(app)[method](url).set('Authorization', `Bearer ${token}`);
const asUser = (u, fn) => rls.runAsUser(u.id, fn);

describe('the database itself', () => {
  itDb('the application role is an ordinary role, so policies really apply', async () => {
    const { rows } = await admin.query("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'it_app'");
    expect(rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
  });

  itDb('shows each user only their own rows, directly and through child tables', async () => {
    const a = await seedUser();
    const b = await seedUser();
    expect((await asUser(a, () => pool.query('SELECT id FROM resumes'))).rows.map((r) => r.id)).toEqual([a.resumeId]);
    expect((await asUser(b, () => pool.query('SELECT id FROM resumes'))).rows.map((r) => r.id)).toEqual([b.resumeId]);
    expect((await asUser(a, () => pool.query('SELECT user_answer FROM test_answers'))).rows).toEqual([{ user_answer: 'secret answer' }]);
    expect((await asUser(a, () => pool.query('SELECT content FROM interview_turns'))).rows).toEqual([{ content: 'private words' }]);
    // asking for someone else's row by id returns nothing, with or without a user_id filter
    expect((await asUser(a, () => pool.query('SELECT 1 FROM resumes WHERE id = $1', [b.resumeId]))).rowCount).toBe(0);
    expect((await asUser(a, () => pool.query('SELECT 1 FROM test_answers WHERE test_id = $1', [b.testId]))).rowCount).toBe(0);
  });

  itDb("a forgotten ownership filter cannot read, change or delete another user's data", async () => {
    const a = await seedUser();
    const b = await seedUser();
    await asUser(a, async () => {
      expect((await pool.query("UPDATE resumes SET original_filename = 'pwned' WHERE id = $1", [b.resumeId])).rowCount).toBe(0);
      expect((await pool.query('DELETE FROM tests WHERE id = $1', [b.testId])).rowCount).toBe(0);
      expect((await pool.query("UPDATE test_answers SET user_answer = 'pwned' WHERE test_id = $1", [b.testId])).rowCount).toBe(0);
    });
    const truth = await admin.query('SELECT original_filename FROM resumes WHERE id = $1', [b.resumeId]);
    expect(truth.rows[0].original_filename).toBe('cv.pdf');
    expect((await admin.query('SELECT 1 FROM tests WHERE id = $1', [b.testId])).rowCount).toBe(1);
  });

  itDb("refuses to write rows for another user or into another user's parent", async () => {
    const a = await seedUser();
    const b = await seedUser();
    await asUser(a, async () => {
      await expect(pool.query("INSERT INTO resumes (user_id, original_filename) VALUES ($1,'x')", [b.id])).rejects.toThrow(/row-level security/);
      await expect(pool.query("INSERT INTO test_answers (test_id, question_index, user_answer) VALUES ($1,5,'x')", [b.testId])).rejects.toThrow(/row-level security/);
      await expect(pool.query("INSERT INTO interview_turns (interview_id, idx, role, speaker, phase, content) VALUES ($1,9,'candidate','candidate','intro','x')", [b.interviewId])).rejects.toThrow(/row-level security/);
      await expect(pool.query('UPDATE resumes SET user_id = $2 WHERE id = $1', [a.resumeId, b.id])).rejects.toThrow(/row-level security/); // cannot hand rows away either
    });
    expect((await admin.query("SELECT 1 FROM resumes WHERE original_filename = 'x'")).rowCount).toBe(0);
  });

  itDb('outside any scope the answer is "nothing" and writes fail (deny by default)', async () => {
    const a = await seedUser();
    expect(rls.currentScope()).toBeNull();
    expect((await pool.query('SELECT 1 FROM resumes')).rowCount).toBe(0);
    await expect(pool.query("INSERT INTO resumes (user_id, original_filename) VALUES ($1,'x')", [a.id])).rejects.toThrow(/row-level security/);
  });

  itDb('system scope sees everything (housekeeping only)', async () => {
    await seedUser();
    await seedUser();
    const all = Number((await admin.query('SELECT COUNT(*) AS c FROM resumes')).rows[0].c);
    const seen = (await rls.runAsSystem(() => pool.query('SELECT 1 FROM resumes'))).rowCount;
    expect(seen).toBe(all);
    expect(all).toBeGreaterThanOrEqual(2);
  });

  itDb("a connection never carries one user's identity into the next checkout", async () => {
    const a = await seedUser();
    await asUser(a, () => pool.query('SELECT 1'));
    for (let i = 0; i < 25; i++) {
      const client = await pool.connect(); // unscoped: deny
      try {
        const r = await client.query("SELECT current_setting('app.user_id', true) AS u, current_setting('app.system', true) AS s");
        expect(r.rows[0].u || '').toBe('');
        expect(r.rows[0].s || '').toBe('');
      } finally {
        client.release();
      }
    }
  });

  itDb('transactions keep their scope, and concurrent users do not mix', async () => {
    const a = await seedUser();
    const b = await seedUser();
    const read = (u) =>
      asUser(u, async () => {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          await new Promise((r) => setTimeout(r, 20 + Math.random() * 30));
          const { rows } = await client.query('SELECT id FROM resumes');
          await client.query('COMMIT');
          return rows.map((x) => x.id);
        } finally {
          client.release();
        }
      });
    const results = await Promise.all([a, b, a, b, a, b, a, b].map(read));
    results.forEach((ids, i) => expect(ids).toEqual([(i % 2 === 0 ? a : b).resumeId]));
  });

  itDb('every user-owned table has forced row-level security and a policy', async () => {
    const owned = (
      await admin.query(
        `SELECT DISTINCT c.table_name FROM information_schema.columns c
           JOIN information_schema.tables t ON t.table_name = c.table_name AND t.table_schema = c.table_schema AND t.table_type = 'BASE TABLE'
          WHERE c.table_schema = 'public' AND c.column_name = 'user_id'`
      )
    ).rows.map((r) => r.table_name);
    // Pre-login tables are looked up by token or e-mail before any user is known; llm_calls is a system ledger.
    const EXEMPT = new Set(['refresh_tokens', 'email_tokens', 'llm_calls']);
    const protectedTables = (
      await admin.query('SELECT c.relname FROM pg_class c JOIN pg_policy p ON p.polrelid = c.oid WHERE c.relrowsecurity AND c.relforcerowsecurity')
    ).rows.map((r) => r.relname);
    const missing = owned.filter((t) => !EXEMPT.has(t) && !protectedTables.includes(t));
    expect(missing).toEqual([]);
    expect(protectedTables).toEqual(expect.arrayContaining(['test_answers', 'test_scores', 'test_events', 'interview_turns', 'interview_evaluations']));
  });
});

describe('through the real API', () => {
  itDb("each user reaches their own data and gets 404 for anyone else's", async () => {
    const a = await seedUser();
    const b = await seedUser();
    expect((await api('get', `/api/resume/${a.resumeId}`, a.token)).status).toBe(200);
    expect((await api('get', `/api/resume/${b.resumeId}`, a.token)).status).toBe(404);
    expect((await api('get', `/api/jobdescription/${b.jdId}`, a.token)).status).toBe(404);
  });

  itDb('generating a report works end to end under RLS and stays private', async () => {
    const a = await seedUser();
    const b = await seedUser();
    const res = await api('post', '/api/report', a.token).send({ jd_id: a.jdId });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const id = res.body.data.id;
    expect((await api('get', `/api/report/${id}`, a.token)).status).toBe(200);
    expect((await api('get', `/api/report/${id}`, b.token)).status).toBe(404);
    expect((await api('get', '/api/report', b.token)).body.data).toEqual([]);
    // generating against someone else's job description is still refused
    expect((await api('post', '/api/report', a.token).send({ jd_id: b.jdId })).status).toBe(404);
  });

  itDb("the account export contains only the caller's rows", async () => {
    const a = await seedUser();
    const b = await seedUser();
    const res = await api('get', '/api/auth/me/export', a.token);
    expect(res.status).toBe(200);
    expect(res.body.resumes.map((r) => r.id)).toEqual([a.resumeId]);
    expect(res.body.tests.map((t) => t.id)).toEqual([a.testId]);
    expect(JSON.stringify(res.body)).not.toContain(b.resumeId);
  });

  itDb("uploads (which leave the request's async context) still run as the user", async () => {
    const a = await seedUser();
    const b = await seedUser();
    require('../../src/lib/queue.js').registerHandler('jd.process', async () => {}); // the pipeline itself is not under test here
    const res = await api('post', '/api/jobdescription/upload', a.token).attach('file', Buffer.from('We are hiring a backend engineer. '.repeat(10)), 'jd.txt');
    expect([200, 201, 202], JSON.stringify(res.body)).toContain(res.status);
    const jdId = res.body.data?.jd_id ?? res.body.jd_id;
    expect(jdId).toBeTruthy();
    const owner = (await admin.query('SELECT user_id FROM job_descriptions WHERE id = $1', [jdId])).rows[0];
    expect(owner.user_id).toBe(a.id);
    expect((await api('get', `/api/jobdescription/${jdId}`, b.token)).status).toBe(404);
  });

  itDb("background jobs find their row as the system and work as the job's owner", async () => {
    const a = await seedUser();
    const b = await seedUser();
    const job = (await admin.query("INSERT INTO processing_jobs (user_id, kind, ref_id) VALUES ($1,'x.test',$2) RETURNING id", [a.id, a.resumeId])).rows[0];
    const { createJobRunner } = require('../../src/services/jobs.service.js');
    const runner = createJobRunner({ jobs: require('../../src/models/processingJob.js'), log: { error() {} } });
    let seen;
    await runner.run(job.id, null, async ({ job: row }) => {
      seen = { mine: (await pool.query('SELECT id FROM resumes')).rows.map((r) => r.id), owner: row.user_id };
      return { done: true };
    });
    expect(seen.owner).toBe(a.id);
    expect(seen.mine).toEqual([a.resumeId]);
    expect(seen.mine).not.toContain(b.resumeId);
    expect((await admin.query('SELECT status FROM processing_jobs WHERE id = $1', [job.id])).rows[0].status).toBe('succeeded');
  });

  itDb('the housekeeping sweep works as the system', async () => {
    await seedUser();
    const r = await require('../../src/maintenance/sweeper.js').sweepOnce(pool);
    expect(r).not.toBeNull();
    expect(r).toHaveProperty('tests_removed');
  });

  itDb('question attempts are recorded as the user, judged across users as the system, and stay private', async () => {
    const calibration = require('../../src/calibration');
    const a = await seedUser();
    const b = await seedUser();
    const q = (await admin.query("INSERT INTO questions (skill_name, type, difficulty, question_text, correct_answer, grounded, text_hash) VALUES ('go','short_answer','medium','Q?','a',false,$1) RETURNING id", ['h' + Date.now()])).rows[0].id;
    const takeTest = async (u) => {
      const items = [{ index: 0, question_id: q }, { index: 1 }, { index: 2 }];
      const t = (await admin.query("INSERT INTO tests (user_id, questions, correct_answers, status, mode) VALUES ($1,$2::jsonb,'[]'::jsonb,'completed','test') RETURNING id", [u.id, JSON.stringify(items)])).rows[0].id;
      for (const i of [0, 1, 2]) {
        await admin.query("INSERT INTO test_scores (test_id, question_index, skill, question_type, raw_score) VALUES ($1,$2,'go','short_answer',7)", [t, i]);
        await admin.query("INSERT INTO test_answers (test_id, question_index, user_answer) VALUES ($1,$2,'x')", [t, i]);
      }
      return t;
    };
    const ta = await takeTest(a);
    const tb = await takeTest(b);
    expect((await rls.runAsUser(a.id, () => calibration.recordAttempts(ta))).recorded).toBe(1);
    expect((await rls.runAsUser(b.id, () => calibration.recordAttempts(tb))).recorded).toBe(1);
    // each user sees only their own attempt; the system sees both
    expect((await asUser(a, () => pool.query('SELECT user_id FROM question_attempts'))).rows).toEqual([{ user_id: a.id }]);
    expect((await rls.runAsSystem(() => pool.query('SELECT 1 FROM question_attempts WHERE question_id = $1', [q]))).rowCount).toBe(2);
    // the judgement used both users' attempts, although the request ran as one of them
    const [e] = await rls.runAsSystem(() => require('../../src/models/calibration.js').evidenceFor([q]));
    expect(e.attempts).toBe(2);
    // a user cannot record an attempt for someone else
    await expect(asUser(a, () => pool.query("INSERT INTO question_attempts (question_id, user_id, test_id, score) VALUES ($1,$2,$3,5)", [q, b.id, ta]))).rejects.toThrow(/row-level security|duplicate/);
  });

  itDb('the migration can be reversed and re-applied', async () => {
    await migrate(server.databaseUrl, 'down', 5); // 020 (sharing), 019 (design rounds), 018 (coding), 017 (calibration) and 016 (RLS)
    expect((await admin.query("SELECT COUNT(*)::int AS c FROM pg_class WHERE relrowsecurity AND relnamespace = 'public'::regnamespace")).rows[0].c).toBe(0);
    await migrate(server.databaseUrl, 'up');
    expect((await admin.query("SELECT COUNT(*)::int AS c FROM pg_class WHERE relrowsecurity AND relforcerowsecurity AND relnamespace = 'public'::regnamespace")).rows[0].c).toBe(22);
  });
});
