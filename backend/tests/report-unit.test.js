// Final report: readiness maths, study plan, commentary fallback, service orchestration and the PDF.
// No database: the repository, graph rows and LLM are in-memory fakes; the graph gateway is the real one.
import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { buildContext } = require('../src/graph/context.js');
const { createGraphService } = require('../src/graph/service.js');
const { computeReadiness, strengthsAndGaps, requirementRows } = require('../src/report/readiness.js');
const { buildPlan } = require('../src/report/plan.js');
const { deterministicNarrative, NarrativeSchema, factsFor } = require('../src/report/narrative.js');
const { createReportService, summariseAssessments, compareWithPrevious, evidenceLevel } = require('../src/report/service.js');
const pdf = require('../src/report/pdf.js');

const NOW = new Date('2026-10-30T12:00:00Z');
const at = '2026-10-29T12:00:00Z';

const req = (name, importance = 'must_have') => ({ name, display: name[0].toUpperCase() + name.slice(1), category: 'tool', importance });
const demo = (name, score, questionCount = 6) => ({ name, display: name, score, questionCount, at });

function ctxFor({ required = [], claimed = [], selfRated = [], demonstrated = [], prerequisites = [] } = {}) {
  return buildContext({
    userId: 'u1',
    target: { jdId: 'j1', roleTitle: 'Backend Engineer', seniority: 'senior' },
    rows: { user: { name: 'Ada' }, required, claimed, selfRated, demonstrated, evidence: [], prerequisites },
    now: NOW,
  });
}

describe('readiness', () => {
  it('is zero with no evidence at all, and says so with low confidence', () => {
    const r = computeReadiness(ctxFor({ required: [req('go'), req('kafka')] }));
    expect(r.score).toBe(0);
    expect(r.verdict).toBe('early_stage');
    expect(r.confidence).toBe('low');
    expect(r.verified_share).toBe(0);
    expect(r.notes.join(' ')).toMatch(/resume and self-ratings/);
  });

  it('weights must-haves three times as heavily as nice-to-haves', () => {
    const base = { demonstrated: [demo('go', 9)], claimed: [] };
    const mustHave = computeReadiness(ctxFor({ required: [req('go', 'must_have'), req('kafka', 'nice_to_have')], ...base }));
    const niceToHave = computeReadiness(ctxFor({ required: [req('go', 'nice_to_have'), req('kafka', 'must_have')], ...base }));
    expect(mustHave.score).toBeGreaterThan(niceToHave.score);
  });

  it('reaches "ready" only when skills are assessed strong and an interview confirms them', () => {
    const required = [req('go'), req('kafka')];
    const demonstrated = [demo('go', 9), demo('kafka', 9)];
    const without = computeReadiness(ctxFor({ required, demonstrated }));
    const withIv = computeReadiness(ctxFor({ required, demonstrated }), { overall: 8.5 });
    expect(withIv.verdict).toBe('ready');
    expect(withIv.confidence).toBe('high');
    expect(without.confidence).toBe('medium'); // no interview taken: never "high"
    expect(without.notes.join(' ')).toMatch(/mock interview/);
  });

  it('a clearly missing must-have stops the verdict being "ready" however strong the rest is', () => {
    const required = [req('go'), req('kafka'), req('postgres'), req('redis'), req('docker', 'nice_to_have')];
    const demonstrated = ['go', 'kafka', 'postgres', 'docker'].map((n) => demo(n, 10));
    const r = computeReadiness(ctxFor({ required, demonstrated }), { overall: 10 });
    expect(r.score).toBeGreaterThanOrEqual(65);
    expect(r.must_have_gaps).toEqual(['Redis']);
    expect(r.verdict).toBe('developing');
  });

  it('blends the interview in at 20% and never reports a number above 100', () => {
    const ctx = ctxFor({ required: [req('go')], demonstrated: [demo('go', 10)] });
    const a = computeReadiness(ctx);
    const b = computeReadiness(ctx, { overall: 0 });
    expect(a.skills_score).toBeGreaterThan(90);
    expect(b.score).toBeLessThan(a.score);
    expect(Math.abs(a.skills_score * 0.8 - b.score)).toBeLessThan(1.5);
    expect(computeReadiness(ctx, { overall: 10 }).score).toBeLessThanOrEqual(100);
  });

  it('does not invent a score when the job description has no requirements', () => {
    const r = computeReadiness(ctxFor({ required: [] }));
    expect(r.score).toBeNull();
    expect(r.verdict).toBeNull();
    expect(r.rows).toEqual([]);
  });

  it('separates strengths from gaps and classifies gaps (missing / weak / unverified)', () => {
    const ctx = ctxFor({
      required: [req('go'), req('kafka'), req('redis'), req('postgres', 'nice_to_have')],
      demonstrated: [demo('go', 9), demo('kafka', 2)],
      claimed: [{ name: 'postgres', display: 'Postgres', years: 3 }],
    });
    const { strengths, gaps } = strengthsAndGaps(requirementRows(ctx));
    expect(strengths.map((s) => s.skill)).toEqual(['Go']);
    const kind = Object.fromEntries(gaps.map((g) => [g.skill, g.kind]));
    expect(kind).toMatchObject({ Kafka: 'weak', Redis: 'missing', Postgres: 'unverified' });
    expect(gaps[0].importance).toBe('must_have'); // must-haves with the largest shortfall first
  });
});

