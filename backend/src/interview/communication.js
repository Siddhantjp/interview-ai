'use strict';

/**
 * Text-based communication indicators for one answer.
 *
 * These are heuristics over WHAT WAS TYPED (hedging, filler words, assertive ownership,
 * specificity, sentence structure) plus how long the answer took. They are not voice or
 * tone-of-voice analysis, and the product labels them as text indicators. Everything is
 * deterministic, so the same answer always yields the same signals, and each signal comes with
 * the evidence (matched phrases) that produced it.
 */

const HEDGES = [
  'i think', 'i guess', 'i suppose', 'i believe', 'i feel like', 'maybe', 'perhaps', 'probably', 'possibly',
  'kind of', 'sort of', 'not sure', 'not certain', 'i dunno', "i don't know", 'somewhat', 'might', 'i hope',
];
const FILLERS = ['um', 'uh', 'er', 'erm', 'you know', 'i mean', 'basically', 'actually', 'literally', 'honestly', 'like i said'];
const ASSERTIVE = [
  'i led', 'i built', 'i designed', 'i decided', 'i implemented', 'i owned', 'i drove', 'i shipped', 'i created',
  'i delivered', 'i reduced', 'i improved', 'i launched', 'i introduced', 'i fixed', 'i proposed', 'i wrote',
  'i architected', 'i resolved', 'i own', 'i am confident', "i'm confident", 'definitely', 'certainly',
];

const clamp = (n, lo = 0, hi = 10) => Math.max(lo, Math.min(hi, n));
const round1 = (n) => Math.round(n * 10) / 10;

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const phraseRe = (phrase) => new RegExp(`(?<![\\w'])${escapeRe(phrase)}(?![\\w'])`, 'gi');

function findAll(text, phrases) {
  const found = [];
  for (const p of phrases) {
    const m = text.match(phraseRe(p));
    if (m) for (const hit of m) found.push(hit.toLowerCase());
  }
  return found;
}

const words = (t) => t.trim().split(/\s+/).filter(Boolean);

/** Numbers and units that make a claim concrete ("40%", "3 services", "200ms"). */
function countQuantities(text) {
  return (text.match(/\b\d+(?:[.,]\d+)?\s?(?:%|percent|x|ms|s|k|m|gb|mb|users|requests|rps|hours?|days?|weeks?|months?|years?|engineers?|people|services?|teams?)?\b/gi) || []).length;
}

/** Identifier-like and proper-noun tokens (Node.js, PostgreSQL, getUser, ERR_X), excluding sentence starts. */
function countTechTerms(text) {
  const sentences = text.split(/(?<=[.!?])\s+/);
  let n = 0;
  for (const s of sentences) {
    const toks = s.split(/\s+/).slice(1); // skip the sentence-initial word (capitalised by grammar)
    for (const t of toks) {
      const w = t.replace(/^[("'`]+|[)"'`.,;:!?]+$/g, '');
      if (/^[A-Z][a-zA-Z0-9]{2,}$/.test(w) || /[a-z][A-Z]/.test(w) || /[A-Za-z0-9]+\.[A-Za-z]{2,}/.test(w) || /[A-Za-z]+_[A-Za-z_]+/.test(w) || /\bO\([^)]+\)/.test(w)) n++;
    }
  }
  return n;
}

/**
 * @param {string} text
 * @param {object} [opts]
 * @param {[number, number]} [opts.expectedWords] a sensible length range for this kind of answer
 * @param {number|null} [opts.latencyMs] time between the question and the answer arriving
 * @param {{ pasted_chars?: number }} [opts.client] optional client-side hints
 */
function analyze(text, { expectedWords = [30, 200], latencyMs = null, client = {} } = {}) {
  const clean = String(text || '').trim();
  const w = words(clean);
  const n = w.length;
  if (n === 0) {
    return { word_count: 0, empty: true, scores: { confidence: 0, clarity: 0, specificity: 0, completeness: 0 }, flags: { very_short: true }, evidence: {}, latency_ms: latencyMs };
  }

  const hedges = findAll(clean, HEDGES);
  const fillers = findAll(clean, FILLERS);
  const assertive = findAll(clean, ASSERTIVE);
  const per100 = (count) => (count / n) * 100;
  const hedgeRate = per100(hedges.length);
  const fillerRate = per100(fillers.length);
  const assertRate = per100(assertive.length);

  const sentences = clean.split(/(?<=[.!?])\s+/).filter((s) => s.trim());
  const avgSentence = n / Math.max(1, sentences.length);
  const uniqueRatio = new Set(w.map((x) => x.toLowerCase().replace(/[^\w']/g, ''))).size / n;

  // Short answers carry little evidence either way: pull scores toward neutral.
  const evidenceWeight = Math.min(1, n / 25);
  const shrink = (score) => 5 + (score - 5) * evidenceWeight;

  const confidence = shrink(clamp(7 - Math.min(5, hedgeRate * 1.2) - Math.min(2, fillerRate * 0.6) + Math.min(2.5, assertRate * 2)));

  let clarity = 8;
  if (avgSentence > 32) clarity -= Math.min(3, (avgSentence - 32) / 6);
  if (avgSentence < 6 && n > 20) clarity -= 1;
  clarity -= Math.min(3, fillerRate * 0.8);
  if (n > 30 && uniqueRatio < 0.45) clarity -= 1.5;
  clarity = shrink(clamp(clarity));

  const quantities = countQuantities(clean);
  const terms = countTechTerms(clean);
  const specificity = shrink(clamp(2 + per100(quantities * 2 + terms)));

  const [lo, hi] = expectedWords;
  let completeness = 10;
  if (n < lo) completeness = (10 * n) / lo;
  else if (n > hi * 1.6) completeness = clamp(10 - (n - hi * 1.6) / 40, 5, 10);

  // "I" vs "we": useful for behavioural answers (does the candidate say what THEY did?)
  const I = (clean.match(/\b(?:I|I'm|I've|I'd|I'll|my)\b/g) || []).length;
  const we = (clean.match(/\b(?:we|we're|we've|our|us)\b/gi) || []).length;
  const ownership = I + we === 0 ? null : round1(clamp(10 * (I / (I + we)) + Math.min(2, assertRate)));

  const pastedRatio = client.pasted_chars ? Math.min(1, client.pasted_chars / Math.max(1, clean.length)) : 0;

  return {
    word_count: n,
    sentence_count: sentences.length,
    avg_sentence_words: round1(avgSentence),
    hedges_per_100: round1(hedgeRate),
    fillers_per_100: round1(fillerRate),
    quantities,
    tech_terms: terms,
    scores: {
      confidence: round1(confidence),
      clarity: round1(clarity),
      specificity: round1(specificity),
      completeness: round1(completeness),
      ...(ownership != null && { ownership }),
    },
    flags: {
      very_short: n < 12,
      pasted: pastedRatio > 0.6,
      instant: latencyMs != null && latencyMs < 4000 && n > 60, // a long answer in seconds: probably pasted or prepared
    },
    evidence: {
      hedges: [...new Set(hedges)].slice(0, 6),
      fillers: [...new Set(fillers)].slice(0, 6),
      assertive: [...new Set(assertive)].slice(0, 6),
    },
    latency_ms: latencyMs,
  };
}

/** Expected answer length by phase (words). */
const EXPECTED_WORDS = { intro: [25, 160], warmup: [30, 160], technical: [40, 200], behavioural: [90, 280], role_fit: [60, 240], candidate_questions: [5, 80] };

module.exports = { analyze, EXPECTED_WORDS, HEDGES, FILLERS, ASSERTIVE };
