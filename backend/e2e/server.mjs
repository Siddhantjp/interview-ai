// A complete, self-contained backend for browser end-to-end tests.
//
//   node e2e/server.mjs            (PORT, default 3200)
//
// Real: Express app, a throwaway PostgreSQL (embedded binaries), row-level security with an ordinary role, the SQL
// and Python sandboxes, every route. Stubbed: Neo4j (an in-memory picture of what each user has shown) and the
// language model (canned, schema-valid answers), so nothing external is needed and no quota is spent.
import { createRequire } from 'node:module';
import { startEmbeddedPg, migrate } from '../tests/helpers/embeddedPg.js';

const require = createRequire(import.meta.url);
const PORT = Number(process.env.PORT || 3200);

const server = await startEmbeddedPg();
Object.assign(process.env, server.env, {
  // Self-contained: never depend on (or use) a developer's .env. Neo4j is stubbed below, so these only satisfy
  // config validation; the JWT values are throwaway test secrets.
  NEO4J_URI: 'neo4j://127.0.0.1:7687',
  NEO4J_USER: 'neo4j',
  NEO4J_PASSWORD: 'e2e-not-used',
  QUEUE_MODE: 'inline',
  JWT_ACCESS_SECRET: 'e2e-access-secret-e2e-access-secret-1234',
  JWT_REFRESH_PEPPER: 'e2e-refresh-pepper-e2e-refresh-pepper-1234',
  NODE_ENV: 'test',
  RLS_UNSCOPED: 'deny',
  CORS_ORIGINS: process.env.E2E_ORIGIN || 'http://localhost:5273',
  APP_BASE_URL: process.env.E2E_ORIGIN || 'http://localhost:5273',
  LOCAL_STORAGE_DIR: process.env.E2E_STORAGE || '',
});
if (!process.env.LOCAL_STORAGE_DIR) delete process.env.LOCAL_STORAGE_DIR;
await migrate(server.databaseUrl, 'up');

const stub = (rel, exports) => {
  const id = require.resolve(rel);
  require.cache[id] = { id, filename: id, loaded: true, exports };
};

// ── Neo4j: what each user has demonstrated, in memory ─────────────────────────────
const demonstrated = new Map(); // userId -> [{ name, display, score, questionCount, at }]
stub('../src/graph/queries.js', {
  fetchRows: async (userId, jdId) => ({
    user: { name: 'E2E Candidate' },
    target: jdId ? { roleTitle: 'Data Engineer', seniority: 'mid' } : null,
    required: jdId ? [{ name: 'sql', display: 'SQL', category: 'language', importance: 'must_have' }, { name: 'python', display: 'Python', category: 'language', importance: 'nice_to_have' }, { name: 'system design', display: 'System design', category: 'concept', importance: 'nice_to_have' }] : [],
    claimed: [], selfRated: [], demonstrated: demonstrated.get(userId) || [], evidence: [], prerequisites: [],
  }),
  writeSelfRatings: async () => {}, writeUserGoals: async () => {}, setTarget: async () => {}, syncOntology: async () => {},
});
stub('../src/db/neo4j.js', {
  driver: { session: () => ({ run: async () => ({ records: [] }), executeWrite: async (fn) => fn({ run: async () => ({ records: [] }) }), executeRead: async (fn) => fn({ run: async () => ({ records: [] }) }), close: async () => {} }) },
  testConnection: async () => {}, close: async () => {},
});
// Writing the resume into Neo4j: keep only the Postgres bookkeeping the real implementation does.
stub('../src/services/knowledgeGraph.service.js', {
  ingestResumeToGraph: async (resumeId, userId) => {
    await require('../src/db/postgres.js').pool.query(
      `UPDATE resumes SET graph_ingested = (id = $1), graph_ingested_at = CASE WHEN id = $1 THEN NOW() ELSE graph_ingested_at END WHERE user_id = $2`,
      [resumeId, userId],
    );
    return {};
  },
  getUserGraph: async () => ({}),
  plain: (v) => v,
});
const gu = require('../src/services/graphUpdate.service.js');
gu.recordSkillScores = async (userId, { scores }) => {
  const list = demonstrated.get(userId) || [];
  for (const s of scores) list.push({ name: s.name, display: s.display || s.name, score: s.score, questionCount: s.questionCount, at: new Date().toISOString() });
  demonstrated.set(userId, list);
  return { skills_updated: scores.length };
};

