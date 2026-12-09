// Verifies the rule: EVERY question asked and EVERY report produced consults the knowledge graph.
// Real PostgreSQL + real Express app; Neo4j reads/writes and the LLM are stubbed so we can observe ordering.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { startEmbeddedPg, migrate } from '../helpers/embeddedPg.js';

const require = createRequire(import.meta.url);

const events = []; // ordered log of 'graph:read', 'llm:<purpose>', 'graph:write:*'
let graphDown = false;
let llmDown = false;
let questionSeq = 0;
let fixture; // what the fake graph returns
let writes;

const stubModule = (rel, exports) => {
  const id = require.resolve(rel);
  require.cache[id] = { id, filename: id, loaded: true, exports };
};

const daysAgo = (n) => new Date(Date.now() - n * 86_400_000).toISOString();
const freshFixture = () => ({
  user: { name: 'Ada' },
  target: { roleTitle: 'Backend Engineer', seniority: 'senior' },
  required: [
    { name: 'node.js', display: 'Node.js', category: 'framework', importance: 'must_have' },
    { name: 'kubernetes', display: 'Kubernetes', category: 'devops', importance: 'must_have' },
    { name: 'postgresql', display: 'PostgreSQL', category: 'database', importance: 'must_have' },
    { name: 'go', display: 'Go', category: 'language', importance: 'nice_to_have' },
  ],
  claimed: [
    { name: 'node.js', display: 'Node.js', years: 4 },
    { name: 'postgresql', display: 'PostgreSQL', years: 3 },
    { name: 'python', display: 'Python', years: 6 },
  ],
  selfRated: [],
  demonstrated: [{ name: 'node.js', display: 'Node.js', score: 8.5, questionCount: 4, at: daysAgo(2) }],
  evidence: [],
  prerequisites: [{ skill: 'postgresql', prereq: 'sql', prereqDisplay: 'SQL' }],
});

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

    stubModule('../../src/graph/queries.js', {
      fetchRows: async (userId, jdId) => {
        events.push('graph:read');
        if (graphDown) throw new Error('ServiceUnavailable');
        const f = fixture;
        return { ...f, target: jdId ? f.target : null, required: jdId ? f.required : [] };
      },
      writeSelfRatings: async (userId, ratings) => {
        if (graphDown) throw new Error('ServiceUnavailable');
        events.push('graph:write:ratings');
        writes.ratings.push(...ratings);
        for (const r of ratings) {
          fixture.selfRated = fixture.selfRated.filter((x) => x.name !== r.name);
          fixture.selfRated.push({ name: r.name, display: r.display, level: r.level });
        }
      },
      writeUserGoals: async (userId, goals) => { events.push('graph:write:goals'); writes.goals.push(goals); },
      setTarget: async () => { events.push('graph:write:target'); },
      syncOntology: async () => {},
    });

    stubModule('../../src/llm/index.js', {
      generateJson: async ({ purpose, prompt, schema }) => {
        events.push(`llm:${purpose}`);
        if (llmDown) throw new (require('../../src/lib/errors.js').AppError)(502, 'LLM_ERROR', 'down');
        if (purpose === 'question.write_ungrounded') {
          // No corpus in this test → the bank falls back to ungrounded questions
          const [, skill, format, difficulty] = /Skill: (.+)\nFormat: (\w+)\nDifficulty: (\w+)/.exec(prompt);
          const mc = format === 'multiple_choice';
          return {
            data: schema.parse({
              question_text: `(${++questionSeq}) Explain a core ${difficulty} concept of ${skill} in practice?`,
              options: mc ? ['Alpha', 'Beta', 'Gamma', 'Delta'] : null,
              correct_answer: mc ? 'Beta' : `A good answer about ${skill} covers the fundamentals and trade-offs.`,
              explanation: 'because',
              key_points: mc ? null : ['fundamentals', 'trade-offs'],
            }),
          };
        }
        if (purpose === 'onboarding.followups') {
          const ids = [...prompt.matchAll(/- id=(\S+) \|/g)].map((x) => x[1]);
          return { data: { questions: ids.map((id) => ({ id, question: `Tell me more about ${id.split(':')[1]} in your own words?` })) } };
        }
        throw new Error(`unexpected llm purpose ${purpose}`);
      },
    });

    const fakeSession = { run: async () => ({ records: [] }), executeWrite: async (fn) => fn({ run: async () => ({ records: [] }) }), close: async () => {} };
    stubModule('../../src/db/neo4j.js', { driver: { session: () => fakeSession }, testConnection: async () => {}, close: async () => {} });

    app = require('../../src/app.js');
    pool = require('../../src/db/postgres.js').pool;
    m = {
      users: require('../../src/models/user.js'),
      assess: require('../../src/assessment/index.js'),
      upd: require('../../src/services/graphUpdate.service.js'),
      gap: require('../../src/services/gapAnalysis.service.js'),
      graph: require('../../src/graph/index.js'),
    };
    ok = true;
  } catch (err) {
    process.stderr.write(`[integration] graph-first setup failed — skipping: ${err.stack || err.message}\n`);
  }
}, 120_000);

