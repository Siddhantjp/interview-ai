import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const panel = require('../src/interview/panel.js');
const { analyze } = require('../src/interview/communication.js');
const policy = require('../src/interview/policy.js');

describe('interview plan', () => {
  it('splits any valid budget across phases, summing exactly to the budget', () => {
    for (let n = panel.LIMITS.min; n <= panel.LIMITS.max; n++) {
      const plan = panel.allocatePlan(n);
      const total = plan.reduce((a, p) => a + p.quota, 0);
      expect(total, `n=${n}`).toBe(n);
      for (const key of ['warmup', 'technical', 'behavioural', 'role_fit']) {
        expect(plan.find((p) => p.key === key).quota, `${key} at n=${n}`).toBeGreaterThanOrEqual(1);
      }
    }
  });

  it('runs the phases in order with one speaker each', () => {
    const plan = panel.allocatePlan(12);
    expect(plan.map((p) => p.key)).toEqual(['intro', 'warmup', 'technical', 'behavioural', 'role_fit', 'candidate_questions', 'close']);
    expect(plan.map((p) => p.speaker)).toEqual(['moderator', 'hr', 'technical', 'behavioural', 'hiring_manager', 'moderator', 'moderator']);
    const q = Object.fromEntries(plan.map((p) => [p.key, p.quota]));
    expect(q.technical).toBeGreaterThan(q.behavioural);
    expect(q.warmup).toBe(1);
  });

  it('rejects budgets outside the allowed range', () => {
    expect(() => panel.allocatePlan(5)).toThrow(/between 6 and 24/);
    expect(() => panel.allocatePlan(25)).toThrow(/between 6 and 24/);
    expect(() => panel.allocatePlan(10.5)).toThrow();
  });

  it('describes a panel of named interviewers', () => {
    const p = panel.describePanel();
    expect(p.map((x) => x.key)).toEqual(['moderator', 'hr', 'technical', 'behavioural', 'hiring_manager']);
    expect(p.every((x) => x.name && x.title)).toBe(true);
  });

  it('chooses behavioural competencies by seniority without repeating', () => {
    expect(panel.pickCompetency('senior').name).toBe('leadership');
    expect(panel.pickCompetency('entry').name).toBe('collaboration');
    const seen = [];
    for (let i = 0; i < 6; i++) seen.push(panel.pickCompetency('mid', seen).name);
    expect(new Set(seen).size).toBe(6);
    expect(panel.pickCompetency('mid', seen).name).toBeTruthy(); // wraps rather than failing
  });
});

describe('text communication signals', () => {
  const confident =
    'I led the migration to Postgres and I reduced p95 latency by 40% across 3 services. I decided to roll it out behind a feature flag, and I wrote the runbook myself.';
  const hedgy = 'I think maybe it could probably work, I guess, kind of, but I am not sure, perhaps it might be fine somewhat.';

  it('reads hedging as lower confidence and ownership as higher', () => {
    const a = analyze(confident);
    const b = analyze(hedgy);
    expect(a.scores.confidence).toBeGreaterThan(7);
    expect(b.scores.confidence).toBeLessThan(5);
    expect(b.hedges_per_100).toBeGreaterThan(15);
    expect(b.evidence.hedges).toEqual(expect.arrayContaining(['i think', 'maybe', 'kind of']));
    expect(a.evidence.assertive).toEqual(expect.arrayContaining(['i led', 'i reduced', 'i decided']));
  });

  it('measures specificity from numbers and technical terms', () => {
    const vague = 'It was a good project and we did a lot of things to make it better for everyone involved in the end.';
    expect(analyze(confident).scores.specificity).toBeGreaterThan(analyze(vague).scores.specificity);
    expect(analyze(confident).quantities).toBeGreaterThanOrEqual(2);
  });

  it('counts filler words', () => {
    const r = analyze("Um, so basically, you know, it's uh actually fine and honestly I mean it works for everything that we need today.");
    expect(r.evidence.fillers).toEqual(expect.arrayContaining(['um', 'basically', 'you know', 'uh', 'actually']));
    expect(r.scores.clarity).toBeLessThan(analyze(confident).scores.clarity);
  });

  it('separates "I" from "we" for ownership', () => {
    const we = analyze('We built it together. We shipped it last year. Our team decided on the design and we reviewed it as a group.');
    const me = analyze('I built the service. I shipped it last year. I decided on the design and I reviewed it with the team.');
    expect(me.scores.ownership).toBeGreaterThan(7);
    expect(we.scores.ownership).toBeLessThan(3);
  });

  it('does not over-read very short answers: scores stay near neutral', () => {
    const r = analyze('I think maybe.');
    expect(r.flags.very_short).toBe(true);
    expect(r.scores.confidence).toBeGreaterThan(4);
    expect(r.scores.confidence).toBeLessThan(6);
  });

  it('flags answers that look pasted or implausibly instant (informational)', () => {
    const long = 'word '.repeat(80);
    expect(analyze(long, { latencyMs: 1500 }).flags.instant).toBe(true);
    expect(analyze(long, { latencyMs: 90_000 }).flags.instant).toBe(false);
    expect(analyze(long, { client: { pasted_chars: long.length } }).flags.pasted).toBe(true);
    expect(analyze(long, { client: { pasted_chars: 10 } }).flags.pasted).toBe(false);
  });

  it('scores completeness against the expected length', () => {
    expect(analyze('Too short for a behavioural story.', { expectedWords: [90, 280] }).scores.completeness).toBeLessThan(2);
    expect(analyze('word '.repeat(120), { expectedWords: [90, 280] }).scores.completeness).toBe(10);
  });

  it('handles empty input and is deterministic', () => {
    expect(analyze('   ')).toMatchObject({ empty: true, word_count: 0 });
    expect(analyze(confident)).toEqual(analyze(confident));
  });
});