// ── The language model: canned but schema-valid ──────────────────────────────────
let seq = 0;
const RESUME = {
  personal_info: { name: 'E2E Candidate', email: 'e2e@example.com', phone: '555-0100', location: 'Remote' },
  skills: [{ name: 'SQL', category: 'language', years_experience: 3 }, { name: 'Python', category: 'language', years_experience: 2 }],
  projects: [], experience: [{ company: 'Acme', role: 'Data Analyst', duration: '2022-2024', responsibilities: ['Built SQL reports that cut manual work by 30%'], skills_used: ['SQL'] }],
  education: [{ institution: 'State University', degree: 'BSc Computer Science', year: '2021' }], total_years_experience: 3,
};
const JD = { role_title: 'Data Engineer', seniority_level: 'mid', required_skills: [{ name: 'SQL', importance: 'must_have', category: 'language' }, { name: 'Python', importance: 'nice_to_have', category: 'language' }], responsibilities: ['Write SQL pipelines'], min_years_experience: 2 };
stub('../src/llm/index.js', {
  budget: { usage: async () => ({ used: 0, limit: 0, remaining: null, window_hours: 24 }), check: async () => ({ exceeded: false }), record() {} },
  generateJson: async ({ purpose, prompt, schema }) => {
    const parse = (o) => ({ data: schema.parse(o), attempts: 1, usage: { in: 1, out: 1 } });
    if (purpose === 'resume.extract') return parse(RESUME);
    if (purpose === 'jd.extract') return parse(JD);
    if (purpose === 'design.judge') {
      const ids = [...prompt.matchAll(/^([a-z_]+\.\d+): /gm)].map((x) => x[1]);
      return parse({ judgments: ids.map((id, i) => ({ id, status: i % 2 ? 'partial' : 'yes', evidence: 'users create short links' })) });
    }
    if (purpose === 'design.summary') return parse({ summary: 'A reasonable first design with sensible components and some gaps in failure handling to practise next.', strengths: ['Clear flow'], improvements: ['Cover failure handling'], next_steps: ['Redo with replicas'] });
    if (purpose === 'report.narrative') return parse({ summary: 'You are partway to ready: strong in SQL with room to grow elsewhere, and the plan below targets the gaps.', strengths: ['SQL'], priorities: ['System design'], next_steps: ['Practise'] });

    // Questions: ungrounded (the corpus is stubbed empty). Multiple choice answers are always "Beta", so a test
    // can answer right or wrong on purpose; written answers containing GOOD are graded correct.
    if (purpose === 'question.write_ungrounded') {
      const [, skill, format, difficulty] = /Skill: (.+)\nFormat: (\w+)\nDifficulty: (\w+)/.exec(prompt);
      const mc = format === 'multiple_choice';
      return parse({
        question_text: `(${++seq}) Which statement about ${skill} is correct at the ${difficulty} level, in practice?`,
        options: mc ? ['Alpha is always right', 'Beta is the correct choice', 'Gamma never applies', 'Delta is deprecated'] : null,
        correct_answer: mc ? 'Beta is the correct choice' : `A good answer about ${skill} covers the fundamentals and the trade-offs.`,
        explanation: 'Beta follows from how the tool works; the others contradict the documentation.',
        key_points: mc ? null : [`explains the fundamentals of ${skill}`, 'discusses trade-offs'],
      });
    }
    if (purpose === 'answer.grade') {
      const n = [...prompt.matchAll(/^ {2}(\d+)\. /gm)].length;
      const answer = /<<<CANDIDATE_ANSWER\n([\s\S]*?)\nCANDIDATE_ANSWER>>>/.exec(prompt)?.[1] || '';
      const good = answer.includes('GOOD');
      return parse({
        criteria: Array.from({ length: n }, (_, index) => ({ index, status: good ? 'yes' : 'no', evidence: good ? 'quoted' : '' })),
        contradictions: [], feedback: good ? 'Clear and complete.' : 'Cover the fundamentals and the trade-offs.',
      });
    }

    // The interview panel.
    if (purpose === 'interview.panelist') {
      const phase = /Interview phase: (\w+)/.exec(prompt)?.[1] || 'technical';
      return parse({ message: `[${phase}] Tell me about a time you used SQL to solve a real problem, and what you would do differently. (${++seq})` });
    }
    if (purpose === 'interview.evaluate') {
      const answer = /<<<CANDIDATE\n([\s\S]*?)\nCANDIDATE>>>/.exec(prompt)?.[1] || '';
      const level = answer.length > 80 ? 8 : 5;
      return parse({
        relevance: level, correctness: level, depth: level, structure: level, clarity: level,
        strengths: level >= 7 ? ['clear reasoning'] : [], gaps: level < 7 ? ['no concrete detail'] : [],
        evidence: [{ quote: answer.slice(0, 40) || 'n/a', note: 'stated directly' }],
        flags: { off_topic: false, evasive: false, incorrect_claims: [] },
      });
    }
    if (purpose === 'interview.candidate_questions') return parse({ message: 'Good question. In general this role owns the data pipelines described in the job.' });
    if (purpose === 'interview.summary') {
      return parse({
        summary: 'You gave structured answers with concrete SQL examples; the technical depth was good and the behavioural answers can be tighter.',
        strengths: ['Concrete SQL examples'], improvements: ['Quantify the results'], next_steps: ['Take a Python quiz'],
      });
    }

    // Resume coaching (rewrites only reword what the resume says).
    if (purpose === 'resume.feedback') {
      return parse({
        summary: 'Your experience reads clearly; lead each bullet with the result and put a number on it where you can.',
        rewrites: [{ original: 'Built SQL reports that cut manual work by 30%', improved: 'Cut manual reporting work by 30% by building SQL reports', why: 'Leads with the result' }],
        suggestions: ['Add one line on the scale of the data you handled'],
      });
    }

    // Generated coding problems: really verified by running them, so these are real, correct problems.
    if (purpose === 'coding.generate') {
      const k = ++seq;
      if (/SQL \(SQLite dialect\)/.test(prompt)) {
        return parse({
          title: `Customer totals ${k}`,
          statement: `Problem ${k}. Return each customer and the sum of their order amounts as \`total\`, ordered by customer name ascending.`,
          schema_sql: 'CREATE TABLE orders (id INTEGER PRIMARY KEY, customer TEXT NOT NULL, amount INTEGER NOT NULL);',
          datasets: [
            { name: 'example', data_sql: "INSERT INTO orders VALUES (1,'ann',10),(2,'bob',5),(3,'ann',7);" },
            { name: 'single order', data_sql: "INSERT INTO orders VALUES (1,'cy',3);" },
            { name: 'empty table', data_sql: '' },
            { name: 'many customers', data_sql: "INSERT INTO orders VALUES (1,'zed',1),(2,'amy',2),(3,'amy',2),(4,'zed',9);" },
          ],
          reference_solution: 'SELECT customer, SUM(amount) AS total FROM orders GROUP BY customer ORDER BY customer',
          ordered: true,
          buggy_solutions: ['SELECT customer, COUNT(*) AS total FROM orders GROUP BY customer ORDER BY customer'],
          hints: ['Group the rows by customer.', 'SUM adds the amounts in each group.'],
          explanation: 'GROUP BY customer forms one group per customer; SUM(amount) totals each group; ORDER BY sorts by name.',
        });
      }
      return parse({
        title: `Second largest ${k}`,
        statement: `Problem ${k}. Return the second largest distinct number in a list, or null when there is none. Example: [3, 1, 3, 2] gives 2.`,
        entrypoint: 'second_largest',
        starter_code: 'def second_largest(nums):\n    pass\n',
        reference_solution: 'def second_largest(nums):\n    s = sorted(set(nums), reverse=True)\n    return s[1] if len(s) > 1 else None\n',
        compare: 'exact',
        tests: [
          { args: [[3, 1, 3, 2]], expected: 2 }, { args: [[5, 4]], expected: 4 }, { args: [[1]], expected: null },
          { args: [[]], expected: null }, { args: [[7, 7, 7]], expected: null }, { args: [[-1, -5, -3]], expected: -3 },
        ],
        buggy_solutions: ['def second_largest(nums):\n    s = sorted(nums, reverse=True)\n    return s[1] if len(s) > 1 else None\n'],
        hints: ['Duplicates do not count twice.', 'Think about lists with fewer than two distinct values.'],
        explanation: 'Remove duplicates with set(), sort descending, and take the second item when it exists.',
      });
    }
    if (purpose === 'onboarding.followups') {
      const ids = [...prompt.matchAll(/^- ?\(?([a-z0-9_:-]+)\)?/gim)].map((x) => x[1]);
      return parse({ questions: ids.map((id) => ({ id, question: 'Could you say more about your experience with this skill?' })) });
    }
    throw new Error(`e2e model stub has no answer for "${purpose}"`);
  },
});
// The corpus is stubbed empty; the question writer is the real one, talking to the stubbed model above.
const { createQuestionWriter } = require('../src/rag/questionWriter.js');
stub('../src/rag/index.js', {
  retriever: { retrieve: async () => ({ chunks: [] }) },
  embedder: {}, tagger: {}, ingestor: {}, store: {},
  writer: createQuestionWriter({ gateway: require('../src/llm/index.js'), model: 'stub', log: { info() {}, warn() {} } }),
});

