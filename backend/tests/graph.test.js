import { describe, it, expect, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { estimateMastery } = require('../src/graph/mastery.js');
const { buildContext, forPrompt, toSnapshot, STATUS } = require('../src/graph/context.js');
const { planQuestions } = require('../src/graph/planner.js');
const { createGraphService } = require('../src/graph/service.js');
const { validatePrerequisites, displayByName } = require('../src/graph/ontology.js');

const NOW = new Date('2026-10-30T12:00:00Z');
const daysAgo = (n) => new Date(NOW - n * 86_400_000).toISOString();

describe('mastery model', () => {
  it('has no opinion without evidence', () => {
    expect(estimateMastery({}, NOW)).toEqual({ level: null, uncertainty: 1, lastAssessedAt: null });
  });

  it('treats a resume claim as weak, wide evidence — never expert', () => {
    const m = estimateMastery({ claimed: true, claimedYears: 10 }, NOW);
    expect(m.level).toBeLessThanOrEqual(7);
    expect(m.uncertainty).toBeGreaterThan(0.7);
  });

  it('lets assessment results dominate claims and self-ratings', () => {
    const claimedOnly = estimateMastery({ claimed: true, claimedYears: 5, selfLevel: 5 }, NOW);
    const assessed = estimateMastery(
      { claimed: true, claimedYears: 5, selfLevel: 5, demonstrated: [{ score: 2, questionCount: 4, at: daysAgo(1) }] },
      NOW
    );
    expect(claimedOnly.level).toBeGreaterThan(6);
    expect(assessed.level).toBeLessThan(4); // pulled down to the assessed reality
    expect(assessed.uncertainty).toBeLessThan(claimedOnly.uncertainty);
    expect(assessed.lastAssessedAt.toISOString()).toBe(daysAgo(1));
  });

  it('weights recent results above stale ones and shrinks uncertainty with more evidence', () => {
    const stale = estimateMastery({ demonstrated: [{ score: 9, questionCount: 2, at: daysAgo(300) }, { score: 3, questionCount: 2, at: daysAgo(1) }] }, NOW);
    expect(stale.level).toBeLessThan(5); // recent weak result outweighs old strong one

    const one = estimateMastery({ demonstrated: [{ score: 6, questionCount: 2, at: daysAgo(1) }] }, NOW);
    const three = estimateMastery({ demonstrated: Array.from({ length: 3 }, () => ({ score: 6, questionCount: 2, at: daysAgo(1) })) }, NOW);
    expect(three.uncertainty).toBeLessThan(one.uncertainty);
  });

  it('keeps the level within 0–10 and ignores junk scores', () => {
    const m = estimateMastery({ demonstrated: [{ score: 99, questionCount: 5, at: daysAgo(0) }, { score: 'x', at: daysAgo(0) }] }, NOW);
    expect(m.level).toBeLessThanOrEqual(10);
    expect(m.level).toBeGreaterThanOrEqual(0);
  });
});

// A realistic fixture: target = backend role
const rows = (over = {}) => ({
  user: { name: 'Ada' },
  required: [
    { name: 'node.js', display: 'Node.js', category: 'framework', importance: 'must_have' },
    { name: 'kubernetes', display: 'Kubernetes', category: 'devops', importance: 'must_have' },
    { name: 'go', display: 'Go', category: 'language', importance: 'nice_to_have' },
    { name: 'postgresql', display: 'PostgreSQL', category: 'database', importance: 'must_have' },
  ],
  claimed: [
    { name: 'node.js', display: 'Node.js', years: 4 },
    { name: 'postgresql', display: 'PostgreSQL', years: 3 },
    { name: 'python', display: 'Python', years: 6 },
  ],
  selfRated: [{ name: 'postgresql', display: 'PostgreSQL', level: 1 }],
  demonstrated: [{ name: 'node.js', display: 'Node.js', score: 8.5, questionCount: 4, at: daysAgo(2) }],
  evidence: [{ name: 'node.js', kind: 'Project', label: 'Engine', company: null }],
  prerequisites: [{ skill: 'postgresql', prereq: 'sql', prereqDisplay: 'SQL' }],
  ...over,
});
const ctxOf = (r = rows()) => buildContext({ userId: 'u1', target: { jdId: 'jd1', roleTitle: 'Backend Engineer' }, rows: r, now: NOW });

describe('context: status classification', () => {
  const status = (ctx, n) => ctx.skills.get(n).status;

  it('classifies every kind of evidence', () => {
    const ctx = ctxOf();
    expect(status(ctx, 'node.js')).toBe(STATUS.VERIFIED_STRONG);
    expect(status(ctx, 'kubernetes')).toBe(STATUS.MISSING); // required, no evidence
    expect(status(ctx, 'go')).toBe(STATUS.MISSING);
    expect(status(ctx, 'postgresql')).toBe(STATUS.DOUBTFUL_CLAIM); // claimed but self-rated 1
    expect(status(ctx, 'python')).toBe(STATUS.CLAIMED_UNVERIFIED); // not required, claimed
  });

  it('marks assessed-and-weak skills', () => {
    const ctx = ctxOf(rows({ demonstrated: [{ name: 'node.js', display: 'Node.js', score: 3, questionCount: 4, at: daysAgo(1) }] }));
    expect(status(ctx, 'node.js')).toBe(STATUS.VERIFIED_WEAK);
  });

  it('reports a self-rating only as self_reported', () => {
    const ctx = ctxOf(rows({ selfRated: [{ name: 'go', display: 'Go', level: 4 }] }));
    expect(status(ctx, 'go')).toBe(STATUS.SELF_REPORTED);
  });

  it('attaches project/role evidence to skills', () => {
    expect(ctxOf().skills.get('node.js').evidence).toEqual([{ kind: 'project', label: 'Engine', company: null }]);
  });
});

describe('context: focus ranking & summary', () => {
  it('puts unmet must-haves ahead of strengths and nice-to-haves', () => {
    const names = ctxOf().focus.map((f) => f.name);
    expect(names.indexOf('kubernetes')).toBeLessThan(names.indexOf('go')); // must-have missing > nice-to-have missing
    expect(names.indexOf('kubernetes')).toBeLessThan(names.indexOf('node.js'));
    expect(names.indexOf('go')).toBeLessThan(names.indexOf('node.js')); // strength is lowest need
  });

  it('boosts skills whose prerequisites are known to be weak', () => {
    const base = ctxOf().focus.find((f) => f.name === 'postgresql');
    const withWeak = ctxOf(
      rows({ demonstrated: [{ name: 'sql', display: 'SQL', score: 2, questionCount: 3, at: daysAgo(1) }] })
    ).focus.find((f) => f.name === 'postgresql');
    expect(withWeak.score).toBeGreaterThan(base.score);
    expect(withWeak.weakPrerequisites).toEqual(['sql']);
    expect(withWeak.reason).toMatch(/foundations to review: SQL/);
  });

  it('summarises coverage against the target', () => {
    const { summary } = ctxOf();
    expect(summary).toMatchObject({ required_total: 4, required_covered: 2, required_verified: 1, coverage_pct: 50 });
    expect(summary.must_have_coverage_pct).toBe(67); // node.js + postgresql of 3 must-haves
    expect(summary.strengths).toEqual(['Node.js']);
    expect(summary.weaknesses).toEqual(expect.arrayContaining(['Kubernetes', 'Go']));
  });

  it('works with no target (resume-only) and no data', () => {
    const ctx = buildContext({ userId: 'u', target: null, rows: { user: {}, claimed: [{ name: 'python', display: 'Python', years: 2 }] }, now: NOW });
    expect(ctx.target).toBeNull();
    expect(ctx.summary.coverage_pct).toBeNull();
    expect(ctx.focus[0].name).toBe('python');
  });

  it('produces compact prompt and audit renderings', () => {
    const ctx = ctxOf();
    expect(forPrompt(ctx, 2).split('\n')).toHaveLength(2);
    expect(forPrompt(ctx, 1)).toMatch(/Kubernetes \[must-have\] status=missing/);
    const snap = toSnapshot(ctx);
    expect(snap).toMatchObject({ skill_count: ctx.skills.size, target: { jdId: 'jd1' } });
    expect(JSON.stringify(snap).length).toBeLessThan(8000);
  });
});

describe('question planner', () => {
  it('lets the graph choose the skills, difficulty, format and reasons', () => {
    const plan = planQuestions(ctxOf(), { count: 10 });
    expect(plan.length).toBeGreaterThan(0);
    expect(plan.length).toBeLessThanOrEqual(10);

    const k8s = plan.filter((s) => s.name === 'kubernetes');
    expect(k8s.length).toBeGreaterThanOrEqual(1);
    expect(k8s[0]).toMatchObject({ type: 'multiple_choice', difficulty: 'easy' }); // missing → easy diagnostic MCQ
    expect(k8s[0].basis).toMatchObject({ status: 'missing', importance: 'must_have' });
    expect(k8s[0].basis.reason).toMatch(/must-have/);

    const node = plan.filter((s) => s.name === 'node.js');
    if (node.length) expect(node[0]).toMatchObject({ type: 'short_answer', difficulty: 'hard' }); // strong → hard, applied
  });

  it('never asks the same skill back-to-back when it can avoid it', () => {
    const plan = planQuestions(ctxOf(), { count: 10 });
    const adjacent = plan.filter((s, i) => i > 0 && s.name === plan[i - 1].name);
    expect(adjacent.length).toBeLessThanOrEqual(1);
  });

  it('plans nothing when there is nothing worth probing', () => {
    const empty = buildContext({ userId: 'u', target: null, rows: { user: {} }, now: NOW });
    expect(planQuestions(empty)).toEqual([]);
  });

  it('returns exactly the requested number when enough signal exists', () => {
    expect(planQuestions(ctxOf(), { count: 6 })).toHaveLength(6);
  });
});

describe('knowledge-graph gateway (enforcement)', () => {
  const make = (over = {}) => {
    const audit = { record: vi.fn(async () => 'consult-1') };
    const fetchRows = vi.fn(async () => ({ ...rows(), target: { roleTitle: 'Backend Engineer', seniority: 'senior' } }));
    const svc = createGraphService({ fetchRows, audit, now: () => NOW, log: { warn() {}, error() {} }, ...over });
    return { svc, audit, fetchRows };
  };

  it('fetches the graph, records an audit row, and stamps the context', async () => {
    const { svc, audit, fetchRows } = make();
    const ctx = await svc.consultGraph({ userId: 'u1', purpose: 'question.generate', jdId: 'jd1', refId: null });
    expect(fetchRows).toHaveBeenCalledWith('u1', 'jd1');
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ userId: 'u1', purpose: 'question.generate', jdId: 'jd1' }));
    expect(audit.record.mock.calls[0][0].snapshot.focus.length).toBeGreaterThan(0);
    expect(svc.assertGraphContext(ctx, { userId: 'u1', purposes: ['question.generate'] })).toBe('consult-1');
  });

  it('refuses contexts that did not come from consultGraph', () => {
    const { svc } = make();
    const forged = buildContext({ userId: 'u1', target: null, rows: rows(), now: NOW });
    expect(() => svc.assertGraphContext(forged, { userId: 'u1' })).toThrow(/not consulted/);
    expect(() => svc.assertGraphContext(undefined, {})).toThrow(/not consulted/);
    expect(() => svc.assertGraphContext({ focus: [], skills: new Map() }, {})).toThrow(/not consulted/);
  });

  it('refuses a context for another user or another purpose', async () => {
    const { svc } = make();
    const ctx = await svc.consultGraph({ userId: 'u1', purpose: 'report.gap_analysis', jdId: 'jd1' });
    expect(() => svc.assertGraphContext(ctx, { userId: 'someone-else' })).toThrow(/another user/);
    expect(() => svc.assertGraphContext(ctx, { userId: 'u1', purposes: ['question.generate'] })).toThrow(/gathered for "report.gap_analysis"/);
  });

  it('fails closed with a 503 when the graph is unavailable — no silent fallback, nothing recorded', async () => {
    const { svc, audit } = make({ fetchRows: vi.fn(async () => { throw new Error('ServiceUnavailable: no routing servers'); }) });
    await expect(svc.consultGraph({ userId: 'u1', purpose: 'question.generate' })).rejects.toMatchObject({ status: 503, code: 'GRAPH_UNAVAILABLE' });
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('reports an empty graph and an unanalysed target distinctly', async () => {
    await expect(make({ fetchRows: async () => ({ user: null }) }).svc.consultGraph({ userId: 'u', purpose: 'question.generate' }))
      .rejects.toMatchObject({ status: 409, code: 'GRAPH_EMPTY' });
    await expect(make({ fetchRows: async () => ({ ...rows(), target: null }) }).svc.consultGraph({ userId: 'u', purpose: 'question.generate', jdId: 'jd9' }))
      .rejects.toMatchObject({ status: 409, code: 'GRAPH_TARGET_MISSING' });
  });

  it('rejects unknown purposes and missing users (programming errors)', async () => {
    const { svc } = make();
    await expect(svc.consultGraph({ userId: 'u', purpose: 'because' })).rejects.toThrow(/unknown purpose/);
    await expect(svc.consultGraph({ purpose: 'question.generate' })).rejects.toThrow(/userId/);
  });

  it('survives an ontology sync failure (non-fatal) but not a graph read failure', async () => {
    const { svc } = make({ ensureOntology: async () => { throw new Error('write failed'); } });
    await expect(svc.consultGraph({ userId: 'u1', purpose: 'question.generate', jdId: 'jd1' })).resolves.toBeTruthy();
  });
});

