'use strict';

/**
 * Onboarding: gather the user's goals and self-assessment, driven by — and fed
 * back into — the knowledge graph.
 *
 *  - The skills the user is asked to rate come from a graph consultation.
 *  - Clarifying follow-ups are generated from discrepancies the graph reveals.
 *  - Answers are written to Postgres (system of record) and to the graph
 *    (SELF_RATED edges, goals on the User node), so every later question and
 *    report sees them.
 */

const { z } = require('zod');
const { pool } = require('../db/postgres');
const gateway = require('../llm');
const config = require('../config/env');
const graph = require('../graph');
const profileModel = require('../models/profile');
const { aliasKey } = require('./skills.service');
const { selectSkillsToRate, findDiscrepancies } = require('./onboarding.logic');
const { forPrompt } = require('../graph/context');
const { badRequest, unprocessable } = require('../lib/errors');
const logger = require('../lib/logger');
const prewarm = require('./prewarm');

const SELF_LEVELS = ['student', 'junior', 'mid', 'senior', 'lead'];
const LEARNING_STYLES = ['reading', 'practice', 'video', 'mixed'];

const schemas = {
  answers: z.object({
    profile: z
      .object({
        target_role: z.string().trim().min(2).max(120),
        timeline_weeks: z.number().int().min(1).max(104),
        weekly_hours: z.number().int().min(1).max(80),
        self_level: z.enum(SELF_LEVELS),
        learning_style: z.enum(LEARNING_STYLES),
        concerns: z.string().trim().max(1000).nullable(),
      })
      .partial()
      .optional(),
    ratings: z
      .array(z.object({ skill: z.string().trim().min(1).max(80), level: z.number().int().min(1).max(5) }))
      .max(40)
      .optional(),
  }),
  followupAnswers: z.object({
    answers: z.array(z.object({ id: z.string().min(1).max(120), answer: z.string().trim().max(1000) })).min(1).max(10),
  }),
};

async function latestReadyJd(userId) {
  const { rows } = await pool.query(
    `SELECT id, role_title FROM job_descriptions WHERE user_id = $1 AND status = 'ready' ORDER BY created_at DESC LIMIT 1`,
    [userId]
  );
  return rows[0] || null;
}

async function savedRatings(userId) {
  return new Map((await profileModel.getRatings(userId)).map((r) => [r.skill_name, r.level]));
}

/** Current onboarding state, with the skills-to-rate chosen from the knowledge graph. */
async function getState(userId) {
  const jd = await latestReadyJd(userId);
  const ctx = await graph.consultGraph({ userId, purpose: 'onboarding.questions', jdId: jd?.id ?? null });
  const consultationId = graph.assertGraphContext(ctx, { userId, purposes: ['onboarding.questions'] });

  const profile = await profileModel.get(userId);
  const saved = await savedRatings(userId);

  return {
    status: profile?.onboarding_status ?? 'in_progress',
    target: jd ? { jd_id: jd.id, role_title: jd.role_title } : null,
    profile: {
      target_role: profile?.target_role ?? jd?.role_title ?? null,
      timeline_weeks: profile?.timeline_weeks ?? null,
      weekly_hours: profile?.weekly_hours ?? null,
      self_level: profile?.self_level ?? null,
      learning_style: profile?.learning_style ?? null,
      concerns: profile?.concerns ?? null,
    },
    options: { self_levels: SELF_LEVELS, learning_styles: LEARNING_STYLES },
    skills_to_rate: selectSkillsToRate(ctx, saved),
    followups: profile?.followups ?? [],
    graph: { consultation_id: consultationId, summary: ctx.summary },
  };
}

/** Save profile fields and skill self-ratings (graph first, then Postgres). Idempotent. */
async function saveAnswers(userId, { profile = {}, ratings = [] }) {
  const jd = await latestReadyJd(userId);
  const ctx = await graph.consultGraph({ userId, purpose: 'onboarding.questions', jdId: jd?.id ?? null });
  graph.assertGraphContext(ctx, { userId, purposes: ['onboarding.questions'] });

  // Ratings may only target skills that exist in the user's graph context (no arbitrary skill injection)
  const lookup = new Map();
  for (const s of ctx.skills.values()) {
    lookup.set(aliasKey(s.name), s);
    lookup.set(aliasKey(s.display), s);
  }
  const resolved = new Map();
  for (const r of ratings) {
    const s = lookup.get(aliasKey(r.skill));
    if (!s) throw unprocessable(`"${r.skill}" is not one of the skills you can rate.`);
    resolved.set(s.name, { name: s.name, display: s.display, level: r.level });
  }
  const toWrite = [...resolved.values()];

  await graph.queries.writeSelfRatings(userId, toWrite); // knowledge graph first…
  await profileModel.upsert(userId, profile); //            …then the system of record
  await profileModel.upsertRatings(userId, toWrite);
  if (Object.keys(profile).length) {
    const p = await profileModel.get(userId);
    await graph.queries.writeUserGoals(userId, p);
  }
  return { saved_ratings: toWrite.length, saved_profile_fields: Object.keys(profile).length };
}

