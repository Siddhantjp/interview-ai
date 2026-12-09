'use strict';

/**
 * The candidate's architecture diagram: validation, a plain-text rendering for the reviewer, and
 * deterministic checks. The checks read the structure of the diagram (what is connected to what, how many
 * replicas) and compare it with what the problem needs; they do not guess at what a drawing "looks like".
 */

const { z } = require('zod');
const { TYPES } = require('./prompts');

const MAX_NODES = 40;
const MAX_EDGES = 80;

const LABEL = {
  client: 'client', cdn: 'CDN', load_balancer: 'load balancer', api_gateway: 'API gateway', service: 'service', worker: 'background worker',
  database_sql: 'relational database', database_nosql: 'NoSQL database', cache: 'cache', queue: 'message queue', object_store: 'object storage',
  search_index: 'search index', external: 'external service',
};
const DATABASES = new Set(['database_sql', 'database_nosql']);
const label = (t) => LABEL[t] || t;

const NodeSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/),
  type: z.enum(TYPES),
  name: z.string().trim().min(1).max(60),
  notes: z.string().trim().max(300).optional().default(''),
  replicas: z.number().int().min(1).max(1000).optional().default(1),
  x: z.number().min(-5000).max(5000).optional(),
  y: z.number().min(-5000).max(5000).optional(),
});
const EdgeSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/).optional(),
  from: z.string(),
  to: z.string(),
  label: z.string().trim().max(60).optional().default(''),
  kind: z.enum(['sync', 'async']).optional().default('sync'),
});
const DiagramSchema = z
  .object({ nodes: z.array(NodeSchema).max(MAX_NODES), edges: z.array(EdgeSchema).max(MAX_EDGES) })
  .superRefine((d, ctx) => {
    const ids = new Set();
    for (const n of d.nodes) {
      if (ids.has(n.id)) ctx.addIssue({ code: 'custom', message: `duplicate component id "${n.id}"` });
      ids.add(n.id);
    }
    for (const e of d.edges) {
      if (!ids.has(e.from) || !ids.has(e.to)) ctx.addIssue({ code: 'custom', message: 'a connection refers to a component that does not exist' });
      if (e.from === e.to) ctx.addIssue({ code: 'custom', message: 'a component cannot connect to itself' });
    }
  });

const EMPTY = { nodes: [], edges: [] };

/** @returns {{nodes: object[], edges: object[]}} a validated diagram (throws a zod error if invalid) */
function parseDiagram(input) {
  return DiagramSchema.parse(input ?? EMPTY);
}

/** Plain text for the reviewer. Names and notes are the candidate's words, so they are quoted as data. */
function describe(d) {
  if (!d.nodes.length) return '(no diagram was drawn)';
  const byId = new Map(d.nodes.map((n) => [n.id, n]));
  const nodes = d.nodes.map((n) => `- ${n.name} [${label(n.type)}${n.replicas > 1 ? `, ${n.replicas} replicas` : ''}]${n.notes ? `: ${n.notes}` : ''}`);
  const edges = d.edges.map((e) => `- ${byId.get(e.from).name} -> ${byId.get(e.to).name}${e.label ? ` (${e.label})` : ''}${e.kind === 'async' ? ' [asynchronous]' : ''}`);
  return `Components:\n${nodes.join('\n')}\nConnections:\n${edges.join('\n') || '- (none)'}`;
}

function components(d) {
  const adj = new Map(d.nodes.map((n) => [n.id, new Set()]));
  for (const e of d.edges) {
    adj.get(e.from)?.add(e.to);
    adj.get(e.to)?.add(e.from);
  }
  const seen = new Set();
  let count = 0;
  for (const n of d.nodes) {
    if (seen.has(n.id)) continue;
    count += 1;
    const stack = [n.id];
    seen.add(n.id);
    while (stack.length) {
      for (const next of adj.get(stack.pop())) {
        if (!seen.has(next)) {
          seen.add(next);
          stack.push(next);
        }
      }
    }
  }
  return { count, degree: (id) => adj.get(id)?.size ?? 0 };
}

const names = (nodes) => nodes.map((n) => n.name).join(', ');

/**
 * @param {{nodes: object[], edges: object[]}} d
 * @param {object} prompt   a design prompt (profile, required components, difficulty)
 * @returns {{ findings: {id:string, severity:'issue'|'suggestion'|'good', message:string, nodes:string[]}[], score: number, covered: string[], summary: object }}
 */
