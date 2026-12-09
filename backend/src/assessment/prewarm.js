'use strict';

/**
 * Question pre-generation ("prewarm").
 *
 * Writing a grounded question takes several model calls, and on Groq's free tier (8k tokens a minute)
 * a fresh 10-question test can take minutes and drop slots to the rate limit. So once a user has
 * finished onboarding (or added a job description), a background job writes the questions their
 * first standard test will ask, one slot at a time, and stores them in the bank. When the user then
 * starts that test, every slot is served from the bank with no model calls.
 *
 * It follows the knowledge-graph rule like any other question writer: it consults the graph, and
 * the graph's planner (the same one the test uses, so the plans match) decides what is written.
 * It never reserves or exposes questions: it only fills the bank.
 */

const { planQuestions } = require('../graph/planner');
const { resolveConfig } = require('./modes');

const RETRY_WAIT_MS = 60_000; // Groq's per-minute window: after a failure, wait it out once and retry

function createPrewarmer({ graph, bank, questions, log = console, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), retryWaitMs = RETRY_WAIT_MS }) {
  /** Consult the graph and make exactly the plan a default standard test would make (see service.create). */
  async function planFor(userId, jdId) {
    const ctx = await graph.consultGraph({ userId, purpose: 'question.generate', jdId });
    graph.assertGraphContext(ctx, { userId, purposes: ['question.generate'] });
    const cfg = resolveConfig('test');
    const plan = planQuestions(ctx, { count: cfg.count, maxSkills: cfg.maxSkills, perSkillCap: 3 });
    return { ctx, plan };
  }

  /** The best unseen bank question for a slot, not counting ones already taken (`used`). */
  async function bankHit(slot, userId, used) {
    const [hit] = await questions.findCandidates({
      skill: slot.name, type: slot.type, difficulty: slot.difficulty, userId, groundedOnly: bank.grounding === 'strict', exclude: used, limit: 1,
    });
    return hit || null;
  }

  /** How many slots of the user's next standard test still need a grounded question written. */
  async function missing({ userId, jdId }) {
    const { plan } = await planFor(userId, jdId);
    const used = [];
    let n = 0;
    for (const slot of plan) {
      const hit = await bankHit(slot, userId, used);
      if (hit) used.push(hit.id);
      if (!hit?.grounded) n += 1;
    }
    return n;
  }

  /**
   * @param {object} p
   * @param {string} p.userId
   * @param {string} p.jdId
   * @param {(done:number, total:number) => Promise<void>} [p.progress]
   * @returns {Promise<{ planned:number, ready:number, already:number, generated:number, ungrounded:number, failed:number }>}
   */
  async function prewarm({ userId, jdId, progress = async () => {} }) {
    const { ctx, plan } = await planFor(userId, jdId);

    const used = [];
    const accept = async (row) => {
      if (row.status !== 'active' || used.includes(row.id)) return false;
      if (await questions.hasSeen(userId, row.id)) return false;
      used.push(row.id);
      return true;
    };

    const summary = { planned: plan.length, ready: 0, already: 0, generated: 0, ungrounded: 0, failed: 0 };
    await progress(0, plan.length);

    // One slot at a time: a background job has no one waiting, so it stays well inside the rate limit.
    for (let i = 0; i < plan.length; i++) {
      const slot = plan[i];
      const hit = await bankHit(slot, userId, used);
      if (hit?.grounded) {
        used.push(hit.id);
        summary.already += 1;
        summary.ready += 1;
      } else {
        // As in the test itself: an ungrounded bank question is kept as the fallback, but a grounded one is tried first.
        if (hit) used.push(hit.id);
        const made = await fill(slot, ctx, userId, accept, hit);
        if (made) {
          summary.ready += 1;
          if (made.created) summary.generated += 1;
          else summary.already += 1;
          if (!made.question.grounded) summary.ungrounded += 1;
        } else {
          summary.failed += 1;
        }
      }
      await progress(i + 1, plan.length);
    }

    log.info?.({ userId, jdId, ...summary }, 'question prewarm finished');
    return summary;
  }

  async function fill(slot, ctx, userId, accept, fallback) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        return await bank.createForSlot({ slot, ctx, userId, accept, fallback });
      } catch (err) {
        if (err?.code === 'LLM_BUDGET_EXCEEDED') throw err; // the user's allowance is spent: stop, don't burn retries
        log.warn?.({ err: err.message, skill: slot.name, attempt }, 'prewarm: could not write a question for a slot');
        if (attempt === 1) await sleep(retryWaitMs);
      }
    }
    return fallback ? { question: fallback, created: false } : null;
  }

  return { prewarm, missing };
}

module.exports = { createPrewarmer, RETRY_WAIT_MS };
