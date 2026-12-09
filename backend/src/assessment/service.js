'use strict';

/**
 * The assessment engine: creates assessments in any mode, accepts answers, gives instant
 * feedback (quiz/review), serves adaptive questions, enforces exam time limits, grades with
 * a rubric, schedules spaced repetition, and builds results.
 *
 * It asks questions, so it follows the knowledge-graph rule: every question served comes from
 * a stamped graph consultation, and the graph — not the LLM — decides what is asked.
 */

const { AppError, notFound, unprocessable } = require('../lib/errors');
const { resolveConfig, describeModes } = require('./modes');
const { planQuestions } = require('../graph/planner');
const { nextSlot, shouldStop } = require('./adaptive');
const { nextReview } = require('./spaced');
const { mapLimit } = require('../services/questionBank.service');

const GRADING_CONCURRENCY = 3;
const MAX_ANSWER_CHARS = 20_000;

const canonicalSkill = (q) => q.graph_basis?.skill || String(q.skill || '').toLowerCase().trim();

function createAssessmentService({ repo, questions, bank, graph, grader, log = console, now = () => new Date() }) {
  // ── helpers ────────────────────────────────────────────────────────────────

  /** What the client may see about an assessment (never the answers). */
  function view(test, extra = {}) {
    const cfg = test.config || {};
    return {
      test_id: test.id,
      mode: test.mode,
      status: test.status,
      config: {
        count: cfg.count,
        feedback: cfg.feedback,
        adaptive: Boolean(cfg.adaptive),
        spaced: Boolean(cfg.spaced),
      },
      questions: test.questions,
      ...extra,
    };
  }

  async function loadOwned(userId, testId) {
    if (!/^[0-9a-f-]{36}$/i.test(String(testId))) throw notFound('Test not found');
    const test = await repo.findForUser(testId, userId);
    if (!test) throw notFound('Test not found');
    return test;
  }

  const requireOpen = (test) => {
    if (test.status !== 'in_progress') throw new AppError(409, 'TEST_COMPLETED', 'This assessment is already finished.');
  };

  // ── creation ───────────────────────────────────────────────────────────────

  async function reviewItems({ ctx, userId, count }) {
    const rows = await repo.dueReviewQuestions(userId, count);
    if (rows.length === 0) {
      const s = await repo.reviewSummary(userId);
      const when = s.next_due_at ? ` Your next review is due ${new Date(s.next_due_at).toISOString().slice(0, 10)}.` : '';
      throw new AppError(422, 'NOTHING_DUE', `Nothing is due for review right now.${when}`);
    }
    return rows.map((row) => {
      const f = ctx.focus.find((x) => x.name === row.skill_name);
      const node = ctx.skills.get(row.skill_name);
      return {
        from: 'review',
        question: row,
        slot: {
          skill: f?.display || node?.display || row.skill_name,
          name: row.skill_name,
          type: row.type,
          difficulty: row.difficulty,
          hint: 'review',
          basis: {
            skill: row.skill_name,
            importance: f?.importance ?? null,
            status: f?.status ?? 'unknown',
            mastery_before: f?.level ?? null,
            uncertainty: f?.uncertainty ?? null,
            reason: 'review: you missed this before and it is due again',
            weak_prerequisites: f?.weakPrerequisites ?? [],
            review: true,
          },
        },
      };
    });
  }

  /**
   * @param {object} p
   * @param {string} p.userId
   * @param {string} p.resumeId
   * @param {string} p.jdId
   * @param {string} [p.mode]
   * @param {number} [p.count]
   * @param {string[]} [p.skills]
   */
  async function create({ userId, resumeId, jdId, mode, count, skills }) {
    const cfg = resolveConfig(mode, { count, skills });

    // Mandatory: consult the knowledge graph before anything is asked.
    const ctx = await graph.consultGraph({ userId, purpose: 'question.generate', jdId });
    const consultationId = graph.assertGraphContext(ctx, { userId, purposes: ['question.generate'] });

    let items;
    if (cfg.spaced) {
      items = await reviewItems({ ctx, userId, count: cfg.count });
    } else if (cfg.adaptive) {
      const { slot } = nextSlot({ ctx, answered: [], now: now() });
      if (!slot) throw unprocessable('There is nothing to assess yet. Add skills to your profile or a job description first.');
      items = await bank.getQuestionsForPlan({ userId, ctx, plan: [slot] });
    } else {
      if (cfg.skills) {
        const unknown = cfg.skills.filter((s) => !ctx.skills.has(s));
        if (unknown.length) throw new AppError(422, 'UNKNOWN_SKILL', `Not in your knowledge graph: ${unknown.join(', ')}.`);
      }
      const nSkills = cfg.skills?.length || cfg.maxSkills || null;
      const plan = planQuestions(ctx, {
        count: cfg.count,
        skills: cfg.skills,
        maxSkills: cfg.maxSkills,
        perSkillCap: nSkills ? Math.ceil(cfg.count / nSkills) : 3,
      });
      if (plan.length === 0) throw unprocessable('There is nothing to assess yet. Add skills to your profile or a job description first.');
      items = await bank.getQuestionsForPlan({ userId, ctx, plan });
    }

    const qs = items.map(({ slot, question }, i) => bank.present(question, slot, i));
    const keys = items.map(({ slot, question }, i) => bank.answerKey(question, slot, i));

    const test = await repo.create({
      userId, resumeId, jdId, mode: cfg.mode, consultationId,
      questions: qs, correctAnswers: keys,
      config: { count: cfg.count, skills: cfg.skills, feedback: cfg.feedback, adaptive: cfg.adaptive, spaced: cfg.spaced, minAnswered: cfg.minAnswered },
    });

    // Review questions were seen before; everything else is now "seen".
    if (!cfg.spaced) await questions.markExposure(userId, items.map((i) => i.question.id), test.id);
    await graph.consultations.linkRef(consultationId, test.id).catch(() => {});

    log.info?.({ testId: test.id, userId, mode: cfg.mode, questions: qs.length, consultationId }, 'assessment created');
    return view(test, {
      graph: { consultation_id: consultationId, summary: ctx.summary },
      content: {
        total: qs.length,
        grounded: qs.filter((q) => q.grounded).length,
        from_bank: items.filter((i) => i.from === 'bank').length,
      },
    });
  }

  // ── reading ────────────────────────────────────────────────────────────────

  async function get(userId, testId) {
    const test = await loadOwned(userId, testId);
    const answers = await repo.getAnswers(test.id);
    const scores = await repo.getScores(test.id);
    return view(test, {
      answered: [...answers.keys()],
      checked: scores.map((s) => s.question_index),
    });
  }

  // ── answering ──────────────────────────────────────────────────────────────

  async function saveAnswer(userId, testId, index, answer) {
    const test = await loadOwned(userId, testId);
    requireOpen(test);

    const q = test.questions[index];
    if (!Number.isInteger(index) || !q) throw notFound('Question not found');
    if (typeof answer !== 'string') throw new AppError(422, 'INVALID_ANSWER', 'Answer must be text.');
    if (answer.length > MAX_ANSWER_CHARS) throw new AppError(422, 'INVALID_ANSWER', 'That answer is too long.');
    if (q.type === 'multiple_choice' && answer !== '' && !q.options.includes(answer)) {
      throw new AppError(422, 'INVALID_ANSWER', 'Choose one of the listed options.');
    }

    const saved = await repo.saveAnswer(test.id, index, answer);
    if (!saved) throw new AppError(409, 'ANSWER_LOCKED', 'You have already checked this answer, so it can no longer change.');
    return { saved: true, question_index: index };
  }

  // ── grading ────────────────────────────────────────────────────────────────

  /** Grade question `index` from the saved answer, persist the result, and return it. */
  async function gradeOne(test, index, userId) {
    const q = test.questions[index];
    const key = test.correct_answers[index];
    const answers = await repo.getAnswers(test.id);
    const answer = answers.get(index)?.user_answer ?? null;

    const bankRow = q.question_id ? await questions.findById(q.question_id) : null;
    const reference = { correct_answer: bankRow?.correct_answer ?? key.correct_answer, key_points: bankRow?.key_points ?? null };
    // Multiple choice is graded against the key stored with the test: it matches the options the candidate
    // was shown, even if the bank question was edited (labels stripped, key corrected) while the test was open.
    if (q.type === 'multiple_choice' && key?.correct_answer) reference.correct_answer = key.correct_answer;

    const graded =
      q.type === 'multiple_choice'
        ? grader.gradeMultipleChoice(answer, reference.correct_answer)
        : await grader.gradeShortAnswer({ question: q.question_text, reference, answer, userId });

    await repo.upsertScore(test.id, {
      index, skill: q.skill, type: q.type, score: graded.score, feedback: graded.feedback,
      criteria: graded.criteria, gradedBy: graded.graded_by, lowConfidence: graded.low_confidence,
    });
    await repo.recordGradedAnswer(test.id, index, answer, graded.is_correct, graded.score);
    return { ...graded, index, answer, bankRow, reference };
  }

  /** Instant feedback for one question (quiz / review). Grading locks the answer. */
  async function check(userId, testId, index, answerIfAny) {
    const test = await loadOwned(userId, testId);
    requireOpen(test);
    if (test.config?.feedback !== 'instant') {
      throw new AppError(403, 'FEEDBACK_NOT_ALLOWED', 'This kind of assessment shows feedback only at the end.');
    }
    const q = test.questions[index];
    if (!Number.isInteger(index) || !q) throw notFound('Question not found');

    const existing = (await repo.getScores(test.id)).find((s) => s.question_index === index);
    if (!existing) {
      if (typeof answerIfAny === 'string') await saveAnswer(userId, testId, index, answerIfAny);
      await gradeOne(test, index, userId);
      await repo.lockAnswer(test.id, index);
    }
    const scored = (await repo.getScores(test.id)).find((s) => s.question_index === index);
    const bankRow = q.question_id ? await questions.findById(q.question_id) : null;
    return {
      question_index: index,
      score: Number(scored.raw_score),
      is_correct: Number(scored.raw_score) >= 6 ? true : Number(scored.raw_score) >= 4 ? null : false,
      feedback: scored.feedback,
      criteria: scored.criteria,
      correct_answer: test.correct_answers[index].correct_answer,
      explanation: bankRow?.explanation ?? null,
      sources: bankRow?.sources ?? [],
    };
  }

  // ── adaptive ───────────────────────────────────────────────────────────────

  async function next(userId, testId) {
    const test = await loadOwned(userId, testId);
    requireOpen(test);
    if (!test.config?.adaptive) throw new AppError(409, 'NOT_ADAPTIVE', 'Only adaptive assessments serve questions one at a time.');

    const answers = await repo.getAnswers(test.id);
    const served = test.questions.length;

    // Retry-safe: an unanswered question is simply served again.
    const pending = test.questions.findIndex((q) => !answers.has(q.index));
    if (pending !== -1) return { done: false, repeated: true, question: test.questions[pending] };

    // Grade whatever has been answered but not graded yet (the latest answer drives the next choice).
    const scored = new Map((await repo.getScores(test.id)).map((s) => [s.question_index, s]));
    for (let i = 0; i < served; i++) if (!scored.has(i)) await gradeOne(test, i, userId);
    const scores = await repo.getScores(test.id);

    const answered = scores.map((s) => ({ name: canonicalSkill(test.questions[s.question_index]), score: Number(s.raw_score) }));

    // Mandatory: consult the graph before asking the next question.
    const ctx = await graph.consultGraph({ userId, purpose: 'question.generate', jdId: test.jd_id, refId: test.id });
    graph.assertGraphContext(ctx, { userId, purposes: ['question.generate'] });

    const { slot, confident } = nextSlot({ ctx, answered, now: now() });
    const cfg = test.config;
    const decision = shouldStop({
      answeredCount: answered.length,
      servedCount: served,
      maxCount: cfg.count,
      minAnswered: cfg.minAnswered ?? 5,
      confident,
      hasSlot: Boolean(slot),
    });
    if (decision.stop) return { done: true, reason: decision.reason, answered: answered.length };

    const [item] = await bank.getQuestionsForPlan({ userId, ctx, plan: [slot] });
    const question = bank.present(item.question, slot, served);
    const key = bank.answerKey(item.question, slot, served);

    const appended = await repo.appendQuestion(test.id, served, question, key);
    if (!appended) {
      // Lost a race with a concurrent "next": serve whatever won.
      const fresh = await repo.findForUser(test.id, userId);
      return { done: false, repeated: true, question: fresh.questions[fresh.questions.length - 1] };
    }
    await questions.markExposure(userId, [item.question.id], test.id);
    return { done: false, question };
  }

  // ── integrity signals ──────────────────────────────────────────────────────

  async function logEvent(userId, testId, { type, question_index: qi }) {
    const test = await loadOwned(userId, testId);
    if (test.status !== 'in_progress') return { recorded: false };
    return { recorded: await repo.addEvent(test.id, type, qi) };
  }

  // ── submit & results ───────────────────────────────────────────────────────

  async function applySpacedRepetition(userId, test, scores) {
    for (const s of scores) {
      const q = test.questions[s.question_index];
      if (!q?.question_id) continue;
      const score = Number(s.raw_score);
      const decision = nextReview(await repo.reviewItem(userId, q.question_id), score, now());
      if (decision.action === 'upsert') await repo.upsertReview(userId, q.question_id, canonicalSkill(q), decision, score);
      else if (decision.action === 'drop') await repo.dropReview(userId, q.question_id);
    }
  }

  async function buildResults(test) {
    const [scores, answers, events] = await Promise.all([repo.getScores(test.id), repo.getAnswers(test.id), repo.eventSummary(test.id)]);
    const bySkill = new Map();
    for (const s of scores) {
      const key = String(s.skill || '').toLowerCase().trim();
      if (!bySkill.has(key)) bySkill.set(key, { skill: s.skill, rows: [] });
      bySkill.get(key).rows.push(s);
    }
    const per_skill = [...bySkill.values()].map(({ skill, rows }) => {
      const avg = Math.round((rows.reduce((a, r) => a + Number(r.raw_score), 0) / rows.length) * 10) / 10;
      return {
        skill,
        score: avg,
        avg_score: avg,
        question_count: rows.length,
        reasoning: rows.find((r) => r.reasoning)?.reasoning ?? null,
        questions: rows.map((r) => ({
          index: r.question_index,
          type: r.question_type,
          score: Number(r.raw_score),
          reasoning: r.reasoning,
          key_points_covered: r.key_points_covered,
          key_points_missed: r.key_points_missed,
        })),
      };
    });

    const overall10 = scores.length ? scores.reduce((a, s) => a + Number(s.raw_score), 0) / scores.length : 0;
    return {
      test_id: test.id,
      mode: test.mode,
      status: test.status,
      resume_id: test.resume_id,
      jd_id: test.jd_id,
      overall_score: Math.round(overall10 * 10),
      overall_score_10: Math.round(overall10 * 10) / 10,
      score: Math.round(overall10 * 10),
      per_skill,
      question_count: scores.length,
      answers_scored: scores.map((s) => ({
        question_index: s.question_index,
        user_answer: answers.get(s.question_index)?.user_answer ?? null,
        is_correct: Number(s.raw_score) >= 6 ? true : Number(s.raw_score) >= 4 ? null : false,
        score: Number(s.raw_score) / 10,
      })),
      question_scores: scores.map((s) => ({
        question_index: s.question_index,
        skill: s.skill,
        type: s.question_type,
        score: Number(s.raw_score),
        feedback: s.feedback,
        criteria: s.criteria,
        graded_by: s.graded_by,
        low_confidence: s.low_confidence,
      })),
      integrity: test.mode === 'exam' ? events : undefined,
      created_at: test.created_at,
      completed_at: test.completed_at,
    };
  }

  /** Grade everything outstanding and finalise. Safe to call again after a failure. */
  async function submit(userId, testId) {
    const test = await loadOwned(userId, testId);
    if (test.status === 'completed') return { already_completed: true, test_id: test.id };

    const scored = new Set((await repo.getScores(test.id)).map((s) => s.question_index));
    const todo = test.questions.map((q) => q.index).filter((i) => !scored.has(i));

    // A grading failure aborts the submit: the test stays open so it can be retried. No fabricated scores.
    await mapLimit(todo, GRADING_CONCURRENCY, (i) => gradeOne(test, i, userId));

    const scores = await repo.getScores(test.id);
    const overall10 = scores.length ? scores.reduce((a, s) => a + Number(s.raw_score), 0) / scores.length : 0;
    const finalised = await repo.complete(test.id, overall10);
    if (!finalised) return { already_completed: true, test_id: test.id };

    await applySpacedRepetition(userId, test, scores).catch((err) => log.warn?.({ err: err.message }, 'spaced-repetition update failed'));
    const done = await repo.findForUser(test.id, userId);
    return { ...(await buildResults(done)), message: 'Assessment graded' };
  }

  async function results(userId, testId) {
    const test = await loadOwned(userId, testId);
    if (test.status === 'in_progress') throw new AppError(409, 'TEST_IN_PROGRESS', 'This assessment is not finished yet.');
    return buildResults(test);
  }

  return {
    create, get, saveAnswer, check, next, logEvent, submit, results,
    reviewSummary: (userId) => repo.reviewSummary(userId),
    modes: describeModes,
    // exposed for tests
    _view: view,
  };
}

module.exports = { createAssessmentService, canonicalSkill };
