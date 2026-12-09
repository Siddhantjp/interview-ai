// The question-calibration policy: when a question is bad, when it is merely harder or easier than labelled.
import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { assess, calibrate, fromReports, fromStats, labelForGap } = require('../src/calibration/policy.js');

const base = (over = {}) => ({
  label: 'medium',
  current: { status: 'active', source: null, locked: false, calibrated: null },
  attempts: 30, passRate: 0.6, meanGap: 0, discrimination: 0.4, exposures: 100, reports: {},
  ...over,
});

describe('difficulty calibration', () => {
  it('says nothing until there is enough evidence', () => {
    expect(calibrate({ label: 'medium', attempts: 9, meanGap: -0.5 }).difficulty).toBeNull();
    expect(calibrate({ label: 'medium', attempts: 30, meanGap: null }).difficulty).toBeNull();
  });

  it('moves a label only when the evidence outweighs it', () => {
    // a "medium" question that people score 0.2 below their own average on, across 30 attempts: hard
    expect(calibrate({ label: 'medium', attempts: 30, meanGap: -0.2 }).difficulty).toBe('hard');
    // the same question on 10 attempts is not yet enough to override the label by much
    expect(calibrate({ label: 'medium', attempts: 10, meanGap: -0.06 }).difficulty).toBe('medium');
    // an "easy" question that behaves like an easy one stays easy
    expect(calibrate({ label: 'easy', attempts: 20, meanGap: 0.15 }).difficulty).toBe('easy');
    // a "hard" question that people actually find easy gets relabelled
    expect(calibrate({ label: 'hard', attempts: 60, meanGap: 0.2 }).difficulty).toBe('easy');
  });

  it('weak evidence does not undo an existing hard label', () => {
    const r = calibrate({ label: 'hard', attempts: 10, meanGap: 0 });
    expect(r.difficulty).toBe('hard'); // the prior still holds the label
  });

  it('does not flip-flop on the boundary: leaving a band needs a margin', () => {
    expect(labelForGap(0.08, 'medium')).toBe('medium'); // above the easy band, but not by the margin
    expect(labelForGap(0.11, 'medium')).toBe('easy');
    expect(labelForGap(0.05, 'easy')).toBe('easy'); // already easy: stays until clearly below
    expect(labelForGap(0.03, 'easy')).toBe('medium');
    expect(labelForGap(-0.05, 'hard')).toBe('hard');
    expect(labelForGap(-0.02, 'hard')).toBe('medium');
  });

  it('"too easy" and "too hard" reports nudge difficulty but are never a defect', () => {
    const none = calibrate({ label: 'medium', attempts: 12, meanGap: 0.02, reports: {} });
    const votes = calibrate({ label: 'medium', attempts: 12, meanGap: 0.02, reports: { too_easy: 3 } });
    expect(votes.gap).toBeGreaterThan(none.gap);
    expect(fromReports({ too_easy: 10, too_hard: 4 })).toBeNull();
    const capped = calibrate({ label: 'medium', attempts: 12, meanGap: 0, reports: { too_hard: 50 } });
    const three = calibrate({ label: 'medium', attempts: 12, meanGap: 0, reports: { too_hard: 3 } });
    expect(capped.gap).toBe(three.gap); // a flood of votes cannot dominate
  });
});

describe('flagging from reports', () => {
  it('needs distinct users: one report is not enough, two serious ones are', () => {
    expect(fromReports({ incorrect: 1 })).toBeNull();
    expect(fromReports({ incorrect: 1, ambiguous: 1 })).toMatchObject({ status: 'flagged' });
    expect(fromReports({ off_topic: 2 })).toMatchObject({ status: 'flagged' });
    expect(fromReports({ other: 2 })).toBeNull();
    expect(fromReports({ other: 2, off_topic: 1 })).toMatchObject({ status: 'flagged' });
  });

  it('retires outright when three different users say the answer is wrong', () => {
    expect(fromReports({ incorrect: 3 })).toMatchObject({ status: 'retired' });
  });
});

