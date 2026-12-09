// The final report end to end: real PostgreSQL + real Express app + the real report service and PDF.
// Neo4j reads, the LLM and the RAG retriever are stubbed.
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
const flags = { graphDown: false, llmDown: false, ragDown: false };
let llmCalls = [];

const stubModule = (rel, exports) => {
  const id = require.resolve(rel);
  require.cache[id] = { id, filename: id, loaded: true, exports };
};

const at = new Date().toISOString();
const freshFixture = () => ({
  user: { name: 'Ada Lovelace' },
  target: { roleTitle: 'Backend Engineer', seniority: 'senior' },
  required: [
    { name: 'kubernetes', display: 'Kubernetes', category: 'devops', importance: 'must_have' },
    { name: 'node.js', display: 'Node.js', category: 'framework', importance: 'must_have' },
    { name: 'postgresql', display: 'PostgreSQL', category: 'database', importance: 'must_have' },
    { name: 'go', display: 'Go', category: 'language', importance: 'nice_to_have' },
  ],
  claimed: [{ name: 'node.js', display: 'Node.js', years: 4 }],
  selfRated: [],
  demonstrated: [{ name: 'postgresql', display: 'PostgreSQL', score: 8, questionCount: 6, at }],
  evidence: [],
  prerequisites: [{ skill: 'kubernetes', prereq: 'docker', prereqDisplay: 'Docker' }],
});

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
    const fakeSession = { run: async () => ({ records: [] }), executeWrite: async (fn) => fn({ run: async () => ({ records: [] }) }), close: async () => {} };
    stubModule('../../src/db/neo4j.js', { driver: { session: () => fakeSession }, testConnection: async () => {}, close: async () => {} });

    stubModule('../../src/llm/index.js', {
      generateJson: async ({ purpose, prompt, schema }) => {
        const { AppError } = require('../../src/lib/errors.js');
        llmCalls.push({ purpose, prompt });
        if (flags.llmDown) throw new AppError(502, 'LLM_ERROR', 'down');
        if (purpose === 'report.narrative') {
          return {
            data: schema.parse({
              summary: 'You are strongest in PostgreSQL and the main gap against this role is Kubernetes, which the role requires.',
              strengths: ['PostgreSQL assessed at 8/10'], priorities: ['Kubernetes is a must-have with no evidence'], next_steps: ['Start with Docker, then Kubernetes basics'],
            }),
          };
        }
        throw new Error(`unexpected llm purpose ${purpose}`);
      },
    });
    stubModule('../../src/rag/index.js', {
      retriever: {
        retrieve: async ({ skills }) => {
          if (flags.ragDown) throw new Error('embeddings down');
          return { chunks: [{ source_title: 'Official docs', document_title: `Intro to ${skills[0]}`, url: `https://docs.test/${skills[0]}`, text: 'x' }] };
        },
      },
      embedder: {}, writer: {}, tagger: {}, ingestor: {}, store: {},
    });

    app = require('../../src/app.js');
    pool = require('../../src/db/postgres.js').pool;
    m = { users: require('../../src/models/user.js'), auth: require('../../src/services/auth.js') };
    ok = true;
  } catch (err) {
    process.stderr.write(`[integration] report setup failed — skipping: ${err.stack || err.message}\n`);
  }
}, 120_000);

afterAll(async () => {
  await pool?.end().catch(() => {});
  await server?.stop();
});

beforeEach(() => {
  fixture = freshFixture();
  Object.assign(flags, { graphDown: false, llmDown: false, ragDown: false });
  llmCalls = [];
});

const itDb = (name, fn) => it(name, async (ctx) => (ok ? fn(ctx) : ctx.skip()), 60_000);

let n = 0;
async function newUser() {
  const user = await m.users.create({ email: `r${++n}-${Date.now()}@x.com`, name: 'T', passwordHash: 'h' });
  const { rows: r } = await pool.query(
    "INSERT INTO resumes (user_id, original_filename, status, structured_data, graph_ingested, graph_ingested_at) VALUES ($1,'cv.pdf','parsed','{}'::jsonb,true,NOW()) RETURNING id",
    [user.id]
  );
  const { rows: j } = await pool.query(
    "INSERT INTO job_descriptions (user_id, resume_id, raw_text, role_title, company, structured_data, status) VALUES ($1,$2,$3,'Backend Engineer','Acme','{}'::jsonb,'ready') RETURNING id",
    [user.id, r[0].id, 'x'.repeat(80)]
  );
  return { user, resumeId: r[0].id, jdId: j[0].id, token: m.auth.signAccessToken({ id: user.id, role: 'user' }) };
}
const api = (method, url, token) => request(app)[method](url).set('Authorization', `Bearer ${token}`);
const generate = (u, body = {}) => api('post', '/api/report', u.token).send({ jd_id: u.jdId, ...body });
const consults = async (userId, purpose) =>
  (await pool.query('SELECT * FROM graph_consultations WHERE user_id = $1 AND purpose = $2 ORDER BY created_at', [userId, purpose])).rows;

