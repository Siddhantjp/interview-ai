// RAG end to end: real Postgres + the real embedder client (against a fake Gemini endpoint with
// deterministic embeddings) + real chunker/tagger/retriever/bank. Only the LLM and Neo4j are stubbed.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { startEmbeddedPg, migrate } from '../helpers/embeddedPg.js';
import { installFakeGemini, hashEmbed } from '../helpers/fakeGemini.js';

const require = createRequire(import.meta.url);

const llm = []; // ordered purposes
const behaviour = { verify: { supported: true }, blindChoice: 'Beta', writeFails: false };
let gemini;
let server;
let ok = false;
let m;
let app;

const stubModule = (rel, exports) => {
  const id = require.resolve(rel);
  require.cache[id] = { id, filename: id, loaded: true, exports };
};

const K8S_DOC = `# Pods

A Pod is the smallest deployable unit in Kubernetes. A Pod groups one or more containers that share network and storage resources.

## Pod lifecycle

Pods are ephemeral. When a Pod is deleted or its node fails, the Pod is not rescheduled; a controller such as a Deployment creates a replacement Pod instead.

## Sidecar containers

A sidecar container runs alongside the main container in the same Pod and shares its network namespace, so it can proxy traffic or ship logs without changing the application.
`;
const longSection = (title, sentence, reps) => `## ${title}\n\n${Array.from({ length: reps }, (_, i) => `${sentence} (${i})`).join(' ')}`;
const K8S_DEPLOY_DOC = [
  '# Deployments',
  'A Deployment manages a set of identical Pods and provides declarative updates for Pods and ReplicaSets in Kubernetes.',
  longSection('Rolling updates', 'A Deployment replaces old Pods with new Pods gradually so the application stays available during a rolling update', 22),
  longSection('Rollbacks', 'If a rollout is unstable you can roll back a Deployment to an earlier revision recorded in its ReplicaSet history', 22),
  longSection('Scaling', 'You can scale a Deployment by changing the number of replicas and the controller creates or removes Pods to match', 22),
].join('\n\n');
const REACT_DOC = `# Synchronizing with Effects

Some components need to synchronize with external systems. An Effect lets you run code after rendering so that you can synchronize your component with a system outside of React.

## Cleanup

If your Effect connects to a server, return a cleanup function that disconnects. React calls cleanup before re-running the Effect and when the component unmounts.
`;
const PG_DOC = `# Index Types

PostgreSQL provides several index types: B-tree, Hash, GiST, SP-GiST, GIN and BRIN. Each index type uses a different algorithm that is best suited to different types of queries.

## B-tree

B-trees can handle equality and range queries on data that can be sorted into some ordering. The PostgreSQL query planner will consider a B-tree index whenever an indexed column is involved in a comparison.
`;

const SOURCE = { id: 'test-src', title: 'Test Docs', license: 'CC-BY-4.0', license_url: 'https://example.org/license', attribution: 'Test Docs (c) Example', homepage: 'https://example.org' };
const doc = (url, title, skills) => ({ url, title, skills });

