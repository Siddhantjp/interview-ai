import { describe, it, expect, vi } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { rrf, mmr } = require('../src/rag/fusion.js');
const { createTagger } = require('../src/rag/tagger.js');
const { firstHitRank, summarize } = require('../src/rag/eval.js');
const { toTsQuery } = require('../src/rag/store.js');
const { questionSchema, resolveChoice } = require('../src/rag/questionWriter.js');
const { textHash } = require('../src/models/question.js');
const { planQuestions } = require('../src/graph/planner.js');

describe('reciprocal rank fusion', () => {
  it('rewards documents ranked well by several lists', () => {
    const fused = rrf([['a', 'b', 'c'], ['c', 'a', 'd']]).map((x) => x.id);
    expect(fused.slice(0, 2).sort()).toEqual(['a', 'c']);
    expect(fused).toHaveLength(4);
  });

  it('a top hit in one list beats a mid hit in another', () => {
    const fused = rrf([['x', 'y', 'z'], ['q', 'r', 'y']]).map((x) => x.id);
    expect(fused.indexOf('x')).toBeLessThan(fused.indexOf('z'));
  });

  it('handles empty lists', () => {
    expect(rrf([[], []])).toEqual([]);
    expect(rrf([['a'], []]).map((x) => x.id)).toEqual(['a']);
  });
});

describe('MMR diversity', () => {
  const v = (...xs) => {
    const n = Math.hypot(...xs);
    return xs.map((x) => x / n);
  };
  it('prefers a different passage over a near-duplicate of one already chosen', () => {
    const ranked = [
      { id: 'a', vec: v(1, 0, 0) },
      { id: 'a-dup', vec: v(0.99, 0.01, 0) }, // near-identical to a, ranked 2nd
      { id: 'b', vec: v(0, 1, 0) }, //            different, ranked 3rd
    ];
    expect(mmr(ranked, 2)).toEqual(['a', 'b']);
  });

  it('returns everything when k covers the list, and tolerates missing vectors', () => {
    expect(mmr([{ id: 'a', vec: null }, { id: 'b', vec: null }], 5)).toEqual(['a', 'b']);
    expect(mmr([{ id: 'a', vec: null }, { id: 'b', vec: null }, { id: 'c', vec: null }], 2)).toHaveLength(2);
  });

  it('always keeps the single most relevant item first', () => {
    const ranked = Array.from({ length: 6 }, (_, i) => ({ id: `i${i}`, vec: v(1, i, 0) }));
    expect(mmr(ranked, 3)[0]).toBe('i0');
  });
});

describe('skill tagger', () => {
  const tag = createTagger();
  it('finds skills by name and alias, whole words only', () => {
    expect(tag('Use k8s Deployments and kubectl to manage Kubernetes workloads')).toContain('kubernetes');
    expect(tag('Configure PostgreSQL and Postgres indexes with SQL')).toEqual(expect.arrayContaining(['postgresql', 'sql']));
    expect(tag('Write idiomatic TypeScript with generics')).toContain('typescript');
  });
  it('does not tag ambiguous words from ordinary prose', () => {
    expect(tag('Go to the next page and express your opinion; spring is here and the rest is easy')).toEqual([]);
    expect(tag('We will go over R and C later')).toEqual([]);
  });
  it('requires repeated use for noisy names, and exact case for short terms', () => {
    expect(tag('Express middleware is great. Express routers compose.')).toContain('express');
    expect(tag('select * from t -- sql is declarative')).not.toContain('sql'); // lowercase "sql": short term needs exact case
    expect(tag('SQL joins combine tables')).toContain('sql');
  });
  it('ranks by frequency and respects the cap', () => {
    const t = tag('React React React Node.js Docker', 2);
    expect(t).toHaveLength(2);
    expect(t[0]).toBe('react');
  });
});

describe('retrieval evaluation metrics', () => {
  it('ranks the first expected document', () => {
    expect(firstHitRank(['u1', 'u2', 'u3'], ['u3', 'u9'])).toBe(3);
    expect(firstHitRank(['u1'], ['nope'])).toBeNull();
  });
  it('computes recall@k and MRR', () => {
    const s = summarize([{ rank: 1 }, { rank: 2 }, { rank: null }, { rank: 5 }], [1, 3, 5]);
    expect(s.cases).toBe(4);
    expect(s.recall[1]).toBe(0.25);
    expect(s.recall[3]).toBe(0.5);
    expect(s.recall[5]).toBe(0.75);
    expect(s.mrr).toBeCloseTo((1 + 0.5 + 0 + 0.2) / 4, 6);
    expect(summarize([]).mrr).toBe(0);
  });
});

