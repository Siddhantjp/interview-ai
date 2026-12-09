'use strict';

const express = require('express');
const { z } = require('zod');
const router = express.Router();
const ctrl = require('../controllers/codingController');
const { validate } = require('../middleware/validate');
const { llmLimiter, codeLimiter } = require('../middleware/rateLimit');

const schemas = {
  id: z.object({ id: z.string().uuid() }),
  recommend: z.object({ jd_id: z.string().uuid().optional() }),
  code: z.object({ code: z.string().min(1).max(20_000) }),
  generate: z.object({
    kind: z.enum(['python', 'sql']).optional(),
    skill: z.string().trim().min(2).max(60).optional(),
    difficulty: z.enum(['easy', 'medium', 'hard']).optional(),
    jd_id: z.string().uuid().optional(),
  }),
};

/**
 * GET  /api/coding/problems              - the catalogue with your progress
 * GET  /api/coding/recommend?jd_id=      - what to practise next (consults the knowledge graph)
 * POST /api/coding/generate              - write a new problem, proven by execution { kind?, skill?, difficulty?, jd_id? }
 * GET  /api/coding/problems/:id          - the statement, examples and your history (consults the knowledge graph)
 * POST /api/coding/problems/:id/run      - run against the visible examples { code }  (not stored)
 * POST /api/coding/problems/:id/submit   - run against every test, hidden ones included { code }
 */
router.get('/problems', ctrl.catalogue);
router.get('/recommend', validate({ query: schemas.recommend }), ctrl.recommend);
router.post('/generate', llmLimiter, validate({ body: schemas.generate }), ctrl.generate);
router.get('/problems/:id', validate({ params: schemas.id }), ctrl.getProblem);
router.post('/problems/:id/run', codeLimiter, validate({ params: schemas.id, body: schemas.code }), ctrl.run);
router.post('/problems/:id/submit', codeLimiter, validate({ params: schemas.id, body: schemas.code }), ctrl.submit);

module.exports = router;
module.exports.schemas = schemas;
