'use strict';

/**
 * The scoring rubric for a design round, and the arithmetic that turns judgments into scores.
 *
 * Same principle as the written-answer grader: a language model judges each criterion ("covered",
 * "partly", "not covered") and must quote the candidate's own words as evidence; the SCORE is computed
 * here, never asked of the model. A judgment whose quote cannot be found in what the candidate wrote
 * counts as "not covered".
 */

const AREAS = [
  { key: 'requirements', label: 'Requirements and scope', weight: 10 },
  { key: 'estimation', label: 'Capacity estimation', weight: 10 },
  { key: 'api_data', label: 'API and data model', weight: 15 },
  { key: 'architecture', label: 'Architecture and components', weight: 25 },
  { key: 'scaling', label: 'Scalability', weight: 15 },
  { key: 'reliability', label: 'Reliability and failure handling', weight: 15 },
  { key: 'tradeoffs', label: 'Trade-offs and justification', weight: 10 },
];

/** Apply to every problem. */
const GENERIC = {
  requirements: ['States functional requirements and non-functional requirements (scale, latency, availability)', 'Says what is in scope and what is not'],
  estimation: ['Gives numbers (users, requests per second, storage) and shows the arithmetic', 'Uses the numbers to justify a design decision'],
  api_data: ['Defines the main API operations clearly (inputs and outputs)', 'Defines the main entities and how they are stored and keyed'],
  architecture: ['Walks through the main use case end to end across the components', 'Chooses a fitting kind of data store and says why'],
  scaling: ['Identifies the likely bottleneck as the system grows', 'Explains how to scale it (caching, replication, partitioning, queues)'],
  reliability: ['Considers what happens when a component fails', 'Explains how data stays safe and how the system recovers'],
  tradeoffs: ['Names an alternative that was considered and why it was not chosen', 'Acknowledges limitations or what to improve with more time'],
};

const SECTION_LABEL = {
  requirements: 'Requirements and assumptions', estimates: 'Capacity estimates', api: 'API design', data_model: 'Data model',
  scaling: 'Scaling and bottlenecks', reliability: 'Reliability and failure handling', tradeoffs: 'Trade-offs and alternatives',
};
const SECTIONS = Object.keys(SECTION_LABEL);

const CREDIT = { yes: 1, partial: 0.5, no: 0 };
const ARCHITECTURE_DIAGRAM_SHARE = 0.3;

/** @returns {{id:string, area:string, text:string, source:'generic'|'problem'}[]} */
function buildCriteria(prompt) {
  const out = [];
  for (const area of AREAS) {
    const generic = GENERIC[area.key] || [];
    const specific = prompt.rubric?.[area.key] || [];
    [...specific.map((text) => ({ text, source: 'problem' })), ...generic.map((text) => ({ text, source: 'generic' }))].forEach((c, i) => {
      out.push({ id: `${area.key}.${i + 1}`, area: area.key, text: c.text, source: c.source });
    });
  }
  return out;
}

const normalise = (s) => String(s).toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();

/** Is this quote really in what the candidate wrote? Exact text, or nearly all of its words in order-free overlap. */
function supported(evidence, haystack) {
  const ev = normalise(evidence || '');
  if (ev.length < 8) return false;
  const hay = normalise(haystack);
  if (hay.includes(ev)) return true;
  const words = ev.split(' ').filter((w) => w.length >= 3);
  if (words.length < 3) return false;
  const have = new Set(hay.split(' '));
  return words.filter((w) => have.has(w)).length / words.length >= 0.8;
}

const round1 = (n) => Math.round(n * 10) / 10;

/**
 * @param {object} p
 * @param {ReturnType<typeof buildCriteria>} p.criteria
 * @param {{id:string, status:'yes'|'partial'|'no', evidence?:string}[]} p.judgments   from the model
 * @param {string} p.haystack      everything the candidate wrote, plus the rendering of their diagram
 * @param {number} p.diagramScore  0-10 from the deterministic diagram checks
 */
function score({ criteria, judgments, haystack, diagramScore }) {
  const byId = new Map(judgments.map((j) => [j.id, j]));
  const judged = criteria.map((c) => {
    const j = byId.get(c.id);
    let status = j && CREDIT[j.status] !== undefined ? j.status : 'no';
    let unsupported = false;
    if (status !== 'no' && !supported(j.evidence, haystack)) {
      status = 'no';
      unsupported = true;
    }
    return { ...c, status, evidence: status === 'no' ? '' : String(j.evidence).slice(0, 300), unsupported, judged: !!j };
  });

  const areas = AREAS.map((a) => {
    const items = judged.filter((c) => c.area === a.key);
    const rubric = items.length ? (items.reduce((sum, c) => sum + CREDIT[c.status], 0) / items.length) * 10 : 0;
    const blended = a.key === 'architecture' ? rubric * (1 - ARCHITECTURE_DIAGRAM_SHARE) + diagramScore * ARCHITECTURE_DIAGRAM_SHARE : rubric;
    return {
      key: a.key, label: a.label, weight: a.weight, score: round1(blended), rubric_score: round1(rubric),
      ...(a.key === 'architecture' && { diagram_score: diagramScore, diagram_share: ARCHITECTURE_DIAGRAM_SHARE }),
      criteria: items.map(({ id, text, source, status, evidence, unsupported }) => ({ id, text, source, status, evidence, unsupported })),
    };
  });
  const total = areas.reduce((s, a) => s + a.weight, 0);
  const overall = round1(areas.reduce((s, a) => s + a.weight * a.score, 0) / total);
  return { areas, overall, band: band(overall), unjudged: judged.filter((c) => !c.judged).length, unsupported: judged.filter((c) => c.unsupported).length };
}

const band = (n) => (n >= 8 ? 'strong' : n >= 6 ? 'solid' : n >= 4 ? 'developing' : 'early');

/** Words the candidate wrote across the sections (used to refuse an almost empty submission). */
function wordCount(sections) {
  return SECTIONS.reduce((n, k) => n + String(sections?.[k] || '').split(/\s+/).filter(Boolean).length, 0);
}

module.exports = { AREAS, SECTIONS, SECTION_LABEL, buildCriteria, score, supported, wordCount, band, CREDIT, ARCHITECTURE_DIAGRAM_SHARE };
