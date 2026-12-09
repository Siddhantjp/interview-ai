'use strict';

/**
 * Interview policy (pure functions):
 *   - composite scoring of an answer from the evaluator's dimensions
 *   - the FOLLOW-UP PLANNER: probe or move on?
 *   - the phase transitions
 *   - aggregation of every evaluated answer into the final results
 *
 * The planner is deterministic code rather than another LLM call: it is cheaper, faster, and its
 * behaviour can be tested exactly.
 */

const { QUESTION_PHASES } = require('./panel');

const WEIGHTS = {
  technical: { correctness: 0.45, depth: 0.25, relevance: 0.1, clarity: 0.1, structure: 0.1 },
  behavioural: { structure: 0.3, depth: 0.3, relevance: 0.2, correctness: 0.1, clarity: 0.1 },
  role_fit: { relevance: 0.25, depth: 0.25, correctness: 0.2, structure: 0.15, clarity: 0.15 },
  warmup: { relevance: 0.35, clarity: 0.3, depth: 0.2, structure: 0.15 },
};

/** Weight of each category in the overall interview score (re-normalised over those present). */
const CATEGORY_WEIGHTS = { technical: 0.4, behavioural: 0.25, role_fit: 0.2, communication: 0.15 };

const MAX_PROBES_PER_TOPIC = 1;

const round1 = (n) => Math.round(n * 10) / 10;
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

function composite(phase, scores) {
  const w = WEIGHTS[phase];
  if (!w || !scores) return null;
  let total = 0;
  let weight = 0;
  for (const [dim, wt] of Object.entries(w)) {
    if (typeof scores[dim] === 'number') {
      total += scores[dim] * wt;
      weight += wt;
    }
  }
  return weight ? round1(total / weight) : null;
}

/** Should the same panelist ask a follow-up instead of moving on? */
function shouldProbe({ phase, evaluation, probesUsed, quotaLeft }) {
  if (!evaluation || evaluation.status !== 'ok') return false; // no signal: don't guess
  if (quotaLeft <= 0 || probesUsed >= MAX_PROBES_PER_TOPIC) return false;
  const s = evaluation.scores || {};
  const f = evaluation.flags || {};
  if (f.off_topic || f.evasive) return true;
  if (typeof s.depth === 'number' && s.depth < 5) return true;
  if (phase === 'technical' && typeof s.correctness === 'number' && s.correctness < 5) return true;
  if (phase === 'behavioural' && typeof s.structure === 'number' && s.structure < 4) return true;
  return false;
}

/** Index of the next phase that will actually ask something (skips empty quotas). */
function nextPhaseIndex(plan, from) {
  for (let i = from + 1; i < plan.length; i++) {
    if (QUESTION_PHASES.includes(plan[i].key) && plan[i].quota === 0) continue;
    return i;
  }
  return plan.length - 1;
}

/**
 * What happens after the candidate answers?
 * @param {{ plan:Array, state:{phase_index:number, asked:number, probes:number}, evaluation:object|null }} p
 * @returns {{ action:'probe'|'new_topic'|'invite'|'reply_to_candidate'|'close', phaseIndex:number }}
 */
function decideNext({ plan, state, evaluation }) {
  const i = state.phase_index;
  const phase = plan[i];

  if (phase.key === 'candidate_questions') return { action: 'reply_to_candidate', phaseIndex: i };
  if (phase.key === 'close') return { action: 'close', phaseIndex: i };

  if (QUESTION_PHASES.includes(phase.key)) {
    const quotaLeft = phase.quota - state.asked;
    if (shouldProbe({ phase: phase.key, evaluation, probesUsed: state.probes, quotaLeft })) return { action: 'probe', phaseIndex: i };
    if (quotaLeft > 0) return { action: 'new_topic', phaseIndex: i };
  }

  // phase complete (or the intro answered): move to the next phase
  const n = nextPhaseIndex(plan, i);
  const next = plan[n];
  if (next.key === 'candidate_questions') return { action: 'invite', phaseIndex: n };
  if (next.key === 'close') return { action: 'close', phaseIndex: n };
  return { action: 'new_topic', phaseIndex: n };
}

/** Apply a decision to the orchestrator state (pure). `asked` counts questions asked in the phase, probes included. */
function applyDecision(state, d) {
  switch (d.action) {
    case 'probe':
      return { ...state, asked: state.asked + 1, probes: state.probes + 1 };
    case 'new_topic':
      return d.phaseIndex === state.phase_index
        ? { ...state, asked: state.asked + 1, probes: 0 }
        : { ...state, phase_index: d.phaseIndex, asked: 1, probes: 0 };
    case 'invite':
    case 'close':
      return { ...state, phase_index: d.phaseIndex, asked: 0, probes: 0 };
    default:
      return state; // reply_to_candidate: stays in candidate_questions until the close
  }
}

