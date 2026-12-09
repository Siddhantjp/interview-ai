'use strict';

/**
 * Adaptive question selection. After every answer we re-estimate the user's level in each
 * skill (graph evidence + what they have just shown us) and ask about the skill where one
 * more answer teaches us the most: important to the target role, uncertain, and with a level
 * near the pass/fail boundary. Difficulty tracks the estimate and the last result.
 *
 * Pure functions over a graph context, so the policy is testable without a database.
 */

const { estimateMastery } = require('../graph/mastery');

const IMPORTANCE_WEIGHT = { must_have: 3, nice_to_have: 1 };
const OTHER_WEIGHT = 0.3;
const CONFIDENT_UNCERTAINTY = 0.35;
const CANDIDATES = 8;
const MIN_FOCUS_SCORE = 0.2;

const weightOf = (s) => (s.required ? IMPORTANCE_WEIGHT[s.importance] ?? 1 : OTHER_WEIGHT);

/** The graph's evidence about a skill plus the scores shown during this assessment. */
function estimateWith(skillNode, inTestScores, now) {
  return estimateMastery(
    {
      claimed: skillNode.claimed,
      claimedYears: skillNode.claimedYears,
      selfLevel: skillNode.selfLevel,
      demonstrated: [
        ...skillNode.demonstrated,
        ...inTestScores.map((score) => ({ score, questionCount: 1, at: now })),
      ],
    },
    now
  );
}

const ORDER = ['easy', 'medium', 'hard'];
const shift = (d, by) => ORDER[Math.max(0, Math.min(2, ORDER.indexOf(d) + by))];

/** Difficulty from the current estimate, nudged by the last result on this skill. */
function chooseDifficulty(level, lastScore = null) {
  let d = level == null ? 'medium' : level < 3.5 ? 'easy' : level < 6.5 ? 'medium' : 'hard';
  if (lastScore != null) {
    if (lastScore >= 8) d = shift(d, +1);
    else if (lastScore <= 3) d = shift(d, -1);
  }
  return d;
}

/**
 * @param {object} p
 * @param {object} p.ctx       stamped graph context
 * @param {Array<{ name:string, score:number }>} p.answered graded answers so far (canonical skill names)
 * @param {Date} [p.now]
 * @returns {{ slot: object|null, estimates: Array, confident: boolean }}
 */
function nextSlot({ ctx, answered, now = new Date() }) {
  const answeredNames = new Set(answered.map((a) => a.name));
  const candidates = ctx.focus.filter((f) => f.score >= MIN_FOCUS_SCORE || answeredNames.has(f.name)).slice(0, CANDIDATES);

  const estimates = candidates.map((c) => {
    const node = ctx.skills.get(c.name);
    const mine = answered.filter((a) => a.name === c.name);
    const est = estimateWith(node, mine.map((a) => a.score), now);
    const weight = weightOf(node);
    const nearBoundary = 1 - Math.abs((est.level ?? 5) - 5) / 10;
    return {
      name: c.name,
      display: c.display,
      weight,
      level: est.level,
      uncertainty: est.uncertainty,
      utility: weight * est.uncertainty * nearBoundary,
      asked: mine.length,
      lastScore: mine.length ? mine[mine.length - 1].score : null,
      focus: c,
    };
  });

  // Confident when every skill that matters to the target has a tight estimate
  const mattering = estimates.filter((e) => e.weight >= 1).sort((a, b) => b.utility - a.utility).slice(0, 3);
  const confident = mattering.length > 0 && mattering.every((e) => e.uncertainty < CONFIDENT_UNCERTAINTY);

  const best = [...estimates].sort((a, b) => b.utility - a.utility || a.name.localeCompare(b.name))[0];
  if (!best) return { slot: null, estimates, confident: true };

  // First question on a skill is a cheap multiple-choice diagnostic; afterwards alternate with applied answers.
  const type = best.asked % 2 === 0 ? 'multiple_choice' : 'short_answer';
  const difficulty = chooseDifficulty(best.level, best.lastScore);
  const f = best.focus;

  return {
    confident,
    estimates,
    slot: {
      skill: f.display,
      name: f.name,
      type,
      difficulty,
      hint:
        best.asked === 0
          ? f.reason
          : `Adaptive follow-up: current estimate ${best.level == null ? 'unknown' : best.level + '/10'}, last result ${best.lastScore}/10`,
      basis: {
        skill: f.name,
        importance: f.importance,
        status: f.status,
        mastery_before: best.level,
        uncertainty: best.uncertainty,
        reason: best.asked === 0 ? f.reason : `adaptive: estimate ${best.level}/10 after ${best.asked} answer${best.asked === 1 ? '' : 's'}`,
        weak_prerequisites: f.weakPrerequisites || [],
        adaptive: true,
      },
    },
  };
}

/**
 * Stop when we have asked enough and are confident about the skills that matter,
 * or when we hit the cap / run out of useful questions.
 */
function shouldStop({ answeredCount, servedCount, maxCount, minAnswered, confident, hasSlot }) {
  if (servedCount >= maxCount) return { stop: true, reason: 'limit' };
  if (!hasSlot) return { stop: true, reason: 'exhausted' };
  if (answeredCount >= minAnswered && confident) return { stop: true, reason: 'confident' };
  return { stop: false };
}

module.exports = { nextSlot, shouldStop, chooseDifficulty, estimateWith, CONFIDENT_UNCERTAINTY };
