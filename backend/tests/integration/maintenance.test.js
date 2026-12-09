// Housekeeping sweep and account export against a real PostgreSQL.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createRequire } from 'node:module';
import request from 'supertest';
import { startEmbeddedPg, migrate } from '../helpers/embeddedPg.js';

const require = createRequire(import.meta.url);
let server;
let ok = false;
let pool;
let app;
let sweeper;
let m;

beforeAll(async () => {
  try {
    server = await startEmbeddedPg();
    Object.assign(process.env, server.env);
    await migrate(server.databaseUrl, 'up');
    const stub = (rel, exports) => { const id = require.resolve(rel); require.cache[id] = { id, filename: id, loaded: true, exports }; };
    stub('../../src/db/neo4j.js', { driver: { session: () => ({ run: async () => ({ records: [] }), executeWrite: async () => {}, close: async () => {} }) }, testConnection: async () => {}, close: async () => {} });
    app = require('../../src/app.js');
    pool = require('../../src/db/postgres.js').pool;
    sweeper = require('../../src/maintenance/sweeper.js');
    m = { users: require('../../src/models/user.js'), auth: require('../../src/services/auth.js') };
    ok = true;
  } catch (err) {
    process.stderr.write(`[integration] maintenance setup failed — skipping: ${err.stack || err.message}\n`);
  }
}, 120_000);

afterAll(async () => {
  await pool?.end().catch(() => {});
  await server?.stop();
});

const itDb = (name, fn) => it(name, async (ctx) => (ok ? fn(ctx) : ctx.skip()), 60_000);
let n = 0;
const newUser = () => m.users.create({ email: `m${++n}-${Date.now()}@x.com`, name: 'T', passwordHash: 'h' });
const count = async (sql, p = []) => (await pool.query(sql, p)).rows[0].c;
const OLD = "NOW() - INTERVAL '60 days'";

describe('sweep', () => {
  itDb('removes only what nobody can use any more', async () => {
    const u = await newUser();
    const mk = (sql, p = []) => pool.query(sql, p);
    // tokens: one long expired, one still valid
    await mk(`INSERT INTO refresh_tokens (user_id, family_id, token_hash, expires_at) VALUES ($1, gen_random_uuid(), 'old-${n}', ${OLD}), ($1, gen_random_uuid(), 'new-${n}', NOW() + INTERVAL '1 day')`, [u.id]);
    await mk(`INSERT INTO email_tokens (user_id, kind, token_hash, expires_at) VALUES ($1,'verify_email','e-old-${n}', ${OLD}), ($1,'reset_password','e-new-${n}', NOW() + INTERVAL '1 hour')`, [u.id]);

    // interviews: idle & unanswered (abandon), idle & answered (keep), fresh (keep)
    const iv = async (started) => (await mk(`INSERT INTO interviews (user_id, started_at) VALUES ($1, ${started}) RETURNING id`, [u.id])).rows[0].id;
    const idleEmpty = await iv(OLD);
    const idleAnswered = await iv(OLD);
    const fresh = await iv('NOW()');
    await mk("INSERT INTO interview_turns (interview_id, idx, role, speaker, phase, content) VALUES ($1,0,'panelist','moderator','intro','hi'), ($2,0,'panelist','moderator','intro','hi'), ($2,1,'candidate','candidate','intro','hello')", [idleEmpty, idleAnswered]);

    // tests: idle unanswered (remove), idle answered (keep), completed (keep)
    const test = async (status, created = OLD) => (await mk(`INSERT INTO tests (user_id, questions, correct_answers, status, created_at) VALUES ($1,'[]'::jsonb,'[]'::jsonb,'${status}', ${created}) RETURNING id`, [u.id])).rows[0].id;
    const emptyTest = await test('in_progress');
    const answeredTest = await test('in_progress');
    const doneTest = await test('completed');
    await mk("INSERT INTO test_answers (test_id, question_index, user_answer) VALUES ($1,0,'a')", [answeredTest]);

    await mk(`INSERT INTO llm_calls (purpose, provider, model, attempts, status, created_at) VALUES ('x','groq','m',1,'ok', NOW() - INTERVAL '120 days'), ('x','groq','m',1,'ok', NOW())`);

    const r = await sweeper.sweep(pool);
    expect(r).toMatchObject({ refresh_tokens: 1, email_tokens: 1, interviews_abandoned: 1, tests_removed: 1, llm_calls: 1 });

    const status = async (id) => (await mk('SELECT status FROM interviews WHERE id = $1', [id])).rows[0].status;
    expect(await status(idleEmpty)).toBe('abandoned');
    expect(await status(idleAnswered)).toBe('active');
    expect(await status(fresh)).toBe('active');
    const tests = (await mk('SELECT id FROM tests WHERE user_id = $1', [u.id])).rows.map((x) => x.id);
    expect(tests).not.toContain(emptyTest);
    expect(tests).toEqual(expect.arrayContaining([answeredTest, doneTest]));
    expect(await count('SELECT COUNT(*)::int AS c FROM refresh_tokens WHERE user_id = $1', [u.id])).toBe(1);

    expect(await sweeper.sweep(pool)).toMatchObject({ refresh_tokens: 0, interviews_abandoned: 0, tests_removed: 0 }); // idempotent
  });

  itDb('only one instance sweeps at a time', async () => {
    const holder = await pool.connect();
    await holder.query('SELECT pg_advisory_lock($1)', [704_201]);
    try {
      expect(await sweeper.sweepOnce(pool)).toBeNull();
    } finally {
      await holder.query('SELECT pg_advisory_unlock($1)', [704_201]);
      holder.release();
    }
    expect(await sweeper.sweepOnce(pool)).not.toBeNull();
  });
});

describe('account export', () => {
  itDb('returns the caller\'s data only, without credentials', async () => {
    const a = await newUser();
    const b = await newUser();
    await pool.query("INSERT INTO resumes (user_id, original_filename, status, structured_data) VALUES ($1,'a.pdf','parsed','{\"name\":\"A\"}'::jsonb), ($2,'b.pdf','parsed','{}'::jsonb)", [a.id, b.id]);
    const token = m.auth.signAccessToken({ id: a.id, role: 'user' });
    const res = await request(app).get('/api/auth/me/export').set('Authorization', `Bearer ${token}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.headers['content-disposition']).toMatch(/attachment/);
    expect(res.body.user.id).toBe(a.id);
    expect(res.body.resumes.map((r) => r.original_filename)).toEqual(['a.pdf']);
    expect(JSON.stringify(res.body)).not.toMatch(/password_hash|token_hash/);
    expect((await request(app).get('/api/auth/me/export')).status).toBe(401);
  });
});
