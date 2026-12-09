// End-to-end test of the background ingestion pipeline (resume.process / jd.process)
// using a real PostgreSQL, real PDF parsing and real file storage. Only the two
// external services — the LLM and Neo4j — are replaced with stubs.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import { startEmbeddedPg, migrate } from '../helpers/embeddedPg.js';
import { makePdf } from '../helpers/makePdf.js';

const require = createRequire(import.meta.url);

const RESUME_LINES = [
  'Ada Lovelace - Senior Software Engineer',
  'ada@example.com | London | 8 years of experience building web platforms',
  'Skills: ReactJS, Node, Postgres, k8s, Python, Docker',
  'Experience: Staff Engineer at Analytical Engines Ltd, built distributed systems',
];

const llmCalls = [];
const graphCalls = [];
let llmFails = 0;
let server;
let ok = false;
let m;

/** Replace a CommonJS module in Node's cache before the code under test requires it. */
function stubModule(relPath, exports) {
  const id = require.resolve(relPath);
  require.cache[id] = { id, filename: id, loaded: true, exports };
}

beforeAll(async () => {
  try {
    server = await startEmbeddedPg();
    Object.assign(process.env, server.env);
    await migrate(server.databaseUrl, 'up');

    stubModule('../../src/llm/index.js', {
      generateJson: async ({ purpose }) => {
        llmCalls.push(purpose);
        if (llmFails > 0) {
          llmFails -= 1;
          throw new (require('../../src/lib/errors.js').AppError)(422, 'LLM_INVALID_OUTPUT', 'AI output could not be validated.');
        }
        if (purpose === 'resume.extract') {
          return {
            data: {
              personal_info: { name: 'Ada Lovelace', email: 'ada@example.com', phone: '', location: 'London' },
              skills: [
                { name: 'ReactJS', category: 'framework', years_experience: 5 },
                { name: 'React', category: 'framework', years_experience: 3 },
                { name: 'Node', category: 'framework', years_experience: 4 },
                { name: 'k8s', category: 'tool', years_experience: null },
              ],
              projects: [{ name: 'Engine', description: 'x', skills_used: ['Postgres', 'Docker'], duration: null }],
              experience: [{ company: 'AE Ltd', role: 'Staff Engineer', duration: '3y', responsibilities: [], skills_used: ['Python'] }],
              education: [],
              total_years_experience: 8,
            },
          };
        }
        return {
          data: {
            role_title: 'Backend Engineer',
            seniority_level: 'senior',
            required_skills: [
              { name: 'Node.js', importance: 'must_have', category: 'framework' },
              { name: 'Kubernetes', importance: 'must_have', category: 'tool' },
              { name: 'Go', importance: 'nice_to_have', category: 'language' },
            ],
            responsibilities: [],
            min_years_experience: 5,
          },
        };
      },
    });

    stubModule('../../src/services/knowledgeGraph.service.js', {
      ingestResumeToGraph: async (resumeId, userId) => {
        graphCalls.push(resumeId);
        // Same "only one active resume per user" bookkeeping as the real implementation
        await require('../../src/db/postgres.js').pool.query(
          `UPDATE resumes SET graph_ingested = (id = $1),
                  graph_ingested_at = CASE WHEN id = $1 THEN NOW() ELSE graph_ingested_at END
            WHERE user_id = $2`,
          [resumeId, userId]
        );
        return {};
      },
      getUserGraph: async () => ({}),
    });
    stubModule('../../src/services/gapAnalysis.service.js', {
      analyzeGap: async () => ({ matched_skills: [{ name: 'Node.js' }], missing_skills: [{ name: 'Go' }] }),
      getLatestGapReport: async () => null,
    });

    m = {
      pool: require('../../src/db/postgres.js').pool,
      users: require('../../src/models/user.js'),
      skillModel: require('../../src/models/skill.js'),
      resumes: require('../../src/models/resume.js'),
      jds: require('../../src/models/jobDescription.js'),
      jobsSvc: require('../../src/services/jobs.js'),
      storage: require('../../src/lib/storage.js'),
      seed: require('../../scripts/seed-skills.js'),
    };
    require('../../src/workers/handlers.js'); // registers resume.process / jd.process
    await m.skillModel.seed(m.seed.flatten());
    ok = true;
  } catch (err) {
    process.stderr.write(`[integration] pipeline setup failed — skipping: ${err.stack || err.message}\n`);
  }
}, 120_000);

