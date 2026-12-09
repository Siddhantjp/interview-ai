'use strict';

/**
 * The mock-interview orchestrator (the "moderator").
 *
 * A deterministic state machine drives the conversation: phases, speakers, question quotas and
 * follow-ups are decided here, in code. The LLM only writes what each panelist SAYS and judges
 * what the candidate said.
 *
 * Knowledge-graph rule: every substantive question consults the graph first (purpose
 * "interview.question"), and the final report consults it again ("report.interview").
 * Technical topics are chosen by the same engine as adaptive assessments.
 *
 * Failure handling: the candidate's answer is always saved first. If a panelist turn cannot be
 * generated, the interview waits ("awaiting: panelist") and `continue` retries without losing
 * anything. If the evaluator is down, answers are stored unscored and re-evaluated later; scores
 * are never invented.
 */

const { AppError, notFound, badRequest, unprocessable } = require('../lib/errors');
const { QUESTION_PHASES, LIMITS, allocatePlan, describePanel, pickCompetency, panelNamesFor, panelFor } = require('./panel');
const { analyze, EXPECTED_WORDS } = require('./communication');
const policy = require('./policy');
const { nextSlot } = require('../assessment/adaptive');
const { forPrompt } = require('../graph/context');

const MAX_ANSWER_CHARS = 6000;
const MAX_TURNS = 140;

