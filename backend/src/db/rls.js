'use strict';

/**
 * Row-level security plumbing.
 *
 * PostgreSQL policies (migration 016) only show a row to the database session whose
 * `app.user_id` matches the row's owner. This module is how the application tells the database who
 * is asking, so that even a query that forgets its `AND user_id = $n` cannot read or change
 * another user's rows.
 *
 *   runAsUser(id, fn)   everything fn does (including awaited work and transactions) runs as that user
 *   runAsSystem(fn)     cross-user housekeeping (sweeper, job lookup); use sparingly
 *   install(pool, ...)  wraps pool.query / pool.connect so each checkout carries the current scope
 *
 * Outside any scope the default is DENY: the policies then match no rows. (Tests may switch the
 * default to "system" so fixtures can be inserted; config refuses that in production.)
 */

const { AsyncLocalStorage } = require('node:async_hooks');

const als = new AsyncLocalStorage();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function runAsUser(userId, fn) {
  if (typeof userId !== 'string' || !UUID.test(userId)) throw new Error('runAsUser: a valid user id is required');
  return als.run({ userId }, fn);
}

function runAsSystem(fn) {
  return als.run({ system: true }, fn);
}

const currentScope = () => als.getStore() || null;

/** Express middleware: run the rest of the request as `req.user`. Use after anything that breaks async context (multer). */
function scopeToUser(req, _res, next) {
  if (!req.user?.id) return next();
  try {
    return runAsUser(req.user.id, next);
  } catch (err) {
    return next(err);
  }
}

/**
 * @param {import('pg').Pool} pool
 * @param {{ unscoped: 'deny'|'system' }} opts
 */
function install(pool, { unscoped = 'deny' } = {}) {
  if (pool.__rls) return pool;
  const rawConnect = pool.connect.bind(pool);
  const rawQuery = pool.query.bind(pool);

  const effective = () => currentScope() || (unscoped === 'system' ? { system: true } : null);

  async function acquire(scope) {
    const client = await rawConnect();
    try {
      await client.query("SELECT set_config('app.user_id', $1, false), set_config('app.system', $2, false)", [
        scope.userId || '',
        scope.system ? 'on' : '',
      ]);
    } catch (err) {
      client.release(true);
      throw err;
    }
    const release = client.release;
    client.release = (err) => {
      client.release = release;
      if (err) return release(err);
      // Never hand a connection back to the pool still carrying someone's identity.
      client.query('RESET app.user_id; RESET app.system').then(() => release(), () => release(true));
      return undefined;
    };
    return client;
  }

  pool.query = async (...args) => {
    const scope = effective();
    if (!scope) return rawQuery(...args);
    const client = await acquire(scope);
    try {
      return await client.query(...args);
    } finally {
      client.release();
    }
  };

  pool.connect = (cb) => {
    if (cb) return rawConnect(cb);
    const scope = effective();
    return scope ? acquire(scope) : rawConnect();
  };

  pool.__rls = true;
  return pool;
}

module.exports = { runAsUser, runAsSystem, currentScope, scopeToUser, install };