describe('composite scoring', () => {
  it('weights technical answers mostly on correctness', () => {
    const right = policy.composite('technical', { correctness: 9, depth: 6, relevance: 8, clarity: 7, structure: 7 });
    const wrong = policy.composite('technical', { correctness: 2, depth: 6, relevance: 8, clarity: 7, structure: 7 });
    expect(right).toBeGreaterThan(wrong + 2.5);
  });

  it('weights behavioural answers on structure and depth', () => {
    const structured = policy.composite('behavioural', { structure: 9, depth: 9, relevance: 6, correctness: 5, clarity: 6 });
    const rambling = policy.composite('behavioural', { structure: 2, depth: 3, relevance: 6, correctness: 5, clarity: 6 });
    expect(structured).toBeGreaterThan(rambling + 2.5);
  });

  it('re-normalises over the dimensions provided and rejects unknown phases', () => {
    expect(policy.composite('warmup', { relevance: 8, clarity: 8 })).toBe(8);
    expect(policy.composite('intro', { relevance: 8 })).toBeNull();
    expect(policy.composite('technical', null)).toBeNull();
  });
});

describe('follow-up planner', () => {
  const ev = (over = {}) => ({ status: 'ok', scores: { depth: 7, correctness: 7, structure: 7 }, flags: {}, ...over });
  const base = { phase: 'technical', probesUsed: 0, quotaLeft: 2 };

  it('probes shallow or wrong answers, evasive and off-topic ones', () => {
    expect(policy.shouldProbe({ ...base, evaluation: ev({ scores: { depth: 3, correctness: 7 } }) })).toBe(true);
    expect(policy.shouldProbe({ ...base, evaluation: ev({ scores: { depth: 7, correctness: 3 } }) })).toBe(true);
    expect(policy.shouldProbe({ ...base, evaluation: ev({ flags: { evasive: true } }) })).toBe(true);
    expect(policy.shouldProbe({ ...base, evaluation: ev({ flags: { off_topic: true } }) })).toBe(true);
    expect(policy.shouldProbe({ ...base, phase: 'behavioural', evaluation: ev({ scores: { depth: 7, structure: 2 } }) })).toBe(true);
  });

  it('moves on from good answers', () => {
    expect(policy.shouldProbe({ ...base, evaluation: ev() })).toBe(false);
  });

  it('never probes twice on a topic, without quota, or without a reliable evaluation', () => {
    const weak = ev({ scores: { depth: 1, correctness: 1 } });
    expect(policy.shouldProbe({ ...base, probesUsed: 1, evaluation: weak })).toBe(false);
    expect(policy.shouldProbe({ ...base, quotaLeft: 0, evaluation: weak })).toBe(false);
    expect(policy.shouldProbe({ ...base, evaluation: { status: 'pending' } })).toBe(false);
    expect(policy.shouldProbe({ ...base, evaluation: null })).toBe(false);
  });
});