const app = require('../src/app.js');
require('../src/workers/handlers.js'); // as server.js does: background jobs (resume, job description, prewarm) run inline
const { pool } = require('../src/db/postgres.js');

// Skills for normalisation, and the hand-written coding problems (the Python runtime is real and verifies the Python ones).
const seedSkills = require('../scripts/seed-skills.js');
await require('../src/models/skill').seed(seedSkills.flatten()); // (run() would close the pool)
const coding = require('../src/coding');
const summary = await coding.seedAuthored(require('../src/coding/problems.seed.js'));

// ── test-only helpers (this server never runs outside the e2e suite) ─────────────
const express = require('express');
const e2e = express.Router();
e2e.use(express.json());
// Give a user a finished report to share.
e2e.post('/report', (req, res) => require('../src/db/rls.js').runAsSystem(async () => {
  const { rows: u } = await pool.query('SELECT id FROM users WHERE email = $1', [req.body.email]);
  const data = {
    version: 1, role: 'Data Engineer', company: 'Acme', seniority: 'mid', candidate: { name: 'E2E Candidate' }, generated_at: new Date().toISOString(),
    evidence: { level: 'partial', assessments: 1, interviews: 0 },
    readiness: { score: 72, skills_score: 72, interview_score: null, verdict: 'nearly_ready', verdict_label: 'Nearly ready', confidence: 'medium', verified_share: 40, notes: [], must_have_gaps: [] },
    requirements: [{ name: 'sql', display: 'SQL', importance: 'must_have', status: 'verified_ok', level: 7.5, verified: true, assessments: 1, weak_prerequisites: [] }],
    strengths: [{ skill: 'SQL', level: 7.5, verified: true, importance: 'must_have' }], gaps: [], assessments: { count: 1, average: 7, by_mode: { test: 1 }, per_skill: [{ skill: 'SQL', score: 7.5, questions: 4 }], recent: [] },
    interview: null, plan: { weeks: 12, weekly_hours: 6, total_hours: 8, fits_timeline: true, phases: [], later: [], note: 'About 8 hours of work.' }, progress: null, due_reviews: 0,
    graph: { consultation_id: '00000000-0000-0000-0000-000000000001', summary: {} }, narrative: { summary: 'You are partway to ready, strongest in SQL.', strengths: ['SQL'], priorities: ['System design'], next_steps: ['Practise'], generated_by: 'rules' },
  };
  const { rows } = await pool.query("INSERT INTO reports (user_id, readiness, verdict, confidence, data) VALUES ($1,72,'nearly_ready','medium',$2::jsonb) RETURNING id", [u[0].id, JSON.stringify(data)]);
  res.json({ id: rows[0].id });
}).catch((e) => res.status(500).json({ error: e.message })));

// The test-only routes sit in front of the real app (whose catch-all would otherwise answer first).
const root = express();
root.use('/__e2e', e2e);
root.use(app);
root.listen(PORT, () => {
  console.log(`e2e backend ready on :${PORT} (coding problems: ${JSON.stringify(summary)})`);
});

const stop = async () => { await pool.end().catch(() => {}); await server.stop(); process.exit(0); };
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
