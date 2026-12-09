'use strict';

/* global fetch */

/**
 * Load test of the API with autocannon.
 *
 *   node scripts/loadtest.js [baseUrl] [seconds] [connections]
 *
 * It registers one throwaway account, then drives a few representative endpoints and prints throughput and
 * latency. The per-IP rate limiter would answer 429 to a load test, so run it against an instance started with
 * NODE_ENV=test (which turns the limiter off):
 *
 *   NODE_ENV=test PORT=3100 node src/server.js   (in another terminal)
 *   node scripts/loadtest.js http://localhost:3100 8 10
 *
 * Only endpoints that do not need the knowledge graph are used. The throwaway account is left behind (deleting
 * it needs Neo4j); remove it with: DELETE FROM users WHERE email LIKE 'loadtest-%'.
 */
const autocannon = require('autocannon');

const base = process.argv[2] || 'http://localhost:3100';
const duration = Number(process.argv[3]) || 8;
const connections = Number(process.argv[4]) || 10;

async function json(path, body, token) {
  const res = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

(async () => {
  const email = `loadtest-${Date.now()}@example.com`;
  const reg = await json('/api/auth/register', { email, password: 'Load-Test-Pass-91!', name: 'Load' });
  if (reg.status !== 201 && reg.status !== 200) throw new Error(`could not register: ${reg.status} ${JSON.stringify(reg.body).slice(0, 200)}`);
  const token = reg.body.data.accessToken;
  const catalogue = await json('/api/coding/problems', null, token);
  const sql = catalogue.body.data.problems.find((p) => p.kind === 'sql');
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };

  const scenarios = [
    ['GET /api/design/problems (static, authenticated)', { url: `${base}/api/design/problems`, headers }],
    ['GET /api/coding/problems (database, row-level security)', { url: `${base}/api/coding/problems`, headers }],
    ['GET /api/progress (about 11 queries)', { url: `${base}/api/progress`, headers }],
    ['POST run SQL in the sandbox (pooled worker threads)', { url: `${base}/api/coding/problems/${sql.id}/run`, method: 'POST', headers, body: JSON.stringify({ code: 'SELECT name FROM customers' }), connections: Math.min(connections, 4) }],
  ];

  const rows = [];
  for (const [name, opts] of scenarios) {
    process.stdout.write(`${name} ... `);
    const r = await autocannon({ connections, duration, pipelining: 1, ...opts });
    console.log('done');
    rows.push({ scenario: name, 'req/s': Math.round(r.requests.average), 'p50 ms': r.latency.p50, 'p97.5 ms': r.latency.p97_5, 'p99 ms': r.latency.p99, 'max ms': r.latency.max, ok: r['2xx'], 'non-2xx': r.non2xx, errors: r.errors + r.timeouts });
  }
  console.table(rows);
  console.log(`account: ${email} (connections ${connections}, ${duration}s each)`);
  if (rows.some((r) => r['non-2xx'] || r.errors)) process.exitCode = 1;
})().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