describe('prerequisite ontology seed', () => {
  it('references only known canonical skills, has no self-loops and no cycles', () => {
    expect(validatePrerequisites()).toEqual([]);
  });

  it('detects problems when they exist', () => {
    const known = displayByName();
    expect(validatePrerequisites([['sql', 'nope']], known)).toEqual(['unknown skill "nope"']);
    expect(validatePrerequisites([['sql', 'sql']], known)).toContain('self-loop on "sql"');
    expect(validatePrerequisites([['sql', 'python'], ['python', 'sql']], known).some((p) => p.startsWith('cycle'))).toBe(true);
  });
});

describe('graph values sent to the client', () => {
  it('turns Neo4j integers and temporal values into plain JSON', () => {
    const neo4j = require('neo4j-driver');
    const { plain } = require('../src/services/knowledgeGraph.service.js');
    const out = plain({
      years: neo4j.int(4),
      huge: neo4j.int('9007199254740993'),
      at: new neo4j.types.DateTime(2026, 12, 7, 13, 30, 52, 172000000, 0),
      day: new neo4j.types.Date(2020, 5, 1),
      tags: [neo4j.int(1), 'x'],
      name: 'Priya',
      none: null,
    });
    expect(out).toEqual({
      years: 4,
      huge: '9007199254740993',
      at: '2026-12-07T13:30:52.172000000Z',
      day: '2020-05-01',
      tags: [1, 'x'],
      name: 'Priya',
      none: null,
    });
    expect(JSON.stringify(out)).not.toContain('"low"');
  });
});