describe('study plan', () => {
  const prereqs = [{ skill: 'kubernetes', prereq: 'docker', prereqDisplay: 'Docker' }];
  const build = (rows, profile) => {
    const ctx = ctxFor({ required: [req('kubernetes'), req('go', 'nice_to_have')], claimed: [], demonstrated: [demo('docker', 2, 4)], prerequisites: prereqs, ...rows });
    return { ctx, plan: buildPlan(ctx, requirementRows(ctx), profile) };
  };
  const flat = (plan) => [...plan.phases.flatMap((p) => p.items), ...plan.later];

  it('puts a weak foundation before the skill that depends on it', () => {
    const { plan } = build({}, { timeline_weeks: 12, weekly_hours: 10 });
    const names = flat(plan).map((i) => i.name);
    expect(names.indexOf('docker')).toBeGreaterThanOrEqual(0);
    expect(names.indexOf('docker')).toBeLessThan(names.indexOf('kubernetes'));
    expect(flat(plan).find((i) => i.name === 'docker').reason).toMatch(/foundation for Kubernetes/i);
  });

  it('chooses the action from the evidence: learn what is missing, verify what is only claimed', () => {
    const ctx = ctxFor({ required: [req('kubernetes'), req('go')], claimed: [{ name: 'go', display: 'Go', years: 3 }] });
    const items = flat(buildPlan(ctx, requirementRows(ctx), {}));
    expect(items.find((i) => i.name === 'kubernetes').action).toBe('learn');
    expect(items.find((i) => i.name === 'go').action).toBe('verify');
    expect(items.find((i) => i.name === 'go').hours).toBeLessThan(items.find((i) => i.name === 'kubernetes').hours);
  });

  it('never plans more hours into a phase than the user has, and says what does not fit', () => {
    const required = ['a', 'b', 'c', 'd', 'e', 'f'].map((n) => req(n));
    const ctx = ctxFor({ required });
    const plan = buildPlan(ctx, requirementRows(ctx), { timeline_weeks: 3, weekly_hours: 2 });
    for (const ph of plan.phases) expect(ph.items.length === 1 || ph.planned_hours <= ph.capacity_hours).toBe(true);
    expect(plan.later.length).toBeGreaterThan(0);
    expect(plan.fits_timeline).toBe(false);
    expect(plan.note).toMatch(/do(es)? not fit/);
  });

  it('uses sensible defaults and leaves skills the user already masters out', () => {
    const ctx = ctxFor({ required: [req('go'), req('rust')], demonstrated: [demo('go', 10)] });
    const plan = buildPlan(ctx, requirementRows(ctx), null);
    expect(plan.weeks).toBe(12);
    expect(plan.weekly_hours).toBe(6);
    expect(flat(plan).map((i) => i.name)).toEqual(['rust']);
  });

  it('attaches the reading list it is given', () => {
    const ctx = ctxFor({ required: [req('rust')] });
    const plan = buildPlan(ctx, requirementRows(ctx), {}, new Map([['rust', [{ title: 'The Book', url: 'https://x.test/book' }]]]));
    expect(flat(plan)[0].resources).toEqual([{ title: 'The Book', url: 'https://x.test/book' }]);
  });
});

