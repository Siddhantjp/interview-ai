'use strict';

const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const pinoHttp = require('pino-http');

const config = require('./config/env');
const logger = require('./lib/logger');
const errorHandler = require('./middleware/errorHandler');
const { requireAuth, requireRole } = require('./middleware/auth');
const { apiLimiter } = require('./middleware/rateLimit');
const { notFound } = require('./lib/errors');

// Routes
const healthRouter = require('./routes/health');
const authRouter = require('./routes/auth');
const resumeRouter = require('./routes/resume');
const onboardingRouter = require('./routes/onboarding');
const jobDescriptionRouter = require('./routes/jobdescription');
const testRouter = require('./routes/test');
const reviewRouter = require('./routes/review');
const interviewRouter = require('./routes/interview');
const reportRouter = require('./routes/report');
const adminRouter = require('./routes/admin');
const codingRouter = require('./routes/coding');
const designRouter = require('./routes/design');
const coverageRouter = require('./routes/coverage');
const usageRouter = require('./routes/usage');
const { progressRouter, compareRouter, feedbackRouter } = require('./routes/product');
const shareRoutes = require('./routes/share');
const graphRouter = require('./routes/graph');
const gapAnalysisRouter = require('./routes/gapAnalysis');
const jobsRouter = require('./routes/jobs');

const app = express();

// Behind a reverse proxy / load balancer, trust the first hop for req.ip.
if (config.isProd) app.set('trust proxy', 1);
app.disable('x-powered-by');

// ── Global Middleware ─────────────────────────────────────────────────────────
app.use(
  pinoHttp({
    logger,
    genReqId: (req, res) => {
      const id = req.headers['x-request-id'] || crypto.randomUUID();
      res.setHeader('x-request-id', id);
      return id;
    },
    customLogLevel: (_req, res, err) =>
      err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info',
    autoLogging: { ignore: (req) => req.url === '/api/health' },
  })
);
app.use(helmet());
app.use(
  cors({
    origin(origin, cb) {
      // Non-browser clients (curl, server-to-server) send no Origin.
      if (!origin || config.cors.origins.includes(origin)) return cb(null, true);
      return cb(null, false);
    },
    credentials: true,
    exposedHeaders: ['x-request-id'],
  })
);
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));
app.use(cookieParser());
app.use('/api', apiLimiter);

// ── Public routes ─────────────────────────────────────────────────────────────
app.use('/api/health', healthRouter);
app.use('/api/auth', authRouter);
app.use('/api/public/guides', require('./routes/guides')); // the project's own study guides cited by questions and plans
app.use('/api/public', shareRoutes.open); // a report opened with its private link: no account needed

// ── Authenticated routes ──────────────────────────────────────────────────────
app.use('/api', requireAuth);
app.use('/api/jobs', jobsRouter);
app.use('/api/resume', resumeRouter);
app.use('/api/onboarding', onboardingRouter);
app.use('/api/jobdescription', jobDescriptionRouter);
app.use('/api/test', testRouter);
app.use('/api/review', reviewRouter);
app.use('/api/interview', interviewRouter);
app.use('/api/report', reportRouter);
app.use('/api/admin', requireRole('admin'), adminRouter);
app.use('/api/coding', codingRouter);
app.use('/api/design', designRouter);
app.use('/api/coverage', coverageRouter);
app.use('/api/usage', usageRouter);
app.use('/api/progress', progressRouter);
app.use('/api/compare', compareRouter);
app.use('/api/resume-feedback', feedbackRouter);
app.use('/api/shares', shareRoutes.owner);
app.use('/api/graph', graphRouter);
app.use('/api/gap-analysis', gapAnalysisRouter);

// ── The website (optional) ──────────────────────────────────────────────────
// With FRONTEND_DIR set (a built frontend/dist), the API also serves the app, so both share one origin and the
// SameSite=Strict refresh cookie works. Hashed assets are cached for a year; every other non-API path gets
// index.html (client-side routing), never cached.
if (config.frontendDir) {
  const path = require('path');
  const dir = path.resolve(config.frontendDir);
  const indexHtml = path.join(dir, 'index.html');
  app.use(
    express.static(dir, {
      index: false,
      setHeaders(res, file) {
        res.setHeader('Cache-Control', file.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    })
  );
  app.get(/^(?!\/api(?:\/|$)).*/, (req, res, next) => {
    // Only page routes get the app. A missing file (e.g. an old hashed chunk after a deploy) must stay a 404.
    if (req.path.startsWith('/assets/') || path.extname(req.path) || !req.accepts('html')) return next();
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(indexHtml, (err) => err && next(err));
  });
}

// ── 404 catch-all ────────────────────────────────────────────────────────────
app.use((_req, _res, next) => next(notFound('Route not found')));

// ── Global Error Handler (must be last) ──────────────────────────────────────
app.use(errorHandler);

module.exports = app;
