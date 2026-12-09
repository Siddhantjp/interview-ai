'use strict';

const { driver } = require('../db/neo4j');
const { pool } = require('../db/postgres');
const graph = require('../graph');
const logger = require('../lib/logger');
const { notFound } = require('../lib/errors');

const normalizeSkill = (name) => (name || '').toLowerCase().trim();

// ── Neo4j: Ingest JD skills ───────────────────────────────────────────────────

/**
 * Write a JobDescription node and its required Skill relationships into Neo4j.
 * Rebuilt from scratch on every run, so re-processing never leaves stale edges.
 */
async function ingestJDToGraph(jdId, structuredData) {
  const session = driver.session({ database: 'neo4j' });
  try {
    await session.executeWrite(async (tx) => {
      await tx.run(
        `MERGE (jd:JobDescription { id: $jdId })
         ON CREATE SET jd.created_at = datetime()
         SET jd.role_title = $roleTitle, jd.seniority = $seniority`,
        { jdId, roleTitle: structuredData.role_title || '', seniority: structuredData.seniority_level || null }
      );
      await tx.run('MATCH (:JobDescription { id: $jdId })-[r:REQUIRES]->() DELETE r', { jdId });

      const skills = (structuredData.required_skills || [])
        .map((s) => ({
          name: normalizeSkill(s.name),
          display: s.name,
          category: s.category || 'tool',
          importance: s.importance === 'must_have' ? 'must_have' : 'nice_to_have',
        }))
        .filter((s) => s.name);

      await tx.run(
        `UNWIND $skills AS sk
         MERGE (s:Skill { name: sk.name })
           ON CREATE SET s.category = sk.category, s.display_name = sk.display
         SET s.display_name = coalesce(s.display_name, sk.display)
         WITH s, sk
         MATCH (jd:JobDescription { id: $jdId })
         MERGE (jd)-[r:REQUIRES]->(s)
         SET r.importance = sk.importance`,
        { skills, jdId }
      );
    });
  } finally {
    await session.close();
  }
  logger.info({ jdId }, 'job description ingested into graph');
}

// ── Public Service Function ───────────────────────────────────────────────────

const pct = (n, d) => (d === 0 ? 100 : Math.round((n / d) * 100));

/**
 * Gap analysis REPORT. Always produced from a consultation of the knowledge
 * graph, so it reflects every kind of evidence (resume, self-ratings, assessments)
 * — not just what the resume claims.
 *
 * @returns {Promise<object>} report (also persisted)
 */
async function analyzeGap(userId, resumeId, jdId) {
  const { rows } = await pool.query('SELECT structured_data FROM job_descriptions WHERE id = $1', [jdId]);
  if (!rows[0]) throw notFound('Job description not found');

  // 1. Put the job's requirements into the graph and make it the user's target
  await ingestJDToGraph(jdId, rows[0].structured_data);
  await graph.queries.setTarget(userId, jdId);

  // 2. Consult the knowledge graph — mandatory for any report
  const ctx = await graph.consultGraph({ userId, purpose: 'report.gap_analysis', jdId });
  const consultationId = graph.assertGraphContext(ctx, { userId, purposes: ['report.gap_analysis'] });

  const all = [...ctx.skills.values()];
  const required = all.filter((s) => s.required);
  const matched = required.filter((s) => s.status !== 'missing');
  const missing = required.filter((s) => s.status === 'missing');
  const extra = all.filter((s) => !s.required && s.status !== 'missing');
  const mustHave = required.filter((s) => s.importance === 'must_have');

  const report = {
    matched_skills: matched.map((s) => ({
      name: s.display,
      importance: s.importance,
      years_experience: s.claimedYears,
      status: s.status,
      mastery: s.mastery.level,
    })),
    missing_skills: missing.map((s) => ({ name: s.display, importance: s.importance })),
    extra_skills: extra.map((s) => ({ name: s.display, years_experience: s.claimedYears, status: s.status })),
    match_percentage: pct(matched.length, required.length),
    must_have_match_percentage: pct(mustHave.filter((s) => s.status !== 'missing').length, mustHave.length),
    verified_percentage: ctx.summary.verified_pct ?? 0,
    strengths: ctx.summary.strengths,
    summary: {
      total_required: required.length,
      matched_count: matched.length,
      missing_count: missing.length,
      extra_count: extra.length,
      verified_count: ctx.summary.required_verified,
    },
    focus: ctx.focus.slice(0, 8).map((f) => ({ name: f.display, status: f.status, level: f.level, reason: f.reason })),
    graph_consultation_id: consultationId,
  };

  const insert = await pool.query(
    `INSERT INTO gap_analyses (user_id, resume_id, jd_id, report, consultation_id)
     VALUES ($1, $2, $3, $4::jsonb, $5) RETURNING id`,
    [userId, resumeId, jdId, JSON.stringify(report), consultationId]
  );
  await graph.consultations.linkRef(consultationId, insert.rows[0].id).catch(() => {});
  logger.info(
    { userId, jdId, matched: matched.length, missing: missing.length, match: report.match_percentage, consultationId },
    'gap analysis complete'
  );
  return report;
}

/** The most recent gap analysis report for a resume. */
async function getLatestGapReport(resumeId) {
  const { rows } = await pool.query(
    `SELECT ga.*, jd.role_title, jd.company
       FROM gap_analyses ga
       JOIN job_descriptions jd ON jd.id = ga.jd_id
      WHERE ga.resume_id = $1
      ORDER BY ga.created_at DESC
      LIMIT 1`,
    [resumeId]
  );
  return rows[0] || null;
}

module.exports = { analyzeGap, getLatestGapReport, ingestJDToGraph };
