'use strict';

/**
 * The final readiness report.
 *
 * Hard rule (docs/ARCHITECTURE.md section 8): a report is only ever written after consulting the
 * knowledge graph. `generate` calls consultGraph('report.final') and refuses to continue without
 * a stamped context. Everything numeric is computed from the graph, the assessments and the
 * interview; the LLM only writes the commentary, with a rule-based fallback.
 */

const { AppError, notFound } = require('../lib/errors');
const { computeReadiness, strengthsAndGaps } = require('./readiness');
const { buildPlan } = require('./plan');
const { deterministicNarrative } = require('./narrative');

const REPORT_VERSION = 1;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RESOURCE_SKILLS = 10;

const round = (n, dp = 1) => Math.round(n * 10 ** dp) / 10 ** dp;

function summariseAssessments(tests) {
  const bySkill = new Map();
  const byMode = {};
  for (const t of tests) {
    byMode[t.mode] = (byMode[t.mode] || 0) + 1;
    for (const s of t.scores || []) {
      const key = String(s.skill).toLowerCase().trim();
      if (!bySkill.has(key)) bySkill.set(key, { skill: s.skill, total: 0, n: 0 });
      const e = bySkill.get(key);
      e.total += Number(s.score);
      e.n += 1;
    }
  }
  const scored = tests.filter((t) => t.overall_score != null);
  return {
    count: tests.length,
    by_mode: byMode,
    average: scored.length ? round(scored.reduce((a, t) => a + t.overall_score, 0) / scored.length) : null,
    per_skill: [...bySkill.values()].map((e) => ({ skill: e.skill, score: round(e.total / e.n), questions: e.n })).sort((a, b) => a.score - b.score),
    recent: tests.slice(0, 5).map((t) => ({ id: t.id, mode: t.mode, score: t.overall_score, completed_at: t.completed_at })),
  };
}

function summariseInterview(row) {
  if (!row) return null;
  const r = row.results || {};
  return {
    id: row.id,
    completed_at: row.completed_at,
    overall: r.overall ?? (row.overall_score == null ? null : Number(row.overall_score)),
    dimensions: r.dimensions || {},
    communication: r.communication || {},
    strengths: (r.strengths || []).slice(0, 4),
    improvements: (r.improvements || []).slice(0, 4),
    trend: r.trend ?? null,
    summary: r.narrative?.summary || null,
    graph_insights: (r.graph?.insights || []).slice(0, 5).map((i) => i.message),
    answers_evaluated: r.answers_evaluated ?? null,
    note: r.note || null,
  };
}

function compareWithPrevious(prev, current, requirements) {
  if (!prev) return null;
  const before = new Map((prev.data.requirements || []).map((r) => [r.name, r.level]));
  const improved = [];
  const regressed = [];
  for (const r of requirements) {
    if (r.level == null) continue;
    const was = before.get(r.name) ?? null; // null = there was no evidence at all last time
    const delta = round(r.level - (was ?? 0));
    if (delta >= 1) improved.push({ skill: r.display, from: was, to: r.level });
    else if (delta <= -1) regressed.push({ skill: r.display, from: was, to: r.level });
  }
  return {
    previous_report_id: prev.id,
    previous_date: prev.created_at,
    previous_readiness: prev.readiness,
    readiness_delta: current - (prev.readiness ?? 0),
    improved,
    regressed,
  };
}

function evidenceLevel(testsCount, hasInterview, verifiedShare) {
  if (testsCount === 0 && !hasInterview && verifiedShare === 0) return 'profile_only';
  if (verifiedShare >= 60 && hasInterview) return 'strong';
  return 'partial';
}

function createReportService({ repo, graph, profiles, loadJd, narrate, retrieveResources = async () => [], log = console, now = () => new Date() }) {
  async function resourcesFor(names) {
    const out = new Map();
    await Promise.all(
      names.map(async (name) => {
        try {
          const list = await retrieveResources(name);
          if (list.length) out.set(name, list);
        } catch (err) {
          log.debug?.({ err: err.message, skill: name }, 'no study resources found');
        }
      })
    );
    return out;
  }

  async function generate({ userId, jdId, resumeId = null }) {
    const jd = await loadJd(jdId, userId);
    if (!jd) throw notFound('Job description not found');
    if (jd.status && jd.status !== 'ready') throw new AppError(409, 'JD_NOT_READY', 'That job description is still being analysed.');

    // THE graph consultation. Fails closed (503) if Neo4j is unavailable.
    const ctx = await graph.consultGraph({ userId, purpose: 'report.final', jdId });
    const consultationId = graph.assertGraphContext(ctx, { userId, purposes: ['report.final'] });

    const [tests, interviewRow, profile, dueReviews] = await Promise.all([
      repo.completedTests(userId, jdId),
      repo.latestInterview(userId, jdId),
      profiles.get(userId),
      repo.reviewDue(userId),
    ]);
    const interview = summariseInterview(interviewRow);
    const assessments = summariseAssessments(tests);

    const readiness = computeReadiness(ctx, interview);
    const { strengths, gaps } = strengthsAndGaps(readiness.rows);
    const resources = await resourcesFor(ctx.focus.filter((f) => f.required).slice(0, RESOURCE_SKILLS).map((f) => f.name));
    const plan = buildPlan(ctx, readiness.rows, profile, resources);

    const requirements = readiness.rows.map((r) => ({
      name: r.name, display: r.display, category: r.category, importance: r.importance, status: r.status,
      level: r.level, verified: r.verified, assessments: r.assessments, weak_prerequisites: r.weak_prerequisites,
    }));
    const readinessOut = { ...readiness };
    delete readinessOut.rows;

    const report = {
      version: REPORT_VERSION,
      role: jd.role_title || ctx.target?.roleTitle || 'the target role',
      company: jd.company || null,
      seniority: ctx.target?.seniority || null,
      candidate: { name: ctx.user?.name || null },
      generated_at: now().toISOString(),
      evidence: {
        level: evidenceLevel(assessments.count, !!interview, readiness.verified_share),
        assessments: assessments.count,
        interviews: interview ? 1 : 0,
      },
      readiness: readinessOut,
      requirements,
      strengths,
      gaps,
      assessments,
      interview,
      plan,
      due_reviews: dueReviews,
      graph: { consultation_id: consultationId, summary: ctx.summary },
    };

    // Created ahead of narration so the progress comparison can use the previous report.
    const prev = await repo.previousFor(userId, jdId, now());
    report.progress = compareWithPrevious(prev, readiness.score ?? 0, requirements);

    try {
      report.narrative = await narrate(report, userId);
    } catch (err) {
      log.warn?.({ err: err.message }, 'report narrative failed; using rule-based summary');
      report.narrative = deterministicNarrative(report);
    }

    const saved = await repo.insert({
      userId, resumeId, jdId, consultationId,
      readiness: readiness.score, verdict: readiness.verdict, confidence: readiness.confidence,
      data: report,
    });
    await graph.consultations.linkRef(consultationId, saved.id).catch((err) => log.warn?.({ err: err.message }, 'could not link consultation to report'));
    return { id: saved.id, created_at: saved.created_at, ...report };
  }

  async function get(userId, id) {
    if (!UUID.test(String(id))) throw notFound('Report not found');
    const row = await repo.findForUser(id, userId);
    if (!row) throw notFound('Report not found');
    return { id: row.id, created_at: row.created_at, ...row.data };
  }

  async function list(userId) {
    return repo.listForUser(userId);
  }

  return { generate, get, list };
}

module.exports = { createReportService, summariseAssessments, summariseInterview, compareWithPrevious, evidenceLevel };