describe('service helpers', () => {
  it('averages assessment scores per skill across attempts', () => {
    const a = summariseAssessments([
      { id: 1, mode: 'quiz', overall_score: 6, completed_at: 'x', scores: [{ skill: 'Go', score: 8 }, { skill: 'Kafka', score: 4 }] },
      { id: 2, mode: 'test', overall_score: 8, completed_at: 'y', scores: [{ skill: 'go', score: 6 }] },
    ]);
    expect(a).toMatchObject({ count: 2, average: 7, by_mode: { quiz: 1, test: 1 } });
    expect(a.per_skill).toEqual([{ skill: 'Kafka', score: 4, questions: 1 }, { skill: 'Go', score: 7, questions: 2 }]);
    expect(summariseAssessments([])).toMatchObject({ count: 0, average: null, per_skill: [] });
  });

  it('compares with the previous report: movement of 1+ level counts, noise does not', () => {
    const prev = { id: 'p', created_at: 'then', readiness: 40, data: { requirements: [{ name: 'go', level: 4 }, { name: 'kafka', level: 6 }, { name: 'redis', level: 5 }, { name: 'new', level: null }] } };
    const cur = [
      { name: 'go', display: 'Go', level: 7 }, { name: 'kafka', display: 'Kafka', level: 4.5 },
      { name: 'redis', display: 'Redis', level: 5.4 }, { name: 'new', display: 'New', level: 6 },
    ];
    const c = compareWithPrevious(prev, 55, cur);
    expect(c.readiness_delta).toBe(15);
    expect(c.improved).toEqual([{ skill: 'Go', from: 4, to: 7 }, { skill: 'New', from: null, to: 6 }]); // from nothing counts as progress
    expect(c.regressed).toEqual([{ skill: 'Kafka', from: 6, to: 4.5 }]);
    expect(compareWithPrevious(null, 55, cur)).toBeNull();
  });

  it('labels how much real evidence a report rests on', () => {
    expect(evidenceLevel(0, false, 0)).toBe('profile_only');
    expect(evidenceLevel(2, false, 80)).toBe('partial');
    expect(evidenceLevel(2, true, 80)).toBe('strong');
  });
});

// ── Service orchestration ──────────────────────────────────────────────────────

function harness({ rows, narrate, interview = null, tests = [], previous = null, resources } = {}) {
  const state = { inserted: [], audit: [], linked: [], order: [] };
  const base = { user: { name: 'Ada' }, target: { roleTitle: 'Backend Engineer', seniority: 'senior' }, required: [req('go'), req('kafka')], claimed: [], selfRated: [], demonstrated: [demo('go', 8)], evidence: [], prerequisites: [] };
  let down = false;
  const graph = createGraphService({
    fetchRows: async () => {
      state.order.push('graph');
      if (down) throw new Error('neo4j down');
      return rows || base;
    },
    audit: { record: async (e) => (state.audit.push(e), `consult-${state.audit.length}`) },
    now: () => NOW,
    log: { error() {}, warn() {} },
  });
  const svc = createReportService({
    repo: {
      completedTests: async () => tests,
      latestInterview: async () => interview,
      reviewDue: async () => 3,
      previousFor: async () => previous,
      insert: async (r) => (state.order.push('insert'), state.inserted.push(r), { id: 'r1', created_at: NOW }),
      findForUser: async (id, userId) => (state.inserted[0] && userId === 'u1' ? { id, created_at: NOW, data: state.inserted[0].data } : null),
      listForUser: async () => [],
    },
    graph: { ...graph, consultations: { linkRef: async (...a) => state.linked.push(a) } },
    profiles: { get: async () => ({ timeline_weeks: 9, weekly_hours: 5 }) },
    loadJd: async (id, userId) => (userId === 'u1' ? { id, user_id: 'u1', role_title: 'Backend Engineer', company: 'Acme', status: 'ready' } : null),
    narrate: narrate || (async () => ({ summary: 'x'.repeat(80), strengths: ['a strength'], priorities: ['a priority'], next_steps: ['a step'], generated_by: 'llm' })),
    retrieveResources: resources || (async (n) => [{ title: `Docs for ${n}`, url: `https://docs.test/${n}` }]),
    log: { warn() {}, debug() {} },
    now: () => NOW,
  });
  return { svc, state, setDown: (v) => { down = v; } };
}

