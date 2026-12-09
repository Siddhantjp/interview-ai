// Route-level security invariants that must hold for every endpoint, present and future.
import { describe, it, expect, beforeAll } from 'vitest';
import { createRequire } from 'node:module';
import request from 'supertest';

const require = createRequire(import.meta.url);
let app;
// /api/public serves reports opened with a private link; its own invariants are tested below and in product.test.js
const PUBLIC_PREFIXES = ['/api/health', '/api/auth', '/api/public'];
// Auth routes that are authenticated even though they sit under the public prefix.
const AUTHED_UNDER_AUTH = [['get', '/api/auth/me'], ['get', '/api/auth/me/export'], ['delete', '/api/auth/me'], ['post', '/api/auth/logout-all']];


// Express 4 stores a mount path as a regexp such as ^\/api\/report\/?(?=\/|$); recover "/api/report".
function mountOf(source) {
  const body = source.replace(/^\^/, '').split('\\/?(?=')[0];
  return body.split('\\/').join('/');
}

/** Every route registered on the app, with its full path. */
function listRoutes(stack, prefix = '') {
  const out = [];
  for (const layer of stack) {
    if (layer.route) {
      for (const method of Object.keys(layer.route.methods)) out.push({ method, path: prefix + layer.route.path });
    } else if (layer.name === 'router' && layer.handle.stack) {
      const mount = mountOf(layer.regexp.source);
      out.push(...listRoutes(layer.handle.stack, prefix + mount));
    }
  }
  return out;
}

beforeAll(() => {
  app = require('../src/app.js');
});

describe('authentication coverage', () => {
  it('finds the API surface', () => {
    const routes = listRoutes(app._router.stack);
    expect(routes.length).toBeGreaterThan(40);
    expect(routes.map((r) => r.path)).toEqual(expect.arrayContaining(['/api/report/', '/api/interview/start', '/api/test/generate']));
  });

  it('every non-public endpoint rejects a request without a token', async () => {
    const routes = listRoutes(app._router.stack).filter(
      (r) => r.path.startsWith('/api') && (!PUBLIC_PREFIXES.some((p) => r.path.startsWith(p)) || AUTHED_UNDER_AUTH.some(([m, p]) => m === r.method && p === r.path))
    );
    expect(routes.length).toBeGreaterThan(30);
    const open = [];
    for (const r of routes) {
      const url = r.path.replace(/:[A-Za-z_]+\??/g, '00000000-0000-0000-0000-000000000000');
      const res = await request(app)[r.method](url).send({});
      if (res.status !== 401) open.push(`${r.method.toUpperCase()} ${r.path} -> ${res.status}`);
    }
    expect(open).toEqual([]);
  }, 60_000);

  it('rejects forged and malformed tokens', async () => {
    for (const bad of ['Bearer ', 'Bearer abc.def.ghi', 'Basic Zm9vOmJhcg==', 'Bearer null']) {
      const res = await request(app).get('/api/report').set('Authorization', bad);
      expect(res.status).toBe(401);
    }
  });
});

describe('links that need no account', () => {
  it('a guessed or malformed token never reveals anything', async () => {
    // these are all rejected before any database lookup
    for (const t of ['x', 'a'.repeat(101), '../../etc/passwd', '%00']) {
      const res = await request(app).get(`/api/public/reports/${encodeURIComponent(t)}`);
      expect([404]).toContain(res.status);
      expect(JSON.stringify(res.body)).not.toMatch(/readiness|candidate/);
    }
  });
});

describe('response hardening', () => {
  it('sets security headers and does not advertise the framework', async () => {
    const res = await request(app).get('/api/health');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['strict-transport-security']).toBeDefined();
  });

  it('unknown routes return a JSON 404 without internals', async () => {
    const res = await request(app).get('/api/nope').set('Authorization', 'Bearer x');
    expect([401, 404]).toContain(res.status);
    expect(JSON.stringify(res.body)).not.toMatch(/node_modules|at \w+ \(/);
  });

  it('refuses oversized JSON bodies', async () => {
    const res = await request(app).post('/api/auth/login').send({ email: 'a@b.co', password: 'x'.repeat(2_000_000) });
    expect(res.status).toBe(413);
  });
});

describe('public study guides', () => {
  it('serves a guide listed in the corpus manifest, without an account', async () => {
    const res = await request(app).get('/api/public/guides/api-design-and-security');
    expect(res.status).toBe(200);
    expect(res.body.data.title).toBe('API Design and Application Security Fundamentals');
    expect(res.body.data.markdown).toContain('## REST API design');
  });

  it('refuses anything that is not a listed guide: traversal, other files, unknown names', async () => {
    for (const slug of ['..%2F..%2F.env', '..%2Fsources', 'sources', 'API-Design', 'does-not-exist', '%2e%2e']) {
      const res = await request(app).get(`/api/public/guides/${slug}`);
      expect(res.status, slug).toBe(404);
      expect(JSON.stringify(res.body)).not.toMatch(/GROQ|POSTGRES|allowed_hosts/);
    }
  });
});
