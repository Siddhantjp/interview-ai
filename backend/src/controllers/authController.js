'use strict';

const { z } = require('zod');
const config = require('../config/env');
const auth = require('../services/auth');
const userData = require('../services/userData.service');

const REFRESH_COOKIE = 'refresh_token';

// ── Schemas ───────────────────────────────────────────────────────────────────

const email = z.string().trim().toLowerCase().email().max(254);
const password = z
  .string()
  .min(10, 'Password must be at least 10 characters')
  .max(128)
  .refine((p) => /[A-Za-z]/.test(p) && /\d/.test(p), 'Password must contain a letter and a number');

const schemas = {
  register: z.object({ email, password, name: z.string().trim().min(1).max(100).optional() }),
  login: z.object({ email, password: z.string().min(1).max(128) }),
  token: z.object({ token: z.string().min(10).max(200) }),
  forgot: z.object({ email }),
  reset: z.object({ token: z.string().min(10).max(200), password }),
  deleteAccount: z.object({ password: z.string().min(1).max(128) }),
};

// ── Helpers ───────────────────────────────────────────────────────────────────

const cookieOptions = () => ({
  httpOnly: true,
  secure: config.auth.cookieSecure,
  sameSite: 'strict',
  path: '/api/auth',
});

function setRefreshCookie(res, token) {
  res.cookie(REFRESH_COOKIE, token, {
    ...cookieOptions(),
    maxAge: config.auth.refreshTtlDays * 86400000,
  });
}

const clearRefreshCookie = (res) => res.clearCookie(REFRESH_COOKIE, cookieOptions());
const ctxOf = (req) => ({ ip: req.ip, userAgent: req.get('user-agent') });

function sessionResponse(res, session, status = 200) {
  setRefreshCookie(res, session.refreshToken);
  res.status(status).json({
    data: {
      user: session.user,
      accessToken: session.accessToken,
      expiresIn: config.auth.accessTtlSeconds,
    },
  });
}

// ── Handlers ──────────────────────────────────────────────────────────────────

const handler = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

const register = handler(async (req, res) => {
  sessionResponse(res, await auth.register(req.body, ctxOf(req)), 201);
});

const login = handler(async (req, res) => {
  sessionResponse(res, await auth.login(req.body, ctxOf(req)));
});

const refresh = handler(async (req, res) => {
  try {
    sessionResponse(res, await auth.refresh(req.cookies?.[REFRESH_COOKIE], ctxOf(req)));
  } catch (err) {
    clearRefreshCookie(res);
    throw err;
  }
});

const logout = handler(async (req, res) => {
  await auth.logout(req.cookies?.[REFRESH_COOKIE]);
  clearRefreshCookie(res);
  res.status(204).end();
});

const me = handler(async (req, res) => {
  res.json({ data: { user: await auth.getUser(req.user.id) } });
});

const verifyEmail = handler(async (req, res) => {
  await auth.verifyEmail(req.body.token);
  res.json({ message: 'Email verified' });
});

const resendVerification = handler(async (req, res) => {
  await auth.resendVerification(req.user.id);
  res.json({ message: 'If your email is unverified, a new link has been sent' });
});

const forgotPassword = handler(async (req, res) => {
  await auth.requestPasswordReset(req.body.email);
  res.json({ message: 'If that email is registered, a reset link has been sent' });
});

const resetPassword = handler(async (req, res) => {
  await auth.resetPassword(req.body.token, req.body.password);
  clearRefreshCookie(res);
  res.json({ message: 'Password updated. Please sign in again.' });
});

const exportAccount = handler(async (req, res) => {
  const data = await require('../services/accountExport.service').exportUserData(req.user.id);
  res.set({ 'Content-Disposition': 'attachment; filename="interviewai-export.json"', 'Cache-Control': 'private, no-store' });
  res.json(data);
});

const deleteAccount = handler(async (req, res) => {
  await auth.assertPassword(req.user.id, req.body.password);
  await userData.deleteAllUserData(req.user.id);
  clearRefreshCookie(res);
  res.status(204).end();
});

module.exports = {
  schemas,
  exportAccount,
  register,
  login,
  refresh,
  logout,
  me,
  verifyEmail,
  resendVerification,
  forgotPassword,
  resetPassword,
  deleteAccount,
};
