// Integration tests against a real (embedded, throwaway) PostgreSQL.
// Skipped automatically if the embedded server cannot start on this machine.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { startEmbeddedPg, migrate } from '../helpers/embeddedPg.js';

const require = createRequire(import.meta.url);
const migrationsDir = path.resolve(import.meta.dirname, '../../migrations');

let server;
let ok = false;
let m; // lazily required modules bound to the embedded DB

beforeAll(async () => {
  try {
    server = await startEmbeddedPg();
    Object.assign(process.env, server.env);
    await migrate(server.databaseUrl, 'up');
    m = {
      pool: require('../../src/db/postgres.js').pool,
      users: require('../../src/models/user.js'),
      skills: require('../../src/models/skill.js'),
      jobs: require('../../src/models/processingJob.js'),
      resumes: require('../../src/models/resume.js'),
      jds: require('../../src/models/jobDescription.js'),
      ownership: require('../../src/lib/ownership.js'),
      seedData: require('../../scripts/seed-skills.js'),
      resolverFactory: require('../../src/services/skills.service.js'),
    };
    ok = true;
  } catch (err) {
    process.stderr.write(`[integration] embedded Postgres unavailable — skipping: ${err.stack || err.message}\n`);
  }
}, 120_000);

afterAll(async () => {
  await m?.pool.end().catch(() => {});
  await server?.stop();
});

const itDb = (name, fn) => it(name, async (ctx) => (ok ? fn(ctx) : ctx.skip()));
const newUser = (email = `u${crypto.randomUUID()}@x.com`) => m.users.create({ email, name: 'T', passwordHash: 'hash' });

describe('migrations', () => {
  itDb('apply from scratch, are idempotent on re-run, and roll back one step', async () => {
    expect(await migrate(server.databaseUrl, 'up')).toHaveLength(0); // nothing pending
    const down = await migrate(server.databaseUrl, 'down', 1);
    expect(down).toHaveLength(1);
    const latest = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort().at(-1).replace('.sql', '');
    expect(down[0].name).toBe(latest); // rolls back the newest one
    await migrate(server.databaseUrl, 'up');
    const { rows } = await m.pool.query("SELECT to_regclass('public.graph_consultations') AS t");
    expect(rows[0].t).not.toBeNull();
  });

  itDb('every migration is safe to re-run over an existing, untracked schema (legacy dev databases)', async () => {
    // A developer DB built by the old ad-hoc scripts has the tables but no migration history.
    await m.pool.query('DELETE FROM pgmigrations');
    const applied = await migrate(server.databaseUrl, 'up');
    expect(applied.length).toBeGreaterThanOrEqual(11);
  });
});

