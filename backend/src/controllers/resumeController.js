'use strict';

const crypto = require('crypto');
const storage = require('../lib/storage');
const resumeModel = require('../models/resume');
const jobsSvc = require('../services/jobs');
const { detectType } = require('../services/documentText.service');
const { assertOwns } = require('../lib/ownership');
const { badRequest, notFound } = require('../lib/errors');

const handler = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

/**
 * POST /api/resume/upload  (multipart field "resume": PDF or DOCX)
 * Stores the file and starts background processing. Responds 202 with a job to
 * follow via /api/jobs/:id[/events]. Re-uploading identical content reuses the
 * existing analysis (no LLM cost) and only rebuilds the graph if needed.
 */
const uploadResume = handler(async (req, res) => {
  const file = req.file;
  if (!file) throw badRequest('No file uploaded. Please upload a resume.');

  const type = detectType(file.buffer, file.originalname);
  if (type !== 'pdf' && type !== 'docx') throw badRequest('Invalid file type. Please upload a PDF or DOCX resume.');

  const userId = req.user.id;
  const fileHash = crypto.createHash('sha256').update(file.buffer).digest('hex');

  const existing = await resumeModel.findByHash(userId, fileHash);
  if (existing) {
    if (existing.graph_ingested) {
      return res.status(200).json({ resume_id: existing.id, job_id: null, deduplicated: true });
    }
    // Same file as before, but another resume is active in the graph: re-activate this one.
    const job = await jobsSvc.start({ userId, kind: 'resume.process', refId: existing.id });
    return res.status(202).json({ resume_id: existing.id, job_id: job.id, deduplicated: true });
  }

  const ext = type === 'docx' ? 'docx' : 'pdf';
  const fileKey = `resumes/${userId}/${crypto.randomUUID()}.${ext}`;
  await storage.put(fileKey, file.buffer, file.mimetype);

  let record;
  try {
    record = await resumeModel.create({
      userId,
      originalFilename: file.originalname.slice(0, 255),
      rawText: null,
      status: 'uploaded',
      fileKey,
      fileHash,
    });
  } catch (err) {
    await storage.remove(fileKey).catch(() => {});
    throw err;
  }

  const job = await jobsSvc.start({ userId, kind: 'resume.process', refId: record.id });
  res.status(202).json({ resume_id: record.id, job_id: job.id, deduplicated: false });
});

/** POST /api/resume/:id/reprocess — recompute analysis from the stored file. */
const reprocessResume = handler(async (req, res) => {
  await assertOwns('resumes', req.params.id, req.user.id);
  await resumeModel.resetDerived(req.params.id);
  const job = await jobsSvc.start({ userId: req.user.id, kind: 'resume.process', refId: req.params.id });
  res.status(202).json({ resume_id: req.params.id, job_id: job.id });
});

const getResume = handler(async (req, res) => {
  await assertOwns('resumes', req.params.id, req.user.id);
  const resume = await resumeModel.findById(req.params.id);
  delete resume.raw_text; // large, and not needed by clients
  res.json({ data: resume });
});

const getStructuredResume = handler(async (req, res) => {
  await assertOwns('resumes', req.params.id, req.user.id);
  const record = await resumeModel.findStructuredById(req.params.id);
  if (!record) throw notFound('Resume not found');
  res.json({ data: record });
});

/** GET /api/resume/active — the resume currently reflected in the user's graph. */
const getActiveResume = handler(async (req, res) => {
  const resume = await resumeModel.findActive(req.user.id);
  if (!resume) return res.json({ data: null });
  res.json({
    data: {
      id: resume.id,
      original_filename: resume.original_filename,
      structured_data: resume.structured_data,
      graph_ingested_at: resume.graph_ingested_at,
    },
  });
});

module.exports = { uploadResume, reprocessResume, getResume, getStructuredResume, getActiveResume };
