'use strict';

/**
 * Corpus tooling.
 *   npm run corpus:ingest [-- --only=<source-id>]   fetch, chunk, embed and store the sources in corpus/sources.json
 *   npm run corpus:status                           what is in the corpus and the question bank
 *   npm run corpus:check                            live smoke test of the Gemini embedding API
 *   npm run corpus:eval                             retrieval quality (recall@k, MRR) over corpus/eval.json
 *
 * Ingestion is idempotent: unchanged documents are skipped, so re-running is cheap.
 */

const fs = require('fs');
const path = require('path');

async function main() {
  const cmd = process.argv[2];
  const config = require('../src/config/env');
  const { pool } = require('../src/db/postgres');
  const rag = require('../src/rag');

  try {
    if (cmd === 'ingest' && process.argv.includes('--dry-run')) {
      // Fetch, convert, chunk and tag every document -- no embeddings, no database writes.
      const safeFetch = require('../src/rag/fetchDoc').createFetchDoc(require('../src/lib/safeFetch').safeFetch); // https pages or corpus:// files
      const { parseManifest } = require('../src/rag/ingest');
      const { htmlDocToMarkdown } = require('../src/rag/html');
      const { chunkDocument } = require('../src/rag/chunker');
      const manifest = parseManifest(JSON.parse(fs.readFileSync(path.resolve(__dirname, '../corpus/sources.json'), 'utf8')));
      let totalChunks = 0;
      let totalTokens = 0;
      const perSkill = new Map();
      for (const src of manifest.sources) {
        for (const d of src.documents) {
          try {
            const { body } = await safeFetch(d.url);
            const raw = body.toString('utf8');
            const text = src.format === 'html' ? htmlDocToMarkdown(raw, { selector: src.selector }) : raw;
            const chunks = chunkDocument(text);
            const tokens = chunks.reduce((n, c) => n + c.tokenEstimate, 0);
            totalChunks += chunks.length;
            totalTokens += tokens;
            for (const c of chunks) for (const sk of new Set([...d.skills, ...rag.tagger(c.text)])) perSkill.set(sk, (perSkill.get(sk) || 0) + 1);
            console.log(`[dry-run] ok   ${String(chunks.length).padStart(3)} chunks ~${String(tokens).padStart(6)} tokens  ${d.title}`);
          } catch (err) {
            console.log(`[dry-run] FAIL ${d.title}: ${err.message}`);
            process.exitCode = 1;
          }
        }
      }
      console.log(`[dry-run] total: ${totalChunks} chunks, ~${totalTokens} tokens (embedding cost at $0.15/M tokens ~ $${((totalTokens / 1e6) * 0.15).toFixed(4)})`);
      console.table([...perSkill].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([skill, chunks]) => ({ skill, chunks })));
    } else if (cmd === 'ingest') {
      if (!config.gemini.apiKey) throw new Error('GEMINI_API_KEY is not set — it is required to embed the corpus.');
      const safeFetch = require('../src/rag/fetchDoc').createFetchDoc(require('../src/lib/safeFetch').safeFetch); // https pages or corpus:// files
      const manifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../corpus/sources.json'), 'utf8'));
      const only = (process.argv.find((a) => a.startsWith('--only=')) || '').slice(7) || undefined;

      for (const s of manifest.sources) {
        if (!s.license_verified && (!only || only === s.id)) {
          console.warn(`[corpus] WARNING: licence for "${s.id}" (${s.license}) is not marked license_verified — confirm at ${s.license_url}`);
        }
      }
      const results = await rag.ingestor.ingestManifest(manifest, safeFetch, {
        only,
        onProgress: (r) => console.log(`[corpus] ${r.status.padEnd(9)} ${String(r.chunks ?? '').padStart(3)} chunks  ${r.url}${r.error ? '  — ' + r.error : ''}`),
      });
      const count = (st) => results.filter((r) => r.status === st).length;
      const removed = results.pruned?.removed || [];
      console.log(`[corpus] done: ${count('created')} created, ${count('updated')} updated, ${count('retagged')} retagged, ${count('unchanged')} unchanged, ${count('failed')} failed, ${removed.length} removed`);
      // Summary lines the daily log keeps, so a failing document can be identified without re-running.
      for (const r of results.filter((x) => x.status === 'failed')) console.log(`[corpus] failed: ${r.url} -- ${r.error}`);
      for (const url of removed) console.log(`[corpus] removed: ${url} (no longer in the manifest)`);
      if (results.pruned?.refused) console.log(`[corpus] not pruning: ${results.pruned.refused.wouldRemove} of ${results.pruned.refused.of} documents are missing from the manifest; check corpus/sources.json`);
      if (results.stopped === 'quota') {
        console.log('[corpus] stopped: the daily embedding quota is used up. Run again after it resets; everything already loaded is kept.');
        process.exitCode = 2;
      } else if (count('failed')) process.exitCode = 1;
    } else if (cmd === 'coverage') {
      const report = await require('../src/rag/coverage').skillCoverage();
      console.log(`${report.total} skills: ${report.good} well covered, ${report.thin} thin, ${report.none} with no reference material`);
      console.table(report.skills.filter((s) => s.level !== 'good').map((s) => ({ skill: s.name, category: s.category, passages: s.chunks, documents: s.documents, bank_questions: s.questions, level: s.level })));
    } else if (cmd === 'status') {
      const questions = require('../src/models/question');
      console.log('corpus:', await rag.store.stats());
      console.log('pgvector index:', (await rag.store.hasPgvector()) ? 'yes (HNSW)' : 'no (exact SQL cosine)');
      console.log('question bank:', await questions.bankStats());
      console.table(await rag.store.coverageBySkill());
    } else if (cmd === 'check') {
      if (!config.gemini.apiKey) throw new Error('GEMINI_API_KEY is not set.');
      const texts = ['A Kubernetes Pod is the smallest deployable unit.', 'A pod groups one or more containers that share network and storage.', 'My favourite pasta is carbonara.'];
      const [a, b, c] = await rag.embedder.embedDocuments(texts);
      const dot = (x, y) => x.reduce((s, v, i) => s + v * y[i], 0);
      console.log(`model=${rag.embedder.model} dims=${a.length} norm=${Math.hypot(...a).toFixed(4)}`);
      console.log(`similarity related=${dot(a, b).toFixed(3)} unrelated=${dot(a, c).toFixed(3)}  (related should be clearly higher)`);
      if (!(dot(a, b) > dot(a, c))) throw new Error('Embedding sanity check failed: related text is not closer than unrelated text.');
      console.log('OK');
    } else if (cmd === 'eval') {
      const { firstHitRank, summarize } = require('../src/rag/eval');
      const set = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../corpus/eval.json'), 'utf8'));
      const results = [];
      for (const c of set.cases) {
        const { chunks } = await rag.retriever.retrieve({ query: c.query, skills: c.skills, k: set.k || 5 });
        const urls = [...new Set(chunks.map((x) => x.url))];
        const rank = firstHitRank(urls, c.expect);
        results.push({ query: c.query, rank });
        console.log(`${rank ? 'HIT ' + rank : 'MISS'}  ${c.query}`);
      }
      const sum = summarize(results);
      console.log(`
cases=${sum.cases}  MRR=${sum.mrr.toFixed(3)}  ` + Object.entries(sum.recall).map(([k, v]) => `recall@${k}=${v.toFixed(2)}`).join('  '));
    } else {
      console.log('usage: node scripts/corpus.js <ingest|status|check|eval> [--only=<source-id>]');
      process.exitCode = 2;
    }
  } finally {
    await pool.end().catch(() => {});
  }
}

main().catch((err) => {
  console.error('[corpus] failed:', err.message);
  process.exit(1);
});
