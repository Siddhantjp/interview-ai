'use strict';

const interview = require('../interview');
const resumeModel = require('../models/resume');
const { assertOwns } = require('../lib/ownership');
const { badRequest } = require('../lib/errors');

const handler = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

// POST /api/interview/start  { jd_id, resume_id?, max_questions? }
const startInterview = handler(async (req, res) => {
  const { jd_id, max_questions } = req.body;
  await assertOwns('job_descriptions', jd_id, req.user.id);
  let resumeId = req.body.resume_id;
  if (resumeId) await assertOwns('resumes', resumeId, req.user.id);
  else {
    const active = await resumeModel.findActive(req.user.id);
    if (!active) throw badRequest('Upload your resume first.');
    resumeId = active.id;
  }
  const data = await interview.start({ userId: req.user.id, jdId: jd_id, resumeId, maxQuestions: max_questions });
  res.status(201).json({ message: 'Interview started', data });
});

// POST /api/interview/:id/message  { content, client_signals? }
const sendMessage = handler(async (req, res) => {
  const data = await interview.message({
    userId: req.user.id, id: req.params.id, content: req.body.content, clientSignals: req.body.client_signals,
  });
  res.json({ data });
});

// POST /api/interview/:id/continue — retry after a failed panelist turn
const continueInterview = handler(async (req, res) => {
  res.json({ data: await interview.resume({ userId: req.user.id, id: req.params.id }) });
});

// POST /api/interview/:id/end
const endInterview = handler(async (req, res) => {
  res.json({ message: 'Interview ended', data: await interview.end({ userId: req.user.id, id: req.params.id }) });
});

// GET /api/interview/:id
const getInterview = handler(async (req, res) => {
  res.json({ data: await interview.get({ userId: req.user.id, id: req.params.id }) });
});

// GET /api/interview/:id/results
const getResults = handler(async (req, res) => {
  res.json({ data: await interview.results({ userId: req.user.id, id: req.params.id }) });
});

// GET /api/interview
const listInterviews = handler(async (req, res) => {
  res.json({ data: await interview.list({ userId: req.user.id }) });
});

module.exports = { startInterview, sendMessage, continueInterview, endInterview, getInterview, getResults, listInterviews };
