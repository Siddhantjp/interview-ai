import { describe, it, expect, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chunkDocument, cleanMarkdown, tokens, MAX_TOKENS } = require('../src/rag/chunker.js');
const { createEmbedder, normalize } = require('../src/rag/embeddings.js');

const para = (word, n) => Array.from({ length: n }, () => word).join(' ');

describe('cleanMarkdown', () => {
  it('strips front matter, comments, images, shortcodes, MDX noise; keeps prose, code and link text', () => {
    const md = `---
title: Pods
weight: 10
---
<!-- hidden -->
{/* mdx comment */}
import Foo from './foo';
<Note>
A pod is the smallest deployable unit. See [the docs](https://x.y/z) and ![img](a.png).
</Note>
{{< glossary_tooltip text="Pod" >}}
\`\`\`js
const a = 1;
\`\`\`
`;
    const out = cleanMarkdown(md);
    expect(out).not.toMatch(/title: Pods|hidden|mdx comment|import Foo|<Note>|glossary_tooltip|a\.png|https:\/\/x\.y/);
    expect(out).toContain('A pod is the smallest deployable unit. See the docs and .');
    expect(out).toContain('const a = 1;');
  });
});

describe('chunkDocument', () => {
  const doc = [
    '# Hooks',
    para('Hooks let you use state and other React features without writing a class.', 40),
    '',
    '## useEffect',
    para('useEffect lets you synchronize a component with an external system.', 60),
    '',
    para('Always specify dependencies so the effect re-runs only when needed.', 60),
    '',
    '```js',
    "useEffect(() => { connect(); return () => disconnect(); }, []);",
    '```',
    '',
    '### Cleanup',
    para('Return a cleanup function to avoid leaking subscriptions between renders.', 45),
  ].join('\n');

  it('keeps heading paths, respects the size cap and numbers chunks in order', () => {
    const chunks = chunkDocument(doc);
    expect(chunks.length).toBeGreaterThan(2);
    chunks.forEach((c, i) => {
      expect(c.ordinal).toBe(i);
      expect(c.tokenEstimate).toBeLessThanOrEqual(MAX_TOKENS);
      expect(c.text.length).toBeGreaterThan(40);
    });
    const paths = new Set(chunks.map((c) => c.headingPath));
    expect(paths).toEqual(new Set(['Hooks', 'Hooks > useEffect', 'Hooks > useEffect > Cleanup']));
  });

  it('does not split inside a code fence', () => {
    const chunks = chunkDocument(doc);
    for (const c of chunks) {
      const fences = (c.text.match(/^```/gm) || []).length;
      expect(fences % 2).toBe(0);
    }
  });

  it('splits an oversized block and never exceeds the cap', () => {
    const huge = '# Big\n```\n' + Array.from({ length: 2000 }, (_, i) => `line number ${i} of a very long listing`).join('\n') + '\n```';
    const chunks = chunkDocument(huge);
    expect(chunks.length).toBeGreaterThan(3);
    chunks.forEach((c) => expect(tokens(c.text)).toBeLessThanOrEqual(MAX_TOKENS + 5));
  });

  it('consolidates pages made of many tiny sections without losing the section headings', () => {
    const sections = Array.from({ length: 40 }, (_, i) => `## ERR_CODE_${i}\n\nThis error is thrown when the operation number ${i} receives an argument of an invalid type.`);
    const chunks = chunkDocument(['# Errors', ...sections].join('\n\n'));
    expect(chunks.length).toBeLessThan(10); // not 40
    chunks.forEach((c) => expect(c.tokenEstimate).toBeLessThanOrEqual(500));
    const all = chunks.map((c) => c.text).join('\n');
    for (let i = 0; i < 40; i++) expect(all).toContain(`ERR_CODE_${i}`); // every entry survives, with its name
    expect(chunks.every((c) => c.headingPath.startsWith('Errors'))).toBe(true);
  });

  it('drops tiny/empty content and handles empty input', () => {
    expect(chunkDocument('')).toEqual([]);
    expect(chunkDocument('# T\n\nshort')).toEqual([]);
  });

  it('is deterministic', () => {
    expect(chunkDocument(doc)).toEqual(chunkDocument(doc));
  });
});

// ── Embeddings client ─────────────────────────────────────────────────────────

const DIM = 8;
const vec = (seed) => Array.from({ length: DIM }, (_, i) => ((seed + i) % 5) + 1);
const ok = (n, seed = 1) => ({
  ok: true,
  status: 200,
  headers: { get: () => null },
  json: async () => ({ embeddings: Array.from({ length: n }, (_, i) => ({ values: vec(seed + i) })) }),
  text: async () => '',
});
const fail = (status, headers = {}) => ({
  ok: false,
  status,
  headers: { get: (k) => headers[k.toLowerCase()] ?? null },
  text: async () => 'boom',
});

const make = (fetchImpl, extra = {}) =>
  createEmbedder({ apiKey: 'k', dimensions: DIM, fetchImpl, sleep: async () => {}, log: { warn() {} }, ...extra });

describe('embedder', () => {
  it('sends the documented request shape and returns unit vectors', async () => {
    const f = vi.fn(async () => ok(2));
    const e = make(f);
    const out = await e.embedDocuments(['alpha', 'beta']);

    const [url, init] = f.mock.calls[0];
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:batchEmbedContents');
    expect(init.headers['x-goog-api-key']).toBe('k');
    const body = JSON.parse(init.body);
    expect(body.requests).toHaveLength(2);
    expect(body.requests[0]).toEqual({
      model: 'models/gemini-embedding-001',
      content: { parts: [{ text: 'alpha' }] },
      taskType: 'RETRIEVAL_DOCUMENT',
      outputDimensionality: DIM,
    });
    out.forEach((v) => expect(Math.hypot(...v)).toBeCloseTo(1, 6)); // re-normalised
  });

  it('uses RETRIEVAL_QUERY for queries', async () => {
    const f = vi.fn(async () => ok(1));
    await make(f).embedQuery('what is a pod?');
    expect(JSON.parse(f.mock.calls[0][1].body).requests[0].taskType).toBe('RETRIEVAL_QUERY');
  });

  it('batches large inputs', async () => {
    const f = vi.fn(async (_u, init) => ok(JSON.parse(init.body).requests.length));
    const texts = Array.from({ length: 120 }, (_, i) => `text ${i}`);
    const out = await make(f, { batchSize: 50 }).embedDocuments(texts);
    expect(out).toHaveLength(120);
    expect(f).toHaveBeenCalledTimes(3); // 50 + 50 + 20
  });

  it('keeps each request under the token budget, so a large document never exceeds the per-minute quota', async () => {
    const sizes = [];
    const f = vi.fn(async (_u, init) => {
      const reqs = JSON.parse(init.body).requests;
      sizes.push(reqs.reduce((n, r) => n + r.content.parts[0].text.length / 4, 0));
      return ok(reqs.length);
    });
    const texts = Array.from({ length: 40 }, (_, i) => `${i} `.padEnd(3200, 'x')); // ~800 tokens each
    const out = await make(f, { batchSize: 50, batchTokens: 10_000 }).embedDocuments(texts);
    expect(out).toHaveLength(40);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(10_000);
    expect(f).toHaveBeenCalledTimes(4); // 12 + 12 + 12 + 4

    const oversize = vi.fn(async (_u, init) => ok(JSON.parse(init.body).requests.length));
    await make(oversize, { batchTokens: 100 }).embedDocuments(['y'.repeat(4000), 'z']);
    expect(oversize).toHaveBeenCalledTimes(2); // an oversize text goes alone rather than being dropped
  });

  it('caches finished batches even when a later batch fails', async () => {
    const put = vi.fn(async () => {});
    const cacheStore = { getMany: async () => new Map(), putMany: put };
    const f = vi.fn().mockResolvedValueOnce(ok(1)).mockResolvedValue(fail(400));
    await expect(make(f, { batchSize: 1, cacheStore }).embedDocuments(['a', 'b'])).rejects.toThrow();
    expect(put).toHaveBeenCalledTimes(1);
    expect(put.mock.calls[0][0]).toHaveLength(1);
  });

  it('retries 429/5xx with backoff, then succeeds; honours Retry-After', async () => {
    const sleep = vi.fn(async () => {});
    const f = vi.fn().mockResolvedValueOnce(fail(429, { 'retry-after': '2' })).mockResolvedValueOnce(fail(503)).mockResolvedValueOnce(ok(1));
    const out = await make(f, { sleep }).embedDocuments(['x']);
    expect(out).toHaveLength(1);
    expect(f).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls[0][0]).toBe(2000);
  });

  it('does not retry client errors, and maps failures to a safe 502', async () => {
    const f = vi.fn(async () => fail(403));
    await expect(make(f).embedDocuments(['x'])).rejects.toMatchObject({ status: 502, code: 'EMBEDDINGS_FAILED' });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('gives up after maxRetries on persistent 5xx', async () => {
    const f = vi.fn(async () => fail(500));
    await expect(make(f, { maxRetries: 2 }).embedDocuments(['x'])).rejects.toMatchObject({ code: 'EMBEDDINGS_FAILED' });
    expect(f).toHaveBeenCalledTimes(3);
  });

  it('rejects malformed responses instead of storing garbage', async () => {
    const wrongCount = vi.fn(async () => ok(1));
    await expect(make(wrongCount).embedDocuments(['a', 'b'])).rejects.toThrow(/1 vectors for 2 inputs/);
    const wrongDim = vi.fn(async () => ({ ...ok(1), json: async () => ({ embeddings: [{ values: [1, 2, 3] }] }) }));
    await expect(make(wrongDim).embedDocuments(['a'])).rejects.toThrow(/3 dimensions, expected 8/);
  });

  it('requires an API key', async () => {
    const e = createEmbedder({ apiKey: '', dimensions: DIM, fetchImpl: vi.fn() });
    await expect(e.embedQuery('x')).rejects.toMatchObject({ status: 503, code: 'EMBEDDINGS_NOT_CONFIGURED' });
  });

  it('caches by text+task and de-duplicates within a call', async () => {
    const store = new Map();
    const cacheStore = {
      getMany: async (keys) => new Map(keys.filter((k) => store.has(k)).map((k) => [k, store.get(k)])),
      putMany: async (rows) => rows.forEach((r) => store.set(r.key, r.embedding)),
    };
    const f = vi.fn(async (_u, init) => ok(JSON.parse(init.body).requests.length));
    const e = make(f, { cacheStore });

    const a = await e.embedDocuments(['same', 'same', 'other']);
    expect(f).toHaveBeenCalledTimes(1);
    expect(JSON.parse(f.mock.calls[0][1].body).requests).toHaveLength(2); // 'same' sent once
    expect(a[0]).toEqual(a[1]);

    await e.embedDocuments(['same', 'other']);
    expect(f).toHaveBeenCalledTimes(1); // fully cached

    await e.embedQuery('same'); // different task type → different cache key
    expect(f).toHaveBeenCalledTimes(2);
  });
});

describe('normalize', () => {
  it('produces unit length and rejects the zero vector', () => {
    expect(Math.hypot(...normalize([3, 4]))).toBeCloseTo(1);
    expect(() => normalize([0, 0])).toThrow(/zero norm/);
  });
});

describe('embedding quota handling', () => {
  const quota = (retryDelay) => ({ ok: false, status: 429, headers: { get: () => null }, text: async () => JSON.stringify({ error: { details: [{ retryDelay }] } }) });

  it('waits as long as the API says on a per-minute 429, many times, without counting it as a failed attempt', async () => {
    const sleep = vi.fn(async () => {});
    const f = vi.fn();
    for (let i = 0; i < 6; i++) f.mockResolvedValueOnce(quota('37s'));
    f.mockResolvedValueOnce(ok(1));
    const out = await make(f, { sleep, maxRetries: 1 }).embedDocuments(['x']);
    expect(out).toHaveLength(1);
    expect(f).toHaveBeenCalledTimes(7);
    expect(sleep.mock.calls.every(([ms]) => ms === 38_000)).toBe(true);
  });

  it('uses growing waits when the API gives no hint, and gives up after the limit', async () => {
    const sleep = vi.fn(async () => {});
    const f = vi.fn(async () => quota(undefined));
    await expect(make(f, { sleep, maxRateLimitRetries: 3 }).embedDocuments(['x'])).rejects.toMatchObject({ code: 'EMBEDDINGS_FAILED' });
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([5000, 10_000, 20_000]);
  });

  it('does not mistake a per-minute limit for the daily one when the body mentions both', async () => {
    const sleep = vi.fn(async () => {});
    const both = { ok: false, status: 429, headers: { get: () => null }, text: async () => 'Quota exceeded: EmbedContentRequestsPerMinutePerProjectPerModel-FreeTier (limit 100); EmbedContentRequestsPerDayPerProjectPerModel-FreeTier (limit 1000)' };
    const f = vi.fn().mockResolvedValueOnce(both).mockResolvedValueOnce(ok(1));
    const out = await make(f, { sleep }).embedDocuments(['x']);
    expect(out).toHaveLength(1);
    expect(sleep).toHaveBeenCalledTimes(1); // it waited and retried instead of giving up for the day
  });

  it('fails fast with a clear message when the daily quota is exhausted', async () => {
    const f = vi.fn(async () => ({ ok: false, status: 429, headers: { get: () => null }, text: async () => 'Quota exceeded for metric: embed_content_free_tier_requests, limit: 1000, PerDay' }));
    await expect(make(f).embedDocuments(['x'])).rejects.toMatchObject({ code: 'EMBEDDING_QUOTA', status: 429 });
    expect(f).toHaveBeenCalledTimes(1);
  });
});

describe('ingestion when the daily embedding quota runs out', () => {
  const { createIngestor } = require('../src/rag/ingest.js');
  const manifest = {
    allowed_hosts: ['example.com'],
    sources: [
      { id: 'a', title: 'A', license: 'x', attribution: 'a', format: 'markdown', documents: [1, 2, 3].map((n) => ({ title: `T${n}`, url: `https://example.com/${n}.md`, skills: ['go'] })) },
      { id: 'b', title: 'B', license: 'x', attribution: 'a', format: 'markdown', documents: [{ title: 'T4', url: 'https://example.com/4.md', skills: ['go'] }] },
    ],
  };
  const quotaError = () => Object.assign(new Error('quota'), { code: 'EMBEDDING_QUOTA' });

  it('stops at the first quota error instead of trying (and fetching) every remaining document', async () => {
    const store = { findDocument: async () => null, upsertSource: async () => 1, replaceDocument: async () => ({}) };
    const embedder = { model: 'm', embedDocuments: async () => { throw quotaError(); } };
    const fetchDoc = vi.fn(async () => ({ body: Buffer.from('# Title\n\n' + 'Some text about go. '.repeat(60)) }));
    const ing = createIngestor({ store, embedder, tagger: { tag: () => [] }, log: { error() {}, warn() {} } });
    const results = await ing.ingestManifest(manifest, fetchDoc);
    expect(results.stopped).toBe('quota');
    expect(results).toHaveLength(1);
    expect(fetchDoc).toHaveBeenCalledTimes(1);
  });

  it('prunes documents that left the manifest only after a complete run, and retires what was grounded in them', async () => {
    const removeDocumentsNotIn = vi.fn(async () => ({ urls: ['https://example.com/old.md'], removedChunkIds: ['c1'], refused: null }));
    const onChunksRemoved = vi.fn(async () => {});
    const store = { findDocument: async () => null, removeDocumentsNotIn };
    const ing = createIngestor({ store, embedder: { model: 'm' }, tagger: () => [], onChunksRemoved, log: { error() {}, warn() {}, info() {} } });
    const fetchDoc = async () => { throw new Error('404'); };

    await ing.ingestManifest(manifest, fetchDoc, { only: 'a' });
    expect(removeDocumentsNotIn).not.toHaveBeenCalled(); // a partial run does not know the whole manifest

    const results = await ing.ingestManifest(manifest, fetchDoc);
    expect(removeDocumentsNotIn).toHaveBeenCalledWith([1, 2, 3, 4].map((n) => `https://example.com/${n}.md`));
    expect(onChunksRemoved).toHaveBeenCalledWith(['c1']);
    expect(results.pruned).toEqual({ removed: ['https://example.com/old.md'], refused: null });
  });

  it('other failures only fail that document and carry on', async () => {
    const store = { findDocument: async () => null, removeDocumentsNotIn: async () => ({ urls: [], removedChunkIds: [], refused: null }) };
    const ing = createIngestor({ store, embedder: { model: 'm' }, tagger: { tag: () => [] }, log: { error() {}, warn() {} } });
    const fetchDoc = vi.fn(async () => { throw new Error('404'); });
    const results = await ing.ingestManifest(manifest, fetchDoc);
    expect(results.stopped).toBeUndefined();
    expect(results.filter((r) => r.status === 'failed')).toHaveLength(4);
  });
});
