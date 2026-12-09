'use strict';

/**
 * The system design round.
 *
 * Knowledge-graph rule (docs/ARCHITECTURE.md section 8): starting a round (which problem, how hard) and
 * evaluating it each consult the graph first and fail closed (503). The score is written back to the graph
 * exactly once as DEMONSTRATED evidence (source "design").
 *
 * Untimed: a round can be left and resumed any time; drafts are saved as you go.
 *
 * Reliability: submitting saves the work and the diagram analysis FIRST. If the reviewer (the language model)
 * is unavailable the round stays "submitted" and `evaluate` can be retried; nothing is ever scored by guesswork.
 */

const { AppError, notFound, badRequest, unprocessable } = require('../lib/errors');
const { interviewInsights } = require('../interview/service');
const { bySlug, prompts, publicView, TYPES } = require('./prompts');
const { parseDiagram, describe, analyse, MAX_NODES, MAX_EDGES } = require('./diagram');
const { buildCriteria, score, wordCount, SECTIONS, SECTION_LABEL } = require('./rubric');

const MAX_SECTION = 6000;
const MIN_WORDS = 80;
const MIN_COMPONENTS = 3;
const ORDER = ['easy', 'medium', 'hard'];

const SENIORITY = { easy: ['intern', 'student', 'entry', 'junior', 'graduate', 'associate'], medium: ['mid', 'intermediate'], hard: ['senior', 'lead', 'staff', 'principal', 'architect', 'manager'] };
function difficultyFor(seniority, level) {
  const s = String(seniority || '').toLowerCase();
  // The most senior word wins ("senior" beats "engineer"); with no clue, assume mid-level.
  const found = ['hard', 'easy', 'medium'].find((d) => SENIORITY[d].some((w) => s.includes(w)));
  let i = found ? ORDER.indexOf(found) : 1;
  // What the graph already knows about this person's system design decides whether to step up or down.
  if (level != null && level >= 7) i = Math.min(2, i + 1);
  else if (level != null && level < 4) i = Math.max(0, i - 1);
  return ORDER[i];
}

function cleanSections(input = {}) {
  const out = {};
  for (const k of SECTIONS) {
    const v = typeof input[k] === 'string' ? input[k] : '';
    // eslint-disable-next-line no-control-regex
    out[k] = v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').slice(0, MAX_SECTION);
  }
  return out;
}

const FOLLOWUP_FOR = {
  'spof-db': 'Your database is a single instance. What happens to the system when it goes down, and how quickly can you recover?',
  'spof-service': 'If one of your servers dies, what do users experience, and how do you add capacity?',
  'spof-lb': 'What happens if your load balancer fails?',
  'spof-cache': 'The cache goes down. What happens to the database?',
  'client-db': 'Why does a client talk to the database directly? What stops one user reading another user\'s data?',
  'cache-unused': 'You drew a cache but nothing reads from it. Where exactly is it used, and how is it kept fresh?',
  media: 'Where do the large files or images live, and how are they served?',
  complex: 'Which of these components would you remove for a first version, and why?',
};
// What a panel would ask about first: access control and single points of failure before missing pieces.
const PRIORITY = { 'client-db': 0, 'spof-db': 1, 'spof-service': 2 };
const priorityOf = (f) => PRIORITY[f.id] ?? (f.id.startsWith('missing-') ? 3 : f.id.startsWith('spof-') ? 4 : 5);

function expectNext(findings, prompt) {
  const fromDiagram = findings
    .filter((f) => f.severity !== 'good')
    .sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'issue' ? -1 : 1) || priorityOf(a) - priorityOf(b))
    .slice(0, 2)
    .map((f) => FOLLOWUP_FOR[f.id] || (f.id.startsWith('queue-') ? 'What happens to the messages in your queue if the consumer is down for an hour?' : f.id.startsWith('missing-') ? `${f.message} How would you address that?` : `Be ready to explain: ${f.message}`));
  return [...fromDiagram, ...prompt.followups].slice(0, 5);
}

