'use strict';

const seed = require('../data/skill-graph.seed.json');
const skillsSeed = require('../data/skills.seed.json');

/** canonical name → display name, from the curated skill ontology */
function displayByName() {
  const out = {};
  for (const items of Object.values(skillsSeed)) for (const [display] of items) out[display.toLowerCase()] = display;
  return out;
}

/** Problems with the prerequisite seed (unknown skills, self-loops, cycles). Empty array = valid. */
function validatePrerequisites(pairs = seed.prerequisites, known = displayByName()) {
  const problems = [];
  const adj = new Map();
  for (const [a, b] of pairs) {
    if (!known[a]) problems.push(`unknown skill "${a}"`);
    if (!known[b]) problems.push(`unknown skill "${b}"`);
    if (a === b) problems.push(`self-loop on "${a}"`);
    if (!adj.has(a)) adj.set(a, []);
    adj.get(a).push(b);
  }
  // cycle detection (DFS colouring)
  const colour = new Map();
  const visit = (n, path) => {
    colour.set(n, 1);
    for (const m of adj.get(n) || []) {
      if (colour.get(m) === 1) problems.push(`cycle: ${[...path, n, m].join(' -> ')}`);
      else if (!colour.has(m)) visit(m, [...path, n]);
    }
    colour.set(n, 2);
  };
  for (const n of adj.keys()) if (!colour.has(n)) visit(n, []);
  return problems;
}

/**
 * Create a memoised ontology syncer: pushes prerequisite edges into Neo4j once per
 * process (and retries on the next call if it failed).
 */
function createOntologySync(syncFn) {
  let done = false;
  let inflight = null;
  return async function ensureOntology() {
    if (done) return;
    if (!inflight) {
      inflight = syncFn(displayByName())
        .then(() => { done = true; })
        .finally(() => { inflight = null; });
    }
    return inflight;
  };
}

module.exports = { displayByName, validatePrerequisites, createOntologySync };
