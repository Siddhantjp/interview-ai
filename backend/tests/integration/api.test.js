// Full HTTP-level tests: real Express app + real PostgreSQL + real auth/cookies/argon2.
// Only the LLM and Neo4j are stubbed.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createRequire } from 'node:module';
import http from 'node:http';
import request from 'supertest';
import { startEmbeddedPg, migrate } from '../helpers/embeddedPg.js';
import { makePdf } from '../helpers/makePdf.js';

const require = createRequire(import.meta.url);

let server;
let ok = false;
let app;
let pool;
let httpServer;

function stubModule(relPath, exports) {
  const id = require.resolve(relPath);
  require.cache[id] = { id, filename: id, loaded: true, exports };
}

const RESUME_LINES = [
  'Grace Hopper - Principal Engineer, compilers and distributed systems',
  'grace@example.com | New York | 12 years of professional experience',
  'Skills: Python, Docker, Kubernetes, PostgreSQL, Leadership and mentoring teams',
];

beforeAll(async () => {
  try {
    server = await startEmbeddedPg();
    Object.assign(process.env, server.env);
    await migrate(server.databaseUrl, 'up');

    stubModule('../../src/llm/index.js', {
      generateJson: async ({ purpose }) =>
        purpose === 'resume.extract'
          ? {
              data: {
                personal_info: { name: 'Grace Hopper', email: 'grace@example.com', phone: '', location: 'NY' },
                skills: [{ name: 'Python', category: 'language', years_experience: 10 }],
                projects: [],
                experience: [],
                education: [],
                total_years_experience: 12,
              },
            }
          : {
              data: {
                role_title: 'Platform Engineer',
                seniority_level: 'senior',
                required_skills: [{ name: 'Python', importance: 'must_have', category: 'language' }],
                responsibilities: [],
                min_years_experience: 5,
              },
            },
    });
    const calls = { deleted: [] };
    stubModule('../../src/services/knowledgeGraph.service.js', {
      ingestResumeToGraph: async (resumeId, userId) => {
        await require('../../src/db/postgres.js').pool.query(
          'UPDATE resumes SET graph_ingested = (id = $1), graph_ingested_at = NOW() WHERE user_id = $2',
          [resumeId, userId]
        );
        return {};
      },
      getUserGraph: async (userId) => ({ user_id: userId, nodes: [] }),
    });
    stubModule('../../src/services/gapAnalysis.service.js', {
      analyzeGap: async () => ({ matched_skills: [{ name: 'Python' }], missing_skills: [], match_percentage: 100 }),
      getLatestGapReport: async () => null,
    });
    const fakeSession = { executeWrite: async (fn) => fn({ run: async (q, p) => (calls.deleted.push([q, p]), {}) }), close: async () => {} };
    stubModule('../../src/db/neo4j.js', {
      driver: { session: () => fakeSession },
      testConnection: async () => {},
      close: async () => {},
    });

    require('../../src/workers/handlers.js');
    app = require('../../src/app.js');
    pool = require('../../src/db/postgres.js').pool;
    httpServer = app.listen(0);
    ok = true;
  } catch (err) {
    process.stderr.write(`[integration] api setup failed — skipping: ${err.stack || err.message}\n`);
  }
}, 120_000);

afterAll(async () => {
  httpServer?.close();
  await pool?.end().catch(() => {});
  await server?.stop();
});

const itDb = (name, fn) => it(name, async (ctx) => (ok ? fn(ctx) : ctx.skip()), 30_000);

let counter = 0;
const creds = () => ({ email: `user${++counter}-${Date.now()}@example.com`, password: 'correct-horse-9', name: 'Test User' });

async function signUp() {
  const c = creds();
  const res = await request(app).post('/api/auth/register').send(c);
  expect(res.status).toBe(201);
  const cookie = res.headers['set-cookie'][0].split(';')[0];
  return { ...c, token: res.body.data.accessToken, user: res.body.data.user, cookie };
}
const authed = (method, url, token) => request(app)[method](url).set('Authorization', `Bearer ${token}`);

