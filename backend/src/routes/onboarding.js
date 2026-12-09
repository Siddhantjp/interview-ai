'use strict';

const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/onboardingController');
const { schemas } = require('../services/onboarding.service');
const { validate } = require('../middleware/validate');
const { llmLimiter } = require('../middleware/rateLimit');

/**
 * GET  /api/onboarding            — State: saved goals, skills to rate (chosen from the knowledge graph), follow-ups
 * PUT  /api/onboarding/answers    — Save goals and skill self-ratings (also written to the graph)
 * POST /api/onboarding/followups  — Generate clarifying questions from graph discrepancies
 * PUT  /api/onboarding/followups  — Save answers to the follow-ups
 * POST /api/onboarding/complete   — Finish onboarding
 */
router.get('/', ctrl.getOnboarding);
router.put('/answers', validate({ body: schemas.answers }), ctrl.saveAnswers);
router.post('/followups', llmLimiter, ctrl.generateFollowups);
router.put('/followups', validate({ body: schemas.followupAnswers }), ctrl.saveFollowupAnswers);
router.post('/complete', ctrl.complete);

module.exports = router;