describe('report service', () => {
  it('consults the graph (report.final) before anything is written, and links the consultation to the report', async () => {
    const { svc, state } = harness();
    const r = await svc.generate({ userId: 'u1', jdId: 'j1', resumeId: 'cv1' });
    expect(state.order.indexOf('graph')).toBeLessThan(state.order.indexOf('insert'));
    expect(state.audit).toHaveLength(1);
    expect(state.audit[0]).toMatchObject({ userId: 'u1', purpose: 'report.final', jdId: 'j1' });
    expect(r.graph.consultation_id).toBe('consult-1');
    expect(state.inserted[0]).toMatchObject({ consultationId: 'consult-1', readiness: r.readiness.score, jdId: 'j1' });
    expect(state.linked).toEqual([['consult-1', 'r1']]);
  });

  it('fails closed when the graph is down: no report is written and no numbers are made up', async () => {
    const { svc, state, setDown } = harness();
    setDown(true);
    await expect(svc.generate({ userId: 'u1', jdId: 'j1' })).rejects.toMatchObject({ status: 503, code: 'GRAPH_UNAVAILABLE' });
    expect(state.inserted).toHaveLength(0);
  });

  it("will not build a report on someone else's job description", async () => {
    const { svc, state } = harness();
    await expect(svc.generate({ userId: 'u2', jdId: 'j1' })).rejects.toMatchObject({ status: 404 });
    expect(state.audit).toHaveLength(0);
    await expect(svc.get('u2', 'r1')).rejects.toMatchObject({ status: 404 });
  });

  it('falls back to a rule-based summary when the LLM fails, and labels it', async () => {
    const { svc } = harness({ narrate: async () => { throw new Error('groq down'); } });
    const r = await svc.generate({ userId: 'u1', jdId: 'j1' });
    expect(r.narrative.generated_by).toBe('rules');
    expect(r.narrative.summary).toMatch(/readiness for the Backend Engineer role is \d+\/100/);
    expect(() => NarrativeSchema.parse({ ...r.narrative, generated_by: undefined })).not.toThrow(); // fallback satisfies the same contract
  });

  it('combines graph, assessments and interview, and flags reports resting on the profile alone', async () => {
    const profileOnly = await harness().svc.generate({ userId: 'u1', jdId: 'j1' });
    expect(profileOnly.evidence).toMatchObject({ level: 'partial', assessments: 0, interviews: 0 }); // go is assessed in the graph fixture
    const bare = await harness({ rows: { user: { name: 'Ada' }, target: { roleTitle: 'X' }, required: [req('go')], claimed: [{ name: 'go', display: 'Go', years: 3 }], selfRated: [], demonstrated: [], evidence: [], prerequisites: [] } }).svc.generate({ userId: 'u1', jdId: 'j1' });
    expect(bare.evidence.level).toBe('profile_only');
    expect(bare.readiness.confidence).toBe('low');

    const full = await harness({
      tests: [{ id: 't1', mode: 'test', overall_score: 7, completed_at: 'd', scores: [{ skill: 'Go', score: 7 }] }],
      interview: { id: 'i1', overall_score: '8.0', completed_at: 'd', results: { overall: 8, dimensions: { technical: 8 }, strengths: ['s'], improvements: ['i'], graph: { insights: [{ message: 'Go held up.' }] }, narrative: { summary: 'Good.' } } },
    }).svc.generate({ userId: 'u1', jdId: 'j1' });
    expect(full.assessments.count).toBe(1);
    expect(full.interview).toMatchObject({ overall: 8, graph_insights: ['Go held up.'] });
    expect(full.readiness.interview_score).toBe(80);
    expect(full.evidence.interviews).toBe(1);
  });

  it('survives a failing reading-list lookup', async () => {
    const { svc } = harness({ resources: async () => { throw new Error('rag down'); } });
    const r = await svc.generate({ userId: 'u1', jdId: 'j1' });
    expect(r.plan.phases.flatMap((p) => p.items).every((i) => i.resources.length === 0)).toBe(true);
  });

  it('gives the LLM only computed facts', async () => {
    let facts = '';
    const { svc } = harness({ narrate: async (report) => { facts = factsFor(report); return { summary: 'y'.repeat(80), strengths: ['s'], priorities: ['p'], next_steps: ['n'], generated_by: 'llm' }; } });
    const r = await svc.generate({ userId: 'u1', jdId: 'j1' });
    expect(facts).toContain(`Readiness: ${r.readiness.score}/100`);
    expect(facts).toMatch(/Strengths: Go/);
  });
});

