// Corpus coverage report and job-targeted retrieval, against a real PostgreSQL.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createRequire } from 'node:module';
import request from 'supertest';
import { startEmbeddedPg, migrate } from '../helpers/embeddedPg.js';

const require = createRequire(import.meta.url);
let server;
let ok = false;
let app;
let pool;
let m;

beforeAll(async () => {
  try {
    server = await startEmbeddedPg();
    Object.assign(process.env, server.env);
    await migrate(server.databaseUrl, 'up');
    const id = require.resolve('../../src/db/neo4j.js');
    require.cache[id] = { id, filename: id, loaded: true, exports: { driver: { session: () => ({ run: async () => ({ records: [] }), executeWrite: async () => {}, close: async () => {} }) }, testConnection: async () => {}, close: async () => {} } };
    app = require('../../src/app.js');
    pool = require('../../src/db/postgres.js').pool;
    m = { users: require('../../src/models/user.js'), auth: require('../../src/services/auth.js') };

    // skills, one document with passages for react (6) and docker (2), and one bank question for react
    for (const [name, cat] of [['react', 'framework'], ['docker', 'devops'], ['kafka', 'devops'], ['go', 'language']]) {
      await pool.query("INSERT INTO skills (name, display_name, category, source) VALUES ($1,$2,$3,'seed')", [name, name.toUpperCase(), cat]);
    }
    await pool.query("INSERT INTO corpus_sources (id, title, license, attribution) VALUES ('s','S','MIT','a')");
    const doc = (await pool.query("INSERT INTO corpus_documents (source_id, url, content_hash) VALUES ('s','https://x/doc','h') RETURNING id")).rows[0].id;
    const chunk = (i, skills) => pool.query("INSERT INTO corpus_chunks (document_id, ordinal, text, token_estimate, skills, content_hash) VALUES ($1,$2,'text',10,$3,'h')", [doc, i, skills]);
    for (let i = 0; i < 6; i++) await chunk(i, ['react']);
    for (let i = 6; i < 8; i++) await chunk(i, ['docker']);
    await pool.query("INSERT INTO questions (skill_name, type, difficulty, question_text, correct_answer, grounded, text_hash) VALUES ('react','short_answer','easy','Q','a',true,'qh')");
    ok = true;
  } catch (err) {
    process.stderr.write(`[integration] coverage setup failed — skipping: ${err.stack || err.message}\n`);
  }
}, 120_000);

afterAll(async () => {
  await pool?.end().catch(() => {});
  await server?.stop();
});

const itDb = (name, fn) => it(name, async (ctx) => (ok ? fn(ctx) : ctx.skip()), 60_000);
let n = 0;
async function newUser(role = 'user') {
  const user = await m.users.create({ email: `v${++n}-${Date.now()}@x.com`, name: 'T', passwordHash: 'h' });
  const { rows: r } = await pool.query("INSERT INTO resumes (user_id, original_filename, status, structured_data) VALUES ($1,'cv.pdf','parsed','{}'::jsonb) RETURNING id", [user.id]);
  return { user, resumeId: r[0].id, token: m.auth.signAccessToken({ id: user.id, role }) };
}
const jd = async (u, required) => (await pool.query("INSERT INTO job_descriptions (user_id, resume_id, raw_text, role_title, structured_data, status) VALUES ($1,$2,$3,'Platform Engineer',$4::jsonb,'ready') RETURNING id", [u.user.id, u.resumeId, 'x'.repeat(80), JSON.stringify({ required_skills: required })])).rows[0].id;
const api = (url, token) => request(app).get(url).set('Authorization', `Bearer ${token}`);

describe('coverage of one job description', () => {
  itDb('says which required skills have reference material, worst and most important first', async () => {
    const u = await newUser();
    const id = await jd(u, [{ name: 'react', importance: 'must_have' }, { name: 'docker', importance: 'must_have' }, { name: 'kafka', importance: 'must_have' }, { name: 'go', importance: 'nice_to_have' }]);
    const res = await api(`/api/coverage/jd/${id}`, u.token);
    expect(res.status).toBe(200);
    const d = res.body.data;
    expect(d.role).toBe('Platform Engineer');
    expect(d.skills.map((s) => [s.name, s.level, s.chunks])).toEqual([['kafka', 'none', 0], ['go', 'none', 0], ['docker', 'thin', 2], ['react', 'good', 6]]);
    expect(d.skills[0].note).toMatch(/will not cite a source/);
    expect(d.summary).toEqual({ covered: 2, uncovered: 2, must_have_covered: 2, must_have_total: 3, grounded_share: 50 });
  });

  itDb('handles a job description with no extracted skills, and keeps it private', async () => {
    const a = await newUser();
    const b = await newUser();
    const empty = await jd(a, []);
    expect((await api(`/api/coverage/jd/${empty}`, a.token)).body.data).toMatchObject({ required: 0, summary: null, skills: [] });
    expect((await api(`/api/coverage/jd/${empty}`, b.token)).status).toBe(404);
    expect((await api('/api/coverage/jd/not-a-uuid', a.token)).status).toBe(422);
  });
});

describe('coverage of every skill (administrators)', () => {
  itDb('lists skills with passages, documents and bank questions, thinnest first', async () => {
    const admin = await newUser('admin');
    const res = await api('/api/admin/coverage', admin.token);
    expect(res.status).toBe(200);
    const { total, none, thin, good, skills } = res.body.data;
    expect([total, none, thin, good]).toEqual([4, 2, 1, 1]);
    expect(skills.slice(0, 2).map((s) => s.level)).toEqual(['none', 'none']);
    const react = skills.find((s) => s.name === 'react');
    expect(react).toMatchObject({ chunks: 6, documents: 1, questions: 1, level: 'good' });
    expect((await api('/api/admin/coverage', (await newUser()).token)).status).toBe(403);
  });
});

describe('targeting retrieval at the job', () => {
  it('steers only the meaning-based query with the job context, and leaves the keyword query alone', async () => {
    const { createRetriever } = require('../../src/rag/retrieval.js');
    const embedQuery = vi.fn(async () => [1, 0]);
    const sparse = vi.fn(async () => []);
    const retriever = createRetriever({
      store: { denseSearch: async () => [], sparseSearch: sparse, getChunks: async () => [] }, embedder: { embedQuery }, reranker: null,
      log: { warn() {}, debug() {} },
    });
    await retriever.retrieve({ query: 'kafka: core concepts', skills: ['kafka'], context: 'Role: Data Engineer. Relevant duties: Operate our Kafka clusters' });
    expect(embedQuery.mock.calls[0][0]).toBe('kafka: core concepts\nRole: Data Engineer. Relevant duties: Operate our Kafka clusters');
    expect(sparse.mock.calls[0][0]).toBe('kafka: core concepts');
    await retriever.retrieve({ query: 'kafka: core concepts', skills: ['kafka'] });
    expect(embedQuery.mock.calls[1][0]).toBe('kafka: core concepts');
  });
});
