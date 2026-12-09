'use strict';

/**
 * Learning from real use: every finished test feeds the question bank with evidence, and every
 * report or batch of attempts re-judges the questions it touches.
 *
 * Reads that span users (all attempts and reports for a question) run as the system, because
 * row-level security otherwise shows a request only its own user's rows.
 */

const { assess } = require('./policy');

function createCalibrationService({ repo, runAsSystem = (fn) => fn(), log = console }) {
  /** Fold a finished test into the evidence and re-judge the questions it touched. */
  async function recordAttempts(testId) {
    const { userId, attempts } = await repo.attemptsForTest(testId);
    if (!userId || attempts.length === 0) return { recorded: 0, decisions: [] };
    const inserted = await repo.insertAttempts(userId, testId, attempts);
    const decisions = await recalibrate(inserted);
    return { recorded: inserted.length, decisions };
  }

  /** Re-judge these questions from all the evidence. */
  function recalibrate(ids) {
    return runAsSystem(async () => {
      const evidence = await repo.evidenceFor([...new Set(ids)]);
      const out = [];
      for (const e of evidence) {
        const decision = assess(e);
        const changed = await repo.applyDecision(e, decision);
        if (changed) log.info?.({ question: e.id, from: e.current.status, to: decision.status, reason: decision.reason }, 'question status changed');
        out.push({ id: e.id, changed, ...decision });
      }
      return out;
    });
  }

  /** Re-judge everything that has new evidence since it was last judged (housekeeping). */
  async function recalibrateStale() {
    const ids = await runAsSystem(() => repo.staleIds());
    if (ids.length === 0) return { checked: 0, changed: 0 };
    const decisions = await recalibrate(ids);
    return { checked: decisions.length, changed: decisions.filter((d) => d.changed).length };
  }

  /** A moderator's decision. */
  function moderate({ id, action, note, actor }) {
    const status = { retire: 'retired', restore: 'active', flag: 'flagged' }[action];
    if (!status) throw new Error(`unknown moderation action "${action}"`);
    return runAsSystem(() => repo.moderate(id, status, note, actor));
  }

  /** Hand a question back to the automatic rules. */
  const release = (id) => runAsSystem(() => repo.unlock(id));

  return {
    recordAttempts, recalibrate, recalibrateStale, moderate, release,
    list: (status, limit) => runAsSystem(() => repo.listByStatus(status, limit)),
    history: (id) => runAsSystem(() => repo.history(id)),
    drift: () => runAsSystem(() => repo.difficultyDrift()),
  };
}

module.exports = { createCalibrationService };