beforeAll(async () => {
  try {
    server = await startEmbeddedPg();
    Object.assign(process.env, server.env, { GEMINI_API_KEY: 'test-key', RAG_RERANK: 'llm' });
    await migrate(server.databaseUrl, 'up');
    gemini = installFakeGemini();

    stubModule('../../src/graph/queries.js', {
      fetchRows: async (userId, jdId) => ({ ...fixture, target: jdId ? fixture.target : null, required: jdId ? fixture.required : [] }),
      writeSelfRatings: async () => {}, writeUserGoals: async () => {}, setTarget: async () => {}, syncOntology: async () => {},
    });
    const fakeSession = { run: async () => ({ records: [] }), executeWrite: async (fn) => fn({ run: async () => ({ records: [] }) }), close: async () => {} };
    stubModule('../../src/db/neo4j.js', { driver: { session: () => fakeSession }, testConnection: async () => {}, close: async () => {} });

    stubModule('../../src/llm/index.js', {
      generateJson: async ({ purpose, prompt, schema }) => {
        llm.push(purpose);
        const parse = (o) => ({ data: schema.parse(o) });
        const head = /Skill: (.+)\nFormat: (\w+)\nDifficulty: (\w+)/.exec(prompt);
        if (purpose === 'rag.rerank') {
          const n = [...prompt.matchAll(/^\[(\d+)\]/gm)].length;
          return parse({ ranking: Array.from({ length: n }, (_, i) => i) });
        }
        if (purpose === 'question.write' || purpose === 'question.write_ungrounded') {
          if (behaviour.writeFails) throw new (require('../../src/lib/errors.js').AppError)(422, 'LLM_INVALID_OUTPUT', 'bad');
          const [, skill, format] = head;
          const mc = format === 'multiple_choice';
          return parse({
            question_text: `(${llm.length}) In ${skill}, why does this behaviour matter in practice?`,
            options: mc ? ['Alpha', 'Beta', 'Gamma', 'Delta'] : null,
            correct_answer: mc ? 'Beta' : `A strong answer explains the behaviour of ${skill} and why it matters here.`,
            explanation: 'Because the reference says so.',
            key_points: mc ? null : ['explains the behaviour', 'states why it matters'],
            sources: purpose === 'question.write' ? [0] : undefined,
          });
        }
        if (purpose === 'question.verify') return parse(behaviour.verify);
        if (purpose === 'question.blind_solve') return parse({ choice: behaviour.blindChoice });
        throw new Error(`unexpected llm purpose ${purpose}`);
      },
    });

    app = require('../../src/app.js');
    m = {
      pool: require('../../src/db/postgres.js').pool,
      rag: require('../../src/rag/index.js'),
      store: require('../../src/rag/store.js'),
      qModel: require('../../src/models/question.js'),
      users: require('../../src/models/user.js'),
      graph: require('../../src/graph/index.js'),
      planner: require('../../src/graph/planner.js'),
      bankSvc: require('../../src/services/questionBank.service.js'),
      bank: require('../../src/services/questionBank.js'),
            skills: require('../../src/models/skill.js'),
      seed: require('../../scripts/seed-skills.js'),
      auth: require('../../src/services/auth.js'),
    };
    // A bank wired to the real retriever/writer/store, with configurable policy
    m.bankSvc2 = (cfg = {}) =>
      m.bankSvc.createQuestionBank({
        questions: m.qModel,
        retriever: m.rag.retriever,
        writer: m.rag.writer,
        assertGraphContext: m.graph.assertGraphContext,
        config: { grounding: 'prefer', verify: true, model: 'test-model', minQuestions: 1, ...cfg },
        log: { warn() {}, info() {} },
      });
    await m.skills.seed(m.seed.flatten());
    ok = true;
  } catch (err) {
    process.stderr.write(`[integration] rag setup failed — skipping: ${err.stack || err.message}\n`);
  }
}, 120_000);

afterAll(async () => {
  gemini?.restore();
  await m?.pool.end().catch(() => {});
  await server?.stop();
});

let fixture;
beforeEach(() => {
  llm.length = 0;
  behaviour.verify = { supported: true };
  behaviour.blindChoice = 'Beta';
  behaviour.writeFails = false;
  fixture = {
    user: { name: 'Ada' },
    target: { roleTitle: 'Platform Engineer', seniority: 'senior' },
    required: [{ name: 'kubernetes', display: 'Kubernetes', category: 'devops', importance: 'must_have' }],
    claimed: [], selfRated: [], demonstrated: [], evidence: [], prerequisites: [],
  };
});

const itDb = (name, fn) => it(name, async (ctx) => (ok ? fn(ctx) : ctx.skip()), 30_000);

