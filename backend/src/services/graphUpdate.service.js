'use strict';

const { driver } = require('../db/neo4j');
const { pool } = require('../db/postgres');
const graph = require('../graph');

const normalizeSkill = (name) => (name || '').toLowerCase().trim();

/**
 * Write DEMONSTRATED relationships into Neo4j for each skill scored in the test.
 *
 * Design decisions:
 * - Uses CREATE (not MERGE) for the relationship so every session produces a new
 *   edge — this builds a historical record queryable by timestamp.
 * - MERGE on User and Skill nodes to avoid duplicates on those.
 * - Callers can query "latest" with ORDER BY r.timestamp DESC LIMIT 1, or
 *   "average over time" with AVG(r.score).
 *
 * @param {string} userId
 * @param {string} testId
 * @returns {Promise<{ skills_updated, skills }>}
 */
async function updateDemonstratedSkills(userId, testId) {
  console.log(`[GraphUpdate] Updating demonstrated skills for user=${userId} test=${testId}`);

  // 1. Fetch per-skill scores from test_scores
  const { rows: scoreRows } = await pool.query(
    `SELECT skill, AVG(raw_score) AS avg_score, COUNT(*) AS question_count
     FROM test_scores
     WHERE test_id = $1
     GROUP BY skill`,
    [testId]
  );

  if (scoreRows.length === 0) {
    console.warn('[GraphUpdate] No scores found — skipping graph update');
    return { skills_updated: 0, skills: [] };
  }

  const session = driver.session({ database: 'neo4j' });
  const updatedSkills = [];

  try {
    // 2. Fetch existing DEMONSTRATED scores for comparison
    const previousResult = await session.run(
      `MATCH (u:User { id: $userId })-[r:DEMONSTRATED]->(s:Skill)
       RETURN s.name AS skill, r.score AS score
       ORDER BY r.timestamp DESC`,
      { userId }
    );

    const previousBySkill = {};
    for (const record of previousResult.records) {
      const skill = record.get('skill');
      if (!previousBySkill[skill]) {
        previousBySkill[skill] = Number(record.get('score'));
      }
    }

    // 3. Write new DEMONSTRATED edges
    await session.executeWrite(async (tx) => {
      for (const row of scoreRows) {
        const normalizedName = normalizeSkill(row.skill);
        if (!normalizedName) continue;

        const score = Math.round(Number(row.avg_score) * 10) / 10;

        // Ensure User node exists
        await tx.run(
          'MERGE (u:User { id: $userId })',
          { userId }
        );

        // Ensure Skill node exists (normalized name)
        await tx.run(
          'MERGE (s:Skill { name: $name })',
          { name: normalizedName }
        );

        // CREATE a new DEMONSTRATED edge (not MERGE — we want history)
        await tx.run(
          `MATCH (u:User { id: $userId }), (s:Skill { name: $skill })
           CREATE (u)-[:DEMONSTRATED {
             score: $score,
             source: 'test',
             session_id: $testId,
             question_count: $questionCount,
             timestamp: datetime()
           }]->(s)`,
          {
            userId,
            skill: normalizedName,
            score,
            testId,
            questionCount: Number(row.question_count),
          }
        );

        updatedSkills.push({
          skill_name: row.skill,
          normalized: normalizedName,
          score,
          previous_score: previousBySkill[normalizedName] ?? null,
        });
      }
    });

    console.log(
      `[GraphUpdate] Wrote ${updatedSkills.length} DEMONSTRATED edges: ` +
      updatedSkills.map((s) => `${s.skill_name}=${s.score}`).join(', ')
    );
  } finally {
    await session.close();
  }

  return {
    skills_updated: updatedSkills.length,
    skills: updatedSkills,
  };
}

/**
 * Turn per-skill test scores into insights. This is part of the test REPORT, so it
 * consults the knowledge graph (mandatory): the graph supplies what we knew about
 * each skill before the test (stored on the question as graph_basis) and what it
 * says now that the results have been written back.
 *
 * @param {string} userId
 * @param {string} testId
 * @param {Array} perSkill  from scoreTest()/getTestResults()
 * @returns {Promise<{ insights: Array, consultation_id: string, summary: object }>}
 */
