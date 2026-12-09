'use strict';

/**
 * Assessment modes — one engine, different rules.
 *
 *   quiz      short, 1-2 skills, instant feedback after each answer
 *   test      the standard gap-driven test; feedback at the end
 *   exam      the longest, strictest format; no feedback until the end; focus/paste signals logged
 *   adaptive  difficulty and topic follow performance; stops when the graph is confident
 *   review    spaced repetition of questions the user previously missed; instant feedback
 *
 * Assessments are never timed: nothing in this engine imposes a clock.
 */

const { AppError } = require('../lib/errors');

const MODES = Object.freeze({
  quiz: {
    label: 'Quick quiz',
    description: 'A short, focused quiz on 1-2 skills with instant feedback after every answer.',
    count: { min: 3, default: 5, max: 10 },
    maxSkills: 2,
    feedback: 'instant',
  },
  test: {
    label: 'Skill test',
    description: 'A balanced assessment across the skills your target role needs most. Results at the end.',
    count: { min: 10, default: 10, max: 20 },
    feedback: 'end',
  },
  exam: {
    label: 'Exam',
    description: 'A longer, full-length assessment under interview conditions. No feedback until you finish, and no clock.',
    count: { min: 12, default: 15, max: 25 },
    feedback: 'end',
  },
  adaptive: {
    label: 'Adaptive',
    description: 'Questions get harder or easier as you answer, and focus where we are least sure of your level.',
    count: { min: 5, default: 12, max: 20 },
    feedback: 'end',
    adaptive: true,
    minAnswered: 5,
  },
  review: {
    label: 'Review',
    description: 'Revisit questions you missed, on a schedule that makes them stick.',
    count: { min: 3, default: 8, max: 15 },
    feedback: 'instant',
    spaced: true,
  },
});

const MODE_NAMES = Object.keys(MODES);

/**
 * Validate and normalise a request into a concrete config.
 * @returns {{ mode:string, count:number, skills:string[]|null, feedback:'instant'|'end', adaptive:boolean, spaced:boolean, maxSkills:number|null }}
 */
function resolveConfig(mode = 'test', { count, skills } = {}) {
  const m = MODES[mode];
  if (!m) throw new AppError(422, 'UNKNOWN_MODE', `Unknown assessment mode "${mode}". Choose one of: ${MODE_NAMES.join(', ')}.`);

  const n = count == null ? m.count.default : Number(count);
  if (!Number.isInteger(n) || n < m.count.min || n > m.count.max) {
    throw new AppError(422, 'INVALID_COUNT', `${m.label} needs between ${m.count.min} and ${m.count.max} questions.`);
  }

  let chosen = null;
  if (skills && skills.length) {
    chosen = [...new Set(skills.map((s) => String(s).trim().toLowerCase()).filter(Boolean))];
    if (m.maxSkills && chosen.length > m.maxSkills) {
      throw new AppError(422, 'TOO_MANY_SKILLS', `${m.label} covers at most ${m.maxSkills} skills.`);
    }
  }

  return {
    mode,
    count: n,
    skills: chosen,
    feedback: m.feedback,
    adaptive: Boolean(m.adaptive),
    spaced: Boolean(m.spaced),
    maxSkills: m.maxSkills ?? null,
    minAnswered: m.minAnswered ?? null,
  };
}

/** Public description of the modes (for the UI). */
const describeModes = () =>
  MODE_NAMES.map((id) => ({
    id,
    label: MODES[id].label,
    description: MODES[id].description,
    count: MODES[id].count,
    feedback: MODES[id].feedback,
  }));

module.exports = { MODES, MODE_NAMES, resolveConfig, describeModes };
