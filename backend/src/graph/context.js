'use strict';

/**
 * Build a "graph context" — the single, structured answer to
 * "what does the knowledge graph say about this user (relative to their target role)?"
 *
 * Pure function of the rows fetched from Neo4j (see queries.js), so it is fully
 * unit-testable. Everything that asks a question or writes a report consumes this.
 */

const { estimateMastery } = require('./mastery');

const IMPORTANCE_WEIGHT = { must_have: 3, nice_to_have: 1 };
const NON_REQUIRED_WEIGHT = 0.3;
const WEAK_PREREQ_LEVEL = 4;

const STATUS = {
  VERIFIED_STRONG: 'verified_strong', // assessed, level >= 7
  VERIFIED_OK: 'verified_ok', //         assessed, 5 <= level < 7
  VERIFIED_WEAK: 'verified_weak', //     assessed, level < 5
  CLAIMED_UNVERIFIED: 'claimed_unverified', // on resume, never assessed
  SELF_REPORTED: 'self_reported', //     only the user's own rating
  DOUBTFUL_CLAIM: 'doubtful_claim', //   on resume but user rates themselves <= 2
  MISSING: 'missing', //                 no evidence at all
};

/** How much more we need to learn about a skill, by status (0–1). */
const NEED = {
  [STATUS.MISSING]: 1,
  [STATUS.VERIFIED_WEAK]: 0.9,
  [STATUS.DOUBTFUL_CLAIM]: 0.8,
  [STATUS.CLAIMED_UNVERIFIED]: 0.6,
  [STATUS.SELF_REPORTED]: 0.55,
  [STATUS.VERIFIED_OK]: 0.3,
  [STATUS.VERIFIED_STRONG]: 0.1,
};

function classify(skill) {
  const { mastery } = skill;
  if (skill.demonstrated.length > 0) {
    if (mastery.level >= 7) return STATUS.VERIFIED_STRONG;
    if (mastery.level >= 5) return STATUS.VERIFIED_OK;
    return STATUS.VERIFIED_WEAK;
  }
  if (skill.claimed && skill.selfLevel != null && skill.selfLevel <= 2) return STATUS.DOUBTFUL_CLAIM;
  if (skill.claimed) return STATUS.CLAIMED_UNVERIFIED;
  if (skill.selfLevel != null) return STATUS.SELF_REPORTED;
  return STATUS.MISSING;
}

function suggestedDifficulty(skill) {
  if (skill.status === STATUS.MISSING || skill.status === STATUS.DOUBTFUL_CLAIM) return 'easy';
  if (skill.mastery.level == null) return 'medium';
  if (skill.mastery.level < 4) return 'easy';
  if (skill.mastery.level < 7) return 'medium';
  return 'hard';
}

function explain(skill) {
  const lvl = skill.mastery.level;
  const req = skill.required ? (skill.importance === 'must_have' ? 'must-have' : 'nice-to-have') : null;
  const base = {
    [STATUS.MISSING]: req ? `${req} requirement with no evidence on your profile` : 'no evidence yet',
    [STATUS.VERIFIED_WEAK]: `weak assessment result (${lvl}/10)`,
    [STATUS.DOUBTFUL_CLAIM]: 'on your resume, but you rated yourself low',
    [STATUS.CLAIMED_UNVERIFIED]: 'claimed on your resume but not yet verified',
    [STATUS.SELF_REPORTED]: 'based on your self-rating only; not yet verified',
    [STATUS.VERIFIED_OK]: `solid result (${lvl}/10); worth deepening`,
    [STATUS.VERIFIED_STRONG]: `strong result (${lvl}/10)`,
  }[skill.status];
  const prereq = skill.weakPrerequisites.length
    ? `; foundations to review: ${skill.weakPrerequisites.map((p) => p.display).join(', ')}`
    : '';
  return base + prereq;
}

/**
 * @param {object} p
 * @param {string} p.userId
 * @param {{ jdId: string, roleTitle?: string, seniority?: string }|null} p.target
 * @param {object} p.rows  { user, required, claimed, selfRated, demonstrated, evidence, prerequisites }
 * @param {Date} [p.now]
 */
