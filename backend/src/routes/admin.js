'use strict';

const express = require('express');
const { z } = require('zod');
const router = express.Router();
const ctrl = require('../controllers/adminController');
const { validate } = require('../middleware/validate');

const schemas = {
  list: z.object({ status: z.enum(['active', 'flagged', 'retired']).default('flagged'), limit: z.coerce.number().int().min(1).max(500).default(100) }),
  id: z.object({ id: z.string().uuid() }),
  moderate: z.object({ action: z.enum(['retire', 'restore', 'flag']), note: z.string().max(1000).optional() }),
};

/**
 * Administrators only (the role is checked in app.js).
 *
 * GET  /api/admin/questions?status=flagged   - questions needing attention, with evidence
 * GET  /api/admin/questions/drift            - original difficulty label against observed difficulty
 * POST /api/admin/questions/recalibrate      - re-judge every question with new evidence
 * GET  /api/admin/questions/:id/history      - every status change with its reason and evidence
 * POST /api/admin/questions/:id/moderate     - { action: retire | restore | flag, note }  (locks the decision)
 * POST /api/admin/questions/:id/release      - let the automatic rules decide again
 */
router.get('/coverage', require('../controllers/coverageController').all);
router.get('/questions', validate({ query: schemas.list }), ctrl.listQuestions);
router.get('/questions/drift', ctrl.drift);
router.post('/questions/recalibrate', ctrl.recalibrate);
router.get('/questions/:id/history', validate({ params: schemas.id }), ctrl.history);
router.post('/questions/:id/moderate', validate({ params: schemas.id, body: schemas.moderate }), ctrl.moderate);
router.post('/questions/:id/release', validate({ params: schemas.id }), ctrl.release);

module.exports = router;
module.exports.schemas = schemas;
