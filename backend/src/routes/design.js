'use strict';

const express = require('express');
const { z } = require('zod');
const router = express.Router();
const ctrl = require('../controllers/designController');
const { validate } = require('../middleware/validate');
const { llmLimiter } = require('../middleware/rateLimit');

const schemas = {
  id: z.object({ id: z.string().uuid() }),
  start: z.object({ jd_id: z.string().uuid().optional(), problem: z.string().max(60).optional() }),
  // The diagram is validated in depth by the service; here only the overall shape and size.
  work: z.object({ sections: z.record(z.string(), z.string().max(6000)).optional(), diagram: z.object({ nodes: z.array(z.any()).max(40), edges: z.array(z.any()).max(80) }).optional() }),
};

/**
 * GET  /api/design/problems         - the design problems on offer (no rubric)
 * GET  /api/design                  - your rounds
 * POST /api/design/start            - begin a round { jd_id?, problem? } (consults the knowledge graph)
 * GET  /api/design/:id              - the round, with your draft
 * PUT  /api/design/:id              - save your draft { sections, diagram }
 * POST /api/design/:id/submit       - submit and get the review { sections?, diagram? }
 * POST /api/design/:id/evaluate     - retry the review if it failed
 * GET  /api/design/:id/results      - the finished review
 */
router.get('/problems', ctrl.problems);
router.get('/', ctrl.list);
router.post('/start', llmLimiter, validate({ body: schemas.start }), ctrl.start);
router.get('/:id/results', validate({ params: schemas.id }), ctrl.results);
router.get('/:id', validate({ params: schemas.id }), ctrl.get);
router.put('/:id', validate({ params: schemas.id, body: schemas.work }), ctrl.save);
router.post('/:id/submit', llmLimiter, validate({ params: schemas.id, body: schemas.work }), ctrl.submit);
router.post('/:id/evaluate', llmLimiter, validate({ params: schemas.id }), ctrl.evaluate);

module.exports = router;
module.exports.schemas = schemas;
