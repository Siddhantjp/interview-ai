'use strict';

/**
 * Comparing what a candidate's code produced with what was expected. Pure.
 * Messages for hidden tests never reveal the data; messages for visible tests show what differed.
 */

const EPS = 1e-6;

/** Make values comparable: numbers to a fixed precision, everything else as is. */
function norm(v) {
  if (typeof v === 'number') return Number.isInteger(v) ? v : Math.round(v / EPS) * EPS;
  if (typeof v === 'boolean') return v ? 1 : 0; // SQLite has no booleans
  if (v === undefined) return null;
  return v;
}

const key = (row) => JSON.stringify(row.map(norm));
const show = (v) => (typeof v === 'string' ? JSON.stringify(v) : String(v));
const showRow = (row) => `(${row.map(show).join(', ')})`;
const preview = (rows, n = 3) => rows.slice(0, n).map(showRow).join(', ') + (rows.length > n ? `, ... (${rows.length} rows)` : '');

/**
 * Compare two SQL result sets.
 * @param {{columns:string[], rows:any[][]}} actual
 * @param {{columns:string[], rows:any[][]}} expected
 * @param {{ ordered?: boolean, checkColumns?: boolean, visible?: boolean }} opts
 */
function compareSql(actual, expected, { ordered = false, checkColumns = false, visible = true } = {}) {
  if (actual.columns.length !== expected.columns.length) {
    return { passed: false, message: visible ? `Expected ${expected.columns.length} column(s) (${expected.columns.join(', ')}) but got ${actual.columns.length} (${actual.columns.join(', ')}).` : 'Wrong number of columns.' };
  }
  if (checkColumns) {
    const a = actual.columns.map((c) => c.toLowerCase());
    const e = expected.columns.map((c) => c.toLowerCase());
    if (a.some((c, i) => c !== e[i])) {
      return { passed: false, message: visible ? `Column names should be (${expected.columns.join(', ')}) but were (${actual.columns.join(', ')}). Use AS to rename them.` : 'Column names do not match.' };
    }
  }
  const a = actual.rows.map((r) => r.map(norm));
  const e = expected.rows.map((r) => r.map(norm));
  if (a.length !== e.length) {
    return { passed: false, message: visible ? `Expected ${e.length} row(s) but got ${a.length}. Yours: ${preview(a) || '(none)'}. Expected: ${preview(e) || '(none)'}.` : `Wrong number of rows on a hidden dataset.` };
  }
  const aKeys = a.map(key);
  const eKeys = e.map(key);
  if (!ordered) {
    aKeys.sort();
    eKeys.sort();
  }
  for (let i = 0; i < eKeys.length; i++) {
    if (aKeys[i] !== eKeys[i]) {
      if (!visible) return { passed: false, message: 'A row does not match on a hidden dataset.' };
      const order = ordered && [...aKeys].sort().join() === [...eKeys].sort().join();
      return { passed: false, message: order ? 'The rows are right but not in the required order. Check your ORDER BY.' : `Row ${i + 1} differs. Yours: ${showRow(JSON.parse(aKeys[i]))}. Expected: ${showRow(JSON.parse(eKeys[i]))}.` };
    }
  }
  return { passed: true, message: null };
}

// ── Python values (JSON) ────────────────────────────────────────────────────────

/** Order-insensitive normal form: lists are sorted (recursively) by their JSON text. */
function canonical(v, mode) {
  if (Array.isArray(v)) {
    const items = v.map((x) => (mode === 'unordered_nested' ? canonical(x, mode) : x));
    return mode === 'exact' ? items : items.slice().sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y)));
  }
  return v;
}

function deepEqual(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= EPS * Math.max(1, Math.abs(a), Math.abs(b));
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a).sort();
    const kb = Object.keys(b).sort();
    return ka.length === kb.length && ka.every((k, i) => k === kb[i] && deepEqual(a[k], b[k]));
  }
  return a === b;
}

const text = (v) => {
  const s = JSON.stringify(v);
  return s && s.length > 200 ? s.slice(0, 200) + '...' : s;
};

/**
 * @param {any} actual    value the function returned (as JSON)
 * @param {any} expected
 * @param {{ mode?: 'exact'|'unordered'|'unordered_nested', visible?: boolean, args?: any[] }} opts
 */
function comparePython(actual, expected, { mode = 'exact', visible = true, args } = {}) {
  const a = canonical(actual, mode);
  const e = canonical(expected, mode);
  if (deepEqual(a, e)) return { passed: true, message: null };
  if (!visible) return { passed: false, message: 'Wrong answer on a hidden test.' };
  const input = args ? `Input: ${args.map(text).join(', ')}. ` : '';
  return { passed: false, message: `${input}Expected ${text(expected)} but got ${text(actual)}.` };
}

module.exports = { compareSql, comparePython, deepEqual, norm };
