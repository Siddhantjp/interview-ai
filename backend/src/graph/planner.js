'use strict';

/**
 * Question planner: the KNOWLEDGE GRAPH decides what gets asked.
 * Given a graph context it chooses which skills to probe, at what difficulty,
 * in what format, and records WHY (graph_basis). The LLM later only writes the
 * wording for each planned slot — it never chooses the topics.
 */

const { STATUS } = require('./context');

const MIN_FOCUS_SCORE = 0.2;
const MAX_SKILLS = 8;

/**
 * @param {object} ctx graph context (see context.js)
 * @param {object} [opts]
 * @param {number} [opts.count]
 * @param {string[]} [opts.skills]      restrict to these canonical skills (e.g. a quiz on chosen topics)
 * @param {number} [opts.maxSkills]     cap on distinct skills
 * @param {number} [opts.perSkillCap]   max questions per skill (default 3)
 * @returns {Array<{ skill:string, name:string, type:string, difficulty:string, hint:string, basis:object }>}
 */
function planQuestions(ctx, { count = 10, skills = null, maxSkills = null, perSkillCap = 3 } = {}) {
  const limit = maxSkills ?? Math.min(MAX_SKILLS, count);
  // Skills the user chose explicitly are always eligible; otherwise only those worth probing.
  const candidates = skills && skills.length
    ? ctx.focus.filter((f) => skills.includes(f.name)).slice(0, limit)
    : ctx.focus.filter((f) => f.score >= MIN_FOCUS_SCORE).slice(0, limit);
  if (candidates.length === 0) return [];

  // Round-robin allocation: everyone gets one question, strongest needs get a second, …
  const alloc = new Map(candidates.map((c) => [c.name, 0]));
  let remaining = count;
  while (remaining > 0) {
    let progressed = false;
    for (const c of candidates) {
      if (remaining === 0) break;
      if (alloc.get(c.name) < perSkillCap) {
        alloc.set(c.name, alloc.get(c.name) + 1);
        remaining -= 1;
        progressed = true;
      }
    }
    if (!progressed) break; // everyone is capped
  }

  const slots = [];
  for (const c of candidates) {
    const n = alloc.get(c.name);
    for (let i = 0; i < n; i++) {
      // Cheap diagnostic MCQ first for unknowns; applied reasoning for the rest.
      const diagnostic = i === 0 && (c.status === STATUS.MISSING || c.status === STATUS.CLAIMED_UNVERIFIED || c.status === STATUS.SELF_REPORTED);
      const difficulty = i % 2 === 0 ? c.difficulty : harder(c.difficulty);
      slots.push({
        skill: c.display,
        name: c.name,
        type: diagnostic ? 'multiple_choice' : 'short_answer',
        difficulty,
        hint: c.weakPrerequisites.length
          ? `Candidate is weak in foundations (${c.weakPrerequisites.join(', ')}); test the underlying concept.`
          : c.reason,
        basis: {
          skill: c.name,
          importance: c.importance,
          status: c.status,
          mastery_before: c.level,
          uncertainty: c.uncertainty,
          reason: c.reason,
          weak_prerequisites: c.weakPrerequisites,
        },
      });
    }
  }

  // Interleave so the same skill isn't asked back-to-back
  slots.sort((a, b) => slotRank(a, slots) - slotRank(b, slots));
  return slots.slice(0, count);
}

const order = ['easy', 'medium', 'hard'];
const harder = (d) => order[Math.min(order.indexOf(d) + 1, 2)];

function slotRank(slot, all) {
  // position of this slot among slots of the same skill, then by skill order of appearance
  const same = all.filter((s) => s.name === slot.name);
  return same.indexOf(slot) * 100 + all.findIndex((s) => s.name === slot.name);
}

module.exports = { planQuestions };