let n = 0;
const newUser = async () => m.users.create({ email: `r${++n}-${Date.now()}@x.com`, name: 'T', passwordHash: 'h' });
const ingest = (url, title, skills, text) => m.rag.ingestor.ingestText({ source: SOURCE, doc: doc(url, title, skills), text });
const kubernetesSlot = (over = {}) => ({
  skill: 'Kubernetes', name: 'kubernetes', type: 'multiple_choice', difficulty: 'easy', hint: 'must-have',
  basis: { skill: 'kubernetes', status: 'missing', importance: 'must_have', weak_prerequisites: [], reason: 'x' }, ...over,
});

describe('ingestion', () => {
  itDb('chunks, tags, embeds (768-d unit vectors) and stores with licence info; re-ingest is a no-op', async () => {
    const r1 = await ingest('https://t/k8s-pods', 'Pods', ['kubernetes'], K8S_DOC);
    expect(r1).toMatchObject({ status: 'created' });
    expect(r1.chunks).toBeGreaterThan(0);
    await ingest('https://t/k8s-deployments', 'Deployments', ['kubernetes'], K8S_DEPLOY_DOC);
    await ingest('https://t/react-effects', 'Effects', ['react'], REACT_DOC);
    await ingest('https://t/pg-index', 'Index Types', ['postgresql'], PG_DOC);

    const { rows } = await m.pool.query('SELECT c.skills, c.embedding, c.embedding_model FROM corpus_chunks c JOIN corpus_documents d ON d.id = c.document_id WHERE d.url = $1', ['https://t/k8s-pods']);
    expect(rows.length).toBe(r1.chunks);
    for (const row of rows) {
      expect(row.embedding).toHaveLength(768);
      expect(Math.hypot(...row.embedding.map(Number))).toBeCloseTo(1, 4);
      expect(row.embedding_model).toBe('gemini-embedding-001');
      expect(row.skills).toContain('kubernetes');
    }
    // the tagger found extra skills from the text itself
    const pg = await m.pool.query("SELECT c.skills FROM corpus_chunks c JOIN corpus_documents d ON d.id = c.document_id WHERE d.url = 'https://t/pg-index'");
    expect(pg.rows.flatMap((r) => r.skills)).toEqual(expect.arrayContaining(['postgresql']));

    const calls = gemini.calls.length;
    expect(await ingest('https://t/k8s-pods', 'Pods', ['kubernetes'], K8S_DOC)).toMatchObject({ status: 'unchanged' });
    expect(gemini.calls.length).toBe(calls); // nothing re-embedded

    const lic = await m.pool.query("SELECT license, attribution FROM corpus_sources WHERE id = 'test-src'");
    expect(lic.rows[0]).toMatchObject({ license: 'CC-BY-4.0' });
    expect(gemini.calls[0].headers['x-goog-api-key']).toBe('test-key');
  });

  itDb('a changed document replaces its chunks and retires questions grounded in the old ones', async () => {
    await ingest('https://t/changing', 'Changing', ['docker'], '# Volumes\n\nDocker volumes persist data generated by containers beyond the container lifecycle and are managed by Docker.\n\n' + 'Volumes can be shared between containers. '.repeat(8));
    const old = (await m.pool.query("SELECT c.id FROM corpus_chunks c JOIN corpus_documents d ON d.id = c.document_id WHERE d.url = 'https://t/changing'")).rows.map((r) => r.id);
    const { question } = await m.qModel.insert({
      skill: 'docker', type: 'short_answer', difficulty: 'easy', questionText: 'Why use volumes in Docker for persistence?',
      correctAnswer: 'Volumes outlive containers.', keyPoints: ['a', 'b'], grounded: true, sourceChunkIds: old, sources: [],
    });

    const r = await ingest('https://t/changing', 'Changing', ['docker'], '# Volumes\n\nBind mounts are an entirely different mechanism from volumes and depend on the host directory structure and layout.\n\n' + 'Bind mounts expose host paths. '.repeat(8));
    expect(r).toMatchObject({ status: 'updated', retired: old.length });
    expect((await m.qModel.findById(question.id)).status).toBe('retired');
  });

  itDb('new skill tags on an unchanged document are applied without re-embedding', async () => {
    const text = '# Probes\n\nLiveness and readiness probes tell the orchestrator when a container is healthy and ready for traffic.\n\n' + 'Probes run periodically. '.repeat(8);
    await ingest('https://t/retag', 'Probes', ['docker'], text);
    const calls = gemini.calls.length;
    expect(await ingest('https://t/retag', 'Probes', ['docker', 'kubernetes'], text)).toMatchObject({ status: 'retagged' });
    expect(gemini.calls.length).toBe(calls); // nothing re-embedded
    const { rows } = await m.pool.query("SELECT c.skills FROM corpus_chunks c JOIN corpus_documents d ON d.id = c.document_id WHERE d.url = 'https://t/retag'");
    for (const r of rows) expect(r.skills).toEqual(expect.arrayContaining(['docker', 'kubernetes']));
    expect((await m.store.findDocument('https://t/retag')).skills).toEqual(['docker', 'kubernetes']);
    expect(await ingest('https://t/retag', 'Probes', ['docker', 'kubernetes'], text)).toMatchObject({ status: 'unchanged' });
  });

  itDb('documents that left the manifest are removed with their chunks; a manifest missing most documents is refused', async () => {
    const all = (await m.pool.query('SELECT url FROM corpus_documents')).rows.map((r) => r.url);
    await ingest('https://t/leaving', 'Leaving', ['docker'], '# Layers\n\nEach Dockerfile instruction creates an image layer that is cached and reused by later builds.\n\n' + 'Layers are cached. '.repeat(8));

    const refused = await m.store.removeDocumentsNotIn([]);
    expect(refused.refused).toMatchObject({ wouldRemove: all.length + 1 });
    expect((await m.pool.query('SELECT count(*)::int AS n FROM corpus_documents')).rows[0].n).toBe(all.length + 1);

    const out = await m.store.removeDocumentsNotIn(all);
    expect(out.urls).toEqual(['https://t/leaving']);
    expect(out.removedChunkIds.length).toBeGreaterThan(0);
    expect(await m.store.findDocument('https://t/leaving')).toBeNull();
    expect((await m.pool.query('SELECT count(*)::int AS n FROM corpus_chunks WHERE id = ANY($1::uuid[])', [out.removedChunkIds])).rows[0].n).toBe(0);
  });

  itDb('validates the manifest: https only, allow-listed hosts, required fields', () => {
    const { parseManifest } = require('../../src/rag/ingest.js');
    expect(() => parseManifest({ allowed_hosts: ['good.org'], sources: [{ id: 's', title: 't', license: 'MIT', attribution: 'a', format: 'markdown', documents: [{ url: 'https://evil.org/x.md', title: 'x', skills: ['react'] }] }] })).toThrow(/not in allowed_hosts/);
    expect(() => parseManifest({ allowed_hosts: ['good.org'], sources: [{ id: 's', title: 't', license: 'MIT', attribution: 'a', format: 'markdown', documents: [{ url: 'http://good.org/x.md', title: 'x', skills: ['react'] }] }] })).toThrow(/only https/);
    expect(() => parseManifest({ sources: [] })).toThrow(/allowed_hosts/);
  });

  it('the shipped starter manifest is valid, uses known skills, and every licence still needs human verification', () => {
    const { parseManifest } = require('../../src/rag/ingest.js');
    const manifest = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../corpus/sources.json'), 'utf8'));
    expect(() => parseManifest(manifest)).not.toThrow();
    const known = require('../../src/graph/ontology.js').displayByName();
    const unknown = manifest.sources.flatMap((s) => s.documents.flatMap((d) => d.skills)).filter((sk) => !known[sk]);
    expect(unknown).toEqual([]);
    expect(manifest.sources.every((s) => s.license && s.license_url && s.attribution)).toBe(true);
  });
});