afterAll(async () => {
  await pool?.end().catch(() => {});
  await server?.stop();
});

beforeEach(() => {
  events.length = 0;
  graphDown = false;
  llmDown = false;
  fixture = freshFixture();
  writes = { ratings: [], goals: [] };
});

const itDb = (name, fn) => it(name, async (ctx) => (ok ? fn(ctx) : ctx.skip()), 30_000);

let n = 0;
async function newUserWithJd() {
  const user = await m.users.create({ email: `g${++n}-${Date.now()}@x.com`, name: 'T', passwordHash: 'h' });
  const { rows: r } = await pool.query(
    "INSERT INTO resumes (user_id, original_filename, status, structured_data, graph_ingested) VALUES ($1,'cv.pdf','parsed','{}'::jsonb,true) RETURNING id",
    [user.id]
  );
  const { rows: j } = await pool.query(
    "INSERT INTO job_descriptions (user_id, resume_id, raw_text, role_title, structured_data, status) VALUES ($1,$2,$3,'Backend Engineer','{}'::jsonb,'ready') RETURNING id",
    [user.id, r[0].id, 'x'.repeat(80)]
  );
  const token = require('../../src/services/auth.js').signAccessToken({ id: user.id, role: 'user' });
  return { user, resumeId: r[0].id, jdId: j[0].id, token };
}
const api = (method, url, token) => request(app)[method](url).set('Authorization', `Bearer ${token}`);
const consultations = async (userId, purpose) =>
  (await pool.query('SELECT * FROM graph_consultations WHERE user_id = $1 AND purpose = $2 ORDER BY created_at', [userId, purpose])).rows;