describe('users & auth tables', () => {
  itDb('enforces case-insensitive unique emails', async () => {
    await newUser('Case@Example.com');
    await expect(newUser('case@example.COM')).rejects.toMatchObject({ code: '23505' });
    expect((await m.users.findByEmail('CASE@example.com')).email).toBe('Case@Example.com');
  });

  itDb('locks an account at the failure threshold and clears on success', async () => {
    const u = await newUser();
    for (let i = 0; i < 5; i++) await m.users.recordLoginFailure(u.id, { maxFailures: 5, lockMinutes: 15 });
    expect((await m.users.findById(u.id)).locked_until).not.toBeNull();
    await m.users.recordLoginSuccess(u.id);
    expect((await m.users.findById(u.id)).locked_until).toBeNull();
  });

  itDb('refresh-token revoke is atomic: only one concurrent caller wins', async () => {
    const u = await newUser();
    const t = await m.users.insertRefreshToken({ userId: u.id, tokenHash: crypto.randomUUID(), expiresAt: new Date(Date.now() + 1e6) });
    const results = await Promise.all([m.users.revokeRefreshToken(t.id), m.users.revokeRefreshToken(t.id), m.users.revokeRefreshToken(t.id)]);
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  itDb('email tokens are single-use and expire', async () => {
    const u = await newUser();
    await m.users.insertEmailToken({ userId: u.id, kind: 'reset_password', tokenHash: 'h1', expiresAt: new Date(Date.now() + 1e6) });
    expect(await m.users.consumeEmailToken('h1', 'reset_password')).toMatchObject({ user_id: u.id });
    expect(await m.users.consumeEmailToken('h1', 'reset_password')).toBeNull();
    await m.users.insertEmailToken({ userId: u.id, kind: 'reset_password', tokenHash: 'h2', expiresAt: new Date(Date.now() - 1000) });
    expect(await m.users.consumeEmailToken('h2', 'reset_password')).toBeNull();
    // a newer token invalidates older unused ones
    await m.users.insertEmailToken({ userId: u.id, kind: 'verify_email', tokenHash: 'a', expiresAt: new Date(Date.now() + 1e6) });
    await m.users.insertEmailToken({ userId: u.id, kind: 'verify_email', tokenHash: 'b', expiresAt: new Date(Date.now() + 1e6) });
    expect(await m.users.consumeEmailToken('a', 'verify_email')).toBeNull();
    expect(await m.users.consumeEmailToken('b', 'verify_email')).not.toBeNull();
  });
});

describe('ownership & cascade', () => {
  itDb('assertOwns allows the owner and hides other users’ rows as 404', async () => {
    const a = await newUser();
    const b = await newUser();
    const r = await m.resumes.create({ userId: a.id, originalFilename: 'a.pdf', rawText: 'x' });
    await expect(m.ownership.assertOwns('resumes', r.id, a.id)).resolves.toBeUndefined();
    await expect(m.ownership.assertOwns('resumes', r.id, b.id)).rejects.toMatchObject({ status: 404 });
  });

  itDb('deleting a user cascades to everything they own', async () => {
    const u = await newUser();
    const r = await m.resumes.create({ userId: u.id, originalFilename: 'a.pdf', rawText: 'x' });
    const jd = await m.jds.create({ userId: u.id, resumeId: r.id, rawText: 'y'.repeat(60) });
    const job = await m.jobs.create({ userId: u.id, kind: 'resume.process', refId: r.id });
    await m.users.remove(u.id);
    for (const [table, id] of [['resumes', r.id], ['job_descriptions', jd.id], ['processing_jobs', job.id]]) {
      const { rowCount } = await m.pool.query(`SELECT 1 FROM ${table} WHERE id = $1`, [id]);
      expect(rowCount).toBe(0);
    }
  });
});

describe('resumes', () => {
  itDb('dedupes by content hash per user, ignoring failed extractions, and tracks the active resume', async () => {
    const u = await newUser();
    const other = await newUser();
    const mk = (userId, hash) => m.resumes.create({ userId, originalFilename: 'r.pdf', rawText: 't', fileKey: 'k', fileHash: hash });

    const r1 = await mk(u.id, 'H1');
    expect(await m.resumes.findByHash(u.id, 'H1')).toBeNull(); // no structured data yet
    await m.resumes.updateStructuredData(r1.id, { skills: [] }, 'parsed');
    expect((await m.resumes.findByHash(u.id, 'H1')).id).toBe(r1.id);
    expect(await m.resumes.findByHash(other.id, 'H1')).toBeNull(); // scoped to the user

    const bad = await mk(u.id, 'H2');
    await m.resumes.updateStructuredData(bad.id, { _extraction_error: 'boom' }, 'failed');
    expect(await m.resumes.findByHash(u.id, 'H2')).toBeNull();

    expect(await m.resumes.findActive(u.id)).toBeNull();
    await m.pool.query('UPDATE resumes SET graph_ingested = TRUE, graph_ingested_at = NOW() WHERE id = $1', [r1.id]);
    expect((await m.resumes.findActive(u.id)).id).toBe(r1.id);
  });
});

describe('processing jobs', () => {
  itDb('walks queued → running → succeeded with progress and result', async () => {
    const u = await newUser();
    const j = await m.jobs.create({ userId: u.id, kind: 'resume.process' });
    expect(j.status).toBe('queued');
    await m.jobs.markRunning(j.id);
    await m.jobs.setProgress(j.id, 'analyzing', 150); // clamped
    let row = await m.jobs.findById(j.id);
    expect(row).toMatchObject({ status: 'running', stage: 'analyzing', progress: 100, attempts: 1 });
    await m.jobs.markSucceeded(j.id, { resume_id: 'r' });
    row = await m.jobs.findById(j.id);
    expect(row).toMatchObject({ status: 'succeeded', progress: 100, result: { resume_id: 'r' } });
  });

  itDb('is only visible to its owner', async () => {
    const a = await newUser();
    const b = await newUser();
    const j = await m.jobs.create({ userId: a.id, kind: 'x' });
    expect(await m.jobs.findByIdForUser(j.id, a.id)).not.toBeNull();
    expect(await m.jobs.findByIdForUser(j.id, b.id)).toBeNull();
    expect(await m.jobs.findByIdForUser('not-a-uuid', a.id)).toBeNull();
  });

  itDb('records retry and failure states', async () => {
    const u = await newUser();
    const j = await m.jobs.create({ userId: u.id, kind: 'x' });
    await m.jobs.markRetrying(j.id, { code: 'E', message: 'm' });
    expect(await m.jobs.findById(j.id)).toMatchObject({ status: 'queued', stage: 'retrying' });
    await m.jobs.markFailed(j.id, { code: 'E', message: 'm' });
    expect(await m.jobs.findById(j.id)).toMatchObject({ status: 'failed', error: { code: 'E' } });
  });
});

describe('skill ontology in Postgres', () => {
  itDb('seeding is idempotent and resolves aliases end to end', async () => {
    const entries = m.seedData.flatten();
    const n1 = await m.skills.seed(entries);
    const n2 = await m.skills.seed(entries);
    expect(n1).toBe(n2);
    const { rows } = await m.pool.query('SELECT count(*)::int AS n FROM skills');
    expect(rows[0].n).toBe(entries.length);

    const resolver = m.resolverFactory.createSkillResolver({ store: m.skills });
    const out = await resolver.resolveMany(['k8s', 'NodeJS', 'Totally New Thing']);
    expect(out.get('k8s').name).toBe('kubernetes');
    expect(out.get('NodeJS').display_name).toBe('Node.js');
    expect(out.get('Totally New Thing')).toMatchObject({ name: 'totally new thing', created: true });

    // A second resolver (e.g. another process) sees the persisted new skill
    const again = m.resolverFactory.createSkillResolver({ store: m.skills });
    expect((await again.resolveMany(['totally-new-thing'])).get('totally-new-thing')).toMatchObject({ created: false });
  });

  itDb('concurrent creation of the same new skill converges on one row', async () => {
    const key = m.resolverFactory.aliasKey('Racey Skill');
    const skill = { name: 'racey skill', display_name: 'Racey Skill', category: null };
    const results = await Promise.all([1, 2, 3, 4].map(() => m.skills.insertSkill(skill, key)));
    expect(new Set(results.map((r) => r.name)).size).toBe(1);
    const { rows } = await m.pool.query("SELECT count(*)::int AS n FROM skills WHERE name = 'racey skill'");
    expect(rows[0].n).toBe(1);
  });
});
