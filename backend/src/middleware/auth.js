'use strict';

const authService = require('../services/auth');
const config = require('../config/env');
const { unauthorized, forbidden } = require('../lib/errors');
const { runAsUser } = require('../db/rls');

/** Requires `Authorization: Bearer <access token>`; sets `req.user = { id, role }`. */
function requireAuth(req, _res, next) {
  const header = req.headers.authorization || '';
  const [scheme, token] = header.split(' ');
  if (scheme !== 'Bearer' || !token) return next(unauthorized());
  try {
    const payload = authService.verifyAccessToken(token);
    req.user = { id: payload.sub, role: payload.role };
    if (req.log) req.log = req.log.child({ userId: req.user.id });
    // The rest of the request (and any job it starts inline) runs as this user in the database.
    runAsUser(req.user.id, next);
  } catch (err) {
    next(err);
  }
}

const requireRole = (role) => (req, _res, next) =>
  req.user?.role === role ? next() : next(forbidden());

/**
 * CSRF defence-in-depth for cookie-authenticated endpoints (refresh/logout):
 * when a browser sends an Origin header it must be on the allow-list.
 * (SameSite=Strict on the cookie is the primary defence.)
 */
function requireTrustedOrigin(req, _res, next) {
  const origin = req.headers.origin;
  if (origin && !config.cors.origins.includes(origin)) return next(forbidden('Untrusted origin'));
  next();
}

module.exports = { requireAuth, requireRole, requireTrustedOrigin };