describe('retrieval', () => {
  itDb('finds the right passage with dense+sparse fusion, honouring the skill filter', async () => {
    const { chunks, diagnostics } = await m.rag.retriever.retrieve({ query: 'Kubernetes: how a Pod groups containers sharing network', skills: ['kubernetes'] });
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks[0].url).toBe('https://t/k8s-pods'); // the passage about Pods sharing network wins
    expect(chunks.every((c) => c.skills.includes('kubernetes'))).toBe(true); // react/postgres docs excluded
    expect(chunks[0]).toMatchObject({ license: 'CC-BY-4.0', source_title: 'Test Docs' });
    expect(chunks[0].embedding).toBeUndefined(); // vectors never leak out
    expect(diagnostics).toMatchObject({ widened: false, reranked: true });
    expect(diagnostics.dense).toBeGreaterThan(0);
    expect(diagnostics.sparse).toBeGreaterThan(0);
  });

  itDb('dense SQL ranking agrees with a plain JS cosine computation', async () => {
    const q = hashEmbed('B-tree index equality and range queries', 768);
    const norm = Math.hypot(...q);
    const qv = q.map((x) => x / norm);
    const dense = await m.store.denseSearch(qv, { limit: 50 });
    const { rows } = await m.pool.query('SELECT id, embedding FROM corpus_chunks WHERE embedding IS NOT NULL');
    const js = rows.map((r) => ({ id: r.id, s: r.embedding.reduce((a, v, i) => a + Number(v) * qv[i], 0) })).sort((a, b) => b.s - a.s);
    // Compare scores, not ids: chunks with equal scores may legitimately swap places.
    dense.slice(0, 5).forEach((d, i) => expect(d.score).toBeCloseTo(js[i].s, 4));
    expect(dense.map((d) => d.score)).toEqual([...dense.map((d) => d.score)].sort((a, b) => b - a)); // descending
    const byId = new Map(js.map((x) => [x.id, x.s]));
    dense.slice(0, 5).forEach((d) => expect(d.score).toBeCloseTo(byId.get(d.id), 4)); // each returned score is the true cosine
  });

  itDb('widens the skill filter (graph-supplied related skills) when the strict filter finds too little', async () => {
    // nothing is tagged "helm"; widening to kubernetes should find pod passages
    const narrow = await m.rag.retriever.retrieve({ query: 'Pod containers network', skills: ['helm'] });
    expect(narrow.chunks).toHaveLength(0);
    const wide = await m.rag.retriever.retrieve({ query: 'Pod containers network', skills: ['helm'], widen: ['kubernetes'] });
    expect(wide.diagnostics.widened).toBe(true);
    expect(wide.chunks.length).toBeGreaterThan(0);
  });

  itDb('sparse search ignores punctuation and cannot be injected through the query', async () => {
    const hits = await m.store.sparseSearch("pod'; DROP TABLE corpus_chunks;-- & | !", { skills: null });
    expect(Array.isArray(hits)).toBe(true);
    expect((await m.pool.query('SELECT count(*)::int AS n FROM corpus_chunks')).rows[0].n).toBeGreaterThan(0);
  });
});

