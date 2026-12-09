'use strict';

/**
 * User model — query helpers for `users`, `refresh_tokens`, `email_tokens`.
 * Every function takes an optional `db` (pool or transaction client) so callers
 * can compose them inside a transaction.
 */

const { pool } = require('../db/postgres');

const PUBLIC_COLUMNS = 'id, email, name, role, email_verified_at, created_at';

// ── Users ─────────────────────────────────────────────────────────────────────

async function findById(id, db = pool) {
  const { rows } = await db.query('SELECT * FROM users WHERE id = $1', [id]);
  return rows[0] || null;
}

async function findByEmail(email, db = pool) {
  const { rows } = await db.query('SELECT * FROM users WHERE lower(email) = lower($1)', [email]);
  return rows[0] || null;
}

/** @throws pg error code 23505 when the email is already registered */
async function create({ email, name, passwordHash }, db = pool) {
  const { rows } = await db.query(
    `INSERT INTO users (email, name, password_hash) VALUES ($1, $2, $3)
     RETURNING ${PUBLIC_COLUMNS}`,
    [email, name || null, passwordHash]
  );
  return rows[0];
}

async function recordLoginSuccess(id, db = pool) {
  await db.query(
    `UPDATE users SET failed_login_count = 0, locked_until = NULL, last_login_at = NOW()
      WHERE id = $1`,
    [id]
  );
}

/** Increment the failure counter; lock the account when it reaches `maxFailures`. */
async function recordLoginFailure(id, { maxFailures, lockMinutes }, db = pool) {
  await db.query(
    `UPDATE users
        SET failed_login_count = failed_login_count + 1,
            locked_until = CASE WHEN failed_login_count + 1 >= $2
                                THEN NOW() + ($3 || ' minutes')::interval
                                ELSE locked_until END,
            updated_at = NOW()
      WHERE id = $1`,
    [id, maxFailures, String(lockMinutes)]
  );
}

async function markEmailVerified(id, db = pool) {
  await db.query(
    'UPDATE users SET email_verified_at = COALESCE(email_verified_at, NOW()), updated_at = NOW() WHERE id = $1',
    [id]
  );
}

async function updatePassword(id, passwordHash, db = pool) {
  await db.query(
    `UPDATE users SET password_hash = $2, failed_login_count = 0, locked_until = NULL,
            updated_at = NOW() WHERE id = $1`,
    [id, passwordHash]
  );
}

async function remove(id, db = pool) {
  await db.query('DELETE FROM users WHERE id = $1', [id]);
}

const toPublic = (u) =>
  u && {
    id: u.id,
    email: u.email,
    name: u.name,
    role: u.role,
    emailVerified: Boolean(u.email_verified_at),
    createdAt: u.created_at,
  };

// ── Refresh tokens ────────────────────────────────────────────────────────────

async function insertRefreshToken(t, db = pool) {
  const { rows } = await db.query(
    `INSERT INTO refresh_tokens (user_id, family_id, token_hash, expires_at, user_agent, ip)
     VALUES ($1, COALESCE($2, gen_random_uuid()), $3, $4, $5, $6) RETURNING *`,
    [t.userId, t.familyId || null, t.tokenHash, t.expiresAt, t.userAgent || null, t.ip || null]
  );
  return rows[0];
}

async function findRefreshToken(tokenHash, db = pool) {
  const { rows } = await db.query('SELECT * FROM refresh_tokens WHERE token_hash = $1', [tokenHash]);
  return rows[0] || null;
}

/**
 * Atomically revoke a token. Returns true only for the caller that actually
 * flipped it, so two concurrent refreshes can't both succeed.
 */
async function revokeRefreshToken(id, replacedBy = null, db = pool) {
  const { rowCount } = await db.query(
    `UPDATE refresh_tokens SET revoked_at = NOW(), replaced_by = $2
      WHERE id = $1 AND revoked_at IS NULL`,
    [id, replacedBy]
  );
  return rowCount === 1;
}

async function revokeFamily(familyId, db = pool) {
  await db.query(
    'UPDATE refresh_tokens SET revoked_at = NOW() WHERE family_id = $1 AND revoked_at IS NULL',
    [familyId]
  );
}

async function revokeAllForUser(userId, db = pool) {
  await db.query(
    'UPDATE refresh_tokens SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL',
    [userId]
  );
}

// ── Email tokens ──────────────────────────────────────────────────────────────

async function insertEmailToken({ userId, kind, tokenHash, expiresAt }, db = pool) {
  // Invalidate earlier unused tokens of the same kind
  await db.query(
    `UPDATE email_tokens SET used_at = NOW()
      WHERE user_id = $1 AND kind = $2 AND used_at IS NULL`,
    [userId, kind]
  );
  await db.query(
    'INSERT INTO email_tokens (user_id, kind, token_hash, expires_at) VALUES ($1, $2, $3, $4)',
    [userId, kind, tokenHash, expiresAt]
  );
}

/** Atomically consume a valid, unused, unexpired token. Returns the row or null. */
async function consumeEmailToken(tokenHash, kind, db = pool) {
  const { rows } = await db.query(
    `UPDATE email_tokens SET used_at = NOW()
      WHERE token_hash = $1 AND kind = $2 AND used_at IS NULL AND expires_at > NOW()
  RETURNING user_id`,
    [tokenHash, kind]
  );
  return rows[0] || null;
}

module.exports = {
  findById,
  findByEmail,
  create,
  recordLoginSuccess,
  recordLoginFailure,
  markEmailVerified,
  updatePassword,
  remove,
  toPublic,
  insertRefreshToken,
  findRefreshToken,
  revokeRefreshToken,
  revokeFamily,
  revokeAllForUser,
  insertEmailToken,
  consumeEmailToken,
};
