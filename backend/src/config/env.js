'use strict';

/**
 * Config loader — validates env vars with Zod and exports typed config.
 * Call require('./config/env') early so misconfiguration fails loudly.
 */

const dotenv = require('dotenv');
const path = require('path');
const crypto = require('crypto');
const { z } = require('zod');

// Load .env from the project root (src/config → src → backend → project root)
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const bool = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).optional(),

  POSTGRES_HOST: z.string().min(1),
  POSTGRES_PORT: z.coerce.number().int().positive(),
  POSTGRES_USER: z.string().min(1),
  POSTGRES_PASSWORD: z.string().min(1),
  POSTGRES_DB: z.string().min(1),
  // Hosted databases (e.g. Neon) require TLS; the certificate is verified.
  POSTGRES_SSL: bool.default(false),

  NEO4J_URI: z.string().min(1),
  NEO4J_USER: z.string().min(1),
  NEO4J_PASSWORD: z.string().min(1),

  REDIS_URL: z.string().default('redis://127.0.0.1:6379'),
  // 'redis' = BullMQ workers; 'inline' = run jobs in-process (local dev without Redis)
  QUEUE_MODE: z.enum(['redis', 'inline']).optional(),
  // What the database sees for queries made outside any user scope. 'system' exists only so tests can insert fixtures.
  RLS_UNSCOPED: z.enum(['deny', 'system']).default('deny'),

  GROQ_API_KEY: z.string().default(''),
  GROQ_MODEL: z.string().default('llama-3.3-70b-versatile'),
  GROQ_EXTRACTION_MODEL: z.string().default('openai/gpt-oss-20b'),
  GROQ_GENERATION_MODEL: z.string().default('openai/gpt-oss-20b'),
  GROQ_TIMEOUT_MS: z.coerce.number().int().positive().default(60000),
  // Language-model tokens one user may use in 24 hours (0 = unlimited).
  LLM_DAILY_TOKEN_BUDGET: z.coerce.number().int().min(0).default(250000),

  RAG_GROUNDING: z.enum(['prefer', 'strict']).default('prefer'),
  RAG_RERANK: z.enum(['llm', 'off']).default('llm'),
  RAG_VERIFY: bool.default(true),
  GEMINI_API_KEY: z.string().default(''),
  GEMINI_EMBEDDING_MODEL: z.string().default('gemini-embedding-001'),
  EMBEDDING_DIMENSIONS: z.coerce.number().int().positive().default(768),

  JWT_ACCESS_SECRET: z.string().min(32).optional(),
  JWT_REFRESH_PEPPER: z.string().min(32).optional(),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(30),
  COOKIE_SECURE: bool.optional(),

  // Comma-separated list of allowed browser origins
  CORS_ORIGINS: z.string().default('http://localhost:5173'),
  APP_BASE_URL: z.string().default('http://localhost:5173'),

  STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  LOCAL_STORAGE_DIR: z.string().optional(),
  S3_ENDPOINT: z.string().optional(),
  S3_REGION: z.string().default('us-east-1'),
  S3_BUCKET: z.string().default('interviewai'),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  S3_FORCE_PATH_STYLE: bool.default(true),

  // A built frontend (frontend/dist) to serve from this process, so app and API share one origin.
  FRONTEND_DIR: z.string().optional(),
  // Run the background-job worker inside the API process (one small host; QUEUE_MODE=redis).
  WORKER_IN_PROCESS: bool.default(false),
  WORKER_CONCURRENCY: z.coerce.number().int().positive().default(2),

  SMTP_URL: z.string().optional(),
  MAIL_FROM: z.string().default('InterviewAI <no-reply@interviewai.local>'),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  const details = parsed.error.issues
    .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
    .join('; ');
  throw new Error(`Invalid environment configuration: ${details}`);
}
const env = parsed.data;
const isProd = env.NODE_ENV === 'production';

