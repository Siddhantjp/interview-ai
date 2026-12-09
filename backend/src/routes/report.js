'use strict';

const express = require('express');
const { z } = require('zod');
const router = express.Router();
const ctrl = require('../controllers/reportController');
const { validate } = require('../middleware/validate');
const { llmLimiter } = require('../middleware/rateLimit');

const schemas = {
  generate: z.object({ jd_id: z.string().uuid(), resume_id: z.string().uuid().optional() }),
};

/**
 * GET  /api/report            - Your reports, newest first
 * POST /api/report            - Build a new report { jd_id, resume_id? } (consults the knowledge graph)
 * GET  /api/report/:id        - One report (JSON)
 * GET  /api/report/:id/pdf    - The same report as a PDF download
 */
router.get('/', ctrl.list);
router.post('/', llmLimiter, validate({ body: schemas.generate }), ctrl.generate);
router.get('/:id/pdf', ctrl.download);
router.get('/:id', ctrl.get);

module.exports = router;
module.exports.schemas = schemas;
