'use strict';

/**
 * Role readiness, computed from the knowledge-graph context (pure, no I/O).
 *
 * The number is never written by an LLM. It is the importance-weighted average of the mastery
 * level of every skill the job description requires (missing skill = 0), optionally blended with
 * the mock-interview score for the behavioural / communication side that skills cannot capture.
 * Separately we report how much of that is VERIFIED by an assessment, so a high number built from
 * resume claims alone is labelled low-confidence.
 */

const IMPORTANCE_WEIGHT = { must_have: 3, nice_to_have: 1 };
const INTERVIEW_BLEND = 0.2;
const MUST_HAVE_FLOOR = 4; // any must-have below this caps the verdict

const round = (n, dp = 0) => Math.round(n * 10 ** dp) / 10 ** dp;

/** Per-requirement breakdown for every skill the role asks for. */
function requirementRows(ctx) {
  return [...ctx.skills.values()]
    .filter((s) => s.required)
    .map((s) => {
      const weight = IMPORTANCE_WEIGHT[s.importance] ?? 1;
      const level = s.mastery.level;
      const verified = s.demonstrated.length > 0;
      return {
        name: s.name,
        display: s.display,
        category: s.category,
        importance: s.importance || 'nice_to_have',
        weight,
        status: s.status,
        level, // null = no evidence
        effective: level ?? 0,
        verified,
        uncertainty: s.mastery.uncertainty,
        assessments: s.demonstrated.length,
        claimed_years: s.claimedYears,
        self_level: s.selfLevel,
        weak_prerequisites: s.weakPrerequisites.map((p) => p.display),
      };
    })
    .sort((a, b) => b.weight - a.weight || a.effective - b.effective || a.display.localeCompare(b.display));
}

function verdictFor(score, mustHaveGap) {
  let verdict;
  if (score >= 80) verdict = 'ready';
  else if (score >= 65) verdict = 'nearly_ready';
  else if (score >= 45) verdict = 'developing';
  else verdict = 'early_stage';
  // A role is not "ready" while a must-have is clearly missing.
  if (mustHaveGap && (verdict === 'ready' || verdict === 'nearly_ready')) verdict = 'developing';
  return verdict;
}

const VERDICT_LABEL = {
  ready: 'Ready to apply',
  nearly_ready: 'Nearly ready',
  developing: 'Developing',
  early_stage: 'Early stage',
};

/**
 * @param {object} ctx        graph context (consultGraph result)
 * @param {{ overall?: number|null }|null} interview   latest completed interview (0-10)
 */
function computeReadiness(ctx, interview = null) {
  const rows = requirementRows(ctx);
  const totalWeight = rows.reduce((a, r) => a + r.weight, 0);

  if (rows.length === 0 || totalWeight === 0) {
    return { score: null, skills_score: null, verdict: null, verdict_label: null, confidence: 'low', verified_share: 0, rows, must_have_gaps: [], notes: ['The job description lists no requirements we could use.'] };
  }

  const skillsScore = (rows.reduce((a, r) => a + r.weight * (r.effective / 10), 0) / totalWeight) * 100;
  const verifiedShare = rows.filter((r) => r.verified).reduce((a, r) => a + r.weight, 0) / totalWeight;

  const hasInterview = interview && interview.overall != null;
  const score = hasInterview ? skillsScore * (1 - INTERVIEW_BLEND) + Number(interview.overall) * 10 * INTERVIEW_BLEND : skillsScore;

  const mustHaveGaps = rows.filter((r) => r.importance === 'must_have' && r.effective < MUST_HAVE_FLOOR).map((r) => r.display);

  const confidence = verifiedShare >= 0.6 && hasInterview ? 'high' : verifiedShare >= 0.3 ? 'medium' : 'low';
  const notes = [];
  if (verifiedShare < 0.3) notes.push('Most of this score rests on your resume and self-ratings. Take quizzes or tests on the required skills to verify it.');
  if (!hasInterview) notes.push('You have not completed a mock interview yet, so communication and behavioural readiness are not reflected.');
  if (mustHaveGaps.length) notes.push(`Must-have skills below the minimum bar: ${mustHaveGaps.join(', ')}.`);

  const final = Math.max(0, Math.min(100, round(score)));
  const verdict = verdictFor(final, mustHaveGaps.length > 0);
  return {
    score: final,
    skills_score: round(skillsScore),
    interview_score: hasInterview ? round(Number(interview.overall) * 10) : null,
    verdict,
    verdict_label: VERDICT_LABEL[verdict],
    confidence,
    verified_share: round(verifiedShare * 100),
    rows,
    must_have_gaps: mustHaveGaps,
    notes,
  };
}

/** Strengths and gaps, ordered, with the reason for each. Derived from the same rows. */
function strengthsAndGaps(rows) {
  const strengths = rows
    .filter((r) => r.level != null && r.level >= 7 && (r.verified || r.level >= 7.5))
    .sort((a, b) => b.effective - a.effective)
    .slice(0, 8)
    .map((r) => ({ skill: r.display, level: r.level, verified: r.verified, importance: r.importance }));

  const gaps = rows
    .filter((r) => r.effective < 6)
    .sort((a, b) => b.weight * (6 - b.effective) - a.weight * (6 - a.effective))
    .slice(0, 10)
    .map((r) => ({
      skill: r.display,
      level: r.level,
      importance: r.importance,
      status: r.status,
      kind: r.status === 'missing' ? 'missing' : r.verified ? 'weak' : 'unverified',
      weak_prerequisites: r.weak_prerequisites,
    }));
  return { strengths, gaps };
}

module.exports = { computeReadiness, requirementRows, strengthsAndGaps, VERDICT_LABEL, MUST_HAVE_FLOOR };