afterAll(async () => {
  await m?.pool.end().catch(() => {});
  await server?.stop();
});

const itDb = (name, fn) => it(name, async (ctx) => (ok ? fn(ctx) : ctx.skip()));
const newUser = () => m.users.create({ email: `u${crypto.randomUUID()}@x.com`, name: 'T', passwordHash: 'h' });

/** Store a PDF and create a resume row, as the upload controller does. */
async function addResume(userId, lines = RESUME_LINES, hash = crypto.randomUUID()) {
  const key = `resumes/${userId}/${crypto.randomUUID()}.pdf`;
  await m.storage.put(key, makePdf(lines), 'application/pdf');
  const r = await m.resumes.create({ userId, originalFilename: 'cv.pdf', rawText: null, status: 'uploaded', fileKey: key, fileHash: hash });
  return { resume: r, key };
}

async function waitFor(jobId, statuses = ['succeeded', 'failed'], ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const row = await m.jobsSvc.jobs.findById(jobId);
    if (statuses.includes(row.status)) return row;
    if (Date.now() > end) throw new Error(`job stuck in ${row.status}/${row.stage}`);
    await new Promise((r) => setTimeout(r, 40));
  }
}

describe('resume.process', () => {
  itDb('reads the PDF, extracts, canonicalizes skills and activates the graph', async () => {
    const u = await newUser();
    const { resume, key } = await addResume(u.id);
    llmCalls.length = 0;

    const job = await m.jobsSvc.start({ userId: u.id, kind: 'resume.process', refId: resume.id });
    const done = await waitFor(job.id);

    expect(done.status).toBe('succeeded');
    expect(done.progress).toBe(100);
    expect(done.result.summary).toMatchObject({ name: 'Ada Lovelace', roles: 1, projects: 1, total_years_experience: 8 });

    const row = await m.resumes.findById(resume.id);
    expect(row.raw_text).toContain('Ada Lovelace'); // real PDF parsing
    expect(row.status).toBe('parsed');
    expect(row.graph_ingested).toBe(true);

    // ReactJS + React merged, aliases canonicalized, evidence from projects/roles added
    const skills = row.structured_data.skills;
    expect(skills.filter((s) => s.canonical === 'react')).toHaveLength(1);
    expect(skills.find((s) => s.canonical === 'react').years_experience).toBe(5);
    const canon = skills.map((s) => s.canonical);
    expect(canon).toEqual(expect.arrayContaining(['node.js', 'kubernetes', 'postgresql', 'docker', 'python']));
    expect(llmCalls).toEqual(['resume.extract']);

    await m.storage.remove(key);
  });

  itDb('a retry skips stages that already succeeded (no second LLM call)', async () => {
    const u = await newUser();
    const { resume, key } = await addResume(u.id);
    const first = await m.jobsSvc.start({ userId: u.id, kind: 'resume.process', refId: resume.id });
    await waitFor(first.id);

    llmCalls.length = 0;
    graphCalls.length = 0;
    const second = await m.jobsSvc.start({ userId: u.id, kind: 'resume.process', refId: resume.id });
    expect((await waitFor(second.id)).status).toBe('succeeded');
    expect(llmCalls).toEqual([]);
    expect(graphCalls).toEqual([]);
    await m.storage.remove(key);
  });

  itDb('re-activating an older resume rebuilds only the graph, not the analysis', async () => {
    const u = await newUser();
    const a = await addResume(u.id, RESUME_LINES, 'HA');
    const b = await addResume(u.id, [...RESUME_LINES, 'Another line to differ'], 'HB');
    for (const r of [a, b]) {
      const j = await m.jobsSvc.start({ userId: u.id, kind: 'resume.process', refId: r.resume.id });
      await waitFor(j.id);
    }
    expect((await m.resumes.findActive(u.id)).id).toBe(b.resume.id);

    llmCalls.length = 0;
    const j = await m.jobsSvc.start({ userId: u.id, kind: 'resume.process', refId: a.resume.id });
    await waitFor(j.id);
    expect(llmCalls).toEqual([]);
    expect((await m.resumes.findActive(u.id)).id).toBe(a.resume.id);
    await m.storage.remove(a.key);
    await m.storage.remove(b.key);
  });

  itDb('fails permanently, with a user-safe error, when the LLM output is unusable', async () => {
    const u = await newUser();
    const { resume, key } = await addResume(u.id);
    llmFails = 1;
    const job = await m.jobsSvc.start({ userId: u.id, kind: 'resume.process', refId: resume.id });
    const done = await waitFor(job.id);
    expect(done).toMatchObject({ status: 'failed', error: { code: 'LLM_INVALID_OUTPUT' } });
    expect((await m.resumes.findById(resume.id)).status).toBe('failed');
    await m.storage.remove(key);
  });

  itDb('rejects a file that has too little text', async () => {
    const u = await newUser();
    const { resume, key } = await addResume(u.id, ['Hi']);
    const done = await waitFor((await m.jobsSvc.start({ userId: u.id, kind: 'resume.process', refId: resume.id })).id);
    expect(done.status).toBe('failed');
    await m.storage.remove(key);
  });

  itDb('refuses to process another user’s resume', async () => {
    const owner = await newUser();
    const intruder = await newUser();
    const { resume, key } = await addResume(owner.id);
    const done = await waitFor((await m.jobsSvc.start({ userId: intruder.id, kind: 'resume.process', refId: resume.id })).id);
    expect(done).toMatchObject({ status: 'failed', error: { code: 'NOT_FOUND' } });
    await m.storage.remove(key);
  });
});

