'use strict';

/**
 * GET /api/public/guides/:slug — the project's own study guides (backend/corpus/authored/<slug>.md).
 *
 * Questions and study plans cite these as "corpus://authored/<slug>.md"; this is where a reader opens one.
 * Public because shared reports (opened without an account) list them too. Only guides listed in
 * corpus/sources.json are served, and the path is resolved by the corpus loader, which refuses to leave
 * the corpus folder.
 */

const fs = require('fs');
const path = require('path');
const express = require('express');
const { localPath } = require('../rag/fetchDoc');
const { limiter } = require('../middleware/rateLimit');
const { notFound } = require('../lib/errors');

const SLUG = /^[a-z0-9][a-z0-9-]{0,79}$/;
const MANIFEST = path.resolve(__dirname, '../../corpus/sources.json');

let listed = null;
function listedGuides() {
  if (!listed) {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
    listed = new Set(
      manifest.sources.flatMap((s) => s.documents.map((d) => d.url)).filter((u) => u.startsWith('corpus://authored/'))
    );
  }
  return listed;
}

const router = express.Router();
router.use(limiter({ name: 'guides', windowMs: 60_000, limit: 60, message: 'Too many requests. Please slow down.' }));

router.get('/:slug', (req, res, next) => {
  try {
    const { slug } = req.params;
    const url = `corpus://authored/${slug}.md`;
    const file = SLUG.test(slug) && listedGuides().has(url) ? localPath(url) : null;
    if (!file || !fs.existsSync(file)) throw notFound('Guide not found');
    const markdown = fs.readFileSync(file, 'utf8');
    const title = /^#\s+(.+)$/m.exec(markdown)?.[1]?.trim() || slug;
    res.set({ 'Cache-Control': 'public, max-age=3600' });
    res.json({ data: { slug, title, markdown } });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
