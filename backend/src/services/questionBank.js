'use strict';

// Wired singleton question bank (+ outcome recording and user reports).
const config = require('../config/env');
const logger = require('../lib/logger');
const { pool } = require('../db/postgres');
const questions = require('../models/question');
const graph = require('../graph');
const rag = require('../rag');
const { createQuestionBank } = require('./questionBank.service');
const { notFound, badRequest } = require('../lib/errors');
const calibration = require('../calibration');

const jdModel = require('../models/jobDescription');

/** The target role and the duties of the job description that mention this skill, to steer retrieval. */
async function jdContext(ctx, slot) {
  const jdId = ctx.target?.jdId;
  if (!jdId) return null;
  const jd = await jdModel.findById(jdId);
  const sd = jd?.structured_data;
  if (!sd) return null;
  const term = String(slot.skill || slot.name).toLowerCase();
  const duties = (sd.responsibilities || []).filter((r) => String(r).toLowerCase().includes(term)).slice(0, 2);
  const role = jd.role_title || ctx.target.roleTitle;
  const text = [role && `Role: ${role}.`, duties.length && `Relevant duties: ${duties.join('; ')}`].filter(Boolean).join(' ');
  return text ? text.slice(0, 400) : null;
}

const bank = createQuestionBank({
  questions,
  retriever: rag.retriever,
  writer: rag.writer,
  assertGraphContext: graph.assertGraphContext,
  config: {
    grounding: config.rag.grounding,
    verify: config.rag.verify,
    model: config.groq.generationModel,
    jdContext,
  },
  log: logger,
});

/** After a test is scored, fold each question's result into its bank statistics. */
async function recordTestOutcome(testId) {
  const { rows } = await pool.query('SELECT questions FROM tests WHERE id = $1', [testId]);
  const byIndex = new Map((rows[0]?.questions || []).map((q) => [q.index, q.question_id]));
  const { rows: scores } = await pool.query('SELECT question_index, raw_score FROM test_scores WHERE test_id = $1', [testId]);
  const results = scores
    .map((s) => ({ questionId: byIndex.get(s.question_index), score: Number(s.raw_score) }))
    .filter((r) => r.questionId);
  await questions.recordResults(results);
  // Evidence for calibration: who answered what, relative to how they did elsewhere in the test.
  await calibration.recordAttempts(testId).catch((err) => logger.warn({ err: err.message }, 'could not record question attempts'));
  return results.length;
}

const REASONS = ['incorrect', 'ambiguous', 'off_topic', 'too_easy', 'too_hard', 'other'];

/** A user reports a problem with a question in one of THEIR tests. */
async function reportQuestion({ userId, testId, index, reason, detail }) {
  if (!REASONS.includes(reason)) throw badRequest('Unknown report reason');
  const { rows } = await pool.query('SELECT questions FROM tests WHERE id = $1 AND user_id = $2', [testId, userId]);
  const q = rows[0]?.questions?.find((x) => x.index === Number(index));
  if (!q?.question_id) throw notFound('Question not found');
  await questions.report({ questionId: q.question_id, userId, reason, detail: detail?.slice(0, 1000) });
  // Re-judge the question now, from every report and every answer so far (not just this user's).
  const [decision] = await calibration.recalibrate([q.question_id]);
  return { flagged: decision ? decision.status !== 'active' : false };
}

module.exports = { ...bank, recordTestOutcome, reportQuestion, REASONS, questions };