// ── PDF ────────────────────────────────────────────────────────────────────────

async function sampleReport(over = {}) {
  const h = harness({
    rows: {
      user: { name: 'Ada' }, target: { roleTitle: 'Backend Engineer', seniority: 'senior' },
      required: ['go', 'kafka', 'redis', 'postgres', 'kubernetes', 'docker', 'terraform', 'grpc'].map((n, i) => req(n, i < 5 ? 'must_have' : 'nice_to_have')),
      claimed: [{ name: 'postgres', display: 'Postgres', years: 3 }], selfRated: [], demonstrated: [demo('go', 9), demo('kafka', 3)], evidence: [],
      prerequisites: [{ skill: 'kubernetes', prereq: 'docker', prereqDisplay: 'Docker' }],
    },
    interview: { id: 'i1', overall_score: '6.5', completed_at: '2026-10-28T10:00:00Z', results: { overall: 6.5, dimensions: { technical: 7, behavioural: 6, role_fit: 6, communication: 7 }, strengths: ['Clear structure'], improvements: ['Quantify impact'], narrative: { summary: 'A solid, structured interview.' }, graph: { insights: [{ message: 'Kafka remains a gap.' }] }, note: 'Text-based indicators only.' } },
    tests: [{ id: 't1', mode: 'quiz', overall_score: 6, completed_at: 'd', scores: [{ skill: 'Go', score: 9 }, { skill: 'Kafka', score: 3 }] }],
    ...over,
  });
  return (await h.svc.generate({ userId: 'u1', jdId: 'j1' }));
}