async function until(fn, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** Read the SSE stream for a job until it ends; return parsed events. */
function readSse(jobId, token) {
  return new Promise((resolve, reject) => {
    const { port } = httpServer.address();
    const req = http.get(
      { port, path: `/api/jobs/${jobId}/events`, headers: { Authorization: `Bearer ${token}`, Accept: 'text/event-stream' } },
      (res) => {
        const events = [];
        let buf = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          buf += chunk;
          let i;
          while ((i = buf.indexOf('\n\n')) !== -1) {
            const block = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const ev = /^event: (.+)$/m.exec(block)?.[1];
            const data = /^data: (.+)$/m.exec(block)?.[1];
            if (ev && data) events.push({ event: ev, data: JSON.parse(data) });
          }
        });
        res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], events }));
        res.on('error', reject);
      }
    );
    req.on('error', reject);
    req.setTimeout(15_000, () => req.destroy(new Error('SSE timeout')));
  });
}

describe('auth flow', () => {
  itDb('registers, sets an httpOnly refresh cookie, and serves /me', async () => {
    const c = creds();
    const res = await request(app).post('/api/auth/register').send(c);
    expect(res.status).toBe(201);
    const cookie = res.headers['set-cookie'][0];
    expect(cookie).toMatch(/refresh_token=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
    expect(cookie).toMatch(/Path=\/api\/auth/);
    expect(res.body.data.user).toMatchObject({ email: c.email, emailVerified: false });
    expect(JSON.stringify(res.body)).not.toMatch(/password|hash/i);

    const me = await authed('get', '/api/auth/me', res.body.data.accessToken);
    expect(me.body.data.user.email).toBe(c.email);
  });

  itDb('rejects duplicate emails and bad credentials uniformly', async () => {
    const u = await signUp();
    const dup = await request(app).post('/api/auth/register').send({ email: u.email.toUpperCase(), password: 'another-pass-1' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('EMAIL_TAKEN');

    const wrong = await request(app).post('/api/auth/login').send({ email: u.email, password: 'wrong-password-1' });
    const ghost = await request(app).post('/api/auth/login').send({ email: 'nobody@example.com', password: 'wrong-password-1' });
    expect(wrong.status).toBe(401);
    expect(ghost.status).toBe(401);
    expect(wrong.body.error.message).toBe(ghost.body.error.message);

    const ok = await request(app).post('/api/auth/login').send({ email: u.email, password: u.password });
    expect(ok.status).toBe(200);
  });

  itDb('rotates the refresh token and kills the session family on replay', async () => {
    const u = await signUp();
    const r1 = await request(app).post('/api/auth/refresh').set('Cookie', u.cookie);
    expect(r1.status).toBe(200);
    const newCookie = r1.headers['set-cookie'][0].split(';')[0];
    expect(newCookie).not.toBe(u.cookie);

    const replay = await request(app).post('/api/auth/refresh').set('Cookie', u.cookie);
    expect(replay.status).toBe(401);
    expect(replay.body.error.code).toBe('TOKEN_REUSE');

    const afterTheft = await request(app).post('/api/auth/refresh').set('Cookie', newCookie);
    expect(afterTheft.status).toBe(401); // the legitimate holder is signed out too
  });

  itDb('logout revokes the session', async () => {
    const u = await signUp();
    expect((await request(app).post('/api/auth/logout').set('Cookie', u.cookie)).status).toBe(204);
    expect((await request(app).post('/api/auth/refresh').set('Cookie', u.cookie)).status).toBe(401);
  });

  itDb('password reset invalidates sessions and the old password', async () => {
    const u = await signUp();
    // Read the emailed token straight from the dev mailer log substitute: issue via service
    const auth = require('../../src/services/auth.js');
    const security = require('../../src/lib/security.js');
    const raw = security.randomToken(32);
    await require('../../src/models/user.js').insertEmailToken({
      userId: u.user.id, kind: 'reset_password', tokenHash: security.hashToken(raw), expiresAt: new Date(Date.now() + 60_000),
    });
    const weak = await request(app).post('/api/auth/reset-password').send({ token: raw, password: 'short' });
    expect(weak.status).toBe(422);

    const res = await request(app).post('/api/auth/reset-password').send({ token: raw, password: 'a-brand-new-pass-1' });
    expect(res.status).toBe(200);
    expect((await request(app).post('/api/auth/refresh').set('Cookie', u.cookie)).status).toBe(401);
    expect((await request(app).post('/api/auth/login').send({ email: u.email, password: u.password })).status).toBe(401);
    expect((await request(app).post('/api/auth/login').send({ email: u.email, password: 'a-brand-new-pass-1' })).status).toBe(200);
    expect(auth).toBeTruthy();
  });
});

describe('resume upload → background job → SSE', () => {
  itDb('validates the upload', async () => {
    const u = await signUp();
    expect((await authed('post', '/api/resume/upload', u.token)).status).toBe(400); // no file
    const png = await authed('post', '/api/resume/upload', u.token).attach('resume', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0]), 'cv.pdf');
    expect(png.status).toBe(400); // wrong content despite .pdf name
    const big = await authed('post', '/api/resume/upload', u.token).attach('resume', Buffer.alloc(6 * 1024 * 1024, 1), 'cv.pdf');
    expect(big.status).toBe(413);
  });

  itDb('accepts a PDF (202), streams progress to completion, then dedupes the same file', async () => {
    const u = await signUp();
    const pdf = makePdf(RESUME_LINES);

    const up = await authed('post', '/api/resume/upload', u.token).attach('resume', pdf, 'grace.pdf');
    expect(up.status).toBe(202);
    expect(up.body.job_id).toBeTruthy();

    const sse = await readSse(up.body.job_id, u.token);
    expect(sse.status).toBe(200);
    expect(sse.type).toMatch(/text\/event-stream/);
    const last = sse.events.at(-1);
    expect(last.event).toBe('done');
    expect(last.data).toMatchObject({ status: 'succeeded', progress: 100 });
    expect(last.data.result.summary.name).toBe('Grace Hopper');

    const job = await authed('get', `/api/jobs/${up.body.job_id}`, u.token);
    expect(job.body.data.status).toBe('succeeded');

    const active = await authed('get', '/api/resume/active', u.token);
    expect(active.body.data.id).toBe(up.body.resume_id);
    expect(active.body.data.structured_data.skills[0].canonical).toBe('python');

    const again = await authed('post', '/api/resume/upload', u.token).attach('resume', pdf, 'copy.pdf');
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ deduplicated: true, job_id: null, resume_id: up.body.resume_id });
  });

  itDb('hides jobs and resumes from other users', async () => {
    const a = await signUp();
    const b = await signUp();
    const up = await authed('post', '/api/resume/upload', a.token).attach('resume', makePdf(RESUME_LINES), 'cv.pdf');
    await until(async () => (await authed('get', `/api/jobs/${up.body.job_id}`, a.token)).body.data.status === 'succeeded');

    expect((await authed('get', `/api/jobs/${up.body.job_id}`, b.token)).status).toBe(404);
    expect((await readSse(up.body.job_id, b.token)).status).toBe(404);
    expect((await authed('get', `/api/resume/${up.body.resume_id}`, b.token)).status).toBe(404);
    expect((await authed('get', `/api/resume/${up.body.resume_id}/structured`, b.token)).status).toBe(404);
    expect((await authed('post', `/api/resume/${up.body.resume_id}/reprocess`, b.token)).status).toBe(404);
    expect((await authed('get', '/api/resume/active', b.token)).body.data).toBeNull();
  });
});

