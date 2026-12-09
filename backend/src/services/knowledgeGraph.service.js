'use strict';

const { driver } = require('../db/neo4j');
const { pool } = require('../db/postgres');
const skillResolver = require('./skills');
const logger = require('../lib/logger');

// ── Helpers ───────────────────────────────────────────────────────────────────

// ── Constraint Setup ──────────────────────────────────────────────────────────

/**
 * Ensure Neo4j uniqueness constraints exist.
 * Safe to call multiple times — IF NOT EXISTS is idempotent.
 */
async function ensureConstraints(session) {
  const constraints = [
    'CREATE CONSTRAINT user_id_unique IF NOT EXISTS FOR (u:User) REQUIRE u.id IS UNIQUE',
    'CREATE CONSTRAINT skill_name_unique IF NOT EXISTS FOR (s:Skill) REQUIRE s.name IS UNIQUE',
  ];
  for (const cypher of constraints) {
    await session.run(cypher);
  }
  console.log('[KnowledgeGraph] Constraints verified.');
}

// ── Core Ingestion ────────────────────────────────────────────────────────────

/**
 * Ingest a resume's structured data into Neo4j.
 *
 * Semantics: the ingested resume REPLACES the user's previous resume-derived data
 * (CLAIMED edges, projects, roles, education) in one transaction, so re-uploading
 * a resume never leaves stale claims behind. Assessment results (DEMONSTRATED
 * edges) are untouched. Skills are canonicalized through the skill ontology.
 *
 * @param {string} resumeId - UUID matching the Postgres resumes.id
 * @param {string} userId   - UUID of the owning user (the graph User node id)
 * @returns {Promise<object>} counts
 */
async function ingestResumeToGraph(resumeId, userId) {
  const { rows } = await pool.query('SELECT id, structured_data FROM resumes WHERE id = $1', [resumeId]);
  const record = rows[0];
  if (!record) throw new Error(`Resume not found: ${resumeId}`);
  if (!record.structured_data || record.structured_data._extraction_error) {
    throw new Error(`No structured_data for resume ${resumeId} — run /extract first`);
  }

  const sd = record.structured_data;
  const pi = sd.personal_info || {};

  // Canonicalize every skill mention (idempotent for already-normalized data).
  const mentioned = [
    ...(sd.skills || []).map((x) => x.name),
    ...(sd.projects || []).flatMap((p) => p.skills_used || []),
    ...(sd.experience || []).flatMap((e) => e.skills_used || []),
  ];
  const resolved = await skillResolver.resolveMany(mentioned);

  // One entry per canonical skill; top-level entries carry years of experience.
  const claimed = new Map();
  const upsertClaim = (raw, category, years) => {
    const c = resolved.get(raw);
    if (!c) return null;
    const prev = claimed.get(c.name);
    const yrs = years ?? null;
    if (!prev) {
      claimed.set(c.name, { name: c.name, display: c.display_name, category: c.category || category || 'tool', years: yrs });
    } else if (yrs != null && (prev.years == null || yrs > prev.years)) {
      prev.years = yrs;
    }
    return c.name;
  };
  for (const x of sd.skills || []) upsertClaim(x.name, x.category, x.years_experience);
  for (const p of sd.projects || []) for (const n of p.skills_used || []) upsertClaim(n);
  for (const e of sd.experience || []) for (const n of e.skills_used || []) upsertClaim(n);

  const canonList = (names) => [...new Set((names || []).map((n) => resolved.get(n)?.name).filter(Boolean))];

  const session = driver.session({ database: 'neo4j' });
  let nodesCreated = 0;
  let relationshipsCreated = 0;

  try {
    await ensureConstraints(session);

    await session.executeWrite(async (tx) => {
      const tally = (res) => {
        const u = res.summary.counters.updates();
        nodesCreated += u.nodesCreated;
        relationshipsCreated += u.relationshipsCreated;
      };

      // 1. Clear this user's previous resume-derived data
      await tx.run(`MATCH (:User { id: $userId })-[r:CLAIMED { source: 'resume' }]->() DELETE r`, { userId });
      await tx.run('MATCH (n) WHERE n._owner = $userId DETACH DELETE n', { userId });

      // 2. User node
      tally(
        await tx.run(
          `MERGE (u:User { id: $userId })
           ON CREATE SET u.created_at = datetime()
           SET u.name = $name, u.email = $email, u.location = $location,
               u.total_years_experience = $totalYears, u.updated_at = datetime()`,
          {
            userId,
            name: pi.name || '',
            email: pi.email || '',
            location: pi.location || '',
            totalYears: sd.total_years_experience ?? null,
          }
        )
      );

      // 3. Claimed skills (batched)
      tally(
        await tx.run(
          `UNWIND $skills AS sk
           MERGE (s:Skill { name: sk.name })
           ON CREATE SET s.display_name = sk.display, s.category = sk.category
           SET s.display_name = coalesce(s.display_name, sk.display)
           WITH s, sk
           MATCH (u:User { id: $userId })
           MERGE (u)-[r:CLAIMED { source: 'resume' }]->(s)
           SET r.years_experience = sk.years, r.resume_id = $resumeId`,
          { skills: [...claimed.values()], userId, resumeId }
        )
      );

      // 4. Projects and their skills
      for (const project of sd.projects || []) {
        if (!project.name) continue;
        tally(
          await tx.run(
            `MATCH (u:User { id: $userId })
             CREATE (p:Project { name: $name, description: $description, duration: $duration, _owner: $userId })
             CREATE (u)-[:WORKED_ON]->(p)
             WITH p
             UNWIND $skills AS skill
             MATCH (s:Skill { name: skill })
             MERGE (p)-[:USED_SKILL]->(s)`,
            {
              userId,
              name: project.name,
              description: project.description || '',
              duration: project.duration || null,
              skills: canonList(project.skills_used),
            }
          )
        );
      }

      // 5. Roles and their skills
      for (const exp of sd.experience || []) {
        if (!exp.company || !exp.role) continue;
        tally(
          await tx.run(
            `MATCH (u:User { id: $userId })
             CREATE (r:Role { title: $title, company: $company, duration: $duration, _owner: $userId })
             CREATE (u)-[:HELD_ROLE]->(r)
             WITH r
             UNWIND $skills AS skill
             MATCH (s:Skill { name: skill })
             MERGE (r)-[:USED_SKILL]->(s)`,
            { userId, title: exp.role, company: exp.company, duration: exp.duration || '', skills: canonList(exp.skills_used) }
          )
        );
      }

      // 6. Education
      for (const edu of sd.education || []) {
        if (!edu.institution) continue;
        tally(
          await tx.run(
            `MATCH (u:User { id: $userId })
             CREATE (e:Education { institution: $institution, degree: $degree, year: $year, _owner: $userId })
             CREATE (u)-[:STUDIED_AT]->(e)`,
            { userId, institution: edu.institution, degree: edu.degree || '', year: edu.year || null }
          )
        );
      }
    });
  } finally {
    await session.close();
  }

  // Only the most recently ingested resume is "active in the graph" for this user.
  await pool.query(
    `UPDATE resumes
        SET graph_ingested = (id = $1),
            graph_ingested_at = CASE WHEN id = $1 THEN NOW() ELSE graph_ingested_at END
      WHERE user_id = $2`,
    [resumeId, userId]
  );
  logger.info({ resumeId, userId, skills: claimed.size, nodesCreated, relationshipsCreated }, 'resume ingested into graph');

  return {
    nodes_created: nodesCreated,
    relationships_created: relationshipsCreated,
    skills_count: claimed.size,
    projects_count: (sd.projects || []).length,
    experience_count: (sd.experience || []).length,
    education_count: (sd.education || []).length,
  };
}

