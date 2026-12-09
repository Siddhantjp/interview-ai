'use strict';

/**
 * Where the reference corpus can and cannot ground questions.
 *
 *   skillCoverage()          every skill the app knows: passages, documents and bank questions per skill
 *   jdCoverage(requirements) the same for the skills one job description asks for, in plain words
 *
 * "none" means questions for that skill cannot be grounded in a cited source, so they fall back to
 * ungrounded (or none at all in strict mode).
 */

const { pool } = require('../db/postgres');

const THIN = 5; // fewer passages than this is thin

const level = (chunks) => (chunks === 0 ? 'none' : chunks < THIN ? 'thin' : 'good');

async function skillCoverage(db = pool) {
  const { rows } = await db.query(
    `SELECT s.name, s.display_name, s.category,
            COALESCE(c.chunks, 0)::int AS chunks, COALESCE(c.documents, 0)::int AS documents, COALESCE(q.questions, 0)::int AS questions
       FROM skills s
       LEFT JOIN (SELECT skill, count(*) AS chunks, count(DISTINCT document_id) AS documents
                    FROM corpus_chunks, unnest(skills) AS skill GROUP BY skill) c ON c.skill = s.name
       LEFT JOIN (SELECT skill_name, count(*) AS questions FROM questions WHERE status = 'active' GROUP BY skill_name) q ON q.skill_name = s.name
      WHERE s.source = 'seed'
      ORDER BY chunks ASC, s.category NULLS LAST, s.name`
  );
  const skills = rows.map((r) => ({ ...r, level: level(r.chunks) }));
  const count = (l) => skills.filter((s) => s.level === l).length;
  return { total: skills.length, none: count('none'), thin: count('thin'), good: count('good'), skills };
}

/**
 * @param {{ name: string, importance?: string }[]} requirements  skills a job description asks for
 */
async function jdCoverage(requirements, db = pool) {
  const names = [...new Set(requirements.map((r) => r.name))];
  if (!names.length) return { required: 0, summary: null, skills: [] };
  const { rows } = await db.query(
    `SELECT n AS name, COALESCE(s.display_name, n) AS display_name, COALESCE(c.chunks, 0)::int AS chunks, COALESCE(c.documents, 0)::int AS documents
       FROM unnest($1::text[]) AS n
       LEFT JOIN skills s ON s.name = n
       LEFT JOIN (SELECT skill, count(*) AS chunks, count(DISTINCT document_id) AS documents FROM corpus_chunks, unnest(skills) AS skill WHERE skill = ANY($1::text[]) GROUP BY skill) c ON c.skill = n`,
    [names]
  );
  const info = new Map(rows.map((r) => [r.name, r]));
  const skills = requirements.map((r) => {
    const i = info.get(r.name);
    const l = level(i.chunks);
    return {
      name: r.name, display: i.display_name, importance: r.importance || 'nice_to_have', chunks: i.chunks, documents: i.documents, level: l,
      note: l === 'none' ? 'No reference material yet: questions on this will not cite a source.' : l === 'thin' ? 'Little reference material: expect few grounded questions.' : 'Well covered by cited reference material.',
    };
  }).sort((a, b) => ({ none: 0, thin: 1, good: 2 })[a.level] - ({ none: 0, thin: 1, good: 2 })[b.level] || (a.importance === 'must_have' ? -1 : 1));
  const must = skills.filter((s) => s.importance === 'must_have');
  const covered = (xs) => xs.filter((s) => s.level !== 'none').length;
  return {
    required: skills.length,
    summary: {
      covered: covered(skills), uncovered: skills.length - covered(skills),
      must_have_covered: covered(must), must_have_total: must.length,
      grounded_share: Math.round((covered(skills) / skills.length) * 100),
    },
    skills,
  };
}

module.exports = { skillCoverage, jdCoverage, THIN };