async function seedTest(u, { mode = 'test', overall = 7, scores = [['PostgreSQL', 8], ['Go', 6]] } = {}) {
  const { rows } = await pool.query(
    `INSERT INTO tests (user_id, resume_id, jd_id, questions, correct_answers, status, mode, overall_score, score, completed_at)
     VALUES ($1,$2,$3,'[]'::jsonb,'[]'::jsonb,'completed',$4,$5,$6,NOW()) RETURNING id`,
    [u.user.id, u.resumeId, u.jdId, mode, overall, Math.round(overall * 10)]
  );
  for (const [i, [skill, score]] of scores.entries()) {
    await pool.query("INSERT INTO test_scores (test_id, question_index, skill, question_type, raw_score) VALUES ($1,$2,$3,'mcq',$4)", [rows[0].id, i, skill, score]);
  }
  return rows[0].id;
}

async function seedInterview(u, overall = 7.5) {
  const results = {
    overall, dimensions: { technical: 8, behavioural: 7, role_fit: 7, communication: 7.5 }, communication: {},
    strengths: ['Clear reasoning'], improvements: ['Quantify impact'], narrative: { summary: 'Solid interview.' },
    graph: { insights: [{ message: 'PostgreSQL held up.' }] }, answers_evaluated: 8, note: 'Text only.',
  };
  const { rows } = await pool.query(
    `INSERT INTO interviews (user_id, resume_id, jd_id, status, overall_score, results, completed_at)
     VALUES ($1,$2,$3,'completed',$4,$5::jsonb,NOW()) RETURNING id`,
    [u.user.id, u.resumeId, u.jdId, overall, JSON.stringify(results)]
  );
  return rows[0].id;
}

describe('generating a report', () => {
  itDb('consults the graph (report.final), stores the report and links the consultation to it', async () => {
    const u = await newUser();
    const res = await generate(u);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const d = res.body.data;
    expect(d).toMatchObject({ role: 'Backend Engineer', company: 'Acme', readiness: { verdict: expect.any(String) } });
    expect(d.readiness.score).toBeGreaterThan(0);
    expect(d.requirements.map((r) => r.name).sort()).toEqual(['go', 'kubernetes', 'node.js', 'postgresql']);
    expect(d.gaps[0].skill).toBe('Kubernetes'); // the must-have with no evidence leads
    expect(d.strengths.map((s) => s.skill)).toContain('PostgreSQL');
    expect(d.narrative.generated_by).toBe('llm');

    const c = await consults(u.user.id, 'report.final');
    expect(c).toHaveLength(1);
    expect(c[0].ref_id).toBe(d.id);
    expect(c[0].target_jd_id).toBe(u.jdId);
    expect(d.graph.consultation_id).toBe(c[0].id);
    expect((await pool.query('SELECT consultation_id, readiness FROM reports WHERE id = $1', [d.id])).rows[0]).toMatchObject({ consultation_id: c[0].id, readiness: d.readiness.score });
  });

  itDb('refuses (503) and stores nothing when the knowledge graph is down', async () => {
    const u = await newUser();
    flags.graphDown = true;
    const res = await generate(u);
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('GRAPH_UNAVAILABLE');
    expect((await pool.query('SELECT 1 FROM reports WHERE user_id = $1', [u.user.id])).rowCount).toBe(0);
    expect(llmCalls).toHaveLength(0); // no commentary is written without the graph
  });

  itDb('uses real assessment and interview results, and the interview moves the score', async () => {
    const u = await newUser();
    const before = (await generate(u)).body.data;
    expect(before.assessments.count).toBe(0);
    expect(before.interview).toBeNull();

    await seedTest(u);
    await seedTest(u, { mode: 'quiz', overall: 5, scores: [['PostgreSQL', 5]] });
    await seedInterview(u, 9);
    const after = (await generate(u)).body.data;
    expect(after.assessments).toMatchObject({ count: 2, by_mode: { test: 1, quiz: 1 }, average: 6 });
    expect(after.assessments.per_skill.find((s) => s.skill === 'PostgreSQL').score).toBe(6.5);
    expect(after.interview).toMatchObject({ overall: 9, graph_insights: ['PostgreSQL held up.'] });
    expect(after.readiness.interview_score).toBe(90);
    expect(after.evidence.level).not.toBe('profile_only');
  });

  itDb('ignores in-progress tests, other users\' work and other job descriptions', async () => {
    const u = await newUser();
    const other = await newUser();
    await seedTest(other);
    await seedInterview(other);
    await pool.query("INSERT INTO tests (user_id, resume_id, jd_id, questions, correct_answers, status, mode) VALUES ($1,$2,$3,'[]'::jsonb,'[]'::jsonb,'in_progress','quiz')", [u.user.id, u.resumeId, u.jdId]);
    const { rows: j2 } = await pool.query("INSERT INTO job_descriptions (user_id, resume_id, raw_text, role_title, structured_data, status) VALUES ($1,$2,'x','Other','{}'::jsonb,'ready') RETURNING id", [u.user.id, u.resumeId]);
    await pool.query("INSERT INTO tests (user_id, resume_id, jd_id, questions, correct_answers, status, mode, overall_score, completed_at) VALUES ($1,$2,$3,'[]'::jsonb,'[]'::jsonb,'completed','quiz',9,NOW())", [u.user.id, u.resumeId, j2[0].id]);

    const d = (await generate(u)).body.data;
    expect(d.assessments.count).toBe(0);
    expect(d.interview).toBeNull();
  });

  itDb('falls back to a rule-based summary when the LLM is down, and still produces everything else', async () => {
    const u = await newUser();
    flags.llmDown = true;
    const res = await generate(u);
    expect(res.status).toBe(201);
    expect(res.body.data.narrative.generated_by).toBe('rules');
    expect(res.body.data.narrative.summary).toMatch(/readiness for the Backend Engineer role is \d+\/100/);
    expect(res.body.data.plan.phases.length).toBeGreaterThan(0);
  });

  itDb('builds the plan from the graph: Docker (weak foundation) before Kubernetes, with reading when the corpus has it', async () => {
    const u = await newUser();
    fixture.demonstrated.push({ name: 'docker', display: 'Docker', score: 2, questionCount: 5, at });
    const d = (await generate(u)).body.data;
    const items = [...d.plan.phases.flatMap((p) => p.items), ...d.plan.later];
    const names = items.map((i) => i.name);
    expect(names.indexOf('docker')).toBeLessThan(names.indexOf('kubernetes'));
    expect(items.find((i) => i.name === 'kubernetes').resources[0]).toMatchObject({ url: 'https://docs.test/kubernetes' });

    flags.ragDown = true; // no reading list is not fatal
    const again = (await generate(u)).body.data;
    expect(again.plan.phases.flatMap((p) => p.items).every((i) => i.resources.length === 0)).toBe(true);
  });

  itDb('shows progress against the previous report for the same job description', async () => {
    const u = await newUser();
    const first = (await generate(u)).body.data;
    expect(first.progress).toBeNull();
    fixture.demonstrated.push({ name: 'kubernetes', display: 'Kubernetes', score: 8, questionCount: 6, at });
    const second = (await generate(u)).body.data;
    expect(second.progress).toMatchObject({ previous_report_id: first.id });
    expect(second.progress.readiness_delta).toBe(second.readiness.score - first.readiness.score);
    expect(second.progress.readiness_delta).toBeGreaterThan(0);
    expect(second.progress.improved.map((s) => s.skill)).toContain('Kubernetes');
  });

  itDb('validates input and respects ownership', async () => {
    const u = await newUser();
    const other = await newUser();
    expect((await api('post', '/api/report', u.token).send({})).status).toBe(422);
    expect((await generate(u, { jd_id: 'not-a-uuid' })).status).toBe(422);
    expect((await generate({ ...u, jdId: other.jdId })).status).toBe(404);
    expect((await generate(u, { resume_id: other.resumeId })).status).toBe(404);
    expect((await request(app).post('/api/report').send({ jd_id: u.jdId })).status).toBe(401);
    expect((await pool.query('SELECT 1 FROM reports WHERE user_id = $1', [u.user.id])).rowCount).toBe(0);
  });
});

