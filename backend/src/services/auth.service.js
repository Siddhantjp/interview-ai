'use strict';

const jwt = require('jsonwebtoken');
const { AppError, unauthorized, conflict, badRequest } = require('../lib/errors');

const MAX_FAILED_LOGINS = 5;
const LOCK_MINUTES = 15;
const VERIFY_TTL_MS = 24 * 60 * 60 * 1000;
const RESET_TTL_MS = 60 * 60 * 1000;
const ISSUER = 'interviewai';

/**
 * Auth service factory. Dependencies are injected so the logic is unit-testable
 * without a database or SMTP server.
 *
 * @param {object} deps
 * @param {object} deps.users     user model (see models/user.js)
 * @param {object} deps.mailer    { verifyEmail(to, token), resetPassword(to, token) }
 * @param {object} deps.security  { hashPassword, verifyPassword, randomToken, hashToken, dummyHash }
 * @param {object} deps.config    config.auth
 * @param {object} [deps.log]     pino-compatible logger
 * @param {() => Date} [deps.now]
 */
function createAuthService({ users, mailer, security, config, log = console, now = () => new Date() }) {
  const normalizeEmail = (email) => String(email).trim().toLowerCase();

  function signAccessToken(user) {
    return jwt.sign({ role: user.role }, config.accessSecret, {
      algorithm: 'HS256',
      subject: user.id,
      issuer: ISSUER,
      expiresIn: config.accessTtlSeconds,
    });
  }

  /** @returns {{ sub: string, role: string }} */
  function verifyAccessToken(token) {
    try {
      return jwt.verify(token, config.accessSecret, { algorithms: ['HS256'], issuer: ISSUER });
    } catch (err) {
      const expired = err.name === 'TokenExpiredError';
      throw unauthorized(expired ? 'Access token expired' : 'Invalid access token', expired ? 'TOKEN_EXPIRED' : 'INVALID_TOKEN');
    }
  }

  async function issueRefreshToken(userId, ctx, familyId = null) {
    const token = security.randomToken(48);
    const row = await users.insertRefreshToken({
      userId,
      familyId,
      tokenHash: security.hashToken(token),
      expiresAt: new Date(now().getTime() + config.refreshTtlDays * 86400000),
      userAgent: ctx.userAgent?.slice(0, 300),
      ip: ctx.ip,
    });
    return { token, row };
  }

  async function startSession(user, ctx) {
    const { token } = await issueRefreshToken(user.id, ctx);
    return {
      user: users.toPublic(user),
      accessToken: signAccessToken(user),
      refreshToken: token,
    };
  }

  async function sendEmailToken(user, kind, ttlMs, send) {
    const token = security.randomToken(32);
    await users.insertEmailToken({
      userId: user.id,
      kind,
      tokenHash: security.hashToken(token),
      expiresAt: new Date(now().getTime() + ttlMs),
    });
    try {
      await send(user.email, token);
    } catch (err) {
      // Email failure must not fail the request that triggered it.
      log.error({ err, kind }, 'failed to send email');
    }
  }

  async function register({ email, name, password }, ctx = {}) {
    const normalized = normalizeEmail(email);
    let user;
    try {
      user = await users.create({
        email: normalized,
        name,
        passwordHash: await security.hashPassword(password),
      });
    } catch (err) {
      if (err.code === '23505') throw conflict('An account with this email already exists', 'EMAIL_TAKEN');
      throw err;
    }
    await sendEmailToken(user, 'verify_email', VERIFY_TTL_MS, mailer.verifyEmail);
    return startSession(user, ctx);
  }

  async function login({ email, password }, ctx = {}) {
    const user = await users.findByEmail(normalizeEmail(email));
    const invalid = () => unauthorized('Invalid email or password', 'INVALID_CREDENTIALS');

    if (!user) {
      await security.verifyPassword(await security.dummyHash(), password); // equalize timing
      throw invalid();
    }
    if (user.locked_until && new Date(user.locked_until) > now()) {
      throw new AppError(423, 'ACCOUNT_LOCKED', 'Too many failed attempts. Try again later.');
    }

    const ok = await security.verifyPassword(user.password_hash, password);
    if (!ok) {
      await users.recordLoginFailure(user.id, { maxFailures: MAX_FAILED_LOGINS, lockMinutes: LOCK_MINUTES });
      throw invalid();
    }

    await users.recordLoginSuccess(user.id);
    return startSession(user, ctx);
  }

  /** Rotate a refresh token. Replaying a rotated token revokes the whole family. */
  async function refresh(refreshToken, ctx = {}) {
    if (!refreshToken) throw unauthorized('No refresh token', 'NO_REFRESH_TOKEN');
    const row = await users.findRefreshToken(security.hashToken(refreshToken));
    if (!row) throw unauthorized('Invalid refresh token', 'INVALID_REFRESH_TOKEN');

    if (row.revoked_at) {
      await users.revokeFamily(row.family_id);
      log.warn({ userId: row.user_id, familyId: row.family_id }, 'refresh token reuse detected');
      throw unauthorized('Session is no longer valid', 'TOKEN_REUSE');
    }
    if (new Date(row.expires_at) <= now()) throw unauthorized('Session expired', 'SESSION_EXPIRED');

    const user = await users.findById(row.user_id);
    if (!user) throw unauthorized('Account not found', 'INVALID_REFRESH_TOKEN');

    const next = await issueRefreshToken(user.id, ctx, row.family_id);
    const flipped = await users.revokeRefreshToken(row.id, next.row.id);
    if (!flipped) {
      // Lost a race with a concurrent refresh using the same token.
      await users.revokeFamily(row.family_id);
      throw unauthorized('Session is no longer valid', 'TOKEN_REUSE');
    }
    return { user: users.toPublic(user), accessToken: signAccessToken(user), refreshToken: next.token };
  }

  async function logout(refreshToken) {
    if (!refreshToken) return;
    const row = await users.findRefreshToken(security.hashToken(refreshToken));
    if (row) await users.revokeFamily(row.family_id);
  }

  async function verifyEmail(token) {
    const row = await users.consumeEmailToken(security.hashToken(token), 'verify_email');
    if (!row) throw badRequest('Verification link is invalid or has expired');
    await users.markEmailVerified(row.user_id);
  }

  async function resendVerification(userId) {
    const user = await users.findById(userId);
    if (!user || user.email_verified_at) return;
    await sendEmailToken(user, 'verify_email', VERIFY_TTL_MS, mailer.verifyEmail);
  }

  /** Always resolves — never reveals whether the email is registered. */
  async function requestPasswordReset(email) {
    const user = await users.findByEmail(normalizeEmail(email));
    if (user) await sendEmailToken(user, 'reset_password', RESET_TTL_MS, mailer.resetPassword);
  }

  async function resetPassword(token, newPassword) {
    const row = await users.consumeEmailToken(security.hashToken(token), 'reset_password');
    if (!row) throw badRequest('Reset link is invalid or has expired');
    await users.updatePassword(row.user_id, await security.hashPassword(newPassword));
    await users.revokeAllForUser(row.user_id); // sign out everywhere
  }

  async function getUser(userId) {
    const user = await users.findById(userId);
    if (!user) throw unauthorized('Account not found', 'INVALID_TOKEN');
    return users.toPublic(user);
  }

  /** Verifies the password, then returns so the caller can purge user data. */
  async function assertPassword(userId, password) {
    const user = await users.findById(userId);
    if (!user || !(await security.verifyPassword(user.password_hash, password))) {
      throw unauthorized('Incorrect password', 'INVALID_CREDENTIALS');
    }
  }

  return {
    register,
    login,
    refresh,
    logout,
    verifyEmail,
    resendVerification,
    requestPasswordReset,
    resetPassword,
    getUser,
    assertPassword,
    verifyAccessToken,
    signAccessToken,
  };
}

module.exports = { createAuthService, MAX_FAILED_LOGINS, LOCK_MINUTES };