async function buildGapInsights(userId, testId, perSkill) {
  const ctx = await graph.consultGraph({ userId, purpose: 'report.test_results', refId: testId });
  const consultationId = graph.assertGraphContext(ctx, { userId, purposes: ['report.test_results'] });

  const { rows } = await pool.query('SELECT questions FROM tests WHERE id = $1 AND user_id = $2', [testId, userId]);
  const basisBySkill = {};
  for (const q of rows[0]?.questions || []) {
    const key = normalizeSkill(q.skill);
    if (q.graph_basis && !basisBySkill[key]) basisBySkill[key] = q.graph_basis;
  }

  const insights = [];
  for (const s of perSkill || []) {
    const key = normalizeSkill(s.skill);
    const score = s.score ?? s.avg_score;
    const before = basisBySkill[key];
    const now = ctx.skills.get(key);
    const unverified = ['claimed_unverified', 'doubtful_claim', 'self_reported'];
    const base = {
      skill: s.skill,
      score,
      status_before: before?.status ?? null,
      mastery_before: before?.mastery_before ?? null,
      mastery_now: now?.mastery.level ?? null,
      status_now: now?.status ?? null,
    };

    let insight = null;
    if (before?.status === 'missing' && score >= 6) {
      insight = { type: 'gap_closed', message: `Flagged as a gap, but you scored ${score}/10 — this gap may be smaller than expected.` };
    } else if (before?.status === 'missing' && score < 4) {
      insight = { type: 'gap_confirmed', message: `Confirmed gap — scored ${score}/10. This is a priority area to develop.` };
    } else if (unverified.includes(before?.status) && score < 5) {
      insight = { type: 'claimed_weak', message: `Claimed or self-rated, but you scored ${score}/10 — worth revisiting before your interview.` };
    } else if (unverified.includes(before?.status) && score >= 8) {
      insight = { type: 'strength_confirmed', message: `Strong performance — scored ${score}/10. Confirmed strength.` };
    } else if (before?.status?.startsWith('verified') && before.mastery_before != null) {
      const delta = Math.round((score - before.mastery_before) * 10) / 10;
      if (delta >= 1.5) insight = { type: 'improved', message: `Up from ${before.mastery_before}/10 to ${score}/10 — your practice is paying off.` };
      else if (delta <= -1.5) insight = { type: 'regressed', message: `Down from ${before.mastery_before}/10 to ${score}/10 — this skill needs another look.` };
    }
    if (!insight) continue;

    if (now?.weakPrerequisites.length && score < 6) {
      insight.message += ` Foundations to review first: ${now.weakPrerequisites.map((p) => p.display).join(', ')}.`;
    }
    insights.push({ ...base, ...insight });
  }

  return { insights, consultation_id: consultationId, summary: ctx.summary };
}

/**
 * Make sure a completed test's results are in the knowledge graph — exactly once.
 * The claim is atomic (so concurrent calls can't write duplicate history); if the
 * write fails the claim is released so a later call can retry.
 *
 * @returns {Promise<{ synced: boolean, skills_updated?: number }>} synced=false when already done
 */
async function syncTestToGraph(userId, testId) {
  const claim = await pool.query(
    `UPDATE tests SET graph_synced_at = NOW()
      WHERE id = $1 AND user_id = $2 AND status = 'completed' AND graph_synced_at IS NULL
  RETURNING id`,
    [testId, userId]
  );
  if (claim.rowCount === 0) return { synced: false };
  try {
    const res = await updateDemonstratedSkills(userId, testId);
    return { synced: true, skills_updated: res.skills_updated, skills: res.skills };
  } catch (err) {
    await pool.query('UPDATE tests SET graph_synced_at = NULL WHERE id = $1', [testId]);
    throw err;
  }
}

/**
 * Write DEMONSTRATED edges for scores that did not come from a test (e.g. a mock interview).
 * History is kept: every call adds new edges, so callers must make it exactly-once.
 *
 * @param {string} userId
 * @param {{ source:string, sessionId:string, scores:Array<{ name:string, display?:string, score:number, questionCount:number }> }} p
 */
async function recordSkillScores(userId, { source, sessionId, scores }) {
  if (!scores.length) return { skills_updated: 0 };
  const session = driver.session({ database: 'neo4j' });
  try {
    await session.executeWrite((tx) =>
      tx.run(
        `MERGE (u:User { id: $userId })
         WITH u
         UNWIND $scores AS sc
         MERGE (s:Skill { name: sc.name })
           ON CREATE SET s.display_name = sc.display
         CREATE (u)-[:DEMONSTRATED {
           score: sc.score, source: $source, session_id: $sessionId,
           question_count: sc.questionCount, timestamp: datetime()
         }]->(s)`,
        { userId, source, sessionId, scores: scores.map((x) => ({ name: normalizeSkill(x.name), display: x.display || x.name, score: Math.round(x.score * 10) / 10, questionCount: x.questionCount })) }
      )
    );
  } finally {
    await session.close();
  }
  return { skills_updated: scores.length };
}

module.exports = { updateDemonstratedSkills, syncTestToGraph, buildGapInsights, recordSkillScores };