function analyse(d, prompt) {
  const findings = [];
  const add = (id, severity, message, nodes = []) => findings.push({ id, severity, message, nodes: nodes.map((n) => n.id) });
  const of = (...types) => d.nodes.filter((n) => types.includes(n.type));
  const present = (t) => d.nodes.some((n) => n.type === t);
  const profile = prompt.profile || {};
  const { count: parts, degree } = components(d);

  if (d.nodes.length === 0) {
    add('empty', 'issue', 'No diagram was drawn. Show the main components and how a request flows between them.');
    return { findings, score: 0, covered: [], summary: { issues: 1, suggestions: 0, good: 0 } };
  }
  if (d.nodes.length < 3) add('sparse', 'issue', `Only ${d.nodes.length} component(s) drawn: that is too little to show how the system works.`);

  // ── structure ────────────────────────────────────────────────────────────────
  const lonely = d.nodes.filter((n) => degree(n.id) === 0);
  if (lonely.length && d.nodes.length > 1) add('isolated', 'issue', `Not connected to anything: ${names(lonely)}. Connect each component or remove it.`, lonely);
  else if (parts > 1) add('split', 'issue', `The diagram falls into ${parts} separate parts. Show how they connect.`);
  if (!present('client')) add('no-client', 'suggestion', 'Show where requests come from (a client, such as a browser or mobile app).');

  // ── what this problem needs ──────────────────────────────────────────────────
  const covered = [];
  for (const need of prompt.required || []) {
    const types = [need.type, ...(need.alt || [])];
    if (d.nodes.some((n) => types.includes(n.type))) covered.push(need.type);
    else add(`missing-${need.type}`, 'issue', `No ${label(need.type)} in the design, but ${need.why}.`);
  }

  // ── single points of failure ─────────────────────────────────────────────────
  const dbs = of('database_sql', 'database_nosql');
  const singleDb = dbs.filter((n) => n.replicas < 2);
  if (singleDb.length) add('spof-db', 'issue', `Single database instance (${names(singleDb)}): if it fails the system is down and data may be lost. Show a replica or standby (set replicas to 2 or more).`, singleDb);
  const services = of('service');
  const hasLb = present('load_balancer') || present('api_gateway');
  const singleSvc = services.filter((n) => n.replicas < 2);
  if (services.length && singleSvc.length === services.length && !hasLb) add('spof-service', 'issue', `One copy of each service and no load balancer: a single server failure takes the system down and it cannot scale out.`, singleSvc);
  const singleLb = of('load_balancer').filter((n) => n.replicas < 2);
  if (singleLb.length) add('spof-lb', 'suggestion', 'The load balancer is itself a single point of failure. Mention a redundant pair (set replicas to 2 or more).', singleLb);
  if (profile.read_heavy) {
    const weakCache = of('cache').filter((n) => n.replicas < 2);
    if (weakCache.length) add('spof-cache', 'suggestion', 'If the only cache fails, every read hits the database at once. Replicate the cache or explain how the database survives that.', weakCache);
  }
  const weakQueue = of('queue').filter((n) => n.replicas < 2);
  if (weakQueue.length) add('spof-queue', 'suggestion', 'A single message queue instance is a single point of failure for everything that flows through it. Mention replication.', weakQueue);

  // ── wiring ───────────────────────────────────────────────────────────────────
  const byId = new Map(d.nodes.map((n) => [n.id, n]));
  const clientsToDb = d.edges.filter((e) => byId.get(e.from).type === 'client' && DATABASES.has(byId.get(e.to).type));
  if (clientsToDb.length) add('client-db', 'issue', 'A client connects straight to a database. Clients should reach data only through a service that enforces access rules.', clientsToDb.map((e) => byId.get(e.to)));

  const caches = of('cache');
  if (caches.length) {
    const usedBy = (c) => d.edges.some((e) => {
      const other = e.from === c.id ? byId.get(e.to) : e.to === c.id ? byId.get(e.from) : null;
      return other && ['service', 'api_gateway', 'worker'].includes(other.type);
    });
    const unused = caches.filter((c) => !usedBy(c) && degree(c.id) > 0);
    if (unused.length) add('cache-unused', 'issue', `The cache (${names(unused)}) is not connected to any service, so nothing reads from it.`, unused);
    else if (caches.every(usedBy)) add('cache-good', 'good', 'A cache sits in the request path, so repeated reads do not have to hit the database.', caches);
  }

  const queues = of('queue');
  for (const q of queues) {
    if (degree(q.id) < 2) add(`queue-${q.id}`, 'issue', `The queue "${q.name}" has fewer than two connections. Show what puts messages on it and what consumes them.`, [q]);
  }
  if (queues.length && of('worker').length) add('async-good', 'good', 'A queue and background workers decouple slow work from the request path.', [...queues, ...of('worker')]);

  if (profile.media && !present('object_store') && !present('cdn')) add('media', 'suggestion', 'This system handles media (images or files) but the diagram has no object storage or CDN. Large binary data does not belong in the main database.');
  if (profile.async && !queues.length && prompt.required?.some((r) => r.type === 'queue')) {
    // already reported as a missing required component
  }

  if (services.length >= 1 && services.every((s) => s.replicas >= 2) && hasLb) add('scale-out-good', 'good', 'Stateless services run as several copies behind a load balancer, so the system can scale out and survive a server failure.', services);
  if (dbs.length && dbs.every((n) => n.replicas >= 2)) add('db-replica-good', 'good', 'The database is replicated, so a single instance failing does not take the system down.', dbs);

  // ── over-engineering and clarity ─────────────────────────────────────────────
  const limit = prompt.difficulty === 'hard' ? 22 : 16;
  if (d.nodes.length > limit || services.length > 8) add('complex', 'suggestion', `This is a lot of components (${d.nodes.length}). Start with the simplest design that meets the stated scale and add pieces only when a number justifies them.`);
  const unlabelled = d.edges.filter((e) => !e.label).length;
  if (d.edges.length >= 4 && unlabelled / d.edges.length > 0.6) add('labels', 'suggestion', 'Most connections are unlabelled. Say what flows on each one (for example "HTTPS: create link", "async: click event").');

  const issues = findings.filter((f) => f.severity === 'issue').length;
  const suggestions = findings.filter((f) => f.severity === 'suggestion').length;
  const good = findings.filter((f) => f.severity === 'good').length;
  const score = Math.max(0, Math.min(10, 10 - issues * 1.5 - suggestions * 0.5));
  return { findings, score: Math.round(score * 10) / 10, covered, summary: { issues, suggestions, good } };
}

module.exports = { parseDiagram, DiagramSchema, describe, analyse, MAX_NODES, MAX_EDGES, LABEL };
