'use strict';

const express = require('express');
const { z } = require('zod');
const router = express.Router();
const ctrl = require('../controllers/testController');
const { validate } = require('../middleware/validate');
const { llmLimiter } = require('../middleware/rateLimit');
const { MODE_NAMES } = require('../assessment/modes');

const uuid = z.string().uuid();
const schemas = {
  generate: z.object({
    jd_id: uuid,
    resume_id: uuid.optional(),
    mode: z.enum(MODE_NAMES).default('test'),
    count: z.number().int().optional(),
    skills: z.array(z.string().trim().min(1).max(60)).max(5).optional(),
  }),
  prepare: z.object({ jd_id: uuid }),
  answer: z.object({ question_index: z.number().int().min(0).max(100), user_answer: z.string().max(20000) }),
  check: z.object({ answer: z.string().max(20000).optional() }),
  event: z.object({
    type: z.enum(['blur', 'hidden', 'visible', 'paste', 'copy']),
    question_index: z.number().int().min(0).max(100).optional(),
  }),
  report: z.object({
    reason: z.enum(['incorrect', 'ambiguous', 'off_topic', 'too_easy', 'too_hard', 'other']),
    detail: z.string().trim().max(1000).optional(),
  }),
};

/**
 * GET  /api/test/modes                           — Assessment modes and their rules
 * GET  /api/test/prepare?jd_id=                  — Is the first test for this job description written yet?
 * POST /api/test/prepare                         — Start writing it in the background { jd_id }
 * POST /api/test/generate                        — Create an assessment { jd_id, mode?, count?, skills? }
 * GET  /api/test/:test_id                        — Questions (never answers) and status
 * POST /api/test/:test_id/answer                 — Save one answer (locked once checked)
 * POST /api/test/:test_id/check/:index           — Instant feedback for one question (quiz / review)
 * POST /api/test/:test_id/next                   — Adaptive: next question, or { done: true }
 * POST /api/test/:test_id/events                 — Integrity signals during exams
 * POST /api/test/:test_id/submit                 — Grade (rubric) + update the knowledge graph + report
 * GET  /api/test/:test_id/results                — Full results with per-skill breakdown and graph-backed insights
 * POST /api/test/:test_id/questions/:i/report    — Report a problem with a question
 */
router.get('/modes', ctrl.listModes);
router.get('/prepare', validate({ query: schemas.prepare }), ctrl.prepareStatus);
router.post('/prepare', validate({ body: schemas.prepare }), ctrl.startPrepare);
router.post('/generate', llmLimiter, validate({ body: schemas.generate }), ctrl.generateTest);
router.get('/:test_id/results', ctrl.getTestResults); // before /:test_id to avoid shadowing
router.get('/:test_id', ctrl.getTest);
router.post('/:test_id/answer', validate({ body: schemas.answer }), ctrl.saveAnswer);
router.post('/:test_id/check/:index', llmLimiter, validate({ body: schemas.check }), ctrl.checkAnswer);
router.post('/:test_id/next', llmLimiter, ctrl.nextQuestion);
router.post('/:test_id/events', validate({ body: schemas.event }), ctrl.logEvent);
router.post('/:test_id/submit', llmLimiter, ctrl.submitTest);
router.post('/:test_id/questions/:index/report', validate({ body: schemas.report }), ctrl.reportQuestion);

module.exports = router;
module.exports.schemas = schemas;
