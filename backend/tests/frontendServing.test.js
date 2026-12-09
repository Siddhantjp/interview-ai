import { describe, it, expect, beforeAll } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';

const require = createRequire(import.meta.url);

// FRONTEND_DIR: the API also serves the built app, so the site and the API share one origin in production.
describe('serving the built frontend (FRONTEND_DIR)', () => {
  let app;

  beforeAll(() => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'interviewai-dist-'));
    fs.mkdirSync(path.join(dir, 'assets'));
    fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>InterviewAI</title><div id="root"></div>');
    fs.writeFileSync(path.join(dir, 'assets', 'index-abc123.js'), 'console.log(1)');
    fs.writeFileSync(path.join(dir, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    process.env.FRONTEND_DIR = dir;
    // Load the app fresh so the config sees FRONTEND_DIR.
    const src = path.resolve(__dirname, '../src');
    for (const id of Object.keys(require.cache)) if (id.startsWith(src)) delete require.cache[id];
    app = require('../src/app.js');
    delete process.env.FRONTEND_DIR;
  });

  it('serves index.html for client-side routes, uncached', async () => {
    for (const url of ['/', '/progress', '/report/123', '/account']) {
      const res = await request(app).get(url).set('Accept', 'text/html');
      expect(res.status, url).toBe(200);
      expect(res.text).toContain('<div id="root">');
      expect(res.headers['cache-control']).toBe('no-cache');
    }
  });

  it('serves hashed assets with a long immutable cache, other files uncached', async () => {
    const asset = await request(app).get('/assets/index-abc123.js');
    expect(asset.status).toBe(200);
    expect(asset.headers['cache-control']).toContain('immutable');
    const icon = await request(app).get('/favicon.svg');
    expect(icon.status).toBe(200);
    expect(icon.headers['cache-control']).toBe('no-cache');
  });

  it('never answers an API path with the app', async () => {
    const open = await request(app).get('/api/health/nope').set('Accept', 'text/html');
    expect(open.headers['content-type']).toContain('json');
    const gated = await request(app).get('/api/not-a-route').set('Accept', 'text/html');
    expect(gated.status).toBe(401);
    expect(gated.headers['content-type']).toContain('json');
  });

  it('a missing asset is a 404, not the app', async () => {
    const res = await request(app).get('/assets/missing.js').set('Accept', '*/*');
    expect(res.status).toBe(404);
  });

  it('sends a content security policy with the page', async () => {
    const res = await request(app).get('/').set('Accept', 'text/html');
    expect(res.headers['content-security-policy']).toContain("script-src 'self'");
  });
});
