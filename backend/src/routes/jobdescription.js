'use strict';

const express = require('express');
const multer = require('multer');
const router = express.Router();
const ctrl = require('../controllers/jobDescriptionController');
const { validate } = require('../middleware/validate');
const { llmLimiter } = require('../middleware/rateLimit');
const { scopeToUser } = require('../db/rls');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } });

/**
 * POST /api/jobdescription         — Submit pasted text or a URL → 202 { jd_id, job_id }
 * POST /api/jobdescription/upload  — Submit a PDF/DOCX/TXT file  → 202 { jd_id, job_id }
 * GET  /api/jobdescription/:id     — Retrieve a parsed job description
 */
router.post('/', llmLimiter, validate({ body: ctrl.schemas.create }), ctrl.submitJobDescription);
router.post('/upload', llmLimiter, upload.single('file'), scopeToUser, ctrl.uploadJobDescription);
router.get('/', (req, res, next) => require('../models/jobDescription').listForUser(req.user.id).then((data) => res.json({ data })).catch(next));
router.get('/:id', ctrl.getJobDescription);

module.exports = router;
