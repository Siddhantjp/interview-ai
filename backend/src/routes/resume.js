'use strict';

const express = require('express');
const multer = require('multer');
const router = express.Router();
const resumeController = require('../controllers/resumeController');
const { llmLimiter } = require('../middleware/rateLimit');
const { scopeToUser } = require('../db/rls');

// Held in memory, then written to storage by the controller
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
});

/**
 * POST /api/resume/upload          — Upload a PDF/DOCX resume → 202 { resume_id, job_id }
 * GET  /api/resume/active          — The resume currently in the user's knowledge graph
 * POST /api/resume/:id/reprocess   — Recompute analysis from the stored file → 202 { job_id }
 * GET  /api/resume/:id/structured  — Structured JSON + status
 * GET  /api/resume/:id             — Resume record (without raw text)
 */
router.post('/upload', llmLimiter, upload.single('resume'), scopeToUser, resumeController.uploadResume);
router.get('/active', resumeController.getActiveResume); // before /:id
router.post('/:id/reprocess', llmLimiter, resumeController.reprocessResume);
router.get('/:id/structured', resumeController.getStructuredResume);
router.get('/:id', resumeController.getResume);

module.exports = router;