if (isProd) {
  const missing = ['JWT_ACCESS_SECRET', 'JWT_REFRESH_PEPPER'].filter((k) => !env[k]);
  if (missing.length) {
    throw new Error(`Missing required production environment variables: ${missing.join(', ')}`);
  }
  if (env.RLS_UNSCOPED === 'system') {
    throw new Error('RLS_UNSCOPED=system is not allowed in production');
  }
  if (env.QUEUE_MODE === 'inline') {
    throw new Error('QUEUE_MODE=inline is not allowed in production');
  }
}

// Outside production, fall back to per-boot random secrets (sessions reset on restart).
const ephemeral = (name) => {
  if (!isProd && env.NODE_ENV !== 'test') {
    console.warn(`[Config] ${name} not set — using an ephemeral random secret for this process.`);
  }
  return crypto.randomBytes(48).toString('base64url');
};

const config = {
  env: env.NODE_ENV,
  isProd,
  isTest: env.NODE_ENV === 'test',
  port: env.PORT,
  logLevel: env.LOG_LEVEL || (env.NODE_ENV === 'test' ? 'silent' : isProd ? 'info' : 'debug'),

  postgres: {
    host: env.POSTGRES_HOST,
    port: env.POSTGRES_PORT,
    user: env.POSTGRES_USER,
    password: env.POSTGRES_PASSWORD,
    database: env.POSTGRES_DB,
    ssl: env.POSTGRES_SSL ? { rejectUnauthorized: true } : undefined,
  },

  neo4j: {
    uri: env.NEO4J_URI,
    user: env.NEO4J_USER,
    password: env.NEO4J_PASSWORD,
  },

  redis: { url: env.REDIS_URL },
  rls: { unscoped: env.RLS_UNSCOPED },
  queue: { mode: env.QUEUE_MODE || (isProd ? 'redis' : 'inline'), inProcessWorker: env.WORKER_IN_PROCESS, concurrency: env.WORKER_CONCURRENCY },
  frontendDir: env.FRONTEND_DIR || null,

  groq: {
    apiKey: env.GROQ_API_KEY,
    model: env.GROQ_MODEL,
    // Model for structured extraction (resume / JD parsing)
    extractionModel: env.GROQ_EXTRACTION_MODEL,
    // Model for writing questions / feedback
    generationModel: env.GROQ_GENERATION_MODEL,
    timeoutMs: env.GROQ_TIMEOUT_MS,
    dailyTokenBudget: env.LLM_DAILY_TOKEN_BUDGET,
  },

  rag: {
    // strict: only verified, source-grounded questions are ever served. prefer: fall back to
    // clearly-flagged ungrounded questions when no reference material exists yet.
    grounding: env.RAG_GROUNDING,
    rerank: env.RAG_RERANK,
    verify: env.RAG_VERIFY,
  },

  gemini: {
    apiKey: env.GEMINI_API_KEY,
    model: env.GEMINI_EMBEDDING_MODEL,
    dimensions: env.EMBEDDING_DIMENSIONS,
  },

  auth: {
    accessSecret: env.JWT_ACCESS_SECRET || ephemeral('JWT_ACCESS_SECRET'),
    refreshPepper: env.JWT_REFRESH_PEPPER || ephemeral('JWT_REFRESH_PEPPER'),
    accessTtlSeconds: env.ACCESS_TOKEN_TTL_SECONDS,
    refreshTtlDays: env.REFRESH_TOKEN_TTL_DAYS,
    cookieSecure: env.COOKIE_SECURE ?? isProd,
  },

  cors: {
    origins: env.CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean),
  },
  appBaseUrl: env.APP_BASE_URL.replace(/\/$/, ''),

  storage: {
    driver: env.STORAGE_DRIVER,
    localDir: env.LOCAL_STORAGE_DIR || path.resolve(__dirname, '../../uploads'),
    s3: {
      endpoint: env.S3_ENDPOINT,
      region: env.S3_REGION,
      bucket: env.S3_BUCKET,
      accessKeyId: env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY,
      forcePathStyle: env.S3_FORCE_PATH_STYLE,
    },
  },

  mail: { smtpUrl: env.SMTP_URL, from: env.MAIL_FROM },
};

module.exports = config;
