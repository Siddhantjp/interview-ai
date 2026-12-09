'use strict';

const express = require('express');
const { z } = require('zod');
const sharing = require('../sharing');
const pdf = require('../report/pdf');
const { validate } = require('../middleware/validate');
const { limiter } = require('../middleware/rateLimit');

const handler = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

// ── Owner (signed in): /api/shares ──────────────────────────────────────────────
const owner = express.Router();
owner.post('/', validate({ body: z.object({ report_id: z.string().uuid(), days: z.number().int().min(1).max(90).optional(), include_name: z.boolean().optional() }) }), handler(async (req, res) => {
  const out = await sharing.create({ userId: req.user.id, reportId: req.body.report_id, days: req.body.days, includeName: req.body.include_name });
  res.status(201).json({ message: 'Link created. Copy it now: it cannot be shown again.', data: out });
}));
owner.get('/', validate({ query: z.object({ report_id: z.string().uuid() }) }), handler(async (req, res) => {
  res.json({ data: await sharing.list(req.user.id, req.query.report_id) });
}));
owner.delete('/:id', validate({ params: z.object({ id: z.string().uuid() }) }), handler(async (req, res) => {
  res.json({ data: await sharing.revoke(req.user.id, req.params.id) });
}));

// ── Anyone with the link (no account): /api/public ──────────────────────────────
const publicLimiter = limiter({ name: 'public', windowMs: 60_000, limit: 30, message: 'Too many requests. Please slow down.' });
const open = express.Router();
open.use(publicLimiter, (_req, res, next) => {
  res.set({ 'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' });
  next();
});
open.get('/reports/:token', handler(async (req, res) => {
  const { data, expires_at: expires } = await sharing.open(req.params.token);
  res.json({ data, expires_at: expires });
}));
open.get('/reports/:token/pdf', handler(async (req, res) => {
  const { data } = await sharing.open(req.params.token);
  const buf = await pdf.render(data);
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="interview-readiness-report.pdf"', 'Content-Length': buf.length });
  res.send(buf);
}));

module.exports = { owner, open };
