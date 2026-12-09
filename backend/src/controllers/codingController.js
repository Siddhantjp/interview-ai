'use strict';

const coding = require('../coding');
const { assertOwns } = require('../lib/ownership');

const handler = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

// GET /api/coding/problems
const catalogue = handler(async (req, res) => {
  res.json({ data: await coding.catalogue(req.user.id) });
});

// GET /api/coding/recommend?jd_id=
const recommend = handler(async (req, res) => {
  if (req.query.jd_id) await assertOwns('job_descriptions', req.query.jd_id, req.user.id);
  res.json({ data: await coding.recommend({ userId: req.user.id, jdId: req.query.jd_id || null }) });
});

// POST /api/coding/generate { kind?, skill?, difficulty?, jd_id? }
const generate = handler(async (req, res) => {
  const { jd_id: jdId, ...rest } = req.body;
  if (jdId) await assertOwns('job_descriptions', jdId, req.user.id);
  res.status(201).json({ message: 'Problem ready', data: await coding.generate({ userId: req.user.id, jdId: jdId || null, ...rest }) });
});

// GET /api/coding/problems/:id
const getProblem = handler(async (req, res) => {
  res.json({ data: await coding.get(req.user.id, req.params.id) });
});

// POST /api/coding/problems/:id/run { code }
const run = handler(async (req, res) => {
  res.json({ data: await coding.run(req.user.id, req.params.id, req.body.code) });
});

// POST /api/coding/problems/:id/submit { code }
const submit = handler(async (req, res) => {
  res.json({ data: await coding.submit(req.user.id, req.params.id, req.body.code) });
});

module.exports = { catalogue, recommend, generate, getProblem, run, submit };