/** Plain-language debrief built only from computed numbers (used when the model is unavailable). */
function deterministicSummary(evaluation, findings) {
  const ranked = [...evaluation.areas].sort((a, b) => b.score - a.score);
  const best = ranked.slice(0, 2);
  const worst = ranked.slice(-2).reverse();
  const missed = (a) => a.criteria.filter((c) => c.status === 'no').map((c) => c.text);
  const issues = findings.filter((f) => f.severity === 'issue');
  return {
    summary: `Your overall result is ${evaluation.overall}/10 (${evaluation.band}). Your strongest areas were ${best.map((a) => `${a.label.toLowerCase()} (${a.score}/10)`).join(' and ')}, and the most room for improvement is in ${worst.map((a) => `${a.label.toLowerCase()} (${a.score}/10)`).join(' and ')}.${issues.length ? ` The diagram has ${issues.length} structural issue${issues.length === 1 ? '' : 's'} to fix.` : ''}`,
    strengths: best.map((a) => `${a.label}: ${a.score}/10`),
    improvements: worst.map((a) => (missed(a)[0] ? `${a.label}: you did not cover "${missed(a)[0].toLowerCase()}"` : `${a.label}: ${a.score}/10`)),
    next_steps: ['Redo this problem and address the missed points, then try a different one.', ...issues.slice(0, 1).map((f) => `Fix the diagram: ${f.message}`)],
    generated_by: 'rules',
  };
}

