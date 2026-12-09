'use strict';

/**
 * The learning plan, built deterministically from the knowledge graph (pure, no I/O).
 *
 * What to study and in what order comes from the graph's focus ranking and its prerequisite
 * edges; how much fits comes from the hours the user told us they have. An LLM may comment on
 * the plan, but it never decides what is in it.
 */

const DEFAULT_WEEKS = 12;
const DEFAULT_WEEKLY_HOURS = 6;
const PHASES = 3;
const TARGET_LEVEL = 7;
const HOURS_PER_LEVEL = 3;

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

function actionFor(row, level) {
  if (row.status === 'missing') return 'learn';
  if (row.status === 'verified_weak' || (level != null && level < 5)) return 'strengthen';
  if (row.status === 'verified_ok') return 'deepen';
  return 'verify'; // claimed / self-reported but never assessed
}

function hoursFor(action, level, importance) {
  if (action === 'verify') return 2;
  const gap = Math.max(1, TARGET_LEVEL - (level ?? 0));
  const base = gap * HOURS_PER_LEVEL;
  return clamp(Math.round(importance === 'must_have' ? base : base * 0.7), 2, 30);
}

const ACTION_TEXT = {
  learn: (d) => `Learn ${d} from the fundamentals`,
  strengthen: (d) => `Strengthen ${d} with focused practice`,
  deepen: (d) => `Deepen ${d} beyond the basics`,
  verify: (d) => `Prove ${d} with a practice test`,
};

/**
 * @param {object} ctx                        graph context
 * @param {object[]} rows                     requirementRows(ctx)
 * @param {{timeline_weeks?:number, weekly_hours?:number}|null} profile
 * @param {Map<string, {title:string,url:string}[]>} [resources]  skill name -> reading list
 */
function buildPlan(ctx, rows, profile, resources = new Map()) {
  const weeks = clamp(Number(profile?.timeline_weeks) || DEFAULT_WEEKS, PHASES, 52);
  const weeklyHours = clamp(Number(profile?.weekly_hours) || DEFAULT_WEEKLY_HOURS, 1, 80);
  const phaseWeeks = Math.ceil(weeks / PHASES);
  const capacity = phaseWeeks * weeklyHours;

  const byName = new Map(rows.map((r) => [r.name, r]));
  const ordered = [];
  const seen = new Set();

  const push = (name, via) => {
    if (seen.has(name)) return;
    seen.add(name);
    const node = ctx.skills.get(name);
    if (!node) return;
    const row = byName.get(name);
    const level = node.mastery.level;
    const importance = row?.importance || (node.required ? node.importance : 'foundation');
    const action = actionFor({ status: node.status }, level);
    ordered.push({
      skill: node.display,
      name,
      importance,
      action,
      title: ACTION_TEXT[action](node.display),
      current_level: level,
      target_level: action === 'verify' ? level : TARGET_LEVEL,
      hours: hoursFor(action, level, importance),
      reason: via ? `A foundation for ${via}` : ctx.focus.find((f) => f.name === name)?.reason || '',
      resources: (resources.get(name) || []).slice(0, 3),
    });
  };

  // Required skills that still need work, in the graph's own priority order; foundations go first.
  const candidates = ctx.focus.filter((f) => f.required && f.status !== 'verified_strong' && !(f.level != null && f.level >= TARGET_LEVEL && f.status !== 'claimed_unverified'));
  for (const f of candidates) {
    for (const prereq of f.weakPrerequisites) push(prereq, f.display);
    push(f.name, null);
  }

  // Greedy fill by phase, honouring the weekly hours the user has.
  const phases = Array.from({ length: PHASES }, (_, i) => ({
    phase: i + 1,
    weeks: `${i * phaseWeeks + 1}-${Math.min(weeks, (i + 1) * phaseWeeks)}`,
    capacity_hours: capacity,
    planned_hours: 0,
    items: [],
  }));
  const later = [];
  let p = 0;
  for (const item of ordered) {
    while (p < PHASES && phases[p].planned_hours > 0 && phases[p].planned_hours + item.hours > capacity) p += 1;
    if (p >= PHASES) {
      later.push(item);
      continue;
    }
    phases[p].items.push(item);
    phases[p].planned_hours += item.hours;
  }

  const total = ordered.reduce((a, i) => a + i.hours, 0);
  return {
    weeks,
    weekly_hours: weeklyHours,
    total_hours: total,
    fits_timeline: later.length === 0,
    phases: phases.filter((ph) => ph.items.length),
    later,
    note:
      later.length === 0
        ? `About ${total} hours of work, which fits in ${weeks} weeks at ${weeklyHours} hours a week.`
        : `About ${total} hours of work in total. At ${weeklyHours} hours a week for ${weeks} weeks, ${later.length} lower-priority item${later.length > 1 ? 's do' : ' does'} not fit; consider more time or a narrower target role.`,
  };
}

module.exports = { buildPlan, DEFAULT_WEEKS, DEFAULT_WEEKLY_HOURS, TARGET_LEVEL };
