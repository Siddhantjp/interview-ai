'use strict';

const { ZodError } = require('zod');
const { AppError } = require('../lib/errors');
const logger = require('../lib/logger');
const config = require('../config/env');

/** Map well-known library errors onto AppError-shaped responses. */
function normalize(err) {
  if (err instanceof AppError) return err;

  if (err instanceof ZodError) {
    return new AppError(
      422,
      'VALIDATION_ERROR',
      'Request validation failed',
      err.issues.map((i) => ({ path: i.path.join('.'), message: i.message }))
    );
  }
  if (err.type === 'entity.parse.failed') {
    return new AppError(400, 'INVALID_JSON', 'Request body is not valid JSON');
  }
  if (err.type === 'entity.too.large') {
    return new AppError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large');
  }
  if (err.name === 'MulterError') {
    const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    return new AppError(status, 'UPLOAD_ERROR', err.message);
  }
  return err;
}

function errorHandler(rawErr, req, res, _next) {
  const err = normalize(rawErr);
  const status = err.status || err.statusCode || 500;
  const isClientError = status >= 400 && status < 500;
  const requestId = req.id;

  const log = req.log || logger;
  if (isClientError) {
    log.warn({ err: { message: err.message, code: err.code }, status }, 'request failed');
  } else {
    log.error({ err }, 'unhandled error');
  }

  // Never leak internals of 5xx errors to clients.
  const exposeMessage = isClientError || err.expose;
  res.status(status).json({
    error: {
      code: err.code || (isClientError ? 'BAD_REQUEST' : 'INTERNAL_ERROR'),
      message: exposeMessage ? err.message : 'Internal Server Error',
      ...(err.details && { details: err.details }),
      requestId,
      ...(!config.isProd && !isClientError && { stack: err.stack }),
    },
  });
}

module.exports = errorHandler;
