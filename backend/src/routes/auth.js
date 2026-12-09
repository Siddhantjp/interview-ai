'use strict';

const express = require('express');
const ctrl = require('../controllers/authController');
const { validate } = require('../middleware/validate');
const { requireAuth, requireTrustedOrigin } = require('../middleware/auth');
const { authLimiter } = require('../middleware/rateLimit');

const router = express.Router();
const { schemas: s } = ctrl;

/**
 * POST   /api/auth/register          — Create account, start session
 * POST   /api/auth/login             — Sign in
 * POST   /api/auth/refresh           — Rotate refresh cookie, get new access token
 * POST   /api/auth/logout            — Revoke session
 * GET    /api/auth/me                — Current user
 * POST   /api/auth/verify-email      — Consume emailed verification token
 * POST   /api/auth/resend-verification
 * POST   /api/auth/forgot-password   — Always 200 (no account enumeration)
 * POST   /api/auth/reset-password
 * GET    /api/auth/me/export         — Download all your data (JSON)
 * DELETE /api/auth/me                — Delete account and ALL user data (needs password)
 */
router.post('/register', authLimiter, validate({ body: s.register }), ctrl.register);
router.post('/login', authLimiter, validate({ body: s.login }), ctrl.login);
router.post('/refresh', requireTrustedOrigin, ctrl.refresh);
router.post('/logout', requireTrustedOrigin, ctrl.logout);
router.get('/me', requireAuth, ctrl.me);
router.post('/verify-email', authLimiter, validate({ body: s.token }), ctrl.verifyEmail);
router.post('/resend-verification', authLimiter, requireAuth, ctrl.resendVerification);
router.post('/forgot-password', authLimiter, validate({ body: s.forgot }), ctrl.forgotPassword);
router.post('/reset-password', authLimiter, validate({ body: s.reset }), ctrl.resetPassword);
router.get('/me/export', authLimiter, requireAuth, ctrl.exportAccount);
router.delete('/me', authLimiter, requireAuth, validate({ body: s.deleteAccount }), ctrl.deleteAccount);

module.exports = router;