describe('phase transitions', () => {
  /** Walk a whole interview, answering every question with the given evaluation. */
  function walk(maxQuestions, evaluation) {
    const plan = panel.allocatePlan(maxQuestions);
    let state = { phase_index: 0, asked: 0, probes: 0 }; // the moderator has just asked for an introduction
    const asked = { warmup: 0, technical: 0, behavioural: 0, role_fit: 0 };
    const intents = [];
    const phases = ['intro'];
    for (let guard = 0; guard < 100; guard++) {
      const d = policy.decideNext({ plan, state, evaluation });
      intents.push(d.action);
      const nextState = policy.applyDecision(state, d);
      const key = plan[nextState.phase_index].key;
      if (d.action === 'probe' || d.action === 'new_topic') asked[key] += 1;
      if (phases[phases.length - 1] !== key) phases.push(key);
      state = nextState;
      if (d.action === 'close') break;
      if (d.action === 'reply_to_candidate') {
        // the hiring manager replies, then the moderator closes
        const closeIdx = plan.findIndex((p) => p.key === 'close');
        state = policy.applyDecision(state, { action: 'close', phaseIndex: closeIdx });
        phases.push('close');
        intents.push('close');
        break;
      }
    }
    return { plan, asked, intents, phases };
  }

  const strong = { status: 'ok', scores: { depth: 9, correctness: 9, structure: 9 }, flags: {} };
  const weak = { status: 'ok', scores: { depth: 2, correctness: 2, structure: 2 }, flags: {} };

  it('asks exactly the planned number of questions per phase when answers are strong', () => {
    const { plan, asked, intents, phases } = walk(12, strong);
    for (const p of plan.filter((x) => x.quota > 0)) expect(asked[p.key], p.key).toBe(p.quota);
    expect(intents).not.toContain('probe');
    expect(phases).toEqual(['intro', 'warmup', 'technical', 'behavioural', 'role_fit', 'candidate_questions', 'close']);
  });

  it('probes weak answers once per topic, but never exceeds the phase quota', () => {
    const { plan, asked, intents } = walk(12, weak);
    for (const p of plan.filter((x) => x.quota > 0)) expect(asked[p.key], p.key).toBe(p.quota); // probes consume quota
    expect(intents.filter((i) => i === 'probe').length).toBeGreaterThan(0);
    // no two probes in a row (max one per topic)
    for (let i = 1; i < intents.length; i++) expect(intents[i] === 'probe' && intents[i - 1] === 'probe').toBe(false);
  });

  it('always reaches the candidate-questions phase and then closes', () => {
    for (const n of [6, 7, 12, 24]) {
      for (const evaluation of [strong, weak, null]) {
        const { intents, phases } = walk(n, evaluation);
        expect(intents[intents.length - 1], `n=${n}`).toBe('close');
        expect(phases).toContain('candidate_questions');
      }
    }
  });
});

