'use strict';

/**
 * The knowledge-graph gateway.
 *
 *   consultGraph(...)       — THE way to read the graph. Fetches the user's graph,
 *                             builds a context, records an audit row, and returns a
 *                             context stamped with the consultation that produced it.
 *   assertGraphContext(...) — called by every question/report generator. Rejects
 *                             anything that did not come from consultGraph() for the
 *                             same user and an allowed purpose.
 *
 * So code that asks a question or writes a report cannot run without having
 * consulted the graph, and each artefact can point at the consultation behind it.
 * If the graph is unreachable we FAIL (503); we never silently fall back.
 */

const { AppError } = require('../lib/errors');
const { buildContext, toSnapshot } = require('./context');

const PURPOSES = Object.freeze([
  'onboarding.questions',
  'onboarding.followups',
  'question.generate',
  'interview.question',
  'coding.practice',
  'design.round',
  'report.gap_analysis',
  'report.test_results',
  'report.interview',
  'report.final',
]);

const STAMP = Symbol('graphContextStamp');

/**
 * @param {object} deps
 * @param {(userId:string, jdId:string|null) => Promise<object>} deps.fetchRows  Neo4j reads (queries.js)
 * @param {{ record: (e:object) => Promise<string> }} deps.audit                   persists the consultation, returns its id
 * @param {() => Promise<void>} [deps.ensureOntology]
 * @param {() => Date} [deps.now]
 * @param {object} [deps.log]
 */
function createGraphService({ fetchRows, audit, ensureOntology = async () => {}, now = () => new Date(), log = console }) {
  async function consultGraph({ userId, purpose, jdId = null, refId = null }) {
    if (!userId) throw new Error('consultGraph: userId is required');
    if (!PURPOSES.includes(purpose)) throw new Error(`consultGraph: unknown purpose "${purpose}"`);

    let rows;
    try {
      await ensureOntology().catch((err) => log.warn?.({ err: err.message }, 'ontology sync skipped'));
      rows = await fetchRows(userId, jdId);
    } catch (err) {
      log.error?.({ err, purpose }, 'knowledge graph unavailable');
      throw new AppError(503, 'GRAPH_UNAVAILABLE', 'The knowledge graph is temporarily unavailable. Please try again in a moment.');
    }

    if (!rows.user) {
      throw new AppError(409, 'GRAPH_EMPTY', 'Your knowledge graph has not been built yet. Upload your resume first.');
    }
    if (jdId && !rows.target) {
      throw new AppError(409, 'GRAPH_TARGET_MISSING', 'That job description has not been analysed yet.');
    }

    const ctx = buildContext({
      userId,
      target: rows.target ? { jdId, roleTitle: rows.target.roleTitle, seniority: rows.target.seniority } : null,
      rows,
      now: now(),
    });

    const consultationId = await audit.record({ userId, purpose, refId, jdId, snapshot: toSnapshot(ctx) });
    Object.defineProperty(ctx, STAMP, { value: Object.freeze({ consultationId, userId, purpose }), enumerable: false });
    return ctx;
  }

  /**
   * Guard for generators. Throws if `ctx` was not produced by consultGraph() for
   * this user (and, optionally, one of the given purposes).
   * @returns {string} the consultation id, to store on the artefact
   */
  function assertGraphContext(ctx, { userId, purposes } = {}) {
    const stamp = ctx && ctx[STAMP];
    if (!stamp) {
      throw new AppError(500, 'GRAPH_NOT_CONSULTED', 'Internal error: the knowledge graph was not consulted.');
    }
    if (userId && stamp.userId !== userId) {
      throw new AppError(500, 'GRAPH_CONTEXT_MISMATCH', 'Internal error: graph context belongs to another user.');
    }
    if (purposes && !purposes.includes(stamp.purpose)) {
      throw new AppError(500, 'GRAPH_CONTEXT_PURPOSE', `Internal error: graph context was gathered for "${stamp.purpose}".`);
    }
    return stamp.consultationId;
  }

  return { consultGraph, assertGraphContext, PURPOSES };
}

module.exports = { createGraphService, PURPOSES };
