'use strict';

const design = require('../design');
const { assertOwns } = require('../lib/ownership');

const handler = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

// GET /api/design/problems
const problems = handler(async (_req, res) => {
  res.json({ data: design.catalogue() });
});

// GET /api/design
const list = handler(async (req, res) => {
  res.json({ data: await design.list(req.user.id) });
});

// POST /api/design/start { jd_id?, problem? }
const start = handler(async (req, res) => {
  if (req.body.jd_id) await assertOwns('job_descriptions', req.body.jd_id, req.user.id);
  const data = await design.start({ userId: req.user.id, jdId: req.body.jd_id || null, promptSlug: req.body.problem || null });
  res.status(201).json({ message: 'Design round started', data });
});

// GET /api/design/:id
const get = handler(async (req, res) => {
  res.json({ data: await design.get(req.user.id, req.params.id) });
});

// PUT /api/design/:id { sections, diagram }   (autosave)
const save = handler(async (req, res) => {
  res.json({ data: await design.save(req.user.id, req.params.id, req.body) });
});

// POST /api/design/:id/submit { sections?, diagram? }
const submit = handler(async (req, res) => {
  res.json({ message: 'Design reviewed', data: await design.submit(req.user.id, req.params.id, req.body) });
});

// POST /api/design/:id/evaluate   (retry the review of a submitted round)
const evaluate = handler(async (req, res) => {
  res.json({ message: 'Design reviewed', data: await design.evaluate(req.user.id, req.params.id) });
});

// GET /api/design/:id/results
const results = handler(async (req, res) => {
  res.json({ data: await design.results(req.user.id, req.params.id) });
});

module.exports = { problems, list, start, get, save, submit, evaluate, results };
