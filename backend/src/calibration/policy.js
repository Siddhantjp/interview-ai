'use strict';

/**
 * Decides, from how people actually did, whether a bank question is still good and how hard it
 * really is. Pure: numbers in, decision out, so every rule is explicit and testable.
 *
 * Two separate questions are kept apart on purpose:
 *   - Is the question BAD (wrong key, ambiguous, off topic)?  -> flag or retire it.
 *   - Is the question HARDER or EASIER than its label?        -> recalibrate it; it is not a defect.
 *
 * Difficulty is measured relative to the people who met the question: each attempt is compared
 * with that person's own average on the other questions of the same test. A hard question served
 * only to strong candidates therefore still reads as hard.
 */

const PASS_SCORE = 6; // a score of 6/10 or more counts as a pass

// ── difficulty calibration ──────────────────────────────────────────────────────
const PRIOR_GAP = { easy: 0.12, medium: 0, hard: -0.12 }; // expected score gap (0-1 scale) for each label
const PRIOR_STRENGTH = 8; //   the label counts as this many observations
const VOTE_GAP = 0.15; //      one "too easy" / "too hard" report counts as one observation this far off
const MAX_VOTES = 3;
const MIN_ATTEMPTS_TO_CALIBRATE = 10;
const BAND = 0.07; //          |gap| beyond this means easier/harder than medium
const HYSTERESIS = 0.03; //    leaving a band needs this much extra, so labels do not flip-flop

// ── quality (flagging) ──────────────────────────────────────────────────────────
const MIN_ATTEMPTS_FOR_STATS = 12;
const MIN_ATTEMPTS_FOR_DISCRIMINATION = 20;
const NOBODY_PASSES = 0.08;
const NEGATIVE_DISCRIMINATION = -0.1;
const WEAK_DISCRIMINATION = 0.15;
const RESTORE_MIN_ATTEMPTS = 25;
const RESTORE_DISCRIMINATION = 0.1;
const RESTORE_PASS_RANGE = [0.1, 0.97];
const REPORT_RESTORE_MIN_ATTEMPTS = 30;
const REPORT_RESTORE_DISCRIMINATION = 0.2;
const REPORT_RESTORE_MAX_RATE = 0.05; // reports per exposure

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const round = (n, dp) => Math.round(n * 10 ** dp) / 10 ** dp;

function labelForGap(gap, current) {
  const easyAt = current === 'easy' ? BAND - HYSTERESIS : BAND + (current ? HYSTERESIS : 0);
  const hardAt = current === 'hard' ? -(BAND - HYSTERESIS) : -(BAND + (current ? HYSTERESIS : 0));
  if (gap >= easyAt) return 'easy';
  if (gap <= hardAt) return 'hard';
  return 'medium';
}

/**
 * Observed difficulty, or null while there is too little evidence.
 * @param {{ label: string, attempts: number, meanGap: number|null, reports: object, currentCalibrated?: string|null }} i
 */
function calibrate({ label, attempts, meanGap, reports = {}, currentCalibrated = null }) {
  if (meanGap == null || attempts < MIN_ATTEMPTS_TO_CALIBRATE) return { difficulty: null, gap: null };
  const votes = clamp((reports.too_easy || 0) - (reports.too_hard || 0), -MAX_VOTES, MAX_VOTES);
  const gap = (attempts * meanGap + PRIOR_STRENGTH * (PRIOR_GAP[label] ?? 0) + votes * VOTE_GAP) / (attempts + PRIOR_STRENGTH);
  return { difficulty: labelForGap(gap, currentCalibrated || label), gap: round(gap, 4) };
}

/** What the reports alone say, or null. */
function fromReports(r = {}) {
  if ((r.incorrect || 0) >= 3) return { status: 'retired', reason: `${r.incorrect} different users reported the answer as incorrect` };
  if ((r.incorrect || 0) + (r.ambiguous || 0) >= 2) return { status: 'flagged', reason: `${(r.incorrect || 0) + (r.ambiguous || 0)} users reported it as incorrect or ambiguous` };
  if ((r.off_topic || 0) >= 2) return { status: 'flagged', reason: `${r.off_topic} users reported it as off topic` };
  const defects = (r.incorrect || 0) + (r.ambiguous || 0) + (r.off_topic || 0) + (r.other || 0);
  if (defects >= 3) return { status: 'flagged', reason: `${defects} users reported a problem with it` };
  return null;
}