describe('full-text query builder', () => {
  it('keeps only safe alphanumeric terms joined with OR', () => {
    expect(toTsQuery("Pod's network; DROP TABLE x --")).toBe('pod | network | drop | table');
    expect(toTsQuery('!!! ??')).toBe('');
    expect(toTsQuery('a b')).toBe(''); // too short to be useful
  });
});

describe('question schema', () => {
  const mc = (over = {}) => ({
    question_text: 'Why does a Pod get replaced rather than rescheduled?',
    options: ['A', 'B', 'C', 'D'],
    correct_answer: 'B',
    sources: [0],
    ...over,
  });
  const check = (type, obj, opts) => questionSchema(type, opts).safeParse(obj);

  it('accepts a well-formed grounded multiple-choice question', () => {
    expect(check('multiple_choice', mc(), { passageCount: 2 }).success).toBe(true);
  });
  it('rejects malformed multiple choice (option count, duplicates, answer not an option)', () => {
    expect(check('multiple_choice', mc({ options: ['A', 'B', 'C'] }), { passageCount: 2 }).success).toBe(false);
    expect(check('multiple_choice', mc({ options: ['A', 'A', 'C', 'D'] }), { passageCount: 2 }).success).toBe(false);
    expect(check('multiple_choice', mc({ correct_answer: 'Z' }), { passageCount: 2 }).success).toBe(false);
  });
  it('requires citations that exist for grounded questions, but not for ungrounded ones', () => {
    expect(check('multiple_choice', mc({ sources: [] }), { passageCount: 2 }).success).toBe(false);
    expect(check('multiple_choice', mc({ sources: [5] }), { passageCount: 2 }).success).toBe(false);
    expect(check('multiple_choice', mc({ sources: [] }), { grounded: false }).success).toBe(true);
  });
  it('requires a real model answer and key points for short answers', () => {
    const sa = { question_text: 'Explain why effects need cleanup functions?', correct_answer: 'Cleanup prevents leaks by undoing the setup before the next run.', key_points: ['undo setup', 'avoid leaks'], sources: [1] };
    expect(check('short_answer', sa, { passageCount: 2 }).success).toBe(true);
    expect(check('short_answer', { ...sa, correct_answer: 'short' }, { passageCount: 2 }).success).toBe(false);
    expect(check('short_answer', { ...sa, key_points: ['one'] }, { passageCount: 2 }).success).toBe(false);
  });
  it('strips "A)"-style option labels (they would show out of order after shuffling) and keeps the key matching', () => {
    const labelled = mc({
      options: ['A) Round robin', 'B) The OS decides', 'C) First idle worker', 'D) Random choice'],
      correct_answer: 'B) The OS decides',
    });
    const out = check('multiple_choice', labelled, { passageCount: 2 });
    expect(out.success).toBe(true);
    expect(out.data.options).toEqual(['Round robin', 'The OS decides', 'First idle worker', 'Random choice']);
    expect(out.data.correct_answer).toBe('The OS decides');

    const byLetter = check('multiple_choice', mc({ options: ['(A) one', '(B) two', '(C) three', '(D) four'], correct_answer: 'C' }), { passageCount: 2 });
    expect(byLetter.data).toMatchObject({ options: ['one', 'two', 'three', 'four'], correct_answer: 'three' });
    const numbered = check('multiple_choice', mc({ options: ['1. one', '2. two', '3. three', '4. four'], correct_answer: '4. four' }), { passageCount: 2 });
    expect(numbered.data.correct_answer).toBe('four');
  });
  it('leaves options alone unless every option carries the label in sequence', () => {
    const real = ['A record', 'B-tree index', 'C) only this one', 'Docker'];
    const out = check('multiple_choice', mc({ options: real, correct_answer: 'B-tree index' }), { passageCount: 2 });
    expect(out.data.options).toEqual(real);
    const shuffled = ['B) two', 'A) one', 'C) three', 'D) four'];
    expect(check('multiple_choice', mc({ options: shuffled, correct_answer: 'A) one' }), { passageCount: 2 }).data.options).toEqual(shuffled);
  });
});

