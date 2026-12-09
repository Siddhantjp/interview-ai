'use strict';

const coverage = require('../rag/coverage');
const jdModel = require('../models/jobDescription');
const { assertOwns } = require('../lib/ownership');

const handler = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

// GET /api/coverage/jd/:id - which of this job's skills have reference material behind their questions
const forJd = handler(async (req, res) => {
  await assertOwns('job_descriptions', req.params.id, req.user.id);
  const jd = await jdModel.findById(req.params.id);
  const required = (jd?.structured_data?.required_skills || []).map((s) => ({ name: s.name, importance: s.importance }));
  res.json({ data: { role: jd?.role_title ?? null, ...(await coverage.jdCoverage(required)) } });
});

// GET /api/admin/coverage - every skill the app knows
const all = handler(async (_req, res) => {
  res.json({ data: await coverage.skillCoverage() });
});

module.exports = { forJd, all };
