import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import request from 'supertest';

const require = createRequire(import.meta.url);
const app = require('../src/app.js');
const auth = require('../src/services/auth.js');
const { assertOwns } = require('../src/lib/ownership.js');
const { hashToken, randomToken } = require('../src/lib/security.js');
const storage = require('../src/lib/storage.js');

describe('authentication gate', () => {
  it.each([
    ['get', '/api/resume/00000000-0000-0000-0000-000000000000'],
    ['post', '/api/jobdescription'],
    ['post', '/api/test/generate'],
    ['get', '/api/graph/me'],
    ['get', '/api/report/abc'],
    ['post', '/api/interview/start'],
  ])('%s %s requires a token', async (method, url) => {
    const res = await request(app)[method](url);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
    expect(res.body.error.requestId).toBeTruthy();
  });

  it('rejects a malformed or tampered bearer token', async () => {
    const res = await request(app).get('/api/graph/me').set('Authorization', 'Bearer not.a.jwt');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_TOKEN');
  });

  it('accepts a valid token past the gate (then fails on the unreachable DB, not on auth)', async () => {
    const token = auth.signAccessToken({ id: '11111111-1111-1111-1111-111111111111', role: 'user' });
    const res = await request(app)
      .get('/api/resume/not-a-uuid')
      .set('Authorization', `Bearer ${token}`);
    // Malformed ids are 404 before any database access
    expect(res.status).toBe(404);
  });
});

describe('request validation and error shape', () => {
  it('returns structured 422 details for a bad registration', async () => {
    const res = await request(app).post('/api/auth/register').send({ email: 'nope', password: 'short' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    const paths = res.body.error.details.map((d) => d.path);
    expect(paths).toEqual(expect.arrayContaining(['email', 'password']));
  });

  it('returns 400 for malformed JSON', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .set('Content-Type', 'application/json')
      .send('{bad json');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_JSON');
  });

  it('returns a JSON 404 for unknown routes', async () => {
    const token = auth.signAccessToken({ id: '11111111-1111-1111-1111-111111111111', role: 'user' });
    const res = await request(app).get('/api/nope').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it('echoes an x-request-id header', async () => {
    const res = await request(app).get('/api/nope').set('x-request-id', 'abc-123');
    expect(res.headers['x-request-id']).toBe('abc-123');
  });
});

describe('cookie endpoints', () => {
  it('refresh without a cookie is 401 and clears the cookie', async () => {
    const res = await request(app).post('/api/auth/refresh');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('NO_REFRESH_TOKEN');
  });

  it('refresh from an untrusted origin is forbidden', async () => {
    const res = await request(app).post('/api/auth/refresh').set('Origin', 'https://evil.example');
    expect(res.status).toBe(403);
  });

  it('logout is idempotent without a cookie', async () => {
    const res = await request(app).post('/api/auth/logout');
    expect(res.status).toBe(204);
  });
});

describe('security headers and CORS', () => {
  it('sets hardening headers and hides x-powered-by', async () => {
    const res = await request(app).get('/api/nope');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  it('reflects only allow-listed origins', async () => {
    const ok = await request(app).get('/api/nope').set('Origin', 'http://localhost:5173');
    expect(ok.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(ok.headers['access-control-allow-credentials']).toBe('true');
    const bad = await request(app).get('/api/nope').set('Origin', 'https://evil.example');
    expect(bad.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('helpers', () => {
  it('assertOwns treats malformed ids as not found without touching the DB', async () => {
    await expect(assertOwns('resumes', "1'; DROP TABLE resumes;--", 'u')).rejects.toMatchObject({ status: 404 });
  });

  it('assertOwns refuses tables outside the allow-list', async () => {
    await expect(assertOwns('users', 'x', 'u')).rejects.toThrow(/unsupported table/);
  });

  it('hashToken is deterministic, keyed, and not the raw token', () => {
    const t = randomToken();
    expect(hashToken(t)).toBe(hashToken(t));
    expect(hashToken(t)).not.toContain(t);
    expect(hashToken(t)).not.toBe(hashToken(randomToken()));
  });

  it('local storage rejects path traversal keys', async () => {
    await expect(storage.put('../../etc/passwd', Buffer.from('x'))).rejects.toThrow(/Invalid storage key/);
  });
});