const firstName = (full) => {
  const n = String(full || '').trim().split(/\s+/)[0];
  return n && n.length <= 30 && /^[\p{L}'-]+$/u.test(n) ? n : null;
};

const publicTurn = (panel) => (t) => ({
  idx: t.idx,
  role: t.role,
  speaker: t.speaker,
  speaker_name: t.role === 'candidate' ? 'You' : panel[t.speaker]?.name ?? t.speaker,
  speaker_title: t.role === 'candidate' ? null : panel[t.speaker]?.title ?? null,
  phase: t.phase,
  content: t.content,
  intent: t.meta?.intent ?? null,
  created_at: t.created_at,
});

/** Compare what the interview showed with what the graph already believed. */
function interviewInsights(ctx, perSkill) {
  const out = [];
  const unverified = ['claimed_unverified', 'doubtful_claim', 'self_reported'];
  for (const s of perSkill) {
    const node = ctx.skills.get(s.name);
    if (!node) continue;
    const base = { skill: s.display, score: s.score, status_before: node.status, mastery_before: node.mastery.level };
    if (node.status === 'missing' && s.score >= 7) out.push({ ...base, type: 'gap_closed', message: `${s.display} was flagged as a gap, but you answered well in the interview (${s.score}/10).` });
    else if (node.status === 'missing' && s.score < 4) out.push({ ...base, type: 'gap_confirmed', message: `${s.display} remains a gap: ${s.score}/10 in the interview.` });
    else if (unverified.includes(node.status) && s.score < 5) out.push({ ...base, type: 'claimed_weak', message: `${s.display} is on your profile, but the interview scored ${s.score}/10. Expect to be probed on it.` });
    else if (unverified.includes(node.status) && s.score >= 8) out.push({ ...base, type: 'strength_confirmed', message: `${s.display} held up under questioning (${s.score}/10).` });
    else if (node.status.startsWith('verified') && node.mastery.level != null) {
      const delta = Math.round((s.score - node.mastery.level) * 10) / 10;
      if (delta >= 1.5) out.push({ ...base, type: 'improved', message: `${s.display}: ${s.score}/10, up from ${node.mastery.level}/10.` });
      else if (delta <= -1.5) out.push({ ...base, type: 'regressed', message: `${s.display}: ${s.score}/10, down from ${node.mastery.level}/10.` });
    }
  }
  return out;
}

/** A plain-language debrief built only from computed numbers (used when the LLM is unavailable). */
function deterministicNarrative(agg, role) {
  const d = agg.dimensions;
  const parts = [];
  if (agg.overall != null) parts.push(`Your overall interview score for the ${role} role was ${agg.overall}/10.`);
  const dims = [['technical', 'technical'], ['behavioural', 'behavioural'], ['role_fit', 'role-fit']]
    .filter(([k]) => d[k] != null)
    .sort((a, b) => d[b[0]] - d[a[0]]);
  if (dims.length >= 2) parts.push(`Your strongest area was ${dims[0][1]} (${d[dims[0][0]]}/10) and your weakest was ${dims[dims.length - 1][1]} (${d[dims[dims.length - 1][0]]}/10).`);
  if (agg.trend != null) parts.push(agg.trend >= 1 ? 'You improved as the interview went on.' : agg.trend <= -1 ? 'Your answers got weaker toward the end; pacing yourself may help.' : 'Your performance was steady throughout.');
  return {
    summary: parts.join(' ') || 'There were not enough scored answers to summarise this interview.',
    strengths: agg.strengths.slice(0, 3).length ? agg.strengths.slice(0, 3) : ['Not enough evidence to name strengths yet.'],
    improvements: agg.improvements.slice(0, 3).length ? agg.improvements.slice(0, 3) : ['Not enough evidence to name improvements yet.'],
    next_steps: ['Practise the weakest area with a focused quiz, then retry a mock interview.'],
    generated_by: 'rules',
  };
}

function createInterviewService({ repo, graph, agents, scripts, retrieveReferences = async () => [], recordSkillScores, loadJd, log = console, now = () => new Date() }) {
  // ── helpers ──────────────────────────────────────────────────────────────────

  async function load(userId, id) {
    const iv = await repo.findForUser(id, userId);
    if (!iv) throw notFound('Interview not found');
    return iv;
  }

  const phaseOf = (iv) => iv.plan[iv.state.phase_index].key;

  async function snapshot(iv) {
    const turns = await repo.getTurns(iv.id);
    const asked = turns.filter((t) => t.role === 'panelist' && QUESTION_PHASES.includes(t.phase)).length;
    return {
      interview_id: iv.id,
      status: iv.status,
      phase: phaseOf(iv),
      awaiting: iv.state.awaiting,
      panel: describePanel(panelFor(iv.config?.panel_names)),
      progress: { asked, budget: iv.config.max_questions },
      turns: turns.map(publicTurn(panelFor(iv.config?.panel_names))),
    };
  }

  /** Persist new panelist turns and the new state atomically, so they can never disagree. */
  async function commit(iv, turns, newTurns, state) {
    try {
      await repo.appendPanelistTurns({ interviewId: iv.id, startIdx: turns.length, turns: newTurns, state });
    } catch (err) {
      if (err.code === '23505') throw new AppError(409, 'CONFLICT', 'The interview moved on in another request. Reload and continue.');
      throw err;
    }
  }

  // ── start ───────────────────────────────────────────────────────────────────

  async function start({ userId, jdId, resumeId, maxQuestions }) {
    const plan = allocatePlan(maxQuestions ?? LIMITS.default); // validates the length (422)
    const jd = await loadJd(jdId, userId);
    if (!jd) throw notFound('Job description not found');
    if (jd.status !== 'ready') throw unprocessable('That job description has not finished processing yet.');

    // Mandatory: consult the knowledge graph before the first question.
    const ctx = await graph.consultGraph({ userId, purpose: 'interview.question', jdId });
    const consultationId = graph.assertGraphContext(ctx, { userId, purposes: ['interview.question'] });

    const role = jd.role_title || ctx.target?.roleTitle || 'the role';
    const candidateName = firstName(ctx.user?.name);
    const panelNames = panelNamesFor(candidateName); // no panelist shares the candidate's name
    const iv = await repo.create({
      userId, resumeId, jdId, consultationId, plan,
      config: { max_questions: maxQuestions ?? LIMITS.default, panel_names: panelNames },
      state: { phase_index: 0, asked: 0, probes: 0, awaiting: 'candidate', topic: null, covered_competencies: [], used_scenarios: [] },
    });
    await repo.insertTurn({
      interviewId: iv.id, idx: 0, role: 'panelist', speaker: 'moderator', phase: 'intro',
      content: scripts.opening({ role, candidateName, panel: panelFor(panelNames) }),
      meta: { intent: 'opening' },
    });
    await graph.consultations.linkRef(consultationId, iv.id).catch(() => {});
    log.info?.({ interviewId: iv.id, userId, consultationId }, 'interview started');
    return snapshot(iv);
  }

  // ── evaluation ──────────────────────────────────────────────────────────────

  async function evaluateAnswer({ userId, phaseKey, candidateTurn, question, signals }) {
    const base = { turnId: candidateTurn.id, interviewId: candidateTurn.interview_id, phase: phaseKey, topic: question?.meta?.topic ?? null, signals };
    if (!QUESTION_PHASES.includes(phaseKey)) {
      // Intro / candidate's own questions: no scoring, but communication signals still count.
      return { ...base, status: 'ok', scores: null, composite: null, strengths: [], gaps: [], evidence: [], flags: {} };
    }
    try {
      const ev = await agents.evaluate({
        userId, phase: phaseKey, topic: base.topic, question: question?.content ?? '', answer: candidateTurn.content,
        references: question?.meta?.references ?? [],
      });
      const scores = { relevance: ev.relevance, correctness: ev.correctness, depth: ev.depth, structure: ev.structure, clarity: ev.clarity };
      return {
        ...base, status: 'ok', scores, composite: policy.composite(phaseKey, scores),
        strengths: ev.strengths, gaps: ev.gaps, evidence: ev.evidence, flags: ev.flags,
      };
    } catch (err) {
      // Never invent a score. Keep the answer, mark it pending, and carry on.
      log.warn?.({ err: err.message, turnId: candidateTurn.id }, 'evaluation failed; will retry later');
      return { ...base, status: 'pending', scores: null, composite: null, strengths: [], gaps: [], evidence: [], flags: {} };
    }
  }

  // ── topics ──────────────────────────────────────────────────────────────────

  async function chooseTopic({ phaseKey, ctx, state, jd, evals }) {
    if (phaseKey === 'warmup') return { kind: 'motivation', name: 'motivation', display: 'motivation' };

    if (phaseKey === 'technical') {
      const answered = evals
        .filter((e) => e.phase === 'technical' && e.status === 'ok' && e.composite != null && e.topic?.kind === 'skill')
        .map((e) => ({ name: e.topic.name, score: e.composite }));
      const { slot } = nextSlot({ ctx, answered, now: now() });
      if (slot) return { kind: 'skill', name: slot.name, display: slot.skill, difficulty: slot.difficulty, reason: slot.hint, basis: slot.basis };
      const req = [...ctx.skills.values()].find((s) => s.required) || [...ctx.skills.values()][0];
      if (req) return { kind: 'skill', name: req.name, display: req.display, difficulty: 'medium', reason: 'core requirement', basis: null };
      return { kind: 'scenario', name: 'general', display: 'general engineering', text: 'a typical engineering problem in this role' };
    }

    if (phaseKey === 'behavioural') return pickCompetency(ctx.target?.seniority || jd.structured_data?.seniority_level, state.covered_competencies);

    // role_fit: a scenario drawn from the job's own responsibilities
    const resp = (jd.structured_data?.responsibilities || []).filter((r) => typeof r === 'string' && r.length > 15);
    const next = resp.find((r) => !state.used_scenarios.includes(r));
    if (next) return { kind: 'scenario', name: next.slice(0, 80), display: next.slice(0, 80), text: next };
    const must = [...ctx.skills.values()].filter((s) => s.required && s.importance === 'must_have');
    const pick = must[state.used_scenarios.length % Math.max(1, must.length)];
    const text = pick ? `applying ${pick.display} to a real problem in this role` : 'a realistic challenge in this role';
    return { kind: 'scenario', name: text, display: text, text };
  }

  // ── the turn engine ─────────────────────────────────────────────────────────

  /**
   * Decide and produce the panelists' next turn(s). Called after the candidate's answer was saved
   * and evaluated, and again by `continue` when a previous attempt failed.
   */
  async function produceNext({ userId, iv, turns, evaluation, early = false }) {
    const plan = iv.plan;
    let state = iv.state;
    const decision = early ? { action: 'close', phaseIndex: plan.findIndex((p) => p.key === 'close') } : policy.decideNext({ plan, state, evaluation });
    const jd = await loadJd(iv.jd_id, userId);
    const role = jd?.role_title || 'the role';
    const newTurns = [];
    const turn = (speaker, phase, content, meta = {}) => newTurns.push({ role: 'panelist', speaker, phase, content, meta });
    let finish = false;

    if (decision.action === 'probe' || decision.action === 'new_topic') {
      const phaseKey = plan[decision.phaseIndex].key;
      const speaker = plan[decision.phaseIndex].speaker;

      // Mandatory: consult the knowledge graph for every question asked.
      const ctx = await graph.consultGraph({ userId, purpose: 'interview.question', jdId: iv.jd_id, refId: iv.id });
      graph.assertGraphContext(ctx, { userId, purposes: ['interview.question'] });

      const probe = decision.action === 'probe';
      const evals = probe ? [] : await repo.getEvaluations(iv.id);
      const topic = probe ? state.topic : await chooseTopic({ phaseKey, ctx, state, jd: jd || {}, evals });
      const references = topic.kind === 'skill' && phaseKey === 'technical' ? (probe ? state.references || [] : await retrieveReferences(topic)) : [];

      const message = await agents.panelistTurn({
        userId, speaker, phase: phaseKey, mode: probe ? 'follow_up' : 'question', topic,
        gaps: probe ? evaluation?.gaps : undefined,
        role, seniority: ctx.target?.seniority, graphBlock: forPrompt(ctx, 6), turns, references,
        panel: panelFor(iv.config?.panel_names),
      });
      turn(speaker, phaseKey, message, { intent: probe ? 'follow_up' : 'question', topic, references });

      state = policy.applyDecision(state, decision);
      state = {
        ...state, topic, references,
        covered_competencies: !probe && topic.kind === 'competency' ? [...state.covered_competencies, topic.name] : state.covered_competencies,
        used_scenarios: !probe && topic.kind === 'scenario' ? [...state.used_scenarios, topic.text] : state.used_scenarios,
        awaiting: 'candidate',
      };
    } else if (decision.action === 'invite') {
      turn('moderator', 'candidate_questions', scripts.invite(), { intent: 'invite' });
      state = { ...policy.applyDecision(state, decision), awaiting: 'candidate', topic: null };
    } else if (decision.action === 'reply_to_candidate') {
      const alreadyReplied = turns.at(-1)?.role === 'panelist' && turns.at(-1)?.meta?.intent === 'answer';
      if (!alreadyReplied) {
        const message = await agents.answerCandidate({
          userId, role, jdSummary: (jd?.structured_data?.responsibilities || []).slice(0, 3).join('; '), turns,
          panel: panelFor(iv.config?.panel_names),
        });
        turn('hiring_manager', 'candidate_questions', message, { intent: 'answer' });
      }
      finish = true;
      state = { ...policy.applyDecision(state, { action: 'close', phaseIndex: plan.findIndex((p) => p.key === 'close') }), awaiting: 'panelist' };
    } else {
      finish = true;
      state = { ...policy.applyDecision(state, { action: 'close', phaseIndex: plan.findIndex((p) => p.key === 'close') }), awaiting: 'panelist' };
    }

    if (finish) {
      const closed = (turns.at(-1)?.phase === 'close') || newTurns.some((t) => t.phase === 'close');
      if (!closed) turn('moderator', 'close', scripts.closing({ early }), { intent: 'closing' });
    }

    if (newTurns.length) await commit(iv, turns, newTurns, state);
    else await repo.setState(iv.id, state);

    if (finish) {
      const fresh = await repo.findForUser(iv.id, userId);
      await finalize({ userId, iv: fresh, jd });
    }
  }

  // ── message ─────────────────────────────────────────────────────────────────

  async function message({ userId, id, content, clientSignals = {} }) {
    const text = String(content ?? '').trim();
    if (!text) throw badRequest('Please write an answer.');
    if (text.length > MAX_ANSWER_CHARS) throw badRequest(`Answers can be at most ${MAX_ANSWER_CHARS} characters.`);

    const iv0 = await load(userId, id);
    if (iv0.status !== 'active') throw new AppError(409, 'INTERVIEW_ENDED', 'This interview has ended.');

    const claimed = await repo.claimCandidateTurn(iv0.id);
    if (!claimed) throw new AppError(409, 'NOT_YOUR_TURN', 'Please wait for the panel to finish speaking.');

    const turns = await repo.getTurns(iv0.id);
    if (turns.length >= MAX_TURNS) {
      await repo.setState(iv0.id, { ...claimed.state, awaiting: 'candidate' });
      throw new AppError(409, 'TOO_LONG', 'This interview has reached its maximum length. Please end it to see your results.');
    }

    const phaseKey = phaseOf(claimed);
    const lastPanelist = [...turns].reverse().find((t) => t.role === 'panelist');
    const latencyMs = lastPanelist ? now().getTime() - new Date(lastPanelist.created_at).getTime() : null;
    const client = {
      typing_ms: Number.isFinite(clientSignals.typing_ms) ? clientSignals.typing_ms : undefined,
      edits: Number.isFinite(clientSignals.edits) ? clientSignals.edits : undefined,
      pasted_chars: Number.isFinite(clientSignals.pasted_chars) ? clientSignals.pasted_chars : undefined,
    };

    let candidateTurn;
    try {
      candidateTurn = await repo.insertTurn({
        interviewId: iv0.id, idx: turns.length, role: 'candidate', speaker: 'candidate', phase: phaseKey, content: text,
        meta: { latency_ms: latencyMs, client },
      });
    } catch (err) {
      await repo.setState(iv0.id, { ...claimed.state, awaiting: 'candidate' });
      if (err.code === '23505') throw new AppError(409, 'CONFLICT', 'That answer was already recorded.');
      throw err;
    }

    const signals = analyze(text, { expectedWords: EXPECTED_WORDS[phaseKey], latencyMs, client });
    const evaluation = await evaluateAnswer({ userId, phaseKey, candidateTurn, question: lastPanelist, signals });
    await repo.saveEvaluation(evaluation);

    const all = [...turns, candidateTurn];
    await produceNext({ userId, iv: claimed, turns: all, evaluation });
    return snapshot(await load(userId, id));
  }

  /** Retry after a failed panelist turn, or after an evaluation outage at the very end. */
  async function resume({ userId, id }) {
    const iv = await load(userId, id);
    if (iv.status !== 'active') throw new AppError(409, 'INTERVIEW_ENDED', 'This interview has ended.');
    if (iv.state.awaiting !== 'panelist') throw new AppError(409, 'NOTHING_TO_RETRY', 'The panel is waiting for your answer.');

    const turns = await repo.getTurns(iv.id);
    const lastCandidate = [...turns].reverse().find((t) => t.role === 'candidate');
    let evaluation = null;
    if (lastCandidate && turns.at(-1).role === 'candidate') {
      // The answer was saved but we never got to evaluate it / reply: do both now.
      const evals = await repo.getEvaluations(iv.id);
      evaluation = evals.find((e) => e.turn_id === lastCandidate.id) || null;
      if (!evaluation) {
        const lastPanelist = [...turns].reverse().find((t) => t.role === 'panelist');
        const signals = analyze(lastCandidate.content, { expectedWords: EXPECTED_WORDS[lastCandidate.phase], latencyMs: lastCandidate.meta?.latency_ms ?? null, client: lastCandidate.meta?.client || {} });
        evaluation = await evaluateAnswer({ userId, phaseKey: lastCandidate.phase, candidateTurn: lastCandidate, question: lastPanelist, signals });
        await repo.saveEvaluation(evaluation);
      }
    }
    await produceNext({ userId, iv, turns, evaluation, early: Boolean(iv.state.ended_early) });
    return snapshot(await load(userId, id));
  }

  // ── finalise ────────────────────────────────────────────────────────────────

  async function evaluationsForResults(iv) {
    const turns = await repo.getTurns(iv.id);
    let evals = await repo.getEvaluations(iv.id);

    // Retry anything that could not be evaluated earlier. If the evaluator is still down, fail: no invented scores.
    for (const e of evals.filter((x) => x.status === 'pending')) {
      const turn = turns.find((t) => t.id === e.turn_id);
      const question = [...turns].reverse().find((t) => t.role === 'panelist' && t.idx < turn.idx);
      const re = await agents.evaluate({
        userId: iv.user_id, phase: e.phase, topic: e.topic, question: question?.content ?? '', answer: turn.content,
        references: question?.meta?.references ?? [],
      });
      const scores = { relevance: re.relevance, correctness: re.correctness, depth: re.depth, structure: re.structure, clarity: re.clarity };
      await repo.saveEvaluation({
        turnId: e.turn_id, interviewId: iv.id, phase: e.phase, topic: e.topic, status: 'ok', scores,
        composite: policy.composite(e.phase, scores), strengths: re.strengths, gaps: re.gaps, evidence: re.evidence, flags: re.flags, signals: e.signals,
      });
    }
    evals = await repo.getEvaluations(iv.id);
    return { turns, evals };
  }

  async function syncToGraph(userId, iv, perSkill) {
    if (!perSkill.length) return { synced: false };
    if (!(await repo.claimGraphSync(iv.id, userId))) return { synced: false };
    try {
      await recordSkillScores(userId, {
        source: 'interview', sessionId: iv.id,
        scores: perSkill.map((s) => ({ name: s.name, display: s.display, score: s.score, questionCount: s.answers })),
      });
      return { synced: true, skills_updated: perSkill.length };
    } catch (err) {
      await repo.releaseGraphSync(iv.id);
      throw err;
    }
  }

  async function finalize({ userId, iv, jd }) {
    const { turns, evals } = await evaluationsForResults(iv);
    const agg = policy.aggregate(
      evals.map((e) => ({ idx: e.idx, phase: e.phase, topic: e.topic, status: e.status, composite: e.composite, scores: e.scores, signals: e.signals, strengths: e.strengths, gaps: e.gaps }))
    );

    // Mandatory: a report consults the knowledge graph.
    const ctx = await graph.consultGraph({ userId, purpose: 'report.interview', jdId: iv.jd_id, refId: iv.id });
    const consultationId = graph.assertGraphContext(ctx, { userId, purposes: ['report.interview'] });
    const insights = interviewInsights(ctx, agg.per_skill);
    const role = jd?.role_title || ctx.target?.roleTitle || 'the role';

    let narrative;
    try {
      narrative = { ...(await agents.summarize({ userId, role, results: agg, graphBlock: forPrompt(ctx, 6), insights })), generated_by: 'llm' };
    } catch (err) {
      log.warn?.({ err: err.message }, 'summary generation failed; using rule-based summary');
      narrative = deterministicNarrative(agg, role);
    }

    const answers = evals.map((e) => {
      const turn = turns.find((t) => t.id === e.turn_id);
      const question = [...turns].reverse().find((t) => t.role === 'panelist' && t.idx < turn.idx);
      return {
        turn_idx: e.idx, phase: e.phase, speaker: question?.speaker ?? null, topic: e.topic?.display ?? null,
        question: question?.content ?? null, answer: e.answer, status: e.status, score: e.composite, scores: e.scores,
        strengths: e.strengths, gaps: e.gaps, evidence: e.evidence, flags: e.flags,
        indicators: e.signals?.scores ? { ...e.signals.scores, hedges: e.signals.evidence?.hedges, fillers: e.signals.evidence?.fillers, flags: e.signals.flags } : null,
      };
    });

    const results = {
      interview_id: iv.id,
      role,
      overall: agg.overall,
      dimensions: agg.dimensions,
      communication: agg.communication,
      trend: agg.trend,
      per_skill: agg.per_skill,
      competencies: agg.competencies,
      strengths: agg.strengths,
      improvements: agg.improvements,
      narrative,
      answers,
      answers_evaluated: agg.answers_evaluated,
      graph: { consultation_id: consultationId, insights, summary: ctx.summary },
      note: 'Communication indicators are computed from the text of your answers (hedging, filler words, specificity, structure, ownership, response time). They are not voice or tone-of-voice analysis.',
    };

    const completed = await repo.complete(iv.id, agg.overall, results);
    const current = completed ? iv : await repo.findForUser(iv.id, userId);
    try {
      await syncToGraph(userId, current, agg.per_skill);
    } catch (err) {
      log.warn?.({ err: err.message }, 'interview scores could not be written to the graph yet; will sync later');
    }
    return completed;
  }

  // ── end / results ───────────────────────────────────────────────────────────

  async function end({ userId, id }) {
    const iv = await load(userId, id);
    if (iv.status === 'completed') return { status: 'completed', results: await results({ userId, id }) };
    if (iv.status === 'abandoned') return { status: 'abandoned' };

    const turns = await repo.getTurns(iv.id);
    const answered = turns.filter((t) => t.role === 'candidate' && QUESTION_PHASES.includes(t.phase)).length;
    if (answered === 0) {
      await repo.abandon(iv.id);
      return { status: 'abandoned' };
    }

    const closeIdx = iv.plan.findIndex((p) => p.key === 'close');
    const state = { ...iv.state, phase_index: closeIdx, awaiting: 'panelist', ended_early: true };
    await repo.setState(iv.id, state);
    const fresh = { ...iv, state };
    // Any unanswered question simply stays unanswered; closing is a moderator turn.
    await produceNext({ userId, iv: fresh, turns, evaluation: null, early: true });
    return { status: 'completed', results: await results({ userId, id }) };
  }

  async function results({ userId, id }) {
    const iv = await load(userId, id);
    if (iv.status === 'abandoned') throw new AppError(409, 'INTERVIEW_ABANDONED', 'This interview was ended before any questions were answered.');
    if (iv.status !== 'completed') throw new AppError(409, 'INTERVIEW_IN_PROGRESS', 'This interview is not finished yet.');

    // Scores the graph is still owed (it was down when the interview ended) are synced now.
    if (!iv.graph_synced_at && iv.results?.per_skill?.length) {
      await syncToGraph(userId, iv, iv.results.per_skill).catch((err) => log.warn?.({ err: err.message }, 'interview graph sync failed'));
    }
    return { ...iv.results, status: 'completed', completed_at: iv.completed_at };
  }

  async function get({ userId, id }) {
    return snapshot(await load(userId, id));
  }

  async function list({ userId }) {
    return repo.listForUser(userId);
  }

  return { start, message, resume, end, results, get, list, _produceNext: produceNext };
}

module.exports = { createInterviewService, interviewInsights, deterministicNarrative, MAX_ANSWER_CHARS };