// ── Debug: fetch full user graph ──────────────────────────────────────────────

/**
 * Return all nodes and relationships connected to a User node.
 * For dev/debugging only.
 *
 * @param {string} userId - The User.id (same as resume UUID)
 */
const neo4j = require('neo4j-driver');
const TEMPORAL = ['isDate', 'isDateTime', 'isLocalDateTime', 'isTime', 'isLocalTime', 'isDuration'];

/** Neo4j driver values (Integer, temporal types) to plain JSON: numbers and ISO strings. */
function plain(v) {
  if (v == null || typeof v !== 'object') return v;
  if (neo4j.isInt(v)) return neo4j.integer.inSafeRange(v) ? v.toNumber() : v.toString();
  if (TEMPORAL.some((f) => neo4j[f](v))) return v.toString();
  if (Array.isArray(v)) return v.map(plain);
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
}

async function getUserGraph(userId) {
  const session = driver.session({ database: 'neo4j' });
  try {
    const result = await session.run(
      `MATCH (u:User { id: $userId })-[r]->(n)
       RETURN u, type(r) AS rel_type, r, labels(n) AS node_labels, n
       ORDER BY node_labels, rel_type`,
      { userId }
    );

    const nodes = new Map();
    const relationships = [];

    // Always include User node
    if (result.records.length > 0) {
      const u = result.records[0].get('u');
      nodes.set(u.identity.toString(), {
        id: u.identity.toString(),
        labels: u.labels,
        properties: plain(u.properties),
      });
    }

    for (const record of result.records) {
      const n = record.get('n');
      const r = record.get('r');
      const nodeId = n.identity.toString();

      if (!nodes.has(nodeId)) {
        nodes.set(nodeId, {
          id: nodeId,
          labels: record.get('node_labels'),
          properties: plain(n.properties),
        });
      }

      relationships.push({
        type: record.get('rel_type'),
        properties: plain(r.properties),
        start: r.start.toString(),
        end: r.end.toString(),
      });
    }

    return {
      user_id: userId,
      node_count: nodes.size,
      relationship_count: relationships.length,
      nodes: Array.from(nodes.values()),
      relationships,
    };
  } finally {
    await session.close();
  }
}

module.exports = { ingestResumeToGraph, getUserGraph, plain };
