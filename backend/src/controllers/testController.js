'use strict';

const assessment = require('../assessment');
const graphUpdateService = require('../services/graphUpdate.service');
const questionBank = require('../services/questionBank');
const resumeModel = require('../models/resume');
const { assertOwns } = require('../lib/ownership');
const { badRequest } = require('../lib/errors');
const logger = require('../lib/logger');
const prewarm = require('../services/prewarm');

const handler = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

// GET /api/test/modes
const listModes = handler(async (_req, res) => {
  res.json({ data: assessment.modes() });
});

// POST /api/test/generate  { jd_id, resume_id?, mode?, count?, skills? }
const generateTest = handler(async (req, res) => {
  const { jd_id, mode, count, skills } = req.body;
  await assertOwns('job_descriptions', jd_id, req.user.id);

  let resumeId = req.body.resume_id;
  if (resumeId) await assertOwns('resumes', resumeId, req.user.id);
  else {
    const active = await resumeModel.findActive(req.user.id);
    if (!active) throw badRequest('Upload your resume first.');
    resumeId = active.id;
  }

  const created = await assessment.create({ userId: req.user.id, resumeId, jdId: jd_id, mode, count, skills });
  res.status(201).json({ message: 'Assessment ready', ...created });
});

// GET /api/test/prepare?jd_id=  — progress of the background job writing the first test
const prepareStatus = handler(async (req, res) => {
  const jdId = req.query.jd_id;
  await assertOwns('job_descriptions', jdId, req.user.id);
  res.json({ data: await prewarm.status({ userId: req.user.id, jdId }) });
});

// POST /api/test/prepare { jd_id }  — start it (no-op while one is already queued or running)
const startPrepare = handler(async (req, res) => {
  const jdId = req.body.jd_id;
  await assertOwns('job_descriptions', jdId, req.user.id);
  res.status(202).json({ data: await prewarm.ensure({ userId: req.user.id, jdId }) });
});

// GET /api/test/:test_id
const getTest = handler(async (req, res) => {
  res.json({ data: await assessment.get(req.user.id, req.params.test_id) });
});

// POST /api/test/:test_id/answer  { question_index, user_answer }
const saveAnswer = handler(async (req, res) => {
  const { question_index, user_answer } = req.body;
  res.json(await assessment.saveAnswer(req.user.id, req.params.test_id, question_index, user_answer));
});

// POST /api/test/:test_id/check/:index  { answer? }  — instant feedback (quiz / review)
const checkAnswer = handler(async (req, res) => {
  res.json({ data: await assessment.check(req.user.id, req.params.test_id, Number(req.params.index), req.body?.answer) });
});

// POST /api/test/:test_id/next — adaptive: serve the next question (or finish)
const nextQuestion = handler(async (req, res) => {
  res.json({ data: await assessment.next(req.user.id, req.params.test_id) });
});

// POST /api/test/:test_id/events  { type, question_index? } — integrity signals during exams
const logEvent = handler(async (req, res) => {
  res.status(202).json({ data: await assessment.logEvent(req.user.id, req.params.test_id, req.body) });
});

/** Results the knowledge graph is owed, then the graph-backed insights for the report. */
async function graphReport(userId, testId, perSkill) {
  let report = { insights: [], consultation_id: null, summary: null };
  try {
    report = await graphUpdateService.buildGapInsights(userId, testId, perSkill);
  } catch (err) {
    logger.warn({ err: err.message }, 'test report insights failed (non-fatal)');
  }
  return report;
}

// POST /api/test/:test_id/submit
// Pipeline: grade (rubric) → question statistics → knowledge graph → graph-backed report
const submitTest = handler(async (req, res) => {
  const { test_id } = req.params;
  const userId = req.user.id;

  const out = await assessment.submit(userId, test_id); // throws (503/502) if grading is unavailable: test stays open
  if (out.already_completed) {
    return res.json({ message: 'Already scored', ...(await assessment.results(userId, test_id)) });
  }

  await questionBank.recordTestOutcome(test_id).catch((err) => logger.warn({ err: err.message }, 'could not record question statistics'));

  let graphResult = null;
  let graphWarning = null;
  try {
    graphResult = await graphUpdateService.syncTestToGraph(userId, test_id);
  } catch (err) {
    logger.warn({ err: err.message }, 'graph sync failed; will retry on next request');
    graphWarning = 'Your results are saved, but could not be added to your knowledge graph yet. They will sync automatically.';
  }

  const report = await graphReport(userId, test_id, out.per_skill);
  res.json({
    ...out,
    message: 'Test scored and graph updated',
    graph_update: graphResult,
    ...(graphWarning && { graph_warning: graphWarning }),
    insights: report.insights,
    graph: { consultation_id: report.consultation_id, summary: report.summary },
  });
});

// GET /api/test/:test_id/results
const getTestResults = handler(async (req, res) => {
  const { test_id } = req.params;
  const userId = req.user.id;
  const results = await assessment.results(userId, test_id);

  // Results owed to the graph (e.g. it was down at submit time) are synced before reporting
  await graphUpdateService.syncTestToGraph(userId, test_id).catch((err) =>
    logger.warn({ err: err.message }, 'graph sync failed while building results')
  );
  // The report itself is produced from a consultation of the knowledge graph
  const report = results.per_skill.length ? await graphUpdateService.buildGapInsights(userId, test_id, results.per_skill) : { insights: [], consultation_id: null, summary: null };

  res.json({ data: { ...results, insights: report.insights, graph: { consultation_id: report.consultation_id, summary: report.summary } } });
});

// POST /api/test/:test_id/questions/:index/report
const reportQuestion = handler(async (req, res) => {
  const { test_id, index } = req.params;
  await assertOwns('tests', test_id, req.user.id);
  const out = await questionBank.reportQuestion({
    userId: req.user.id, testId: test_id, index, reason: req.body.reason, detail: req.body.detail,
  });
  res.status(201).json({ message: 'Thanks — we will review this question.', ...out });
});

// GET /api/review/summary
const reviewSummary = handler(async (req, res) => {
  res.json({ data: await assessment.reviewSummary(req.user.id) });
});

module.exports = {
  listModes, prepareStatus, startPrepare, generateTest, getTest, saveAnswer, checkAnswer, nextQuestion, logEvent,
  submitTest, getTestResults, reportQuestion, reviewSummary,
};
