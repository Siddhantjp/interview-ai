'use strict';

/**
 * Mastery model: estimate how well a user knows a skill (0–10) and how sure we are.
 *
 * Three kinds of evidence, each a noisy observation of the same latent level:
 *   claimed      — resume says they have it            (weak, wide)
 *   self-rated   — user rated themselves 1–5            (moderate)
 *   demonstrated — assessment scores, recency-weighted  (strong, narrow)
 *
 * Observations are combined by precision weighting (inverse variance), so a
 * single resume claim never outweighs a real assessment result, and more /
 * fresher assessments shrink the uncertainty.
 */

const HALF_LIFE_DAYS = 60;
const MIN_RECENCY_WEIGHT = 0.15;
const DAY_MS = 86_400_000;

/** A resume claim alone never implies expertise: capped well below the top. */
function claimObservation(years) {
  let mean;
  if (years == null) mean = 4;
  else if (years < 1) mean = 3;
  else if (years < 2) mean = 4;
  else if (years < 3) mean = 5;
  else if (years < 5) mean = 5.5;
  else mean = 6.5;
  return { mean, sd: 2.5 };
}

/** Self-rating 1..5 → 1,3,5,7,9 on the 0–10 scale. */
function selfObservation(level) {
  return { mean: 1 + (level - 1) * 2, sd: 2 };
}

/** One assessment result; more questions → tighter; older → less weight. */
function demonstratedObservation(d, now) {
  const q = Math.max(1, Math.min(Number(d.questionCount) || 1, 6));
  const sd = Math.max(0.8, 2 / Math.sqrt(q));
  const ageDays = Math.max(0, (now - new Date(d.at)) / DAY_MS);
  const recency = Math.max(MIN_RECENCY_WEIGHT, Math.pow(0.5, ageDays / HALF_LIFE_DAYS));
  return { mean: Number(d.score), sd, weight: recency };
}

const round = (n, dp) => Math.round(n * 10 ** dp) / 10 ** dp;

/**
 * @param {object} e
 * @param {number|null} [e.claimedYears]   present (even null) means "claimed on resume" — use `claimed: true`
 * @param {boolean} [e.claimed]
 * @param {number|null} [e.selfLevel]      1..5
 * @param {Array<{score:number, questionCount?:number, at:string|Date}>} [e.demonstrated]
 * @param {Date} [now]
 * @returns {{ level: number|null, uncertainty: number, lastAssessedAt: Date|null }}
 */
function estimateMastery({ claimed = false, claimedYears = null, selfLevel = null, demonstrated = [] } = {}, now = new Date()) {
  const obs = [];
  if (claimed) obs.push({ ...claimObservation(claimedYears), weight: 1 });
  if (selfLevel != null) obs.push({ ...selfObservation(selfLevel), weight: 1 });
  for (const d of demonstrated) {
    if (Number.isFinite(Number(d.score))) obs.push(demonstratedObservation(d, now));
  }

  if (obs.length === 0) return { level: null, uncertainty: 1, lastAssessedAt: null };

  let precision = 0;
  let weighted = 0;
  for (const o of obs) {
    const p = o.weight / (o.sd * o.sd);
    precision += p;
    weighted += p * o.mean;
  }
  const level = Math.max(0, Math.min(10, weighted / precision));
  const sigma = 1 / Math.sqrt(precision);

  const times = demonstrated.map((d) => new Date(d.at)).filter((t) => !Number.isNaN(t.getTime()));
  return {
    level: round(level, 1),
    uncertainty: round(Math.min(1, sigma / 3), 2),
    lastAssessedAt: times.length ? new Date(Math.max(...times)) : null,
  };
}

module.exports = { estimateMastery, HALF_LIFE_DAYS };