// ── Aggregation ───────────────────────────────────────────────────────────────

const AVG_KEYS = ['confidence', 'clarity', 'specificity'];

/**
 * Rank observations across ALL answers by accumulated weight, so something that keeps coming up
 * outranks a one-off. `weigh` says how much each answer counts for the observation.
 */
const topWeighted = (evals, pick, weigh, n = 5) => {
  const weights = new Map();
  for (const e of evals) {
    for (const item of pick(e) || []) {
      const key = String(item || '').trim();
      if (key) weights.set(key, (weights.get(key) || 0) + weigh(e));
    }
  }
  return [...weights].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n).map(([text]) => text);
};

/**
 * @param {Array<object>} evals evaluated candidate answers:
 *   { idx, phase, topic, status, composite, scores, signals, strengths, gaps, evidence, flags }
 */
function aggregate(evals) {
  const ok = evals.filter((e) => e.status === 'ok' && e.composite != null);
  const byPhase = (phase) => ok.filter((e) => e.phase === phase);
  const avgComposite = (rows) => (rows.length ? round1(mean(rows.map((r) => Number(r.composite)))) : null);

  // Communication across every answer that has text signals (scored phases + intro)
  const withSignals = evals.filter((e) => e.signals?.scores && !e.signals.empty);
  const comm = {};
  for (const k of AVG_KEYS) {
    const vals = withSignals.map((e) => e.signals.scores[k]).filter((v) => typeof v === 'number');
    comm[k] = vals.length ? round1(mean(vals)) : null;
  }
  const structure = ok.map((e) => e.scores?.structure).filter((v) => typeof v === 'number');
  comm.structure = structure.length ? round1(mean(structure)) : null;
  const ownership = withSignals.filter((e) => e.phase === 'behavioural').map((e) => e.signals.scores.ownership).filter((v) => typeof v === 'number');
  comm.ownership = ownership.length ? round1(mean(ownership)) : null;
  comm.hedges_per_100 = withSignals.length ? round1(mean(withSignals.map((e) => e.signals.hedges_per_100 ?? 0))) : null;
  comm.fillers_per_100 = withSignals.length ? round1(mean(withSignals.map((e) => e.signals.fillers_per_100 ?? 0))) : null;
  comm.answers_analysed = withSignals.length;

  // Overall communication = confidence, clarity (blended with the evaluator's), structure
  const commParts = [comm.confidence, comm.clarity, comm.structure].filter((v) => v != null);
  const communication = commParts.length ? round1(mean(commParts)) : null;

  // Trend: second half of the interview vs the first (are they settling in?)
  const scored = ok.slice().sort((a, b) => a.idx - b.idx);
  const half = Math.floor(scored.length / 2);
  const trend = scored.length >= 4 ? round1(mean(scored.slice(half).map((e) => e.composite)) - mean(scored.slice(0, half).map((e) => e.composite))) : null;

  const dimensions = {
    technical: avgComposite(byPhase('technical')),
    behavioural: avgComposite(byPhase('behavioural')),
    role_fit: avgComposite(byPhase('role_fit')),
    warmup: avgComposite(byPhase('warmup')),
    communication,
  };

  // Overall: weighted over the categories actually assessed
  let total = 0;
  let weight = 0;
  for (const [cat, w] of Object.entries(CATEGORY_WEIGHTS)) {
    if (dimensions[cat] != null) {
      total += dimensions[cat] * w;
      weight += w;
    }
  }
  const overall = weight ? round1(total / weight) : null;

  // Per-skill (technical answers) and per-competency (behavioural answers)
  const group = (rows, key) => {
    const m = new Map();
    for (const r of rows) {
      const k = r.topic?.[key];
      if (!k) continue;
      if (!m.has(k)) m.set(k, { name: k, display: r.topic.display || k, scores: [] });
      m.get(k).scores.push(Number(r.composite));
    }
    return [...m.values()].map((g) => ({ name: g.name, display: g.display, score: round1(mean(g.scores)), answers: g.scores.length }));
  };
  const perSkill = group(byPhase('technical').filter((e) => e.topic?.kind === 'skill'), 'name');
  const competencies = group(byPhase('behavioural'), 'name');

  return {
    overall,
    dimensions,
    communication: comm,
    trend,
    per_skill: perSkill,
    competencies,
    strengths: topWeighted(ok, (e) => e.strengths, (e) => Number(e.composite)), // good answers count more
    improvements: topWeighted(ok, (e) => e.gaps, (e) => 11 - Number(e.composite)), // weak answers count more
    answers_evaluated: ok.length,
    answers_unscored: evals.filter((e) => e.status !== 'ok').length,
  };
}

module.exports = { composite, shouldProbe, decideNext, applyDecision, nextPhaseIndex, aggregate, WEIGHTS, CATEGORY_WEIGHTS, MAX_PROBES_PER_TOPIC };