// ── Follow-ups ────────────────────────────────────────────────────────────────

const FollowupSchema = z.object({
  questions: z.array(z.object({ id: z.string(), question: z.string().trim().min(10).max(300) })).min(1),
});

const FOLLOWUP_SYSTEM = `You are a friendly career coach preparing a candidate for an interview.
Rewrite each clarifying question so it sounds natural, specific and non-judgemental, in one or two sentences.
Keep the meaning and keep every "id" unchanged. Return ONLY JSON: {"questions":[{"id":"...","question":"..."}]}`;

/** Generate clarifying questions from discrepancies in the knowledge graph. */
async function generateFollowups(userId) {
  const jd = await latestReadyJd(userId);
  const ctx = await graph.consultGraph({ userId, purpose: 'onboarding.followups', jdId: jd?.id ?? null });
  graph.assertGraphContext(ctx, { userId, purposes: ['onboarding.followups'] });

  const issues = findDiscrepancies(ctx);
  if (issues.length === 0) {
    await profileModel.setFollowups(userId, []);
    return [];
  }

  let wording = new Map();
  try {
    const { data } = await gateway.generateJson({
      purpose: 'onboarding.followups',
      promptVersion: 'followups-v1',
      schema: FollowupSchema,
      system: FOLLOWUP_SYSTEM,
      prompt: [
        'What the knowledge graph says about the candidate:',
        forPrompt(ctx, 10),
        '',
        'Clarifying questions to rewrite (keep each id):',
        ...issues.map((i) => `- id=${i.id} | fact: ${i.facts} | draft: ${i.template}`),
      ].join('\n'),
      model: config.groq.generationModel,
      maxTokens: 800,
      temperature: 0.5,
      userId,
    });
    wording = new Map(data.questions.map((q) => [q.id, q.question]));
  } catch (err) {
    // Onboarding must never block on the LLM: fall back to the deterministic wording.
    logger.warn({ err: err.message }, 'follow-up rewording failed; using templates');
  }

  const previous = new Map(((await profileModel.get(userId))?.followups || []).map((f) => [f.id, f.answer]));
  const followups = issues.map((i) => ({
    id: i.id,
    skill: i.skill,
    kind: i.kind,
    reason: i.facts,
    question: wording.get(i.id) || i.template,
    answer: previous.get(i.id) ?? null, // keep answers to questions that are still relevant
  }));
  await profileModel.setFollowups(userId, followups);
  return followups;
}

async function saveFollowupAnswers(userId, answers) {
  const profile = await profileModel.get(userId);
  const followups = profile?.followups || [];
  const byId = new Map(followups.map((f) => [f.id, f]));
  for (const a of answers) if (!byId.has(a.id)) throw badRequest(`Unknown follow-up question "${a.id}"`);
  for (const a of answers) byId.get(a.id).answer = a.answer || null;
  await profileModel.setFollowups(userId, followups);
  return followups;
}

async function complete(userId) {
  const profile = await profileModel.get(userId);
  const missing = ['target_role', 'timeline_weeks', 'weekly_hours', 'self_level', 'learning_style'].filter((f) => profile?.[f] == null);
  if (missing.length) throw unprocessable(`Please finish your goals first (${missing.join(', ')}).`);
  if ((await profileModel.getRatings(userId)).length === 0) throw unprocessable('Please rate at least one skill first.');

  await graph.queries.writeUserGoals(userId, profile);
  await profileModel.markCompleted(userId);
  // Start writing the first test now; it is usually ready before the user asks for it.
  const job = await prewarm.afterOnboarding(userId).catch(() => null);
  return { status: 'completed', prewarm_job_id: job?.id ?? null };
}

module.exports = { schemas, getState, saveAnswers, generateFollowups, saveFollowupAnswers, complete };
