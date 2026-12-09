'use strict';

/**
 * Corpus ingestion pipeline (offline — never runs at request time):
 *   fetch → convert → chunk → tag with skills → embed → store.
 * Idempotent: unchanged documents (same content hash and embedding model) are skipped,
 * so re-running costs nothing. Changed documents have their chunks replaced, and any
 * question grounded in a removed chunk is retired via `onChunksRemoved`.
 */

const crypto = require('crypto');
const fs = require('fs');
const { isLocal, localPath } = require('./fetchDoc');
const { chunkDocument } = require('./chunker');
const { htmlDocToMarkdown } = require('./html');

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

/** Validate a manifest and return a flat, well-formed structure (throws on problems). */
function parseManifest(manifest) {
  const problems = [];
  const allowed = new Set((manifest.allowed_hosts || []).map((h) => h.toLowerCase()));
  if (allowed.size === 0) problems.push('manifest.allowed_hosts is required');

  for (const s of manifest.sources || []) {
    for (const f of ['id', 'title', 'license', 'attribution', 'format']) if (!s[f]) problems.push(`source "${s.id || '?'}" is missing "${f}"`);
    if (!['markdown', 'html', 'text'].includes(s.format)) problems.push(`source "${s.id}" has unknown format "${s.format}"`);
    if (!Array.isArray(s.documents) || s.documents.length === 0) problems.push(`source "${s.id}" has no documents`);
    for (const d of s.documents || []) {
      if (isLocal(d.url)) {
        const file = localPath(d.url);
        if (!file || !fs.existsSync(file)) problems.push(`${d.url}: no such file under corpus/`);
        if (!d.title) problems.push(`${d.url}: missing title`);
        if (!Array.isArray(d.skills) || d.skills.length === 0) problems.push(`${d.url}: needs at least one skill`);
        continue;
      }
      let host;
      try {
        const u = new URL(d.url);
        host = u.hostname.toLowerCase();
        if (u.protocol !== 'https:') problems.push(`${d.url}: only https is allowed`);
      } catch {
        problems.push(`invalid url "${d.url}"`);
        continue;
      }
      if (!allowed.has(host)) problems.push(`${d.url}: host "${host}" is not in allowed_hosts`);
      if (!d.title) problems.push(`${d.url}: missing title`);
      if (!Array.isArray(d.skills) || d.skills.length === 0) problems.push(`${d.url}: needs at least one skill`);
    }
  }
  if (problems.length) throw new Error(`Invalid corpus manifest:\n - ${problems.join('\n - ')}`);
  return manifest;
}

function createIngestor({ store, embedder, tagger, onChunksRemoved = async () => {}, log = console }) {
  /**
   * @param {object} p
   * @param {object} p.source   { id, title, license, license_url, attribution, homepage }
   * @param {object} p.doc      { url, title, skills }
   * @param {string} p.text     converted markdown / text
   */
  async function ingestText({ source, doc, text }) {
    const contentHash = sha(text);
    const docSkills = [...new Set(doc.skills.map((s) => s.toLowerCase()))];
    const chunkSkills = (chunkText) => [...new Set([...docSkills, ...tagger(chunkText)])];
    const existing = await store.findDocument(doc.url);
    if (existing && existing.content_hash === contentHash && existing.embedding_model === embedder.model) {
      // Same text: nothing to embed, but the manifest's tags or the skill catalogue may have changed.
      const retagged = await store.retagDocument({ documentId: existing.id, docSkills, docSkillsBefore: existing.skills, chunkSkills });
      return { url: doc.url, status: retagged ? 'retagged' : 'unchanged', chunks: existing.chunk_count };
    }

    const chunks = chunkDocument(text);
    if (chunks.length === 0) return { url: doc.url, status: 'empty', chunks: 0 };

    const embedTexts = chunks.map((c) => `${doc.title}${c.headingPath ? ' > ' + c.headingPath : ''}\n${c.text}`);
    const vectors = await embedder.embedDocuments(embedTexts);

    const prepared = chunks.map((c, i) => ({
      ordinal: c.ordinal,
      headingPath: c.headingPath,
      text: c.text,
      tokenEstimate: c.tokenEstimate,
      skills: chunkSkills(c.text),
      contentHash: sha(c.text),
      embedding: vectors[i],
      embeddingModel: embedder.model,
    }));

    const { removedChunkIds } = await store.replaceDocument({
      source,
      url: doc.url,
      title: doc.title,
      contentHash,
      skills: docSkills,
      chunks: prepared,
    });
    if (removedChunkIds.length) await onChunksRemoved(removedChunkIds);
    return { url: doc.url, status: existing ? 'updated' : 'created', chunks: prepared.length, retired: removedChunkIds.length };
  }

  /**
   * Ingest every document in a manifest.
   * @param {object} manifest
   * @param {(url:string)=>Promise<{body:Buffer}>} fetchDoc
   * @param {{ only?: string }} [opts] restrict to one source id
   */
  async function ingestManifest(manifest, fetchDoc, { only, onProgress = () => {} } = {}) {
    parseManifest(manifest);
    const results = [];
    for (const source of manifest.sources) {
      if (only && source.id !== only) continue;
      if (results.stopped) break;
      for (const doc of source.documents) {
        if (results.stopped) break;
        let result;
        try {
          const { body } = await fetchDoc(doc.url);
          const raw = body.toString('utf8');
          const text = source.format === 'html' ? htmlDocToMarkdown(raw, { selector: source.selector }) : raw;
          result = await ingestText({ source, doc, text });
        } catch (err) {
          log.error?.({ url: doc.url, err: err.message }, 'document ingestion failed');
          result = { url: doc.url, status: 'failed', error: err.message };
          // The daily embedding quota is gone: every remaining document would fail the same way. Stop; a later run resumes.
          if (err.code === 'EMBEDDING_QUOTA') results.stopped = 'quota';
        }
        results.push(result);
        onProgress(result);
      }
    }
    // Only a complete pass knows the whole manifest: never prune after --only or a quota stop.
    if (!only && !results.stopped) results.pruned = await prune(manifest);
    return results;
  }

  /** Drop documents that left the manifest and retire questions grounded in their passages. */
  async function prune(manifest) {
    const keep = manifest.sources.flatMap((s) => s.documents.map((d) => d.url));
    const { urls, removedChunkIds, refused } = await store.removeDocumentsNotIn(keep);
    if (refused) {
      log.warn?.(refused, 'not pruning: the manifest would remove too much of the corpus; check corpus/sources.json');
      return { removed: [], refused };
    }
    if (removedChunkIds.length) await onChunksRemoved(removedChunkIds);
    if (urls.length) log.info?.({ urls }, 'removed documents no longer in the manifest');
    return { removed: urls, refused: null };
  }

  return { ingestText, ingestManifest };
}

module.exports = { createIngestor, parseManifest };