describe('jd.process', () => {
  const JD = 'We are hiring a Backend Engineer. You will build services with Node.js and Kubernetes. Go is a plus.';

  itDb('needs a processed resume first', async () => {
    const u = await newUser();
    const { resume } = await addResume(u.id);
    const jd = await m.jds.create({ userId: u.id, resumeId: resume.id, rawText: JD });
    const done = await waitFor((await m.jobsSvc.start({ userId: u.id, kind: 'jd.process', refId: jd.id })).id);
    expect(done.status).toBe('failed');
    expect(done.error.message).toMatch(/resume has not finished/i);
  });

  itDb('extracts, canonicalizes and returns the gap report', async () => {
    const u = await newUser();
    const { resume, key } = await addResume(u.id);
    await waitFor((await m.jobsSvc.start({ userId: u.id, kind: 'resume.process', refId: resume.id })).id);

    const jd = await m.jds.create({ userId: u.id, resumeId: resume.id, rawText: JD });
    expect(jd.status).toBe('processing');
    const done = await waitFor((await m.jobsSvc.start({ userId: u.id, kind: 'jd.process', refId: jd.id })).id);

    expect(done.status).toBe('succeeded');
    expect(done.result.report.missing_skills[0].name).toBe('Go');
    const stored = await m.jds.findById(jd.id);
    expect(stored.status).toBe('ready');
    expect(stored.role_title).toBe('Backend Engineer');
    expect(stored.structured_data.required_skills.map((s) => s.canonical)).toEqual(['node.js', 'kubernetes', 'go']);
    await m.storage.remove(key);
  });

  itDb('marks the JD failed when it is not a real job description', async () => {
    const u = await newUser();
    const { resume, key } = await addResume(u.id);
    await waitFor((await m.jobsSvc.start({ userId: u.id, kind: 'resume.process', refId: resume.id })).id);
    const jd = await m.jds.create({ userId: u.id, resumeId: resume.id, rawText: JD });
    llmFails = 1;
    const done = await waitFor((await m.jobsSvc.start({ userId: u.id, kind: 'jd.process', refId: jd.id })).id);
    expect(done.status).toBe('failed');
    expect((await m.jds.findById(jd.id)).status).toBe('failed');
    await m.storage.remove(key);
  });
});

vi.setConfig({ testTimeout: 30_000 });