describe('results aggregation', () => {
  const e = (idx, phase, composite, extra = {}) => ({
    idx, phase, composite, status: 'ok',
    scores: { structure: 6, ...(extra.scores || {}) },
    topic: extra.topic || null,
    strengths: extra.strengths || [], gaps: extra.gaps || [],
    signals: extra.signals ?? { scores: { confidence: 6, clarity: 7, specificity: 5 }, hedges_per_100: 2, fillers_per_100: 1 },
  });

  it('builds dimensions, per-skill and per-competency scores', () => {
    const r = policy.aggregate([
      e(1, 'warmup', 7),
      e(3, 'technical', 8, { topic: { kind: 'skill', name: 'react', display: 'React' }, strengths: ['clear mental model'], gaps: ['no mention of memoization'] }),
      e(5, 'technical', 6, { topic: { kind: 'skill', name: 'react', display: 'React' }, gaps: ['no mention of memoization'] }),
      e(7, 'technical', 4, { topic: { kind: 'skill', name: 'sql', display: 'SQL' }, gaps: ['missed indexes'] }),
      e(9, 'behavioural', 7, { topic: { kind: 'competency', name: 'ownership', display: 'ownership' } }),
      e(11, 'role_fit', 5),
    ]);
    expect(r.dimensions).toMatchObject({ technical: 6, behavioural: 7, role_fit: 5, warmup: 7 });
    expect(r.per_skill).toEqual([
      { name: 'react', display: 'React', score: 7, answers: 2 },
      { name: 'sql', display: 'SQL', score: 4, answers: 1 },
    ]);
    expect(r.competencies).toEqual([{ name: 'ownership', display: 'ownership', score: 7, answers: 1 }]);
    expect(r.improvements[0]).toBe('no mention of memoization'); // the most frequent gap
    expect(r.answers_evaluated).toBe(6);
  });

  it('weights the overall score and re-normalises when a category was not assessed', () => {
    const all = policy.aggregate([e(1, 'technical', 10), e(2, 'behavioural', 0), e(3, 'role_fit', 0)]);
    expect(all.overall).toBeGreaterThan(0);
    const techOnly = policy.aggregate([e(1, 'technical', 8)]);
    // technical (8) and communication (~6.3 from signals + structure) only → weighted by 0.4 and 0.15
    expect(techOnly.overall).toBeGreaterThan(6.5);
    expect(techOnly.overall).toBeLessThan(8);
    expect(policy.aggregate([]).overall).toBeNull();
  });

  it('summarises text-based communication and ignores unscored answers', () => {
    const r = policy.aggregate([
      e(1, 'technical', 8, { signals: { scores: { confidence: 8, clarity: 8, specificity: 6 }, hedges_per_100: 1, fillers_per_100: 0 } }),
      e(2, 'technical', 6, { signals: { scores: { confidence: 4, clarity: 6, specificity: 4 }, hedges_per_100: 5, fillers_per_100: 2 } }),
      { idx: 3, phase: 'technical', status: 'pending', composite: null, signals: { scores: { confidence: 6, clarity: 6, specificity: 5 } } },
    ]);
    expect(r.communication).toMatchObject({ confidence: 6, hedges_per_100: 2.0 });
    expect(r.answers_unscored).toBe(1);
    expect(r.answers_evaluated).toBe(2);
  });

  it('reports the trend between the first and second half', () => {
    const rising = policy.aggregate([e(1, 'technical', 4), e(2, 'technical', 5), e(3, 'technical', 8), e(4, 'technical', 9)]);
    expect(rising.trend).toBe(4);
    expect(policy.aggregate([e(1, 'technical', 4), e(2, 'technical', 5)]).trend).toBeNull(); // too few to say
  });
});

describe('panel names never clash with the candidate', () => {
  const { panelNamesFor, panelFor, PANEL } = require('../src/interview/panel.js');
  const { scripts } = require('../src/interview/agents.js');

  it('keeps the default names when there is no clash', () => {
    expect(panelNamesFor('Ada')).toEqual({ moderator: 'Morgan', hr: 'Priya', technical: 'Alex', behavioural: 'Sam', hiring_manager: 'Jordan' });
    expect(panelNamesFor(null).hr).toBe('Priya');
  });

  it('renames a panelist who shares the candidate\'s first name, everywhere it appears', () => {
    const names = panelNamesFor('priya');
    expect(names.hr).not.toBe('Priya');
    expect(new Set(Object.values(names)).size).toBe(5);
    const panel = panelFor(names);
    expect(panel.hr.persona).toContain(`You are ${names.hr},`);
    const opening = scripts.opening({ role: 'Backend Engineer', candidateName: 'Priya', panel });
    expect(opening.match(/Priya/g)).toHaveLength(1); // only the greeting
    expect(opening).toContain(`${names.hr} from HR`);
  });

  it('interviews started before names were stored keep the defaults', () => {
    expect(panelFor(undefined)).toBe(PANEL);
  });
});

describe('evaluator output schema', () => {
  const { EvaluationSchema } = require('../src/interview/agents.js');
  const base = { relevance: 6, correctness: 5, depth: 4, structure: 6, clarity: 7 };

  it('trims over-long free text instead of discarding a valid evaluation', () => {
    const long = 'I would start by clarifying the requirements and constraints. '.repeat(10);
    const out = EvaluationSchema.parse({
      ...base,
      strengths: ['clear structure', 'a', 'b2c', 'd4e', 'f5g', 'x'.repeat(400)].filter((s) => s.length >= 3),
      evidence: [{ quote: long, note: 'n'.repeat(250) }],
      flags: { incorrect_claims: ['c'.repeat(300)] },
    });
    expect(out.evidence[0].quote.length).toBeLessThanOrEqual(300);
    expect(out.evidence[0].quote.endsWith('…')).toBe(true);
    expect(out.evidence[0].note.length).toBeLessThanOrEqual(200);
    expect(out.strengths).toHaveLength(4);
    expect(out.flags.incorrect_claims[0].length).toBeLessThanOrEqual(200);
  });

  it('still rejects missing or out-of-range scores', () => {
    expect(EvaluationSchema.safeParse({ ...base, depth: 11 }).success).toBe(false);
    expect(EvaluationSchema.safeParse({ relevance: 5 }).success).toBe(false);
  });
});
