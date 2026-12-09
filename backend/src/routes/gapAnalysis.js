'use strict';

const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/jobDescriptionController');

/**
 * POST /api/gap-analysis         — Run gap analysis (resume_id + jd_id in body)
 * GET  /api/gap-analysis/:resume_id — Fetch latest gap report for a resume
 */
router.post('/', ctrl.runGapAnalysis);
router.get('/:resume_id', ctrl.getLatestGapReport);

module.exports = router;
