'use strict';

/**
 * All Neo4j reads and writes used by the knowledge-graph gateway live here.
 *
 *   User -[:CLAIMED {years_experience}]-> Skill            (resume)
 *   User -[:SELF_RATED {level 1-5}]->     Skill            (onboarding)
 *   User -[:DEMONSTRATED {score, question_count, timestamp}]-> Skill   (assessments, history kept)
 *   User -[:TARGETS]-> JobDescription -[:REQUIRES {importance}]-> Skill
 *   User -[:WORKED_ON|HELD_ROLE]-> (Project|Role) -[:USED_SKILL]-> Skill
 *   Skill -[:PREREQUISITE_OF]-> Skill                       (shared ontology)
 */

const neo4j = require('neo4j-driver');
const { driver } = require('../db/neo4j');
const seed = require('../data/skill-graph.seed.json');

const READ = { database: 'neo4j', defaultAccessMode: neo4j.session.READ };
const WRITE = { database: 'neo4j', defaultAccessMode: neo4j.session.WRITE };

const num = (v) => (v == null ? null : typeof v.toNumber === 'function' ? v.toNumber() : Number(v));

/**
 * Everything the graph knows about a user, optionally relative to a target job.
 * @returns {Promise<object>} rows for context.buildContext (`user` is null if the User node doesn't exist)
 */
async function fetchRows(userId, jdId) {
  const session = driver.session(READ);
  try {
    return await session.executeRead(async (tx) => {
      const userRes = await tx.run(
        'MATCH (u:User { id: $userId }) RETURN u.name AS name, u.target_role AS targetRole, u.self_level AS selfLevel',
        { userId }
      );
      if (userRes.records.length === 0) return { user: null };
      const u = userRes.records[0];
      const user = { name: u.get('name'), targetRole: u.get('targetRole'), selfLevel: u.get('selfLevel') };

      let target = null;
      let required = [];
      if (jdId) {
        const t = await tx.run(
          'MATCH (jd:JobDescription { id: $jdId }) RETURN jd.role_title AS roleTitle, jd.seniority AS seniority',
          { jdId }
        );
        if (t.records.length) {
          target = { roleTitle: t.records[0].get('roleTitle'), seniority: t.records[0].get('seniority') };
          const r = await tx.run(
            `MATCH (:JobDescription { id: $jdId })-[r:REQUIRES]->(s:Skill)
             RETURN s.name AS name, coalesce(s.display_name, s.name) AS display, s.category AS category, r.importance AS importance`,
            { jdId }
          );
          required = r.records.map((x) => ({
            name: x.get('name'), display: x.get('display'), category: x.get('category'), importance: x.get('importance'),
          }));
        }
      }

      const claimed = (
        await tx.run(
          `MATCH (:User { id: $userId })-[c:CLAIMED]->(s:Skill)
           RETURN s.name AS name, coalesce(s.display_name, s.name) AS display, s.category AS category, c.years_experience AS years`,
          { userId }
        )
      ).records.map((x) => ({ name: x.get('name'), display: x.get('display'), category: x.get('category'), years: num(x.get('years')) }));

      const selfRated = (
        await tx.run(
          `MATCH (:User { id: $userId })-[r:SELF_RATED]->(s:Skill)
           RETURN s.name AS name, coalesce(s.display_name, s.name) AS display, r.level AS level`,
          { userId }
        )
      ).records.map((x) => ({ name: x.get('name'), display: x.get('display'), level: num(x.get('level')) }));

      const demonstrated = (
        await tx.run(
          `MATCH (:User { id: $userId })-[d:DEMONSTRATED]->(s:Skill)
           RETURN s.name AS name, coalesce(s.display_name, s.name) AS display,
                  d.score AS score, d.question_count AS questionCount, toString(d.timestamp) AS at
           ORDER BY d.timestamp DESC`,
          { userId }
        )
      ).records.map((x) => ({
        name: x.get('name'), display: x.get('display'), score: num(x.get('score')),
        questionCount: num(x.get('questionCount')), at: x.get('at'),
      }));

      const evidence = (
        await tx.run(
          `MATCH (:User { id: $userId })-[:WORKED_ON|HELD_ROLE]->(e)-[:USED_SKILL]->(s:Skill)
           RETURN s.name AS name, labels(e)[0] AS kind, coalesce(e.name, e.title) AS label, e.company AS company`,
          { userId }
        )
      ).records.map((x) => ({ name: x.get('name'), kind: x.get('kind'), label: x.get('label'), company: x.get('company') }));

      const names = [...new Set([...required, ...claimed, ...selfRated, ...demonstrated].map((x) => x.name))];
      const prerequisites = names.length
        ? (
            await tx.run(
              `MATCH (p:Skill)-[:PREREQUISITE_OF]->(s:Skill)
               WHERE s.name IN $names
               RETURN s.name AS skill, p.name AS prereq, coalesce(p.display_name, p.name) AS prereqDisplay`,
              { names }
            )
          ).records.map((x) => ({ skill: x.get('skill'), prereq: x.get('prereq'), prereqDisplay: x.get('prereqDisplay') }))
        : [];

      return { user, target, required, claimed, selfRated, demonstrated, evidence, prerequisites };
    });
  } finally {
    await session.close();
  }
}