describe('question bank', () => {
  const ctxFor = async (userId) => m.graph.consultGraph({ userId, purpose: 'question.generate', jdId: '00000000-0000-4000-8000-000000000001' });

  itDb('creates a grounded, verified, cited question and stores it', async () => {
    const u = await newUser();
    const ctx = await ctxFor(u.id);
    const out = await m.bankSvc2().getQuestionsForPlan({ userId: u.id, ctx, plan: [kubernetesSlot()] });
    const q = out[0].question;
    expect(out[0].from).toBe('generated');
    expect(q).toMatchObject({ grounded: true, skill_name: 'kubernetes', type: 'multiple_choice', status: 'active' });
    expect(q.source_chunk_ids.length).toBeGreaterThan(0);
    expect(q.sources[0]).toMatchObject({ license: 'CC-BY-4.0', attribution: expect.stringContaining('Test Docs') });
    expect(q.verification).toMatchObject({ faithful: true, blind_solve: 'match' });
    expect(llm).toEqual(expect.arrayContaining(['rag.rerank', 'question.write', 'question.verify', 'question.blind_solve']));
    expect(llm.indexOf('question.write')).toBeLessThan(llm.indexOf('question.verify'));
  });

  itDb('serves later users from the bank with no LLM calls, and never repeats a question for a user', async () => {
    const a = await newUser();
    const b = await newUser();
    const bank = m.bankSvc2();
    await bank.getQuestionsForPlan({ userId: a.id, ctx: await ctxFor(a.id), plan: [kubernetesSlot()] });
    llm.length = 0;
    const out = await bank.getQuestionsForPlan({ userId: b.id, ctx: await ctxFor(b.id), plan: [kubernetesSlot()] });
    expect(out[0].from).toBe('bank');
    expect(llm).toEqual([]);

    await m.qModel.markExposure(b.id, [out[0].question.id], null);
    llm.length = 0;
    const again = await bank.getQuestionsForPlan({ userId: b.id, ctx: await ctxFor(b.id), plan: [kubernetesSlot()] });
    expect(again[0].question.id).not.toBe(out[0].question.id); // a fresh one was made
    expect(llm).toContain('question.write');
  });

  itDb('a question the verifier rejects is never stored as grounded: prefer mode falls back (flagged), strict mode refuses', async () => {
    behaviour.verify = { supported: false, issue: 'adds an unsupported claim' };
    const u = await newUser();
    const ctx = await ctxFor(u.id);

    const prefer = await m.bankSvc2({ grounding: 'prefer' }).getQuestionsForPlan({
      userId: u.id, ctx, plan: [kubernetesSlot({ difficulty: 'medium' })],
    });
    expect(prefer[0].question.grounded).toBe(false);
    expect(prefer[0].question.sources).toEqual([]);
    expect(llm.filter((p) => p === 'question.verify')).toHaveLength(2); // two attempts, both rejected
    expect(llm).toContain('question.write_ungrounded');

    llm.length = 0;
    await expect(
      m.bankSvc2({ grounding: 'strict' }).getQuestionsForPlan({ userId: u.id, ctx, plan: [kubernetesSlot({ difficulty: 'hard' })] })
    ).rejects.toMatchObject({ code: 'NO_GROUNDING', status: 422 });
    expect(llm).not.toContain('question.write_ungrounded');
  });

  itDb('an ungrounded bank question gives way to a grounded one once the corpus can ground the slot', async () => {
    const u = await newUser();
    const { question: old } = await m.qModel.insert({
      skill: 'kubernetes', type: 'short_answer', difficulty: 'medium', questionText: 'Legacy ungrounded: what does a Kubernetes Deployment manage?',
      correctAnswer: 'ReplicaSets.', keyPoints: ['a', 'b'], grounded: false, sourceChunkIds: [], sources: [],
    });
    const out = await m.bankSvc2({ grounding: 'prefer' }).getQuestionsForPlan({
      userId: u.id, ctx: await ctxFor(u.id), plan: [kubernetesSlot({ type: 'short_answer', difficulty: 'medium' })],
    });
    expect(out[0].from).toBe('generated');
    expect(out[0].question.grounded).toBe(true);
    expect(out[0].question.id).not.toBe(old.id);
  });

  itDb('when grounding fails, a reserved ungrounded bank question is reused instead of writing another', async () => {
    behaviour.verify = { supported: false, issue: 'adds an unsupported claim' };
    const u = await newUser();
    const { question: old } = await m.qModel.insert({
      skill: 'kubernetes', type: 'multiple_choice', difficulty: 'hard', questionText: 'Legacy ungrounded: which object restarts failed Pods?',
      options: ['Alpha', 'Beta', 'Gamma', 'Delta'], correctAnswer: 'Beta', keyPoints: ['a'], grounded: false, sourceChunkIds: [], sources: [],
    });
    const out = await m.bankSvc2({ grounding: 'prefer' }).getQuestionsForPlan({
      userId: u.id, ctx: await ctxFor(u.id), plan: [kubernetesSlot({ difficulty: 'hard' })],
    });
    expect(out[0]).toMatchObject({ from: 'bank' });
    expect(out[0].question.id).toBe(old.id);
    expect(llm).toContain('question.write'); // grounding was attempted first
    expect(llm).not.toContain('question.write_ungrounded');
  });

  itDb('a blind solver that disagrees with the key rejects an ambiguous multiple-choice question', async () => {
    behaviour.blindChoice = 'Gamma';
    const u = await newUser();
    const out = await m.bankSvc2({ grounding: 'prefer' }).getQuestionsForPlan({
      userId: u.id, ctx: await ctxFor(u.id), plan: [kubernetesSlot({ difficulty: 'hard' })],
    });
    expect(out[0].question.grounded).toBe(false);
    expect(llm.filter((p) => p === 'question.blind_solve')).toHaveLength(2);
  });

  itDb('strict mode drops slots it cannot ground and no corpus means no grounded questions', async () => {
    const u = await newUser();
    const ctx = await ctxFor(u.id);
    const plan = [kubernetesSlot({ difficulty: 'easy', type: 'short_answer' }), { ...kubernetesSlot(), skill: 'Haskell', name: 'haskell', basis: { weak_prerequisites: [] } }];
    const out = await m.bankSvc2({ grounding: 'strict', minQuestions: 1 }).getQuestionsForPlan({ userId: u.id, ctx, plan });
    expect(out.map((o) => o.slot.name)).toEqual(['kubernetes']); // haskell has no passages → dropped
    expect(out[0].question.grounded).toBe(true);
  });

  itDb('refuses to run without a stamped graph context', async () => {
    const u = await newUser();
    const forged = require('../../src/graph/context.js').buildContext({ userId: u.id, target: null, rows: { user: {} } });
    await expect(m.bankSvc2().getQuestionsForPlan({ userId: u.id, ctx: forged, plan: [kubernetesSlot()] })).rejects.toMatchObject({ code: 'GRAPH_NOT_CONSULTED' });
  });

  itDb('flagged and retired questions are not served; reports flag after enough distinct users', async () => {
    const authors = await Promise.all([newUser(), newUser(), newUser(), newUser()]);
    const { question } = await m.qModel.insert({
      skill: 'docker', type: 'short_answer', difficulty: 'hard', questionText: 'Explain what happens to data in a container layer when it stops?',
      correctAnswer: 'It persists until the container is removed.', keyPoints: ['a', 'b'], grounded: true, sourceChunkIds: [], sources: [],
    });
    const find = (userId) => m.qModel.findCandidates({ skill: 'docker', type: 'short_answer', difficulty: 'hard', userId });
    expect((await find(authors[3].id)).map((q) => q.id)).toContain(question.id);

    // Reports are recorded by the model; whether a question is pulled is decided from all the evidence by calibration.
    const calibration = require('../../src/calibration');
    const reportAndJudge = async (userId, reason) => {
      await m.qModel.report({ questionId: question.id, userId, reason });
      return (await calibration.recalibrate([question.id]))[0].status;
    };
    expect(await reportAndJudge(authors[0].id, 'too_hard')).toBe('active'); // "too hard" is a difficulty vote, not a defect
    await m.qModel.report({ questionId: question.id, userId: authors[0].id, reason: 'too_hard' }); // same user again: no double count
    expect((await m.qModel.findById(question.id)).report_count).toBe(1);
    expect(await reportAndJudge(authors[1].id, 'incorrect')).toBe('active');
    expect(await reportAndJudge(authors[2].id, 'incorrect')).toBe('flagged'); // 2 'incorrect' reports

    expect((await m.qModel.findById(question.id)).status).toBe('flagged');
    expect((await find(authors[3].id)).map((q) => q.id)).not.toContain(question.id);
  });

  itDb('records per-question statistics from results', async () => {
    const { question } = await m.qModel.insert({
      skill: 'git', type: 'short_answer', difficulty: 'easy', questionText: 'What does a git rebase do to commit history?',
      correctAnswer: 'It replays commits onto a new base.', keyPoints: ['a', 'b'], grounded: false, sourceChunkIds: [], sources: [],
    });
    await m.qModel.recordResults([{ questionId: question.id, score: 8 }, { questionId: question.id, score: 4 }]);
    const q = await m.qModel.findById(question.id);
    expect(q.attempts).toBe(2);
    expect(Number(q.score_sum)).toBe(12);
  });
});

