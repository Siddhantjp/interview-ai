import { describe, it, expect, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createPrewarmer } = require('../src/assessment/prewarm.js');
const { createPrewarmService } = require('../src/services/prewarm.service.js');
const { planQuestions } = require('../src/graph/planner.js');

const quiet = { info() {}, warn() {} };

const focus = (name, status = 'missing') => ({
  name, display: name.toUpperCase(), score: 0.9, status, difficulty: 'easy', level: null, uncertainty: 1,
  reason: 'required by the role', weakPrerequisites: [], importance: 'must_have',
});
const CTX = { focus: [focus('sql'), focus('kafka', 'claimed_unverified')], skills: new Map() };

function fakeGraph() {
  return {
    consultGraph: vi.fn(async () => CTX),
    assertGraphContext: vi.fn(() => 'consult-1'),
  };
}

/** A bank where `stock` says which (skill|type|difficulty) slots already hold questions. */
function fakeQuestions(stock = []) {
  const rows = stock.map((s, i) => ({ id: `q${i}`, status: 'active', grounded: true, ...s }));
  return {
    rows,
    findCandidates: vi.fn(async ({ skill, type, difficulty, exclude }) =>
      rows.filter((r) => r.skill === skill && r.type === type && r.difficulty === difficulty && !exclude.includes(r.id)).slice(0, 1)),
    hasSeen: vi.fn(async () => false),
  };
}

function fakeBank(questions, behaviour = {}) {
  let n = 0;
  return {
    grounding: 'prefer',
    createForSlot: vi.fn(async ({ slot, accept, fallback }) => {
      if (behaviour.fail?.(slot)) throw Object.assign(new Error('rate limited'), { code: behaviour.code || 'LLM_ERROR' });
      if (behaviour.ungrounded?.(slot)) return fallback ? { question: fallback, created: false } : null;
      const q = { id: `new${n++}`, status: 'active', grounded: true, skill: slot.name, type: slot.type, difficulty: slot.difficulty };
      await accept(q);
      questions.rows.push(q);
      return { question: q, created: true };
    }),
  };
}

const plan = planQuestions(CTX, { count: 10, perSkillCap: 3 });
const same = (a) => (b) => a.name === b.name && a.type === b.type && a.difficulty === b.difficulty;

