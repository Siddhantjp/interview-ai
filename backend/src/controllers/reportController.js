'use strict';

const report = require('../report');
const pdf = require('../report/pdf');
const resumeModel = require('../models/resume');
const { assertOwns } = require('../lib/ownership');

const handler = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

// POST /api/report  { jd_id, resume_id? } - build a fresh report (consults the knowledge graph)
const generate = handler(async (req, res) => {
  await assertOwns('job_descriptions', req.body.jd_id, req.user.id);
  let resumeId = req.body.resume_id || null;
  if (resumeId) await assertOwns('resumes', resumeId, req.user.id);
  else resumeId = (await resumeModel.findActive(req.user.id))?.id ?? null;
  const data = await report.generate({ userId: req.user.id, jdId: req.body.jd_id, resumeId });
  res.status(201).json({ message: 'Report ready', data });
});

// GET /api/report
const list = handler(async (req, res) => {
  res.json({ data: await report.list(req.user.id) });
});

// GET /api/report/:id
const get = handler(async (req, res) => {
  res.json({ data: await report.get(req.user.id, req.params.id) });
});

// GET /api/report/:id/pdf
const download = handler(async (req, res) => {
  const data = await report.get(req.user.id, req.params.id);
  const buf = await pdf.render(data);
  const slug = String(data.role || 'report').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'report';
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `attachment; filename="interview-readiness-${slug}-${new Date(data.generated_at).toISOString().slice(0, 10)}.pdf"`,
    'Content-Length': buf.length,
    'Cache-Control': 'private, no-store',
  });
  res.send(buf);
});

module.exports = { generate, list, get, download };