describe('PDF', () => {
  it('renders a valid multi-section PDF from a report', async () => {
    const buf = await pdf.render(await sampleReport());
    expect(Buffer.isBuffer(buf)).toBe(true);
    expect(buf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(buf.subarray(-6).toString()).toMatch(/%%EOF/);
    expect(buf.length).toBeGreaterThan(3000);
  });

  it('renders reports with no interview, no assessments, no plan, and a previous report', async () => {
    const bare = await sampleReport({ interview: null, tests: [] });
    expect(bare.interview).toBeNull();
    expect((await pdf.render(bare)).subarray(0, 5).toString()).toBe('%PDF-');

    const noRequirements = await harness({ rows: { user: {}, target: { roleTitle: 'X' }, required: [], claimed: [], selfRated: [], demonstrated: [], evidence: [], prerequisites: [] } }).svc.generate({ userId: 'u1', jdId: 'j1' });
    expect(noRequirements.readiness.score).toBeNull();
    expect((await pdf.render(noRequirements)).length).toBeGreaterThan(1000);

    const withProgress = await sampleReport({ previous: { id: 'p0', created_at: 'then', readiness: 20, data: { requirements: [{ name: 'go', level: 3 }, { name: 'kafka', level: 6 }] } } });
    expect(withProgress.progress.improved.map((s) => s.skill)).toContain('Go');
    expect((await pdf.render(withProgress)).subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('paginates long reports and does not choke on hostile or non-Latin text', async () => {
    const r = await sampleReport();
    r.role = 'Ingenieur Backend 日本語 \u{1F680} <script>alert(1)</script>';
    r.narrative.summary = 'Very long summary. '.repeat(400) + '“quotes” — dashes …';
    r.plan.later = Array.from({ length: 60 }, (_, i) => ({ title: `Extra item number ${i}`, hours: 3 }));
    const buf = await pdf.render(r);
    expect(buf.subarray(0, 5).toString()).toBe('%PDF-');
    const pages = (buf.toString('latin1').match(/\/Type \/Page\b/g) || []).length;
    expect(pages).toBeGreaterThan(2);
  });

  it('replaces characters the built-in fonts cannot draw', () => {
    expect(pdf.clean('café “quoted” – ok')).toBe('café "quoted" - ok');
    expect(pdf.clean('日本')).toBe('??');
    expect(pdf.clean('trade‑off, hands‐on and more​')).toBe('trade-off, hands-on and more');
    expect(pdf.clean('Łukasz Dvořák, Ångström, ﬁle')).toBe('Lukasz Dvorák, Ångström, file');
    expect(pdf.clean(null)).toBe('');
    expect(pdf.clean('a\tb\r\nc')).toBe('a b\nc');
  });
});

describe('narrative fallback', () => {
  it('describes a report with no requirements without inventing anything', () => {
    const n = deterministicNarrative({
      role: 'X', readiness: { score: null, notes: [] }, strengths: [], gaps: [], plan: { phases: [] }, progress: null,
    });
    expect(n.summary).toMatch(/not enough information/);
    expect(n.generated_by).toBe('rules');
    expect(n.next_steps).toHaveLength(1);
  });
});

describe('report commentary when nothing is established yet', () => {
  const { createNarrator, NarrativeSchema: Schema } = require('../src/report/narrative.js');

  it('accepts an empty strengths list (never forces the model to invent one) and fills the standard wording', async () => {
    const data = { summary: 's'.repeat(80), strengths: [], priorities: ['Kubernetes first: it is a must-have with no evidence.'], next_steps: ['Take the Kubernetes quiz.'] };
    expect(Schema.safeParse(data).success).toBe(true);
    const narrate = createNarrator({ gateway: { generateJson: async () => ({ data: Schema.parse(data) }) }, model: 'm' });
    const report = { role: 'Backend Engineer', readiness: { score: 30, verdict_label: 'Early stage', confidence: 'high', verified_share: 70, skills_score: 30, interview_score: null, notes: [] }, strengths: [], gaps: [], assessments: { count: 1 }, plan: { total_hours: 20, phases: [] } };
    const out = await narrate(report, 'u1');
    expect(out.strengths).toEqual(['No skill has been verified at a strong level yet.']);
    expect(out.generated_by).toBe('llm');
  });
});

describe('report commentary length', () => {
  const { fitProse, NarrativeSchema: Schema } = require('../src/report/narrative.js');
  it('keeps whole sentences when it can, otherwise cuts at a word with an ellipsis', () => {
    const two = 'Practise Kubernetes deployments on a local cluster every evening this week. ' + 'Then write a short runbook for rolling back a failed deployment safely and quickly.';
    expect(fitProse(two, 100)).toBe('Practise Kubernetes deployments on a local cluster every evening this week.');
    const one = 'word '.repeat(80).trim();
    const cut = fitProse(one, 50);
    expect(cut.length).toBeLessThanOrEqual(50);
    expect(cut.endsWith('…')).toBe(true);
    expect(cut).not.toMatch(/wor…$/);
    expect(fitProse('short', 50)).toBe('short');
  });
  it('an over-long item no longer throws the commentary away', () => {
    const out = Schema.parse({ summary: 's'.repeat(80), strengths: [], priorities: ['p'.repeat(10)], next_steps: ['Do this first. '.repeat(30)] });
    expect(out.next_steps[0].length).toBeLessThanOrEqual(240);
  });
});

describe('report commentary uses only the numbers it was given', () => {
  const { faithfulTo } = require('../src/report/narrative.js');
  const facts = 'Readiness: 34/100 (Early stage); 75% verified\nStudy plan: 104 hours in total';
  const base = { summary: 'Readiness is 34/100 with 75% of it verified by assessed results so far.', strengths: [], priorities: ['Kubernetes first.'], next_steps: ['Work through the 104-hour plan.'] };

  it('accepts commentary whose numbers all come from the facts', () => {
    expect(faithfulTo(facts).safeParse(base).success).toBe(true);
  });
  it('rejects invented figures, naming them so the retry can fix them', () => {
    const out = faithfulTo(facts).safeParse({ ...base, next_steps: ['Allocate 40 hours to Kubernetes and 20 hours to API Security.'] });
    expect(out.success).toBe(false);
    expect(out.error.issues[0].message).toMatch(/\(40, 20\)/);
  });
});