describe('prewarm: writes the first standard test into the bank', () => {
  it('consults the graph and fills every slot of the plan a default test would make', async () => {
    const graph = fakeGraph();
    const questions = fakeQuestions();
    const bank = fakeBank(questions);
    const progress = vi.fn(async () => {});
    const { prewarm } = createPrewarmer({ graph, bank, questions, log: quiet, sleep: async () => {} });

    const out = await prewarm({ userId: 'u1', jdId: 'jd1', progress });

    expect(graph.consultGraph).toHaveBeenCalledWith({ userId: 'u1', purpose: 'question.generate', jdId: 'jd1' });
    expect(graph.assertGraphContext).toHaveBeenCalled();
    expect(out).toMatchObject({ planned: plan.length, ready: plan.length, generated: plan.length, failed: 0 });
    expect(bank.createForSlot.mock.calls.map(([a]) => a.slot)).toEqual(plan);
    expect(progress).toHaveBeenLastCalledWith(plan.length, plan.length);
  });

  it('writes nothing for slots the bank already covers, and a second run writes nothing at all', async () => {
    const questions = fakeQuestions([{ skill: plan[0].name, type: plan[0].type, difficulty: plan[0].difficulty }]);
    const bank = fakeBank(questions);
    const { prewarm, missing } = createPrewarmer({ graph: fakeGraph(), bank, questions, log: quiet, sleep: async () => {} });

    expect(await missing({ userId: 'u1', jdId: 'jd1' })).toBe(plan.length - 1);
    const first = await prewarm({ userId: 'u1', jdId: 'jd1' });
    expect(first).toMatchObject({ already: 1, generated: plan.length - 1 });

    expect(await missing({ userId: 'u1', jdId: 'jd1' })).toBe(0);
    bank.createForSlot.mockClear();
    const again = await prewarm({ userId: 'u1', jdId: 'jd1' });
    expect(bank.createForSlot).not.toHaveBeenCalled();
    expect(again).toMatchObject({ already: plan.length, generated: 0 });
  });

  it('never refuses a question from the user: an ungrounded bank hit is tried for grounding, then kept', async () => {
    const questions = fakeQuestions([{ skill: plan[0].name, type: plan[0].type, difficulty: plan[0].difficulty, grounded: false }]);
    const bank = fakeBank(questions, { ungrounded: same(plan[0]) });
    const { prewarm, missing } = createPrewarmer({ graph: fakeGraph(), bank, questions, log: quiet, sleep: async () => {} });

    expect(await missing({ userId: 'u1', jdId: 'jd1' })).toBe(plan.length); // ungrounded counts as still to do
    const out = await prewarm({ userId: 'u1', jdId: 'jd1' });
    expect(bank.createForSlot.mock.calls[0][0].fallback).toMatchObject({ id: 'q0' });
    expect(out).toMatchObject({ ready: plan.length, ungrounded: 1, failed: 0 });
  });

  it('waits out a failure once and retries; a slot that still fails is counted, not fatal', async () => {
    const questions = fakeQuestions();
    const bank = fakeBank(questions, { fail: same(plan[1]) });
    const sleep = vi.fn(async () => {});
    const { prewarm } = createPrewarmer({ graph: fakeGraph(), bank, questions, log: quiet, sleep, retryWaitMs: 1234 });

    const out = await prewarm({ userId: 'u1', jdId: 'jd1' });
    expect(sleep).toHaveBeenCalledWith(1234);
    expect(bank.createForSlot.mock.calls.filter(([a]) => same(plan[1])(a.slot))).toHaveLength(2);
    expect(out).toMatchObject({ failed: 1, ready: plan.length - 1 });
  });

  it('stops at once when the user has spent their AI allowance', async () => {
    const questions = fakeQuestions();
    const bank = fakeBank(questions, { fail: () => true, code: 'LLM_BUDGET_EXCEEDED' });
    const sleep = vi.fn(async () => {});
    const { prewarm } = createPrewarmer({ graph: fakeGraph(), bank, questions, log: quiet, sleep });

    await expect(prewarm({ userId: 'u1', jdId: 'jd1' })).rejects.toMatchObject({ code: 'LLM_BUDGET_EXCEEDED' });
    expect(bank.createForSlot).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('fails closed when the graph cannot be consulted', async () => {
    const graph = { consultGraph: vi.fn(async () => { throw Object.assign(new Error('graph down'), { status: 503 }); }), assertGraphContext: vi.fn() };
    const questions = fakeQuestions();
    const bank = fakeBank(questions);
    const { prewarm } = createPrewarmer({ graph, bank, questions, log: quiet });
    await expect(prewarm({ userId: 'u1', jdId: 'jd1' })).rejects.toThrow('graph down');
    expect(bank.createForSlot).not.toHaveBeenCalled();
  });
});

describe('prewarm service: when to start a job', () => {
  const NOW = Date.parse('2026-12-07T12:00:00Z');
  function make({ latest = null, gap = 10, profile = { onboarding_status: 'completed' }, jds = [] } = {}) {
    const jobs = { findLatest: vi.fn(async () => latest) };
    const startJob = vi.fn(async (a) => ({ id: 'job-new', status: 'queued', progress: 0, ...a }));
    const missing = vi.fn(async () => gap);
    const svc = createPrewarmService({
      jobs, startJob, missing, log: quiet, now: () => NOW,
      jdModel: { listForUser: vi.fn(async () => jds) },
      profileModel: { get: vi.fn(async () => profile) },
    });
    return { svc, jobs, startJob, missing };
  }

  it('starts a job when questions are missing', async () => {
    const { svc, startJob } = make();
    expect(await svc.ensure({ userId: 'u1', jdId: 'jd1' })).toMatchObject({ status: 'queued', job_id: 'job-new' });
    expect(startJob).toHaveBeenCalledWith({ userId: 'u1', kind: 'questions.prewarm', refId: 'jd1' });
  });

  it('reports ready without a job when the bank already holds the whole test', async () => {
    const { svc, startJob } = make({ gap: 0 });
    expect(await svc.ensure({ userId: 'u1', jdId: 'jd1' })).toMatchObject({ status: 'ready', job_id: null });
    expect(startJob).not.toHaveBeenCalled();
  });

  it('never runs two jobs at once for the same user and job description', async () => {
    const running = { id: 'job-1', status: 'running', progress: 40 };
    const { svc, startJob, missing } = make({ latest: running });
    expect(await svc.ensure({ userId: 'u1', jdId: 'jd1' })).toMatchObject({ status: 'running', progress: 40, job_id: 'job-1' });
    expect(startJob).not.toHaveBeenCalled();
    expect(missing).not.toHaveBeenCalled();
  });

  it('does not retry slots a recent run could not ground, but does once the gap grows or a day passes', async () => {
    const recent = { id: 'j', status: 'succeeded', finished_at: new Date(NOW - 3600_000).toISOString(), result: { ungrounded: 1, failed: 1 } };
    expect((await make({ latest: recent, gap: 2 }).svc.ensure({ userId: 'u1', jdId: 'jd1' })).status).toBe('ready');
    expect((await make({ latest: recent, gap: 5 }).svc.ensure({ userId: 'u1', jdId: 'jd1' })).status).toBe('queued');
    const old = { ...recent, finished_at: new Date(NOW - 25 * 3600_000).toISOString() };
    expect((await make({ latest: old, gap: 2 }).svc.ensure({ userId: 'u1', jdId: 'jd1' })).status).toBe('queued');
  });

  it('after onboarding, prepares the newest analysed job description', async () => {
    const { svc, startJob } = make({ jds: [{ id: 'jd-processing', status: 'processing' }, { id: 'jd-ready', status: 'ready' }] });
    await svc.afterOnboarding('u1');
    expect(startJob).toHaveBeenCalledWith(expect.objectContaining({ refId: 'jd-ready' }));
  });

  it('after a job description, prepares only if onboarding is done', async () => {
    const pending = make({ profile: { onboarding_status: 'in_progress' } });
    expect(await pending.svc.afterJobDescription('u1', 'jd1')).toBeNull();
    expect(pending.startJob).not.toHaveBeenCalled();
    const done = make();
    await done.svc.afterJobDescription('u1', 'jd1');
    expect(done.startJob).toHaveBeenCalled();
  });

  it('a failure to start never fails the caller', async () => {
    const { svc, missing } = make();
    missing.mockRejectedValueOnce(new Error('graph down'));
    expect(await svc.startQuietly({ userId: 'u1', jdId: 'jd1' })).toBeNull();
  });
});
