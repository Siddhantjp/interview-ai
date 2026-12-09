'use strict';

const knowledgeGraphService = require('../services/knowledgeGraph.service');
const consultations = require('../models/graphConsultation');

const handler = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

/** GET /api/graph/me — the signed-in user's raw knowledge graph. */
const getUserGraph = handler(async (req, res) => {
  res.json({ data: await knowledgeGraphService.getUserGraph(req.user.id) });
});

/**
 * GET /api/graph/consultations — the audit trail of every time the knowledge
 * graph was consulted for this user (questions asked, reports produced).
 */
const listConsultations = handler(async (req, res) => {
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
  const purpose = typeof req.query.purpose === 'string' ? req.query.purpose.slice(0, 40) : undefined;
  const rows = await consultations.listForUser(req.user.id, { limit, purpose });
  res.json({
    data: rows.map((r) => ({
      id: r.id,
      purpose: r.purpose,
      ref_id: r.ref_id,
      target_jd_id: r.target_jd_id,
      created_at: r.created_at,
      summary: r.snapshot?.summary ?? null,
      focus: r.snapshot?.focus ?? [],
    })),
  });
});

module.exports = { getUserGraph, listConsultations };
