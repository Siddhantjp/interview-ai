'use strict';

/** Data access for mock interviews, their turns and evaluations. */

const { pool } = require('../db/postgres');

async function create(i, db = pool) {
  const { rows } = await db.query(
    `INSERT INTO interviews (user_id, resume_id, jd_id, config, plan, state, consultation_id)
     VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6::jsonb,$7) RETURNING *`,
    [i.userId, i.resumeId, i.jdId, JSON.stringify(i.config), JSON.stringify(i.plan), JSON.stringify(i.state), i.consultationId]
  );
  return rows[0];
}

async function findForUser(id, userId, db = pool) {
  if (!/^[0-9a-f-]{36}$/i.test(String(id))) return null;
  const { rows } = await db.query('SELECT * FROM interviews WHERE id = $1 AND user_id = $2', [id, userId]);
  return rows[0] || null;
}

async function listForUser(userId, db = pool) {
  const { rows } = await db.query(
    `SELECT i.id, i.status, i.overall_score, i.started_at, i.completed_at, j.role_title
       FROM interviews i LEFT JOIN job_descriptions j ON j.id = i.jd_id
      WHERE i.user_id = $1 ORDER BY i.created_at DESC LIMIT 50`,
    [userId]
  );
  return rows;
}

async function setState(id, state, db = pool) {
  await db.query('UPDATE interviews SET state = $2::jsonb WHERE id = $1', [id, JSON.stringify(state)]);
}

/**
 * Claim the candidate's turn: flips whose turn it is from "candidate" to "panelist" atomically,
 * so a double-submit cannot produce two answers or two replies.
 * @returns {Promise<object|null>} the interview row if claimed
 */
async function claimCandidateTurn(id, db = pool) {
  const { rows } = await db.query(
    `UPDATE interviews SET state = jsonb_set(state, '{awaiting}', '"panelist"')
      WHERE id = $1 AND status = 'active' AND state->>'awaiting' = 'candidate'
  RETURNING *`,
    [id]
  );
  return rows[0] || null;
}

// ── Turns ─────────────────────────────────────────────────────────────────────

/** @throws pg error 23505 if another request already used this idx */
async function insertTurn(t, db = pool) {
  const { rows } = await db.query(
    `INSERT INTO interview_turns (interview_id, idx, role, speaker, phase, content, meta)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb) RETURNING *`,
    [t.interviewId, t.idx, t.role, t.speaker, t.phase, t.content, JSON.stringify(t.meta || {})]
  );
  return rows[0];
}

/**
 * Append panelist turns and set the new orchestrator state in ONE transaction, so the transcript
 * and the state machine can never disagree (e.g. a turn saved but the phase not advanced).
 * @throws pg error 23505 if another request already used one of these indexes
 */
async function appendPanelistTurns({ interviewId, startIdx, turns, state }, db = pool) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    let idx = startIdx;
    for (const t of turns) {
      await client.query(
        `INSERT INTO interview_turns (interview_id, idx, role, speaker, phase, content, meta)
         VALUES ($1,$2,'panelist',$3,$4,$5,$6::jsonb)`,
        [interviewId, idx++, t.speaker, t.phase, t.content, JSON.stringify(t.meta || {})]
      );
    }
    await client.query('UPDATE interviews SET state = $2::jsonb WHERE id = $1', [interviewId, JSON.stringify(state)]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function getTurns(interviewId, db = pool) {
  const { rows } = await db.query('SELECT * FROM interview_turns WHERE interview_id = $1 ORDER BY idx', [interviewId]);
  return rows;
}

// ── Evaluations ───────────────────────────────────────────────────────────────

async function saveEvaluation(e, db = pool) {
  await db.query(
    `INSERT INTO interview_evaluations
       (turn_id, interview_id, phase, topic, status, scores, composite, strengths, gaps, evidence, flags, signals)
     VALUES ($1,$2,$3,$4::jsonb,$5,$6::jsonb,$7,$8::jsonb,$9::jsonb,$10::jsonb,$11::jsonb,$12::jsonb)
     ON CONFLICT (turn_id) DO UPDATE SET
       status = EXCLUDED.status, scores = EXCLUDED.scores, composite = EXCLUDED.composite,
       strengths = EXCLUDED.strengths, gaps = EXCLUDED.gaps, evidence = EXCLUDED.evidence, flags = EXCLUDED.flags`,
    [
      e.turnId, e.interviewId, e.phase, JSON.stringify(e.topic ?? null), e.status,
      JSON.stringify(e.scores ?? null), e.composite ?? null,
      JSON.stringify(e.strengths ?? []), JSON.stringify(e.gaps ?? []), JSON.stringify(e.evidence ?? []),
      JSON.stringify(e.flags ?? {}), JSON.stringify(e.signals ?? {}),
    ]
  );
}

/** Evaluations joined to the candidate turn they describe. */
async function getEvaluations(interviewId, db = pool) {
  const { rows } = await db.query(
    `SELECT e.*, t.idx, t.content AS answer, t.created_at AS answered_at
       FROM interview_evaluations e JOIN interview_turns t ON t.id = e.turn_id
      WHERE e.interview_id = $1 ORDER BY t.idx`,
    [interviewId]
  );
  return rows.map((r) => ({ ...r, composite: r.composite == null ? null : Number(r.composite) }));
}

// ── Completion ────────────────────────────────────────────────────────────────

/** @returns {Promise<boolean>} false if it was already completed/abandoned */
async function complete(id, overall, results, db = pool) {
  const { rowCount } = await db.query(
    `UPDATE interviews SET status = 'completed', completed_at = NOW(), overall_score = $2, results = $3::jsonb,
            state = jsonb_set(state, '{awaiting}', '"done"')
      WHERE id = $1 AND status = 'active'`,
    [id, overall, JSON.stringify(results)]
  );
  return rowCount === 1;
}

async function abandon(id, db = pool) {
  await db.query(
    `UPDATE interviews SET status = 'abandoned', completed_at = NOW(), state = jsonb_set(state, '{awaiting}', '"done"')
      WHERE id = $1 AND status = 'active'`,
    [id]
  );
}

/** Exactly-once claim for writing this interview's scores into the knowledge graph. */
async function claimGraphSync(id, userId, db = pool) {
  const { rowCount } = await db.query(
    `UPDATE interviews SET graph_synced_at = NOW()
      WHERE id = $1 AND user_id = $2 AND status = 'completed' AND graph_synced_at IS NULL`,
    [id, userId]
  );
  return rowCount === 1;
}
async function releaseGraphSync(id, db = pool) {
  await db.query('UPDATE interviews SET graph_synced_at = NULL WHERE id = $1', [id]);
}

module.exports = {
  create, findForUser, listForUser, setState, claimCandidateTurn,
  insertTurn, appendPanelistTurns, getTurns, saveEvaluation, getEvaluations,
  complete, abandon, claimGraphSync, releaseGraphSync,
};
