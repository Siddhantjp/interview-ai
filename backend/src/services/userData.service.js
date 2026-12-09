'use strict';

const { pool } = require('../db/postgres');
const { driver } = require('../db/neo4j');
const logger = require('../lib/logger');

/**
 * Permanently delete a user and everything they own, across stores.
 *
 * Neo4j is purged first: if it fails we abort before touching Postgres, so the
 * user can retry and we never end up with orphaned graph data and no owner.
 * Postgres rows go via ON DELETE CASCADE from `users`.
 */
async function deleteAllUserData(userId) {
  const [{ rows: resumes }, { rows: jds }] = await Promise.all([
    pool.query('SELECT id FROM resumes WHERE user_id = $1', [userId]),
    pool.query('SELECT id FROM job_descriptions WHERE user_id = $1', [userId]),
  ]);

  const session = driver.session({ database: 'neo4j' });
  try {
    await session.executeWrite(async (tx) => {
      // Nodes scoped to a user (Project/Role/Education carry _owner)
      await tx.run('MATCH (n) WHERE n._owner = $userId DETACH DELETE n', { userId });
      await tx.run('MATCH (u:User { id: $userId }) DETACH DELETE u', { userId });
      await tx.run('MATCH (r:Resume) WHERE r.id IN $ids DETACH DELETE r', {
        ids: resumes.map((r) => r.id),
      });
      await tx.run('MATCH (j:JobDescription) WHERE j.id IN $ids DETACH DELETE j', {
        ids: jds.map((j) => j.id),
      });
    });
  } finally {
    await session.close();
  }

  await pool.query('DELETE FROM users WHERE id = $1', [userId]);
  logger.info({ userId }, 'user account and data deleted');
}

module.exports = { deleteAllUserData };
