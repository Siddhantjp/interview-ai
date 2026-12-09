'use strict';

const express = require('express');
const { z } = require('zod');
const router = express.Router();
const ctrl = require('../controllers/interviewController');
const { validate } = require('../middleware/validate');
const { llmLimiter } = require('../middleware/rateLimit');

const schemas = {
  start: z.object({
    jd_id: z.string().uuid(),
    resume_id: z.string().uuid().optional(),
    max_questions: z.number().int().optional(),
  }),
  message: z.object({
    content: z.string().max(6000),
    client_signals: z
      .object({
        typing_ms: z.number().int().min(0).max(3_600_000).optional(),
        edits: z.number().int().min(0).max(100_000).optional(),
        pasted_chars: z.number().int().min(0).max(20_000).optional(),
      })
      .optional(),
  }),
};

/**
 * GET  /api/interview                — Past interviews
 * POST /api/interview/start          — Start a mock interview { jd_id, resume_id?, max_questions? }
 * GET  /api/interview/:id            — Transcript and state (evaluations stay hidden until the end)
 * POST /api/interview/:id/message    — Answer; returns the panel's next turn(s)
 * POST /api/interview/:id/continue   — Retry after a failed panelist turn
 * POST /api/interview/:id/end        — End now and get results (abandons if nothing was answered)
 * GET  /api/interview/:id/results    — Full results: scores, communication indicators, feedback, graph insights
 */
router.get('/', ctrl.listInterviews);
router.post('/start', llmLimiter, validate({ body: schemas.start }), ctrl.startInterview);
router.get('/:id/results', ctrl.getResults);
router.get('/:id', ctrl.getInterview);
router.post('/:id/message', llmLimiter, validate({ body: schemas.message }), ctrl.sendMessage);
router.post('/:id/continue', llmLimiter, ctrl.continueInterview);
router.post('/:id/end', llmLimiter, ctrl.endInterview);

module.exports = router;
module.exports.schemas = schemas;
