'use strict';

const calibration = require('../calibration');
const { notFound } = require('../lib/errors');

const handler = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

// GET /api/admin/questions?status=flagged|retired|active&limit=
const listQuestions = handler(async (req, res) => {
  res.json({ data: await calibration.list(req.query.status, req.query.limit) });
});

// GET /api/admin/questions/drift: how the original labels compare with observed difficulty
const drift = handler(async (_req, res) => {
  res.json({ data: await calibration.drift() });
});

// GET /api/admin/questions/:id/history
const history = handler(async (req, res) => {
  res.json({ data: await calibration.history(req.params.id) });
});

// POST /api/admin/questions/:id/moderate { action: 'retire'|'restore'|'flag', note? }
const moderate = handler(async (req, res) => {
  const out = await calibration.moderate({ id: req.params.id, action: req.body.action, note: req.body.note, actor: req.user.id });
  if (!out) throw notFound('Question not found');
  res.json({ message: `Question ${out.from} -> ${out.to}`, data: out });
});

// POST /api/admin/questions/:id/release: hand it back to the automatic rules
const release = handler(async (req, res) => {
  await calibration.release(req.params.id);
  res.json({ message: 'The automatic rules apply again' });
});

// POST /api/admin/questions/recalibrate
const recalibrate = handler(async (_req, res) => {
  res.json({ data: await calibration.recalibrateStale() });
});

module.exports = { listQuestions, drift, history, moderate, release, recalibrate };