// ── Writes ────────────────────────────────────────────────────────────────────

/** Mirror the user's self-ratings into the graph (idempotent upsert). */
async function writeSelfRatings(userId, ratings) {
  if (!ratings.length) return;
  const session = driver.session(WRITE);
  try {
    await session.executeWrite((tx) =>
      tx.run(
        `UNWIND $ratings AS r
         MATCH (u:User { id: $userId })
         MERGE (s:Skill { name: r.name })
           ON CREATE SET s.display_name = r.display
         MERGE (u)-[e:SELF_RATED]->(s)
         SET e.level = r.level, e.at = datetime()`,
        { userId, ratings }
      )
    );
  } finally {
    await session.close();
  }
}

/** Record the user's stated goals on their User node so agents can read them from the graph. */
async function writeUserGoals(userId, goals) {
  const session = driver.session(WRITE);
  try {
    await session.executeWrite((tx) =>
      tx.run(
        `MATCH (u:User { id: $userId })
         SET u.target_role = $targetRole, u.timeline_weeks = $timelineWeeks,
             u.weekly_hours = $weeklyHours, u.self_level = $selfLevel, u.updated_at = datetime()`,
        {
          userId,
          targetRole: goals.target_role ?? null,
          timelineWeeks: goals.timeline_weeks ?? null,
          weeklyHours: goals.weekly_hours ?? null,
          selfLevel: goals.self_level ?? null,
        }
      )
    );
  } finally {
    await session.close();
  }
}

/** Make `jdId` the user's single active target. */
async function setTarget(userId, jdId) {
  const session = driver.session(WRITE);
  try {
    await session.executeWrite(async (tx) => {
      await tx.run('MATCH (:User { id: $userId })-[t:TARGETS]->() DELETE t', { userId });
      await tx.run(
        `MATCH (u:User { id: $userId }), (jd:JobDescription { id: $jdId })
         MERGE (u)-[:TARGETS]->(jd)`,
        { userId, jdId }
      );
    });
  } finally {
    await session.close();
  }
}

/**
 * Sync the prerequisite ontology into Neo4j (idempotent and exact): edges in the seed are created, and
 * PREREQUISITE_OF edges no longer in the seed are removed, so correcting the seed corrects the graph.
 * Every PREREQUISITE_OF edge belongs to the shared ontology; nothing else creates them.
 */
async function syncOntology(displayByName) {
  const pairs = seed.prerequisites.map(([from, to]) => ({
    from, to, fromDisplay: displayByName[from] || from, toDisplay: displayByName[to] || to,
  }));
  const keys = seed.prerequisites.map(([from, to]) => `${from}->${to}`);
  const session = driver.session(WRITE);
  try {
    await session.executeWrite(async (tx) => {
      await tx.run(
        `UNWIND $pairs AS p
         MERGE (a:Skill { name: p.from }) ON CREATE SET a.display_name = p.fromDisplay
         MERGE (b:Skill { name: p.to })   ON CREATE SET b.display_name = p.toDisplay
         MERGE (a)-[:PREREQUISITE_OF]->(b)`,
        { pairs }
      );
      await tx.run(
        `MATCH (a:Skill)-[r:PREREQUISITE_OF]->(b:Skill)
         WHERE NOT (a.name + '->' + b.name) IN $keys
         DELETE r`,
        { keys }
      );
    });
  } finally {
    await session.close();
  }
}

module.exports = { fetchRows, writeSelfRatings, writeUserGoals, setTarget, syncOntology };
