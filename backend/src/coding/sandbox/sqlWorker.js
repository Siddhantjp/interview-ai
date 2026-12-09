'use strict';

/**
 * A long-lived worker thread that runs SQL queries one at a time. Each request gets a brand-new in-memory SQLite
 * database built from trusted setup SQL, then runs ONE user-supplied read query against it and throws the database
 * away, so nothing a query does can reach the next one. sql.js has no host file system, no network and no
 * extension loading. The parent kills and replaces this worker on timeout, on error, and after a fixed number of
 * runs (to bound memory growth).
 */
const { parentPort } = require('node:worker_threads');
const fs = require('node:fs');
const path = require('node:path');
const initSqlJs = require('sql.js');

const WASM = path.join(path.dirname(require.resolve('sql.js')), 'sql-wasm.wasm');

/** Remove comments and surrounding whitespace so the first keyword can be checked. */
function stripSql(sql) {
  return sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ').trim();
}

const normalise = (v) => (v instanceof Uint8Array ? `x'${Buffer.from(v).toString('hex')}'` : v);

function run(SQL, { setup, query, maxRows }) {
  const db = new SQL.Database();
  try {
    db.run(setup); // trusted
    db.run('PRAGMA max_page_count = 5000'); // the user's query cannot grow the database without limit

    const text = stripSql(query);
    if (!text) return { ok: false, error: { kind: 'invalid', message: 'The query is empty.' } };
    if (!/^(select|with|values)\b/i.test(text)) return { ok: false, error: { kind: 'invalid', message: 'Write a single SELECT query (it may start with WITH).' } };
    let statements = 0;
    for (const s of db.iterateStatements(query)) {
      statements += 1;
      s.free();
      if (statements > 1) break;
    }
    if (statements !== 1) return { ok: false, error: { kind: 'invalid', message: 'Submit exactly one query.' } };

    const stmt = db.prepare(query);
    const columns = stmt.getColumnNames();
    const rows = [];
    let truncated = false;
    while (stmt.step()) {
      if (rows.length >= maxRows) {
        truncated = true;
        break;
      }
      rows.push(stmt.get().map(normalise));
    }
    stmt.free();
    return { ok: true, columns, rows, truncated };
  } catch (err) {
    return { ok: false, error: { kind: 'sql', message: String(err.message || err).slice(0, 500) } };
  } finally {
    db.close();
  }
}

initSqlJs({ wasmBinary: fs.readFileSync(WASM) })
  .then((SQL) => {
    parentPort.on('message', (msg) => {
      let result;
      try {
        result = run(SQL, msg);
      } catch (err) {
        result = { ok: false, error: { kind: 'internal', message: String(err.message || err).slice(0, 300) } };
      }
      parentPort.postMessage({ id: msg.id, result });
    });
    parentPort.postMessage({ ready: true });
  })
  .catch((err) => parentPort.postMessage({ fatal: String(err.message || err).slice(0, 300) }));