describe('asking questions consults the graph first', () => {
  itDb('test generation: graph read happens BEFORE the LLM, is audited, and decides the questions', async () => {
    const u = await newUserWithJd();
    const res = await m.assess.create({ userId: u.user.id, resumeId: u.resumeId, jdId: u.jdId, mode: 'test' });

    expect(events.indexOf('graph:read')).toBeGreaterThanOrEqual(0);
    expect(events.indexOf('graph:read')).toBeLessThan(events.findIndex((e) => e.startsWith('llm:question.')));

    // Audit trail linked both ways
    const [c] = await consultations(u.user.id, 'question.generate');
    expect(c).toBeTruthy();
    expect(c.ref_id).toBe(res.test_id);
    expect(c.target_jd_id).toBe(u.jdId);
    expect(c.snapshot.focus.length).toBeGreaterThan(0);
    const { rows } = await pool.query('SELECT consultation_id, questions FROM tests WHERE id = $1', [res.test_id]);
    expect(rows[0].consultation_id).toBe(c.id);

    // The graph — not the LLM — picked the skills, difficulty and format; each question says why
    const qs = rows[0].questions;
    expect(qs.length).toBeGreaterThan(0);
    for (const q of qs) {
      expect(q.graph_basis).toMatchObject({ skill: expect.any(String), status: expect.any(String), reason: expect.any(String) });
      expect(['easy', 'medium', 'hard']).toContain(q.difficulty);
    }
    const k8s = qs.find((q) => q.skill === 'Kubernetes');
    expect(k8s).toMatchObject({ type: 'multiple_choice', difficulty: 'easy' });
    expect(k8s.graph_basis).toMatchObject({ status: 'missing', importance: 'must_have' });
    // correct answers never leak to the client payload
    expect(JSON.stringify(res.questions)).not.toMatch(/correct_answer|A good answer/);
    expect(qs.every((q) => q.grounded === false)).toBe(true); // empty corpus → clearly flagged as ungrounded
    expect(new Set(qs.find((q) => q.type === 'multiple_choice').options)).toEqual(new Set(['Alpha', 'Beta', 'Gamma', 'Delta']));
  });

  itDb('graph unavailable → generation is refused (503): no LLM call, no test, no silent fallback', async () => {
    const u = await newUserWithJd();
    graphDown = true;
    await expect(m.assess.create({ userId: u.user.id, resumeId: u.resumeId, jdId: u.jdId, mode: 'test' })).rejects.toMatchObject({ status: 503, code: 'GRAPH_UNAVAILABLE' });
    expect(events.some((e) => e.startsWith('llm:'))).toBe(false);
    expect((await pool.query('SELECT 1 FROM tests WHERE user_id = $1', [u.user.id])).rowCount).toBe(0);
    expect(await consultations(u.user.id, 'question.generate')).toHaveLength(0);
  });

  itDb('the same rule holds over HTTP', async () => {
    const u = await newUserWithJd();
    graphDown = true;
    const res = await api('post', '/api/test/generate', u.token).send({ resume_id: u.resumeId, jd_id: u.jdId });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('GRAPH_UNAVAILABLE');

    graphDown = false;
    const ok = await api('post', '/api/test/generate', u.token).send({ resume_id: u.resumeId, jd_id: u.jdId });
    expect(ok.status).toBe(201);
    expect(ok.body.graph.consultation_id).toBeTruthy();
    expect(ok.body.questions[0].graph_basis).toBeTruthy();
  });

  itDb('the graph sees more than the resume: a low self-rating changes what is asked', async () => {
    const u = await newUserWithJd();
    const before = await m.assess.create({ userId: u.user.id, resumeId: u.resumeId, jdId: u.jdId, mode: 'test' });
    const pgBefore = before.questions.find((q) => q.skill === 'PostgreSQL');

    fixture.selfRated.push({ name: 'postgresql', display: 'PostgreSQL', level: 1 });
    const after = await m.assess.create({ userId: u.user.id, resumeId: u.resumeId, jdId: u.jdId, mode: 'test' });
    const pgAfter = after.questions.find((q) => q.skill === 'PostgreSQL');
    expect(pgBefore.graph_basis.status).toBe('claimed_unverified');
    expect(pgAfter.graph_basis.status).toBe('doubtful_claim');
    expect(pgAfter.difficulty).toBe('easy');
  });
});

describe('producing reports consults the graph', () => {
  itDb('gap analysis report is built from a graph consultation and linked to it', async () => {
    const u = await newUserWithJd();
    const report = await m.gap.analyzeGap(u.user.id, u.resumeId, u.jdId);

    expect(events).toEqual(expect.arrayContaining(['graph:write:target', 'graph:read']));
    const [c] = await consultations(u.user.id, 'report.gap_analysis');
    expect(c).toBeTruthy();
    expect(report.graph_consultation_id).toBe(c.id);

    expect(report.missing_skills.map((s) => s.name).sort()).toEqual(['Go', 'Kubernetes']);
    const node = report.matched_skills.find((s) => s.name === 'Node.js');
    expect(node).toMatchObject({ status: 'verified_strong' }); // knows about assessments, not just the resume
    expect(report.must_have_match_percentage).toBe(67);
    const { rows } = await pool.query('SELECT consultation_id FROM gap_analyses WHERE user_id = $1', [u.user.id]);
    expect(rows[0].consultation_id).toBe(c.id);
  });

  itDb('gap report refuses to be produced when the graph is down', async () => {
    const u = await newUserWithJd();
    graphDown = true;
    await expect(m.gap.analyzeGap(u.user.id, u.resumeId, u.jdId)).rejects.toMatchObject({ status: 503 });
    expect((await pool.query('SELECT 1 FROM gap_analyses WHERE user_id = $1', [u.user.id])).rowCount).toBe(0);
  });

  itDb('test report insights consult the graph and compare against the pre-test state', async () => {
    const u = await newUserWithJd();
    const t = await m.assess.create({ userId: u.user.id, resumeId: u.resumeId, jdId: u.jdId, mode: 'test' });
    events.length = 0;
    const out = await m.upd.buildGapInsights(u.user.id, t.test_id, [
      { skill: 'Kubernetes', avg_score: 2 },
      { skill: 'Python', avg_score: 9 },
    ]);
    expect(events).toContain('graph:read');
    const [c] = await consultations(u.user.id, 'report.test_results');
    expect(c.ref_id).toBe(t.test_id);
    expect(out.consultation_id).toBe(c.id);
    expect(out.insights.find((i) => i.skill === 'Kubernetes')).toMatchObject({ type: 'gap_confirmed', status_before: 'missing' });
  });

  itDb('results endpoint syncs owed results to the graph exactly once, then reports', async () => {
    const u = await newUserWithJd();
    const t = await m.assess.create({ userId: u.user.id, resumeId: u.resumeId, jdId: u.jdId, mode: 'test' });
    await pool.query(`UPDATE tests SET status = 'completed', completed_at = NOW() WHERE id = $1`, [t.test_id]);
    await pool.query(
      `INSERT INTO test_scores (test_id, question_index, skill, question_type, raw_score) VALUES ($1, 0, 'Kubernetes', 'multiple_choice', 3)`,
      [t.test_id]
    );

    expect((await m.upd.syncTestToGraph(u.user.id, t.test_id)).synced).toBe(true);
    expect((await m.upd.syncTestToGraph(u.user.id, t.test_id)).synced).toBe(false); // claimed once

    const res = await api('get', `/api/test/${t.test_id}/results`, u.token);
    expect(res.status).toBe(200);
    expect(res.body.data.graph.consultation_id).toBeTruthy();
  });

  itDb('results report is refused (503) while the graph is down', async () => {
    const u = await newUserWithJd();
    const t = await m.assess.create({ userId: u.user.id, resumeId: u.resumeId, jdId: u.jdId, mode: 'test' });
    await pool.query(`UPDATE tests SET status = 'completed', graph_synced_at = NOW() WHERE id = $1`, [t.test_id]);
    await pool.query(`INSERT INTO test_scores (test_id, question_index, skill, question_type, raw_score) VALUES ($1, 0, 'Kubernetes', 'multiple_choice', 3)`, [t.test_id]);
    graphDown = true;
    expect((await api('get', `/api/test/${t.test_id}/results`, u.token)).status).toBe(503);
  });
});

