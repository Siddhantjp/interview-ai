'use strict';

/**
 * The question bank: given the plan the KNOWLEDGE GRAPH produced (skill, difficulty, format
 * per slot), supply a vetted question for each slot.
 *
 *   1. Reuse a bank question the user hasn't seen (instant, free, battle-tested).
 *   2. Otherwise create one: retrieve passages → write from them → verify independently
 *      → store with citations. Only verified, grounded questions are stored as grounded.
 *   3. If nothing could be grounded: in "prefer" mode fall back to an unverified question
 *      from model knowledge (clearly flagged); in "strict" mode the slot is dropped.
 *
 * This is a question-generating module, so it requires a stamped graph context.
 */

const crypto = require('crypto');
const { AppError } = require('../lib/errors');

const DIFFICULTY_FOCUS = {
  easy: 'core concepts and definitions',
  medium: 'how it works and common usage',
  hard: 'internals, trade-offs and common pitfalls',
};

function shuffled(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * Run `fn` over `items` with at most `limit` in flight. After the first failure no new item is
 * started, and the call only returns (by throwing that first error) once everything already in
 * flight has settled, so nothing keeps running unseen in the background.
 */
async function mapLimit(items, limit, fn) {
  let next = 0;
  let failed = false;
  let firstError;
  const worker = async () => {
    while (!failed && next < items.length) {
      const i = next++;
      try {
        await fn(items[i], i);
      } catch (err) {
        if (!failed) {
          failed = true;
          firstError = err;
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (failed) throw firstError;
}

function createQuestionBank({ questions, retriever, writer, assertGraphContext, config, log = console }) {
  const { grounding = 'prefer', verify = true, concurrency = 3, minQuestions = 3, model = null, attempts = 2, jdContext = null } = config;
  const strict = grounding === 'strict';

  const citations = (chunks, indices) => {
    const seen = new Map();
    for (const i of indices) {
      const c = chunks[i];
      if (c && !seen.has(c.url)) {
        seen.set(c.url, { title: `${c.source_title}: ${c.document_title}`, url: c.url, license: c.license, attribution: c.attribution });
      }
    }
    return [...seen.values()];
  };

  /**
   * Create (and store) a question for a slot. Returns { question, created } or null if none could be made.
   * `fallback`: an ungrounded bank question already reserved for this slot; used (prefer mode) only when
   * grounding fails, before writing a fresh ungrounded question.
   */
  async function createForSlot({ slot, ctx, userId, accept = async () => true, fallback = null }) {
    const node = ctx.skills.get(slot.name);
    const widen = [...new Set([...(slot.basis.weak_prerequisites || []), ...(node?.prerequisites || []).map((p) => p.name)])];

    let chunks = [];
    const context = jdContext ? await jdContext(ctx, slot).catch(() => null) : null;
    try {
      ({ chunks } = await retriever.retrieve({ query: `${slot.skill}: ${DIFFICULTY_FOCUS[slot.difficulty]}`, skills: [slot.name], widen, context }));
    } catch (err) {
      if (strict) throw err;
      log.warn?.({ err: err.message, skill: slot.name }, 'retrieval failed; falling back to ungrounded question');
    }

    if (chunks.length > 0) {
      for (let attempt = 1; attempt <= attempts; attempt++) {
        let written;
        try {
          written = await writer.writeGrounded({ slot, chunks, userId });
        } catch (err) {
          if (err instanceof AppError && err.code === 'LLM_INVALID_OUTPUT') continue;
          throw err;
        }

        let check = { ok: true, blindSolve: 'skipped' };
        if (verify) {
          check = await writer.verify({ question: written, type: slot.type, chunks, userId, skill: slot.skill });
          if (!check.ok) {
            log.info?.({ skill: slot.name, issue: check.issue, attempt }, 'grounded question rejected by verifier');
            continue;
          }
        }

        const cited = written.sources.length ? written.sources : chunks.map((_, i) => i);
        const stored = await questions.insert({
          skill: slot.name,
          type: slot.type,
          difficulty: slot.difficulty,
          questionText: written.question_text,
          options: written.options,
          correctAnswer: written.correct_answer,
          explanation: written.explanation,
          keyPoints: written.key_points,
          grounded: true,
          sourceChunkIds: [...new Set(cited.map((i) => chunks[i]?.id).filter(Boolean))],
          sources: citations(chunks, cited),
          verification: verify ? { faithful: true, blind_solve: check.blindSolve, checked_at: new Date().toISOString() } : null,
          promptVersion: writer.PROMPT_VERSION,
          model,
        });
        // Identical wording may already exist (or be taken by another slot): try again rather than drop the slot.
        if (await accept(stored.question)) return stored;
      }
    }

    if (strict) return null;

    // Prefer-mode fallback: an ungrounded question already in the bank, else a new one (unverified, flagged).
    if (fallback) return { question: fallback, created: false };
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const stored = await writeUngroundedQuestion(slot, userId);
      if (await accept(stored.question)) return stored;
    }
    return null;
  }

  async function writeUngroundedQuestion(slot, userId) {
    const written = await writer.writeUngrounded({ slot, userId });
    return questions.insert({
      skill: slot.name,
      type: slot.type,
      difficulty: slot.difficulty,
      questionText: written.question_text,
      options: written.options,
      correctAnswer: written.correct_answer,
      explanation: written.explanation,
      keyPoints: written.key_points,
      grounded: false,
      sourceChunkIds: [],
      sources: [],
      verification: null,
      promptVersion: 'ungrounded-q-v1',
      model,
    });
  }

  /**
   * @param {object} p
   * @param {string} p.userId
   * @param {object} p.ctx   stamped graph context (see graph/service.js)
   * @param {Array}  p.plan  from graph/planner.planQuestions
   * @returns {Promise<Array<{ slot, question, from: 'bank'|'generated' }>>} plan order; unfillable slots omitted
   */
  async function getQuestionsForPlan({ userId, ctx, plan }) {
    assertGraphContext(ctx, { userId, purposes: ['question.generate'] });

    const used = [];
    const picked = new Array(plan.length).fill(null);

    // A candidate is usable if it is active, unseen by this user, and not already taken by another slot.
    // The "taken" check and the reservation happen in the same tick, so concurrent slots cannot both claim it.
    const accept = async (row) => {
      if (row.status !== 'active') return false;
      if (await questions.hasSeen(userId, row.id)) return false;
      if (used.includes(row.id)) return false;
      used.push(row.id);
      return true;
    };

    // 1. Bank (sequential, so two slots never take the same question). Grounded hits are served as they are.
    //    An ungrounded hit is only reserved: the slot first tries to write a grounded question (the corpus may
    //    have grown since it was written) and falls back to the reserved one if grounding fails.
    const fallbacks = new Array(plan.length).fill(null);
    for (let i = 0; i < plan.length; i++) {
      const s = plan[i];
      const [hit] = await questions.findCandidates({
        skill: s.name, type: s.type, difficulty: s.difficulty, userId, groundedOnly: strict, exclude: used, limit: 1,
      });
      if (hit?.grounded) picked[i] = { question: hit, from: 'bank' };
      else if (hit) fallbacks[i] = hit;
      if (hit) used.push(hit.id);
    }

    // 2. Create the rest (bounded parallelism)
    const missing = picked.map((p, i) => (p ? -1 : i)).filter((i) => i >= 0);
    const failures = [];
    await mapLimit(missing, concurrency, async (i) => {
      try {
        const made = await createForSlot({ slot: plan[i], ctx, userId, accept, fallback: fallbacks[i] });
        if (made) picked[i] = { question: made.question, from: made.created ? 'generated' : 'bank' };
      } catch (err) {
        // A model or retrieval failure must not lose a usable bank question.
        if (fallbacks[i]) {
          picked[i] = { question: fallbacks[i], from: 'bank' };
          return;
        }
        failures.push(err);
        log.warn?.({ err: err.message, skill: plan[i].name }, 'could not create a question for a slot');
      }
    });

    const results = plan.map((slot, i) => picked[i] && { slot, ...picked[i] }).filter(Boolean);
    if (results.length < Math.min(minQuestions, plan.length)) {
      if (failures.length) throw failures[0];
      throw new AppError(
        422,
        'NO_GROUNDING',
        strict
          ? 'We do not have enough reference material for these topics yet. Please try again later.'
          : 'We could not prepare enough questions for these topics. Please try again.'
      );
    }
    return results;
  }

  /** What the client sees: no answer, shuffled options, and the citations. */
  function present(question, slot, index) {
    return {
      index,
      question_id: question.id,
      skill: slot.skill,
      type: question.type,
      question_text: question.question_text,
      options: question.type === 'multiple_choice' ? shuffled(question.options) : null,
      difficulty: question.difficulty,
      graph_basis: slot.basis,
      grounded: question.grounded,
      sources: question.sources,
    };
  }

  const answerKey = (question, slot, index) => ({ index, skill: slot.skill, type: question.type, correct_answer: question.correct_answer });

  return { getQuestionsForPlan, createForSlot, present, answerKey, grounding };
}

module.exports = { createQuestionBank, mapLimit, DIFFICULTY_FOCUS };
