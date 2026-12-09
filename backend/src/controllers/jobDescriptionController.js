'use strict';

const { z } = require('zod');
const jdModel = require('../models/jobDescription');
const resumeModel = require('../models/resume');
const jobsSvc = require('../services/jobs');
const gapAnalysisService = require('../services/gapAnalysis.service');
const { extractText } = require('../services/documentText.service');
const { parseUrl } = require('../lib/safeFetch');
const { assertOwns } = require('../lib/ownership');
const { badRequest, notFound } = require('../lib/errors');

const handler = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

const MIN_LEN = 50;
const MAX_LEN = 30_000;

const optionalText = (max) =>
  z.string().trim().max(max).optional().transform((v) => v || undefined);

const schemas = {
  create: z
    .object({
      resume_id: z.string().uuid().optional(),
      raw_text: z.string().trim().max(MAX_LEN).optional(),
      url: z.string().trim().max(2000).optional(),
      role_title: optionalText(200),
      company: optionalText(200),
    })
    .refine((b) => Boolean(b.raw_text) !== Boolean(b.url), {
      message: 'Provide either the job description text or a URL',
      path: ['raw_text'],
    }),
};

/** Resolve which resume this JD belongs to: the given one (must be owned) or the active one. */
async function resolveResumeId(userId, requested) {
  if (requested) {
    await assertOwns('resumes', requested, userId);
    return requested;
  }
  const active = await resumeModel.findActive(userId);
  if (!active) throw badRequest('Upload your resume first, then add a job description.');
  return active.id;
}

async function startJdJob({ userId, resumeId, rawText = '', url = null, roleTitle, company }) {
  const jd = await jdModel.create({ userId, resumeId, rawText, roleTitle, company, sourceUrl: url });
  const job = await jobsSvc.start({ userId, kind: 'jd.process', refId: jd.id });
  return { jd_id: jd.id, job_id: job.id };
}

// ── POST /api/jobdescription ──────────────────────────────────────────────────

const submitJobDescription = handler(async (req, res) => {
  const { raw_text, url, role_title, company } = req.body;
  if (raw_text && raw_text.length < MIN_LEN) throw badRequest(`Job description must be at least ${MIN_LEN} characters`);
  if (url) parseUrl(url); // fail fast on malformed / disallowed URLs (fetched later, in the job)

  const resumeId = await resolveResumeId(req.user.id, req.body.resume_id);
  const out = await startJdJob({
    userId: req.user.id,
    resumeId,
    rawText: raw_text || '',
    url: url || null,
    roleTitle: role_title,
    company,
  });
  res.status(202).json(out);
});

// ── POST /api/jobdescription/upload  (multipart "file": PDF / DOCX / TXT) ─────

const uploadJobDescription = handler(async (req, res) => {
  if (!req.file) throw badRequest('No file uploaded.');
  const { text } = await extractText(req.file.buffer, { filename: req.file.originalname });
  if (text.length < MIN_LEN) throw badRequest(`Job description must be at least ${MIN_LEN} characters`);

  const resumeId = await resolveResumeId(req.user.id, req.body.resume_id);
  const out = await startJdJob({
    userId: req.user.id,
    resumeId,
    rawText: text.slice(0, MAX_LEN),
    roleTitle: req.body.role_title?.trim() || undefined,
    company: req.body.company?.trim() || undefined,
  });
  res.status(202).json(out);
});

// ── GET /api/jobdescription/:id ───────────────────────────────────────────────

const getJobDescription = handler(async (req, res) => {
  await assertOwns('job_descriptions', req.params.id, req.user.id);
  const jd = await jdModel.findById(req.params.id);
  if (!jd) throw notFound('Job description not found');
  res.json({ data: jd });
});

// ── POST /api/gap-analysis (re-run, synchronous) ─────────────────────────────

const runGapAnalysis = handler(async (req, res) => {
  const { resume_id, jd_id } = req.body;
  if (!resume_id || !jd_id) throw badRequest('resume_id and jd_id are required');
  await assertOwns('resumes', resume_id, req.user.id);
  await assertOwns('job_descriptions', jd_id, req.user.id);

  const report = await gapAnalysisService.analyzeGap(req.user.id, resume_id, jd_id);
  res.json({ message: 'Gap analysis complete', report });
});

// ── GET /api/gap-analysis/:resume_id ─────────────────────────────────────────

const getLatestGapReport = handler(async (req, res) => {
  await assertOwns('resumes', req.params.resume_id, req.user.id);
  const report = await gapAnalysisService.getLatestGapReport(req.params.resume_id);
  if (!report) throw notFound('No gap analysis found for this resume');
  res.json({ data: report });
});

module.exports = {
  schemas,
  submitJobDescription,
  uploadJobDescription,
  getJobDescription,
  runGapAnalysis,
  getLatestGapReport,
};