describe('bank helpers', () => {
  it('textHash ignores case and punctuation but not content', () => {
    expect(textHash('What is a Pod?')).toBe(textHash('what is a  pod'));
    expect(textHash('What is a Pod?')).not.toBe(textHash('What is a Node?'));
  });
  it('resolveChoice never matches an unknown reply', () => {
    expect(resolveChoice('none of these', ['a', 'b', 'c', 'd'])).toBeNull();
  });
});

describe('planner: bounded fan-out', () => {
  it('never plans more than 3 questions for one skill, even when asked for many', () => {
    const { buildContext } = require('../src/graph/context.js');
    const ctx = buildContext({
      userId: 'u',
      target: { jdId: 'j' },
      rows: { user: {}, required: [{ name: 'kubernetes', display: 'Kubernetes', importance: 'must_have' }] },
    });
    expect(planQuestions(ctx, { count: 10 })).toHaveLength(3);
  });
});

describe('migrations hygiene', () => {
  // A Windows-default (WIN1252) Postgres cannot store box-drawing characters in SQL text.
  it('are plain ASCII so they apply on any database encoding', () => {
    const dir = path.resolve(import.meta.dirname, '../migrations');
    const offenders = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.sql'))
      .filter((f) => /[^\x00-\x7F]/.test(fs.readFileSync(path.join(dir, f), 'utf8')));
    expect(offenders).toEqual([]);
  });
});

describe('project-authored corpus documents', () => {
  const { createFetchDoc, localPath, isLocal, CORPUS_DIR: CORPUS_DIR_FOR_TEST } = require('../src/rag/fetchDoc.js');
  const { parseManifest } = require('../src/rag/ingest.js');
  const manifest = (url) => ({
    allowed_hosts: ['example.com'],
    sources: [{ id: 's', title: 'S', license: 'x', attribution: 'a', format: 'markdown', documents: [{ title: 'T', url, skills: ['go'] }] }],
  });

  it('resolves corpus:// urls only to files inside the corpus folder', () => {
    expect(path.relative(CORPUS_DIR_FOR_TEST, localPath('corpus://authored/behavioural-interviews.md')).split(path.sep).join('/')).toBe('authored/behavioural-interviews.md');
    expect(localPath('corpus://../src/config/env.js')).toBeNull();
    expect(localPath('corpus://authored/../../package.json')).toBeNull();
    expect(localPath('corpus://authored/x.exe')).toBeNull();
    expect(isLocal('https://example.com/a.md')).toBe(false);
  });

  it('accepts a manifest entry for an existing local file and rejects missing or escaping ones', () => {
    expect(() => parseManifest(manifest('corpus://authored/behavioural-interviews.md'))).not.toThrow();
    expect(() => parseManifest(manifest('corpus://authored/does-not-exist.md'))).toThrow(/no such file/);
    expect(() => parseManifest(manifest('corpus://../package.json'))).toThrow(/no such file/);
  });

  it('reads local files itself and sends https urls to the remote fetcher', async () => {
    const remote = vi.fn(async () => ({ body: Buffer.from('remote') }));
    const fetchDoc = createFetchDoc(remote);
    const local = await fetchDoc('corpus://authored/behavioural-interviews.md');
    expect(local.body.toString()).toMatch(/STAR/);
    expect(remote).not.toHaveBeenCalled();
    expect((await fetchDoc('https://example.com/a.md')).body.toString()).toBe('remote');
    await expect(fetchDoc('corpus://../package.json')).rejects.toThrow(/invalid corpus path/);
  });

  it('every shipped manifest entry is well formed', () => {
    const real = JSON.parse(require('fs').readFileSync(require('path').resolve(__dirname, '../corpus/sources.json'), 'utf8'));
    expect(() => parseManifest(real)).not.toThrow();
    expect(real.sources.length).toBeGreaterThanOrEqual(20);
    const urls = real.sources.flatMap((s) => s.documents.map((d) => d.url));
    expect(new Set(urls).size).toBe(urls.length); // no document listed twice
  });
});
