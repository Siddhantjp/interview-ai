'use strict';

/**
 * Spaced repetition (SM-2 flavoured). Only questions the user MISSED enter the schedule.
 * A miss resets the item to 1 day; each success stretches the gap (3d, 7d, then × ease);
 * once the gap reaches 60 days the item has been learned and leaves the schedule.
 */

const PASS_SCORE = 6; // out of 10
const GRADUATE_DAYS = 60;
const DAY_MS = 86_400_000;

/**
 * @param {{ interval_days:number, ease:number, repetitions:number }|null} item current schedule entry, if any
 * @param {number} score 0-10 for this attempt
 * @param {Date} now
 * @returns {{ action:'none' } | { action:'drop' } | { action:'upsert', interval_days:number, ease:number, repetitions:number, due_at:Date }}
 */
function nextReview(item, score, now = new Date()) {
  const passed = score >= PASS_SCORE;

  if (!passed) {
    const ease = Math.max(1.3, (item ? Number(item.ease) : 2.5) - 0.2);
    return { action: 'upsert', interval_days: 1, ease, repetitions: 0, due_at: new Date(now.getTime() + DAY_MS) };
  }
  if (!item) return { action: 'none' }; // got it right and was never struggling: nothing to schedule

  const repetitions = Number(item.repetitions) + 1;
  const ease = Number(item.ease) + (score >= 9 ? 0.1 : 0);
  const interval = repetitions === 1 ? 3 : repetitions === 2 ? 7 : Math.round(Number(item.interval_days) * ease);
  if (interval >= GRADUATE_DAYS) return { action: 'drop' };
  return { action: 'upsert', interval_days: interval, ease, repetitions, due_at: new Date(now.getTime() + interval * DAY_MS) };
}

module.exports = { nextReview, PASS_SCORE, GRADUATE_DAYS };
