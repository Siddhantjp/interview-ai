'use strict';

/**
 * Pure onboarding logic: which skills to ask the user to rate, and which
 * discrepancies in the knowledge graph deserve a clarifying follow-up question.
 * Everything here is derived from a graph context — nothing is hard-coded per user.
 */

const MAX_SKILLS_TO_RATE = 15;
const MAX_FOLLOWUPS = 3;

/** Skills worth asking about: the target role's requirements first, then notable resume claims. */
function selectSkillsToRate(ctx, saved = new Map(), max = MAX_SKILLS_TO_RATE) {
  const byScore = ctx.focus;
  const required = byScore.filter((f) => f.required);
  const claimedExtras = byScore.filter((f) => !f.required && ctx.skills.get(f.name)?.claimed);
  const picked = [...required, ...claimedExtras].slice(0, max);

  return picked.map((f) => {
    const s = ctx.skills.get(f.name);
    let hint;
    if (f.required) hint = f.importance === 'must_have' ? 'Must-have for this role' : 'Nice-to-have for this role';
    else hint = 'On your resume';
    if (s.claimed && s.claimedYears != null) hint += ` · you list ${s.claimedYears} yr${s.claimedYears === 1 ? '' : 's'}`;
    else if (s.claimed && f.required) hint += ' · listed on your resume'; // "On your resume" already says it
    return {
      name: f.name,
      display: f.display,
      importance: f.importance,
      required: f.required,
      status: f.status,
      hint,
      rating: saved.get(f.name) ?? null,
    };
  });
}

/**
 * Mismatches between what the graph holds from different sources — exactly the
 * things worth asking the user about. Highest-value first; at most one per skill.
 */
function findDiscrepancies(ctx, max = MAX_FOLLOWUPS) {
  const found = [];
  for (const s of ctx.skills.values()) {
    const must = s.importance === 'must_have';
    const w = s.required ? (must ? 3 : 1.5) : 1;
    let d = null;

    if (s.claimed && s.selfLevel != null && s.selfLevel <= 2 && (s.claimedYears >= 2 || s.required)) {
      d = {
        kind: 'overclaim_vs_self',
        weight: 3 * w,
        facts: `Resume lists ${s.display}${s.claimedYears != null ? ` (${s.claimedYears} years)` : ''}, but the candidate rated themselves ${s.selfLevel}/5.`,
        template: `Your resume mentions ${s.display}, but you rated yourself ${s.selfLevel}/5. How much hands-on experience do you really have with it?`,
      };
    } else if (!s.claimed && s.selfLevel != null && s.selfLevel >= 4) {
      d = {
        kind: 'confident_no_evidence',
        weight: 2 * w,
        facts: `Candidate rated themselves ${s.selfLevel}/5 in ${s.display}, but it appears nowhere on their resume.`,
        template: `You rated yourself ${s.selfLevel}/5 in ${s.display}, but it isn't on your resume. Where have you used it?`,
      };
    } else if (must && s.status === 'missing' && (s.selfLevel == null || s.selfLevel <= 1)) {
      d = {
        kind: 'missing_must_have',
        weight: 2.5 * w,
        facts: `${s.display} is a must-have for the target role but there is no evidence of it.`,
        template: `${s.display} is a must-have for this role and isn't on your profile. Have you used anything similar, or are you starting from scratch?`,
      };
    } else if (s.required && s.weakPrerequisites.length) {
      const p = s.weakPrerequisites[0];
      d = {
        kind: 'weak_foundation',
        weight: 1.5 * w,
        facts: `${s.display} builds on ${p.display}, where the candidate looks weak.`,
        template: `${s.display} builds on ${p.display}. How comfortable are you with the ${p.display} fundamentals?`,
      };
    }

    if (d) found.push({ id: `${d.kind}:${s.name}`, skill: s.name, display: s.display, ...d });
  }
  found.sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id));
  return found.slice(0, max);
}

module.exports = { selectSkillsToRate, findDiscrepancies, MAX_SKILLS_TO_RATE, MAX_FOLLOWUPS };
