'use strict';

/**
 * Shareable reports: a private link that lets anyone with it read ONE report, with no account.
 *
 * - The link holds a random 256-bit token; only its SHA-256 is stored.
 * - It expires (1 to 90 days, default 14) and the owner can revoke it at any time.
 * - The shared copy omits the owner's name unless they choose to include it, and internal ids.
 * - Opening a link never touches anything but that one report.
 */

const crypto = require('crypto');
const { notFound, badRequest } = require('../lib/errors');

const DEFAULT_DAYS = 14;
const MAX_DAYS = 90;
const hash = (token) => crypto.createHash('sha256').update(token).digest('hex');

/** The report as a stranger may see it. */
function sanitise(data, { includeName }) {
  const copy = JSON.parse(JSON.stringify(data));
  if (!includeName) copy.candidate = { name: null };
  if (copy.graph) delete copy.graph.consultation_id;
  if (copy.interview) delete copy.interview.id;
  if (copy.assessments?.recent) copy.assessments.recent = copy.assessments.recent.map(({ mode, score, completed_at }) => ({ mode, score, completed_at }));
  if (copy.progress) delete copy.progress.previous_report_id;
  return copy;
}

function createSharingService({ repo, runAsSystem = (fn) => fn(), now = () => new Date(), randomToken = () => crypto.randomBytes(32).toString('base64url') }) {
  async function create({ userId, reportId, days = DEFAULT_DAYS, includeName = false }) {
    if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) throw badRequest(`Choose between 1 and ${MAX_DAYS} days.`);
    const report = await repo.findReport(reportId, userId);
    if (!report) throw notFound('Report not found');
    const token = randomToken();
    const expiresAt = new Date(now().getTime() + days * 86_400_000);
    const row = await repo.insert({ reportId, userId, tokenHash: hash(token), includeName, expiresAt });
    // The token is returned once. It cannot be recovered later, only revoked.
    return { id: row.id, token, path: `/shared/${token}`, expires_at: expiresAt.toISOString(), include_name: includeName };
  }

  async function list(userId, reportId) {
    const rows = await repo.listForReport(reportId, userId);
    return rows.map((r) => ({
      id: r.id, include_name: r.include_name, expires_at: r.expires_at, created_at: r.created_at, views: r.views, last_viewed_at: r.last_viewed_at,
      status: r.revoked_at ? 'revoked' : new Date(r.expires_at) <= now() ? 'expired' : 'active',
    }));
  }

  async function revoke(userId, shareId) {
    if (!(await repo.revoke(shareId, userId))) throw notFound('Share not found');
    return { revoked: true };
  }

  /** Open a link. Anything wrong with it (unknown, expired, revoked) looks the same: not found. */
  function open(token) {
    return runAsSystem(async () => {
      if (typeof token !== 'string' || token.length < 20 || token.length > 100) throw notFound('This link is not valid.');
      const share = await repo.findByHash(hash(token));
      if (!share || share.revoked_at || new Date(share.expires_at) <= now()) throw notFound('This link is not valid or has expired.');
      const report = await repo.findReportById(share.report_id);
      if (!report) throw notFound('This link is not valid or has expired.');
      await repo.touch(share.id);
      return { data: sanitise({ id: report.id, created_at: report.created_at, ...report.data }, { includeName: share.include_name }), expires_at: share.expires_at };
    });
  }

  return { create, list, revoke, open };
}

module.exports = { createSharingService, sanitise, hash, MAX_DAYS, DEFAULT_DAYS };