/** What the answer statistics alone say, or null. */
function fromStats({ attempts, passRate, discrimination }) {
  if (attempts < MIN_ATTEMPTS_FOR_STATS) return null;
  if (passRate != null && passRate <= NOBODY_PASSES && (discrimination == null || discrimination < WEAK_DISCRIMINATION)) {
    return { status: 'flagged', reason: `almost nobody passes it (${Math.round(passRate * 100)}% of ${attempts} attempts), including strong candidates; the key or wording may be wrong` };
  }
  if (discrimination != null && attempts >= MIN_ATTEMPTS_FOR_DISCRIMINATION && discrimination <= NEGATIVE_DISCRIMINATION) {
    return { status: 'flagged', reason: `stronger candidates do worse on it than weaker ones (correlation ${discrimination.toFixed(2)}); it is probably misleading` };
  }
  return null;
}

/**
 * @param {object} i
 * @param {string} i.label                   original difficulty label
 * @param {{status:string, source:string|null, locked:boolean, calibrated:string|null}} i.current
 * @param {number} i.attempts                counted attempts (graded with confidence, answered)
 * @param {number|null} i.passRate           0-1
 * @param {number|null} i.meanGap            average of (score/10 - expected from the person's other answers)
 * @param {number|null} i.discrimination     correlation of the question's score with the rest of the test
 * @param {object} i.reports                 distinct reporters by reason: incorrect, ambiguous, off_topic, too_easy, too_hard, other
 * @param {number} i.exposures               how many users have been served it
 * @returns {{ status: string, source: string|null, reason: string|null, calibrated: string|null, gap: number|null, notes: string[] }}
 */
function assess(i) {
  const { current } = i;
  const cal = calibrate({ label: i.label, attempts: i.attempts, meanGap: i.meanGap, reports: i.reports, currentCalibrated: current.calibrated });
  const notes = [];
  if (i.attempts >= MIN_ATTEMPTS_FOR_DISCRIMINATION && i.passRate != null && i.passRate >= 0.97) notes.push('nearly everyone passes it, so it tells us little');

  const base = { calibrated: cal.difficulty, gap: cal.gap, notes };

  // A moderator's decision is final until a moderator changes it. Statistics still update.
  if (current.locked) return { ...base, status: current.status, source: current.source, reason: null };

  let byReports = fromReports(i.reports);
  const byStats = fromStats(i);

  const inRange = i.passRate != null && i.passRate > RESTORE_PASS_RANGE[0] && i.passRate < RESTORE_PASS_RANGE[1];
  const defectReports = Object.entries(i.reports || {}).filter(([k]) => !['too_easy', 'too_hard'].includes(k)).reduce((a, [, v]) => a + v, 0);
  const reportRate = i.exposures > 0 ? defectReports / i.exposures : 1;
  // Reports that the answer data clearly contradicts do not, by themselves, keep a question out.
  // (Three "incorrect" reports still retire it: a wrong answer key does real harm, so a moderator must overrule that.)
  const reportsContradicted =
    i.attempts >= REPORT_RESTORE_MIN_ATTEMPTS && inRange && (i.discrimination ?? -1) >= REPORT_RESTORE_DISCRIMINATION && reportRate <= REPORT_RESTORE_MAX_RATE;
  if (byReports && byReports.status === 'flagged' && reportsContradicted) byReports = null;

  const verdict = byReports || byStats;
  if (verdict) {
    // Never downgrade: a retired question stays retired.
    if (current.status === 'retired') return { ...base, status: 'retired', source: current.source, reason: null };
    return { ...base, status: verdict.status, source: byReports ? 'reports' : 'stats', reason: verdict.reason };
  }

  // Nothing is wrong now. Decide whether an earlier flag can be lifted.
  if (current.status === 'flagged') {
    if (current.source === 'stats' && i.attempts >= RESTORE_MIN_ATTEMPTS && inRange && (i.discrimination ?? -1) > RESTORE_DISCRIMINATION) {
      return { ...base, status: 'active', source: 'stats', reason: 'the statistics are healthy now' };
    }
    if (current.source === 'reports' && reportsContradicted) {
      return { ...base, status: 'active', source: 'stats', reason: 'the reports are not borne out by how people answered it' };
    }
  }
  return { ...base, status: current.status, source: current.source, reason: null };
}

module.exports = {
  assess, calibrate, fromReports, fromStats, labelForGap, PASS_SCORE,
  MIN_ATTEMPTS_TO_CALIBRATE, MIN_ATTEMPTS_FOR_STATS, BAND,
};