describe('flagging from answer statistics', () => {
  it('ignores small samples', () => {
    expect(fromStats({ attempts: 11, passRate: 0, discrimination: null })).toBeNull();
  });

  it('flags a question nobody passes, unless strong candidates clearly do better on it', () => {
    expect(fromStats({ attempts: 15, passRate: 0.05, discrimination: null })).toMatchObject({ status: 'flagged' });
    expect(fromStats({ attempts: 15, passRate: 0.05, discrimination: 0.5 })).toBeNull(); // just a hard question
  });

  it('flags a question that strong candidates do worse on', () => {
    expect(fromStats({ attempts: 25, passRate: 0.5, discrimination: -0.3 })).toMatchObject({ status: 'flagged' });
    expect(fromStats({ attempts: 19, passRate: 0.5, discrimination: -0.3 })).toBeNull(); // not enough data for a correlation
    expect(fromStats({ attempts: 25, passRate: 0.5, discrimination: 0.0 })).toBeNull();
  });

  it('a hard question is not a bad question', () => {
    const r = assess(base({ label: 'hard', attempts: 40, passRate: 0.25, meanGap: -0.25, discrimination: 0.45 }));
    expect(r.status).toBe('active');
    expect(r.calibrated).toBe('hard');
  });
});

describe('assess', () => {
  it('leaves a healthy question alone', () => {
    const r = assess(base());
    expect(r).toMatchObject({ status: 'active', reason: null });
  });

  it('flags from reports and says why', () => {
    const r = assess(base({ attempts: 3, passRate: null, meanGap: null, discrimination: null, reports: { incorrect: 2 } }));
    expect(r).toMatchObject({ status: 'flagged', source: 'reports' });
    expect(r.reason).toMatch(/incorrect or ambiguous/);
  });

  it('a retired question stays retired whatever the later data says', () => {
    const r = assess(base({ current: { status: 'retired', source: 'reports', locked: false, calibrated: null }, reports: { incorrect: 2 } }));
    expect(r.status).toBe('retired');
    const healthy = assess(base({ current: { status: 'retired', source: 'reports', locked: false, calibrated: null } }));
    expect(healthy.status).toBe('retired');
  });

  it('a moderator decision is final, but statistics keep updating', () => {
    const restored = assess(base({ current: { status: 'active', source: 'moderator', locked: true, calibrated: null }, reports: { incorrect: 5 }, meanGap: -0.3 }));
    expect(restored.status).toBe('active');
    expect(restored.calibrated).toBe('hard');
    const retired = assess(base({ current: { status: 'retired', source: 'moderator', locked: true, calibrated: null } }));
    expect(retired.status).toBe('retired');
  });

  it('lifts a statistics flag once the data is healthy again', () => {
    const r = assess(base({ current: { status: 'flagged', source: 'stats', locked: false, calibrated: null }, attempts: 30, passRate: 0.5, discrimination: 0.3 }));
    expect(r).toMatchObject({ status: 'active' });
    const notYet = assess(base({ current: { status: 'flagged', source: 'stats', locked: false, calibrated: null }, attempts: 15, passRate: 0.5, discrimination: 0.3 }));
    expect(notYet.status).toBe('flagged');
  });

  it('reports that the answer data contradicts do not keep a question out, and do not re-flag it later', () => {
    const evidence = { attempts: 60, passRate: 0.6, discrimination: 0.4, exposures: 400, reports: { incorrect: 1, ambiguous: 1 } };
    const first = assess(base({ ...evidence, current: { status: 'flagged', source: 'reports', locked: false, calibrated: null } }));
    expect(first).toMatchObject({ status: 'active', source: 'stats' });
    const second = assess(base({ ...evidence, current: { status: 'active', source: 'stats', locked: false, calibrated: null } }));
    expect(second.status).toBe('active'); // stable: no flip-flop
  });

  it('keeps a reported question out while there is not enough evidence to clear it', () => {
    const r = assess(base({ attempts: 12, discrimination: 0.4, reports: { incorrect: 1, ambiguous: 1 }, current: { status: 'flagged', source: 'reports', locked: false, calibrated: null } }));
    expect(r.status).toBe('flagged');
  });

  it('three "incorrect" reports retire a question even when the numbers look fine', () => {
    const r = assess(base({ attempts: 80, discrimination: 0.5, exposures: 1000, reports: { incorrect: 3 } }));
    expect(r.status).toBe('retired');
  });

  it('notes questions that tell us nothing', () => {
    const r = assess(base({ attempts: 25, passRate: 0.99, meanGap: 0.2 }));
    expect(r.notes.join(' ')).toMatch(/tells us little/);
    expect(r.status).toBe('active');
  });
});
