'use strict';

/**
 * Compare readiness across several job descriptions ("which of these should I go for, and what do I learn
 * first?"). Each job consults the knowledge graph (report.final) and is scored by the same readiness code as the
 * final report; nothing is stored.
 */

const { badRequest, notFound } = require('../lib/errors');
const { computeReadiness, strengthsAndGaps } = require('../report/readiness');

const MIN_JOBS = 2;
const MAX_JOBS = 4;

function createCompareService({ graph, loadJd, latestInterview }) {
  async function compare({ userId, jdIds }) {
    const ids = [...new Set(jdIds)];
    if (ids.length < MIN_JOBS || ids.length > MAX_JOBS) throw badRequest(`Choose between ${MIN_JOBS} and ${MAX_JOBS} different job descriptions.`);

    const jobs = [];
    for (const id of ids) {
      const jd = await loadJd(id, userId);
      if (!jd) throw notFound('Job description not found');
      if (jd.status && jd.status !== 'ready') throw badRequest('One of those job descriptions is still being analysed.');
      const ctx = await graph.consultGraph({ userId, purpose: 'report.final', jdId: id });
      graph.assertGraphContext(ctx, { userId, purposes: ['report.final'] });
      const iv = await latestInterview(userId, id);
      const readiness = computeReadiness(ctx, iv ? { overall: Number(iv.overall_score) } : null);
      const { strengths, gaps } = strengthsAndGaps(readiness.rows);
      jobs.push({
        jd_id: id, role: jd.role_title || ctx.target?.roleTitle || 'Role', company: jd.company || null,
        readiness: { score: readiness.score, verdict: readiness.verdict_label, confidence: readiness.confidence, verified_share: readiness.verified_share },
        must_have_gaps: readiness.must_have_gaps,
        top_gaps: gaps.slice(0, 4).map((g) => ({ skill: g.skill, importance: g.importance, kind: g.kind })),
        strengths: strengths.slice(0, 3).map((s) => s.skill),
        required: readiness.rows.map((r) => ({ name: r.name, display: r.display, importance: r.importance, level: r.level })),
      });
    }

    // Skills that several jobs need and the candidate is short of: learning them pays off more than once.
    const need = new Map();
    for (const j of jobs) {
      for (const r of j.required) {
        if (r.level != null && r.level >= 6) continue;
        const e = need.get(r.name) || { skill: r.display, jobs: [], must_have_in: 0 };
        e.jobs.push(j.jd_id);
        if (r.importance === 'must_have') e.must_have_in += 1;
        need.set(r.name, e);
      }
    }
    const shared = [...need.values()].filter((e) => e.jobs.length >= 2).sort((a, b) => b.jobs.length - a.jobs.length || b.must_have_in - a.must_have_in).slice(0, 8);
    const ranked = jobs.filter((j) => j.readiness.score != null).sort((a, b) => b.readiness.score - a.readiness.score);
    const clearWinner = ranked.length >= 2 && ranked[0].readiness.score - ranked[1].readiness.score >= 5;
    return {
      jobs: jobs.map((j) => {
        const copy = { ...j };
        delete copy.required;
        return copy;
      }),
      best_fit: ranked[0] ? { jd_id: ranked[0].jd_id, role: ranked[0].role, clear: clearWinner } : null,
      shared_gaps: shared.map((e) => ({ skill: e.skill, jobs: e.jobs.length, must_have_in: e.must_have_in })),
      note: clearWinner ? 'One job is clearly closer to ready than the others.' : 'These jobs are close in readiness; the shared gaps are the best place to start.',
    };
  }

  return { compare };
}

module.exports = { createCompareService, MIN_JOBS, MAX_JOBS };