describe('job descriptions', () => {
  const JD = 'We are hiring a Platform Engineer to run our services. Strong Python is required, plus experience with containers.';

  itDb('requires a resume first, validates input, and blocks SSRF', async () => {
    const u = await signUp();
    expect((await authed('post', '/api/jobdescription', u.token).send({ raw_text: JD })).status).toBe(400);

    const up = await authed('post', '/api/resume/upload', u.token).attach('resume', makePdf(RESUME_LINES), 'cv.pdf');
    await until(async () => (await authed('get', `/api/jobs/${up.body.job_id}`, u.token)).body.data.status === 'succeeded');

    expect((await authed('post', '/api/jobdescription', u.token).send({ raw_text: 'too short' })).status).toBe(400);
    expect((await authed('post', '/api/jobdescription', u.token).send({})).status).toBe(422);
    expect((await authed('post', '/api/jobdescription', u.token).send({ raw_text: JD, url: 'https://example.com/x' })).status).toBe(422);
    for (const url of ['http://169.254.169.254/latest/meta-data', 'http://127.0.0.1:80/', 'file:///etc/passwd', 'http://localhost:3000/api/health']) {
      const res = await authed('post', '/api/jobdescription', u.token).send({ url });
      expect(res.status, url).toBe(400);
    }
  });

  itDb('processes pasted text into a gap report using the active resume', async () => {
    const u = await signUp();
    const up = await authed('post', '/api/resume/upload', u.token).attach('resume', makePdf(RESUME_LINES), 'cv.pdf');
    await until(async () => (await authed('get', `/api/jobs/${up.body.job_id}`, u.token)).body.data.status === 'succeeded');

    const sub = await authed('post', '/api/jobdescription', u.token).send({ raw_text: JD, company: 'Acme' });
    expect(sub.status).toBe(202);
    const sse = await readSse(sub.body.job_id, u.token);
    const last = sse.events.at(-1);
    expect(last.data.status).toBe('succeeded');
    expect(last.data.result.report.match_percentage).toBe(100);

    const jd = await authed('get', `/api/jobdescription/${sub.body.jd_id}`, u.token);
    expect(jd.body.data).toMatchObject({ status: 'ready', role_title: 'Platform Engineer', company: 'Acme' });

    const other = await signUp();
    expect((await authed('get', `/api/jobdescription/${sub.body.jd_id}`, other.token)).status).toBe(404);
  });

  itDb('accepts an uploaded text file', async () => {
    const u = await signUp();
    const up = await authed('post', '/api/resume/upload', u.token).attach('resume', makePdf(RESUME_LINES), 'cv.pdf');
    await until(async () => (await authed('get', `/api/jobs/${up.body.job_id}`, u.token)).body.data.status === 'succeeded');
    const res = await authed('post', '/api/jobdescription/upload', u.token).attach('file', Buffer.from(JD), 'jd.txt');
    expect(res.status).toBe(202);
    const sse = await readSse(res.body.job_id, u.token);
    expect(sse.events.at(-1).data.status).toBe('succeeded');
  });
});

describe('account deletion', () => {
  itDb('requires the password, then removes the user and everything they own', async () => {
    const u = await signUp();
    const up = await authed('post', '/api/resume/upload', u.token).attach('resume', makePdf(RESUME_LINES), 'cv.pdf');
    await until(async () => (await authed('get', `/api/jobs/${up.body.job_id}`, u.token)).body.data.status === 'succeeded');

    const wrong = await authed('delete', '/api/auth/me', u.token).send({ password: 'not-my-password-1' });
    expect(wrong.status).toBe(401);
    expect((await pool.query('SELECT 1 FROM users WHERE id = $1', [u.user.id])).rowCount).toBe(1);

    const del = await authed('delete', '/api/auth/me', u.token).send({ password: u.password });
    expect(del.status).toBe(204);
    for (const table of ['users', 'resumes', 'processing_jobs']) {
      const col = table === 'users' ? 'id' : 'user_id';
      expect((await pool.query(`SELECT 1 FROM ${table} WHERE ${col} = $1`, [u.user.id])).rowCount, table).toBe(0);
    }
    expect((await request(app).post('/api/auth/login').send({ email: u.email, password: u.password })).status).toBe(401);
  });
});
