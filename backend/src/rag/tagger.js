'use strict';

/**
 * Tag a chunk with the canonical skills it is about, using the skill ontology.
 * Deterministic and offline (no LLM): each skill's name and aliases are matched
 * as whole words. Short or ambiguous terms ("Go", "R", "Next", "Spring") are
 * handled conservatively so the skill filter used in retrieval stays precise.
 */

const skillsSeed = require('../data/skills.seed.json');

// Common English words that are also skill names/aliases: require repeated use.
const NOISY = new Set(['next', 'node', 'spring', 'express', 'swift', 'rust', 'ruby', 'rest', 'shell', 'spark', 'helm', 'nest', 'torch', 'kube', 'optimization', 'analytics', 'collaboration', 'prompting', 'flexibility', 'coaching', 'containers', 'security', 'networking']);
const NEVER = new Set(['go', 'r', 'c']); // too ambiguous to infer from prose

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function buildMatchers(seed = skillsSeed) {
  const matchers = [];
  for (const items of Object.values(seed)) {
    for (const [display, aliases] of items) {
      const name = display.toLowerCase();
      if (NEVER.has(name)) continue;
      const terms = new Set([display, ...aliases]);
      const parts = [];
      for (const term of terms) {
        const lower = term.toLowerCase();
        if (NEVER.has(lower)) continue;
        if (term.length >= 4) {
          // whole word, case-insensitive; allow +/# and dots inside (c++, node.js, asp.net)
          parts.push({ re: new RegExp(`(?<![\\w])${escapeRe(lower)}(?![\\w])`, 'gi'), noisy: NOISY.has(lower) && !term.includes('.') });
        } else if (term === term.toUpperCase() || term === display) {
          // short terms (SQL, AWS, PHP, CSS, Git): exact case only
          parts.push({ re: new RegExp(`(?<![\\w])${escapeRe(term)}(?![\\w])`, 'g'), noisy: false });
        }
      }
      if (parts.length) matchers.push({ name, parts });
    }
  }
  return matchers;
}

function createTagger(seed) {
  const matchers = buildMatchers(seed);
  /**
   * @param {string} text
   * @param {number} [max=5]
   * @returns {string[]} canonical skill names, most frequent first
   */
  return function tag(text, max = 5) {
    const scored = [];
    for (const { name, parts } of matchers) {
      let count = 0;
      for (const p of parts) {
        const hits = text.match(p.re)?.length ?? 0;
        if (hits === 0) continue;
        if (p.noisy && hits < 2) continue;
        count += hits;
      }
      if (count > 0) scored.push([name, count]);
    }
    return scored.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, max).map(([n]) => n);
  };
}

module.exports = { createTagger };