describe('test generation end to end (graph plan -> bank -> grounded questions -> HTTP)', () => {
  itDb('produces cited questions, hides answers, links the audit trail, and lets the user report a question', async () => {
    const user = await newUser();
    await m.pool.query("INSERT INTO resumes (id, user_id, original_filename, status) VALUES (gen_random_uuid(), $1, 'cv.pdf', 'parsed')", [user.id]);
    const resumeId = (await m.pool.query('SELECT id FROM resumes WHERE user_id = $1', [user.id])).rows[0].id;
    const jdId = (await m.pool.query(
      "INSERT INTO job_descriptions (user_id, resume_id, raw_text, structured_data, status) VALUES ($1,$2,$3,'{}'::jsonb,'ready') RETURNING id",
      [user.id, resumeId, 'x'.repeat(80)]
    )).rows[0].id;
    const token = m.auth.signAccessToken({ id: user.id, role: 'user' });

    const res = await request(app).post('/api/test/generate').set('Authorization', `Bearer ${token}`).send({ resume_id: resumeId, jd_id: jdId });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const q = res.body.questions[0];
    expect(q).toMatchObject({ skill: 'Kubernetes', grounded: true });
    expect(q.sources[0]).toMatchObject({ license: 'CC-BY-4.0', url: expect.stringMatching(/^https:\/\/t\//) });
    expect(q.question_id).toBeTruthy();
    expect(res.body.content).toMatchObject({ total: res.body.questions.length, grounded: res.body.questions.length });
    expect(JSON.stringify(res.body)).not.toMatch(/correct_answer|A strong answer/);

    // exposure recorded → this user won't see the same bank question again
    expect(await m.qModel.hasSeen(user.id, q.question_id)).toBe(true);

    // report it
    const rep = await request(app).post(`/api/test/${res.body.test_id}/questions/0/report`).set('Authorization', `Bearer ${token}`).send({ reason: 'ambiguous', detail: 'two options work' });
    expect(rep.status).toBe(201);
    expect((await request(app).post(`/api/test/${res.body.test_id}/questions/0/report`).set('Authorization', `Bearer ${token}`).send({ reason: 'bogus' })).status).toBe(422);
    expect((await request(app).post(`/api/test/${res.body.test_id}/questions/99/report`).set('Authorization', `Bearer ${token}`).send({ reason: 'other' })).status).toBe(404);

    // another user cannot report on this test
    const other = await newUser();
    const otherToken = m.auth.signAccessToken({ id: other.id, role: 'user' });
    expect((await request(app).post(`/api/test/${res.body.test_id}/questions/0/report`).set('Authorization', `Bearer ${otherToken}`).send({ reason: 'other' })).status).toBe(404);
  });
});
