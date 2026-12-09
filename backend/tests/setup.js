// Minimal environment so config/env.js validates without a real .env or databases.
import os from 'node:os';
import path from 'node:path';

Object.assign(process.env, {
  LOCAL_STORAGE_DIR: path.join(os.tmpdir(), 'interviewai-test-uploads'),
  NODE_ENV: 'test',
  POSTGRES_HOST: '127.0.0.1',
  POSTGRES_PORT: '5432',
  POSTGRES_USER: 'test',
  POSTGRES_PASSWORD: 'test',
  POSTGRES_DB: 'test',
  NEO4J_URI: 'neo4j://127.0.0.1:7687',
  NEO4J_USER: 'neo4j',
  NEO4J_PASSWORD: 'test',
  QUEUE_MODE: 'inline',
  JWT_ACCESS_SECRET: 'test-access-secret-test-access-secret-1234',
  JWT_REFRESH_PEPPER: 'test-refresh-pepper-test-refresh-pepper-1234',
});