function createDesignService({ repo, graph, agents, recordSkillScores, log = console }) {
  async function load(userId, id) {
    const r = await repo.findForUser(id, userId);
    if (!r) throw notFound('Design round not found');
    return r;
  }

  function view(r) {
    const p = bySlug.get(r.prompt_slug);
    const base = {
      id: r.id, status: r.status, difficulty: r.difficulty, prompt: publicView(p), sections: r.sections, diagram: r.diagram,
      section_labels: SECTION_LABEL, component_types: TYPES, limits: { nodes: MAX_NODES, edges: MAX_EDGES, section_chars: MAX_SECTION, min_words: MIN_WORDS, min_components: MIN_COMPONENTS },
      created_at: r.created_at, submitted_at: r.submitted_at, evaluated_at: r.evaluated_at,
    };
    if (r.status !== 'draft') base.analysis = r.analysis;
    if (r.status === 'evaluated') Object.assign(base, { overall: r.overall == null ? null : Number(r.overall), evaluation: r.evaluation });
    return base;
  }

  // ── starting ─────────────────────────────────────────────────────────────────

  async function start({ userId, jdId = null, promptSlug = null }) {
    const ctx = await graph.consultGraph({ userId, purpose: 'design.round', jdId });
    const consultationId = graph.assertGraphContext(ctx, { userId, purposes: ['design.round'] });

    let chosen;
    if (promptSlug) {
      chosen = bySlug.get(promptSlug);
      if (!chosen) throw badRequest('Unknown design problem');
    } else {
      const level = ctx.skills.get('system design')?.mastery.level ?? null;
      const want = difficultyFor(ctx.target?.seniority, level);
      const done = await repo.completedSlugs(userId);
      const rank = (p) => Math.abs(ORDER.indexOf(p.difficulty) - ORDER.indexOf(want)) * 10 + (done.has(p.slug) ? 15 : 0); // a new problem one level away beats a repeat at the right level
      chosen = [...prompts].sort((a, b) => rank(a) - rank(b) || (done.get(a.slug) || 0) - (done.get(b.slug) || 0) || a.slug.localeCompare(b.slug))[0];
    }
    const round = await repo.create({ userId, jdId, promptSlug: chosen.slug, difficulty: chosen.difficulty, consultationId });
    return { ...view(round), graph: { consultation_id: consultationId, system_design: ctx.skills.get('system design')?.status ?? 'missing' } };
  }

  // ── working ──────────────────────────────────────────────────────────────────

  function readWork(input) {
    let diagram;
    try {
      diagram = parseDiagram(input?.diagram);
    } catch (err) {
      throw unprocessable(err.issues?.[0] ? `Diagram: ${err.issues[0].message}` : 'The diagram is not valid.');
    }
    return { sections: cleanSections(input?.sections), diagram };
  }

  async function save(userId, id, input) {
    const r = await load(userId, id);
    if (r.status !== 'draft') throw new AppError(409, 'ROUND_SUBMITTED', 'This round has been submitted and can no longer be edited.');
    const work = readWork(input);
    if (!(await repo.saveDraft(r.id, userId, work))) throw new AppError(409, 'ROUND_SUBMITTED', 'This round has been submitted and can no longer be edited.');
    return { saved: true };
  }

  async function submit(userId, id, input) {
    const r = await load(userId, id);
    if (r.status !== 'draft') return evaluate(userId, id); // a retry after a failed review
    const work = readWork(input ?? { sections: r.sections, diagram: r.diagram });

    const missing = [];
    if (wordCount(work.sections) < MIN_WORDS) missing.push(`write more (at least ${MIN_WORDS} words across the sections)`);
    if (work.diagram.nodes.length < MIN_COMPONENTS) missing.push(`draw at least ${MIN_COMPONENTS} components`);
    if (missing.length) throw new AppError(422, 'INSUFFICIENT_ANSWER', `Before submitting, ${missing.join(' and ')}.`);

    const prompt = bySlug.get(r.prompt_slug);
    const analysis = analyse(work.diagram, prompt);
    if (!(await repo.claimSubmit(r.id, userId, { ...work, analysis }))) return evaluate(userId, id);
    return evaluate(userId, id);
  }

  /** Review a submitted round. Safe to call again after a failure. */
  async function evaluate(userId, id) {
    let r = await load(userId, id);
    if (r.status === 'evaluated') return results(userId, id);
    if (r.status === 'draft') throw new AppError(409, 'NOT_SUBMITTED', 'Submit the round first.');

    const prompt = bySlug.get(r.prompt_slug);
    const ctx = await graph.consultGraph({ userId, purpose: 'design.round', jdId: r.jd_id, refId: r.id });
    const consultationId = graph.assertGraphContext(ctx, { userId, purposes: ['design.round'] });

    const diagram = parseDiagram(r.diagram);
    const analysis = r.analysis || analyse(diagram, prompt);
    const criteria = buildCriteria(prompt);
    const diagramText = describe(diagram);
    const haystack = `${SECTIONS.map((k) => r.sections[k] || '').join('\n')}\n${diagramText}`;

    // Failure here leaves the round "submitted": the work is safe and the review can be retried. No score is invented.
    const judgments = await agents.judge({ prompt, criteria, sections: r.sections, diagramText, userId });
    const scored = score({ criteria, judgments, haystack, diagramScore: analysis.score });

    const perSkill = [{ name: 'system design', display: 'System design', score: scored.overall }];
    const data = scored.areas.find((a) => a.key === 'api_data');
    if (data.criteria.some((c) => c.status !== 'no')) perSkill.push({ name: 'database design', display: 'Database design', score: data.score });
    const insights = interviewInsights(ctx, perSkill);

    const evaluation = { ...scored, diagram: { score: analysis.score, summary: analysis.summary }, followups: expectNext(analysis.findings, prompt), graph: { consultation_id: consultationId, insights, summary: ctx.summary }, per_skill: perSkill };
    try {
      evaluation.narrative = { ...(await agents.summarise({ prompt, evaluation, findings: analysis.findings, userId })), generated_by: 'llm' };
    } catch (err) {
      log.warn?.({ err: err.message }, 'design summary failed; using rule-based summary');
      evaluation.narrative = deterministicSummary(evaluation, analysis.findings);
    }

    const finished = await repo.complete(r.id, evaluation, scored.overall);
    r = await repo.findForUser(id, userId);
    await syncToGraph(userId, r, finished ? perSkill : r.evaluation?.per_skill || perSkill);
    r = await repo.findForUser(id, userId); // the graph write is recorded on the round
    return { ...view(r), graph_written: !!r.graph_synced_at };
  }

  async function syncToGraph(userId, round, perSkill) {
    if (round.graph_synced_at || !(await repo.claimGraphSync(round.id))) return;
    try {
      await recordSkillScores(userId, { source: 'design', sessionId: round.id, scores: perSkill.map((s) => ({ name: s.name, display: s.display, score: s.score, questionCount: 1 })) });
    } catch (err) {
      await repo.releaseGraphSync(round.id).catch(() => {});
      log.warn?.({ err: err.message }, 'design score could not be written to the graph yet; will retry');
    }
  }

  async function results(userId, id) {
    let r = await load(userId, id);
    if (r.status !== 'evaluated') throw new AppError(409, 'NOT_EVALUATED', r.status === 'submitted' ? 'This round has been submitted but not reviewed yet. Try again to get the review.' : 'This round has not been submitted yet.');
    if (!r.graph_synced_at) {
      await syncToGraph(userId, r, r.evaluation?.per_skill || []);
      r = await repo.findForUser(id, userId);
    }
    return { ...view(r), graph_written: !!r.graph_synced_at };
  }

  async function get(userId, id) {
    return view(await load(userId, id));
  }

  return {
    start, get, save, submit, evaluate, results,
    list: (userId) => repo.listForUser(userId),
    catalogue: () => prompts.map(publicView),
  };
}

module.exports = { createDesignService, difficultyFor, deterministicSummary, expectNext, cleanSections };