describe('onboarding is driven by, and feeds, the graph', () => {
  itDb('GET lists skills chosen from the graph, and records the consultation', async () => {
    const u = await newUserWithJd();
    const res = await api('get', '/api/onboarding', u.token);
    expect(res.status).toBe(200);
    const names = res.body.data.skills_to_rate.map((s) => s.name);
    expect(names).toEqual(expect.arrayContaining(['node.js', 'kubernetes', 'postgresql', 'go', 'python']));
    expect(res.body.data.skills_to_rate.find((s) => s.name === 'kubernetes')).toMatchObject({ status: 'missing', hint: 'Must-have for this role' });
    expect(res.body.data.profile.target_role).toBe('Backend Engineer'); // defaulted from the JD
    expect(await consultations(u.user.id, 'onboarding.questions')).toHaveLength(1);
  });

  itDb('is unavailable (503) when the graph is down', async () => {
    const u = await newUserWithJd();
    graphDown = true;
    expect((await api('get', '/api/onboarding', u.token)).status).toBe(503);
  });

  itDb('validates answers and rejects skills outside the user’s graph', async () => {
    const u = await newUserWithJd();
    const put = (body) => api('put', '/api/onboarding/answers', u.token).send(body);
    expect((await put({ profile: { timeline_weeks: 0 } })).status).toBe(422);
    expect((await put({ profile: { self_level: 'god' } })).status).toBe(422);
    expect((await put({ ratings: [{ skill: 'kubernetes', level: 6 }] })).status).toBe(422);
    const unknown = await put({ ratings: [{ skill: 'Cobol', level: 3 }] });
    expect(unknown.status).toBe(422);
    expect(unknown.body.error.message).toMatch(/not one of the skills/);
    expect(writes.ratings).toHaveLength(0); // nothing reached the graph
  });

  itDb('saves ratings to Postgres AND the graph, and later consultations see them', async () => {
    const u = await newUserWithJd();
    const res = await api('put', '/api/onboarding/answers', u.token).send({
      profile: { target_role: 'Backend Engineer', timeline_weeks: 8, weekly_hours: 10, self_level: 'mid', learning_style: 'practice', concerns: null },
      ratings: [{ skill: 'PostgreSQL', level: 1 }, { skill: 'kubernetes', level: 2 }],
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ saved_ratings: 2, saved_profile_fields: 6 });
    expect(writes.ratings.map((r) => [r.name, r.level])).toEqual([['postgresql', 1], ['kubernetes', 2]]);
    expect(writes.goals[0]).toMatchObject({ weekly_hours: 10, self_level: 'mid' });
    const { rows } = await pool.query('SELECT skill_name, level FROM skill_self_ratings WHERE user_id = $1 ORDER BY skill_name', [u.user.id]);
    expect(rows.map((r) => [r.skill_name, r.level])).toEqual([['kubernetes', 2], ['postgresql', 1]]);

    // Partial update keeps the other fields; re-saving a rating overwrites it
    await api('put', '/api/onboarding/answers', u.token).send({ profile: { weekly_hours: 12 }, ratings: [{ skill: 'kubernetes', level: 4 }] });
    const state = (await api('get', '/api/onboarding', u.token)).body.data;
    expect(state.profile).toMatchObject({ weekly_hours: 12, timeline_weeks: 8, learning_style: 'practice' });
    expect(state.skills_to_rate.find((s) => s.name === 'kubernetes').rating).toBe(4);
    expect(state.skills_to_rate.find((s) => s.name === 'kubernetes').status).toBe('self_reported'); // graph now knows
  });

  itDb('a failing graph write rejects the save before touching Postgres', async () => {
    const u = await newUserWithJd();
    // first call (the consult) works, the write then fails
    const q = require('../../src/graph/queries.js');
    const original = q.writeSelfRatings;
    q.writeSelfRatings = async () => { throw new Error('write failed'); };
    try {
      const res = await api('put', '/api/onboarding/answers', u.token).send({ ratings: [{ skill: 'go', level: 3 }] });
      expect(res.status).toBe(500);
      expect((await pool.query('SELECT 1 FROM skill_self_ratings WHERE user_id = $1', [u.user.id])).rowCount).toBe(0);
    } finally {
      q.writeSelfRatings = original;
    }
  });

  itDb('generates follow-ups from graph discrepancies, with a template fallback when the LLM is down', async () => {
    const u = await newUserWithJd();
    fixture.selfRated.push({ name: 'postgresql', display: 'PostgreSQL', level: 1 }); // claims 3 yrs but rates 1
    fixture.selfRated.push({ name: 'go', display: 'Go', level: 5 }); //                 rates 5 but nothing on resume

    const res = await api('post', '/api/onboarding/followups', u.token);
    expect(res.status).toBe(200);
    const f = res.body.data.followups;
    expect(f.map((x) => x.kind)).toEqual(expect.arrayContaining(['overclaim_vs_self', 'confident_no_evidence', 'missing_must_have']));
    expect(f.length).toBeLessThanOrEqual(3);
    expect(f[0].question).toMatch(/in your own words/); // LLM-reworded
    expect(events.indexOf('graph:read')).toBeLessThan(events.indexOf('llm:onboarding.followups'));
    expect(await consultations(u.user.id, 'onboarding.followups')).toHaveLength(1);

    // answer one
    const ans = await api('put', '/api/onboarding/followups', u.token).send({ answers: [{ id: f[0].id, answer: 'I used it at my last job.' }] });
    expect(ans.status).toBe(200);
    expect(ans.body.data.followups[0].answer).toBe('I used it at my last job.');
    expect((await api('put', '/api/onboarding/followups', u.token).send({ answers: [{ id: 'nope', answer: 'x' }] })).status).toBe(400);

    // regenerate with the LLM down: templates, and the earlier answer is preserved
    llmDown = true;
    const again = await api('post', '/api/onboarding/followups', u.token);
    expect(again.status).toBe(200);
    expect(again.body.data.followups[0].question).not.toMatch(/in your own words/);
    expect(again.body.data.followups.find((x) => x.id === f[0].id).answer).toBe('I used it at my last job.');
  });

  itDb('completion requires goals and at least one rating', async () => {
    const u = await newUserWithJd();
    const first = await api('post', '/api/onboarding/complete', u.token);
    expect(first.status).toBe(422);
    expect(first.body.error.message).toMatch(/goals/);

    await api('put', '/api/onboarding/answers', u.token).send({
      profile: { target_role: 'Backend Engineer', timeline_weeks: 6, weekly_hours: 8, self_level: 'junior', learning_style: 'mixed' },
    });
    expect((await api('post', '/api/onboarding/complete', u.token)).body.error.message).toMatch(/rate at least one skill/);

    await api('put', '/api/onboarding/answers', u.token).send({ ratings: [{ skill: 'node.js', level: 4 }] });
    const done = await api('post', '/api/onboarding/complete', u.token);
    expect(done.status).toBe(200);
    expect((await api('get', '/api/onboarding', u.token)).body.data.status).toBe('completed');
  });

  itDb('users cannot see each other’s audit trail', async () => {
    const a = await newUserWithJd();
    const b = await newUserWithJd();
    await api('get', '/api/onboarding', a.token);
    const mine = await api('get', '/api/graph/consultations', a.token);
    const theirs = await api('get', '/api/graph/consultations', b.token);
    expect(mine.body.data.length).toBeGreaterThan(0);
    expect(theirs.body.data).toHaveLength(0);
    expect(mine.body.data[0]).toMatchObject({ purpose: 'onboarding.questions' });
  });
});

