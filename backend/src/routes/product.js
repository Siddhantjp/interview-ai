'use strict';

const express = require('express');
const { z } = require('zod');
const config = require('../config/env');
const logger = require('../lib/logger');
const gateway = require('../llm');
const graph = require('../graph');
const { pool } = require('../db/postgres');
const jdModel = require('../models/jobDescription');
const resumeModel = require('../models/resume');
const reportRepo = require('../models/report');
const { validate } = require('../middleware/validate');
const { llmLimiter } = require('../middleware/rateLimit');
const { assertOwns } = require('../lib/ownership');
const { createProgressService } = require('../progress/service');
const { createCompareService } = require('../compare/service');
const { createResumeFeedback } = require('../resumeFeedback/service');

const handler = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
const ownedJd = async (id, userId) => {
  const jd = await jdModel.findById(id);
  return jd && jd.user_id === userId ? jd : null;
};

const progress = createProgressService({ db: pool, budget: gateway.budget });
const compare = createCompareService({ graph, loadJd: ownedJd, latestInterview: reportRepo.latestInterview });
const resumeFeedback = createResumeFeedback({
  graph, gateway, model: config.groq.generationModel, log: logger, loadJd: ownedJd,
  loadResume: async (id, userId) => {
    const r = await resumeModel.findById(id);
    return r && r.user_id === userId ? r : null;
  },
});

// GET /api/progress, PUT /api/progress/preferences
const progressRouter = express.Router();
progressRouter.get('/', handler(async (req, res) => res.json({ data: await progress.dashboard(req.user.id, { tz: req.query.tz }) })));
progressRouter.put('/preferences', validate({ body: z.object({ reminders: z.boolean() }) }), handler(async (req, res) => res.json({ data: await progress.setPreferences(req.user.id, req.body) })));

// POST /api/compare { jd_ids: [2 to 4] }
const compareRouter = express.Router();
compareRouter.post('/', llmLimiter, validate({ body: z.object({ jd_ids: z.array(z.string().uuid()).min(2).max(4) }) }), handler(async (req, res) => {
  for (const id of req.body.jd_ids) await assertOwns('job_descriptions', id, req.user.id);
  res.json({ data: await compare.compare({ userId: req.user.id, jdIds: req.body.jd_ids }) });
}));

// POST /api/resume-feedback { resume_id, jd_id? }
const feedbackRouter = express.Router();
feedbackRouter.post('/', llmLimiter, validate({ body: z.object({ resume_id: z.string().uuid(), jd_id: z.string().uuid().optional() }) }), handler(async (req, res) => {
  res.json({ data: await resumeFeedback.feedback({ userId: req.user.id, resumeId: req.body.resume_id, jdId: req.body.jd_id || null }) });
}));

module.exports = { progressRouter, compareRouter, feedbackRouter };