describe('reading and downloading', () => {
  itDb('lists, fetches and downloads a report; strangers get 404', async () => {
    const u = await newUser();
    const stranger = await newUser();
    const a = (await generate(u)).body.data;
    const b = (await generate(u)).body.data;

    const list = await api('get', '/api/report', u.token);
    expect(list.body.data.map((r) => r.id)).toEqual([b.id, a.id]);
    expect(list.body.data[0]).toMatchObject({ role_title: 'Backend Engineer', company: 'Acme' });
    expect((await api('get', '/api/report', stranger.token)).body.data).toEqual([]);

    const one = await api('get', `/api/report/${a.id}`, u.token);
    expect(one.status).toBe(200);
    expect(one.body.data).toMatchObject({ id: a.id, role: 'Backend Engineer' });
    expect(one.body.data.readiness.score).toBe(a.readiness.score); // immutable snapshot

    const pdf = await api('get', `/api/report/${a.id}/pdf`, u.token).buffer(true).parse((res, cb) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.headers['content-disposition']).toMatch(/^attachment; filename="interview-readiness-backend-engineer-\d{4}-\d{2}-\d{2}\.pdf"$/);
    expect(pdf.headers['cache-control']).toMatch(/no-store/);
    expect(pdf.body.subarray(0, 5).toString()).toBe('%PDF-');

    expect((await api('get', `/api/report/${a.id}`, stranger.token)).status).toBe(404);
    expect((await api('get', `/api/report/${a.id}/pdf`, stranger.token)).status).toBe(404);
    expect((await api('get', '/api/report/not-a-uuid', u.token)).status).toBe(404);
    expect((await request(app).get(`/api/report/${a.id}/pdf`)).status).toBe(401);
  });

  itDb('a report survives its job description being deleted', async () => {
    const u = await newUser();
    const a = (await generate(u)).body.data;
    await pool.query('DELETE FROM job_descriptions WHERE id = $1', [u.jdId]);
    const got = await api('get', `/api/report/${a.id}`, u.token);
    expect(got.status).toBe(200);
    expect(got.body.data.role).toBe('Backend Engineer');
  });
});