describe('structural guard', () => {
  // Any service that asks questions or produces reports must go through the graph gateway.
  // Every generator is built; nothing is exempt.
  const dir = path.resolve(import.meta.dirname, '../../src/services');
  const assessmentDir = path.resolve(import.meta.dirname, '../../src/assessment');
  const CONSUMERS = new Set(['questionBank.service.js']); // receive a context from a caller: must assert it
  const generators = fs.readdirSync(dir).filter((f) => /(onboarding\.service|questionBank\.service|interview|report)/i.test(f) && f.endsWith('.js'));

  // interview, assessment and report live in their own folders and have dedicated checks below
  it('finds the generator modules', () => expect(generators.sort()).toEqual(['onboarding.service.js', 'questionBank.service.js']));

  it('the mock-interview service consults the graph for questions and for its report', () => {
    const src = fs.readFileSync(path.resolve(import.meta.dirname, '../../src/interview/service.js'), 'utf8');
    expect(src).toMatch(/purpose: 'interview\.question'/);
    expect(src).toMatch(/purpose: 'report\.interview'/);
    expect((src.match(/assertGraphContext\(/g) || []).length).toBeGreaterThanOrEqual(3); // start, each question, report
  });

  it('coding practice consults the graph before it chooses, serves or generates a problem', () => {
    const src = fs.readFileSync(path.resolve(import.meta.dirname, '../../src/coding/service.js'), 'utf8');
    expect(src).toMatch(/purpose: 'coding\.practice'/);
    expect((src.match(/consultGraph\(/g) || []).length).toBeGreaterThanOrEqual(3); // recommend, get, generate
    expect((src.match(/assertGraphContext\(/g) || []).length).toBeGreaterThanOrEqual(3);
  });

  it('the system design round consults the graph before choosing a problem and before reviewing it', () => {
    const src = fs.readFileSync(path.resolve(import.meta.dirname, '../../src/design/service.js'), 'utf8');
    expect(src).toMatch(/purpose: 'design\.round'/);
    expect((src.match(/consultGraph\(/g) || []).length).toBeGreaterThanOrEqual(2); // start, evaluate
    expect((src.match(/assertGraphContext\(/g) || []).length).toBeGreaterThanOrEqual(2);
    expect(src.indexOf('consultGraph(', src.indexOf('async function evaluate'))).toBeLessThan(src.indexOf('agents.judge('));
  });

  it('the final report consults the graph (report.final) and asserts the context', () => {
    const src = fs.readFileSync(path.resolve(import.meta.dirname, '../../src/report/service.js'), 'utf8');
    expect(src).toMatch(/purpose: 'report\.final'/);
    expect(src).toMatch(/assertGraphContext\(/);
    expect(src.indexOf('consultGraph(')).toBeLessThan(src.indexOf('repo.insert('));
  });

  it('the assessment engine (which serves every question) uses the knowledge-graph gateway', () => {
    const src = fs.readFileSync(path.join(assessmentDir, 'service.js'), 'utf8');
    expect(src).toMatch(/consultGraph/);
    expect(src).toMatch(/assertGraphContext/);
    // adaptive and review serve questions outside create(): each path must consult the graph
    expect((src.match(/consultGraph\(/g) || []).length).toBeGreaterThanOrEqual(2);
  });

  it.each(generators)('%s uses the knowledge-graph gateway', (file) => {
    const src = fs.readFileSync(path.join(dir, file), 'utf8');
    if (!CONSUMERS.has(file)) expect(src).toMatch(/consultGraph/);
    expect(src).toMatch(/assertGraphContext/);
  });

  it('consultGraph is the only producer of a stamped context', () => {
    const offenders = [];
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.js') && /buildContext\(/.test(fs.readFileSync(p, 'utf8')) && !/graph[\\/]/.test(p)) offenders.push(p);
    });
    walk(path.resolve(import.meta.dirname, '../../src'));
    expect(offenders).toEqual([]); // nobody outside src/graph builds a context by hand
  });
});