function buildContext({ userId, target, rows, now = new Date() }) {
  const skills = new Map();
  const ensure = (name, display, category) => {
    if (!skills.has(name)) {
      skills.set(name, {
        name,
        display: display || name,
        category: category || null,
        required: false,
        importance: null,
        claimed: false,
        claimedYears: null,
        selfLevel: null,
        demonstrated: [],
        evidence: [],
        prerequisites: [],
        weakPrerequisites: [],
      });
    }
    const s = skills.get(name);
    if (display && s.display === name) s.display = display;
    if (category && !s.category) s.category = category;
    return s;
  };

  for (const r of rows.required || []) {
    const s = ensure(r.name, r.display, r.category);
    s.required = true;
    // If duplicated, the stricter requirement wins
    if (s.importance !== 'must_have') s.importance = r.importance || 'nice_to_have';
  }
  for (const c of rows.claimed || []) {
    const s = ensure(c.name, c.display, c.category);
    s.claimed = true;
    if (c.years != null && (s.claimedYears == null || c.years > s.claimedYears)) s.claimedYears = c.years;
  }
  for (const r of rows.selfRated || []) {
    ensure(r.name, r.display).selfLevel = r.level;
  }
  for (const d of rows.demonstrated || []) {
    ensure(d.name, d.display).demonstrated.push({ score: d.score, questionCount: d.questionCount, at: d.at });
  }
  for (const e of rows.evidence || []) {
    const s = skills.get(e.name);
    if (s && s.evidence.length < 3) {
      s.evidence.push({ kind: e.kind === 'Role' ? 'role' : 'project', label: e.label, company: e.company || null });
    }
  }

  // Mastery + status for everything we know about
  for (const s of skills.values()) {
    s.demonstrated.sort((a, b) => new Date(b.at) - new Date(a.at));
    s.mastery = estimateMastery(
      { claimed: s.claimed, claimedYears: s.claimedYears, selfLevel: s.selfLevel, demonstrated: s.demonstrated },
      now
    );
    s.status = classify(s);
  }

  // Prerequisites: attach, and flag the ones the user is known to be weak at
  const levelOf = (name) => skills.get(name)?.mastery.level ?? null;
  const statusOf = (name) => skills.get(name)?.status ?? STATUS.MISSING;
  for (const p of rows.prerequisites || []) {
    const s = skills.get(p.skill);
    if (!s) continue;
    const entry = { name: p.prereq, display: p.prereqDisplay || p.prereq, level: levelOf(p.prereq), status: statusOf(p.prereq) };
    s.prerequisites.push(entry);
    if (entry.level != null && entry.level < WEAK_PREREQ_LEVEL) s.weakPrerequisites.push(entry);
  }

  // Focus ranking: what should we ask / teach about next?
  const focus = [];
  for (const s of skills.values()) {
    const weight = s.required ? IMPORTANCE_WEIGHT[s.importance] ?? 1 : NON_REQUIRED_WEIGHT;
    const score = weight * NEED[s.status] * (0.6 + 0.4 * s.mastery.uncertainty) + (s.weakPrerequisites.length ? 0.5 : 0);
    s.focusScore = Math.round(score * 100) / 100;
    focus.push({
      name: s.name,
      display: s.display,
      importance: s.importance,
      required: s.required,
      status: s.status,
      level: s.mastery.level,
      uncertainty: s.mastery.uncertainty,
      score: s.focusScore,
      difficulty: suggestedDifficulty(s),
      reason: explain(s),
      weakPrerequisites: s.weakPrerequisites.map((p) => p.name),
    });
  }
  focus.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));

  // Summary relative to the target role
  const required = [...skills.values()].filter((s) => s.required);
  const covered = required.filter((s) => s.status !== STATUS.MISSING);
  const verified = required.filter((s) => s.status.startsWith('verified'));
  const mustHave = required.filter((s) => s.importance === 'must_have');
  const pct = (n, d) => (d === 0 ? null : Math.round((n / d) * 100));

  const summary = {
    required_total: required.length,
    required_covered: covered.length,
    required_verified: verified.length,
    coverage_pct: pct(covered.length, required.length),
    verified_pct: pct(verified.length, required.length),
    must_have_coverage_pct: pct(mustHave.filter((s) => s.status !== STATUS.MISSING).length, mustHave.length),
    strengths: [...skills.values()].filter((s) => s.status === STATUS.VERIFIED_STRONG).map((s) => s.display).slice(0, 8),
    weaknesses: focus
      .filter((f) => f.required && (f.status === STATUS.MISSING || f.status === STATUS.VERIFIED_WEAK))
      .map((f) => f.display)
      .slice(0, 8),
  };

  return {
    userId,
    generatedAt: now.toISOString(),
    user: rows.user || {},
    target: target ? { jdId: target.jdId, roleTitle: target.roleTitle || null, seniority: target.seniority || null } : null,
    skills,
    focus,
    summary,
  };
}

/** Compact, prompt-friendly rendering of the top-N focus skills. */
function forPrompt(ctx, limit = 12) {
  const lines = ctx.focus.slice(0, limit).map((f) => {
    const lvl = f.level == null ? 'unknown' : `${f.level}/10`;
    const imp = f.required ? (f.importance === 'must_have' ? 'must-have' : 'nice-to-have') : 'extra';
    return `- ${f.display} [${imp}] status=${f.status} level=${lvl}: ${f.reason}`;
  });
  return lines.join('\n');
}

/** Small, stable representation stored in the audit table. */
function toSnapshot(ctx) {
  return {
    target: ctx.target,
    summary: ctx.summary,
    skill_count: ctx.skills.size,
    focus: ctx.focus.slice(0, 12).map((f) => ({ name: f.name, status: f.status, level: f.level, score: f.score, reason: f.reason })),
    skills: [...ctx.skills.values()]
      .slice(0, 80)
      .map((s) => ({ name: s.name, status: s.status, level: s.mastery.level })),
  };
}

module.exports = { buildContext, forPrompt, toSnapshot, classify, STATUS, WEAK_PREREQ_LEVEL };
