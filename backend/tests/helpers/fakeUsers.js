// In-memory implementation of models/user.js for unit-testing the auth service.
import crypto from 'node:crypto';

export function createFakeUsers() {
  const users = new Map();
  const refresh = new Map(); // id -> row
  const emailTokens = [];

  const byEmail = (email) => [...users.values()].find((u) => u.email.toLowerCase() === email.toLowerCase());

  return {
    _state: { users, refresh, emailTokens },

    async findById(id) {
      return users.get(id) || null;
    },
    async findByEmail(email) {
      return byEmail(email) || null;
    },
    async create({ email, name, passwordHash }) {
      if (byEmail(email)) throw Object.assign(new Error('duplicate'), { code: '23505' });
      const u = {
        id: crypto.randomUUID(),
        email,
        name: name || null,
        password_hash: passwordHash,
        role: 'user',
        email_verified_at: null,
        failed_login_count: 0,
        locked_until: null,
        created_at: new Date(),
      };
      users.set(u.id, u);
      return u;
    },
    async recordLoginSuccess(id) {
      const u = users.get(id);
      u.failed_login_count = 0;
      u.locked_until = null;
    },
    async recordLoginFailure(id, { maxFailures, lockMinutes }) {
      const u = users.get(id);
      u.failed_login_count += 1;
      if (u.failed_login_count >= maxFailures) u.locked_until = new Date(Date.now() + lockMinutes * 60000);
    },
    async markEmailVerified(id) {
      users.get(id).email_verified_at = new Date();
    },
    async updatePassword(id, hash) {
      users.get(id).password_hash = hash;
    },
    toPublic: (u) => u && { id: u.id, email: u.email, name: u.name, role: u.role, emailVerified: Boolean(u.email_verified_at) },

    async insertRefreshToken(t) {
      const row = {
        id: crypto.randomUUID(),
        user_id: t.userId,
        family_id: t.familyId || crypto.randomUUID(),
        token_hash: t.tokenHash,
        expires_at: t.expiresAt,
        revoked_at: null,
        replaced_by: null,
      };
      refresh.set(row.id, row);
      return row;
    },
    async findRefreshToken(hash) {
      return [...refresh.values()].find((r) => r.token_hash === hash) || null;
    },
    async revokeRefreshToken(id, replacedBy) {
      const r = refresh.get(id);
      if (r.revoked_at) return false;
      r.revoked_at = new Date();
      r.replaced_by = replacedBy;
      return true;
    },
    async revokeFamily(familyId) {
      for (const r of refresh.values()) if (r.family_id === familyId && !r.revoked_at) r.revoked_at = new Date();
    },
    async revokeAllForUser(userId) {
      for (const r of refresh.values()) if (r.user_id === userId && !r.revoked_at) r.revoked_at = new Date();
    },

    async insertEmailToken(t) {
      for (const e of emailTokens) if (e.userId === t.userId && e.kind === t.kind) e.used = true;
      emailTokens.push({ ...t, used: false });
    },
    async consumeEmailToken(hash, kind) {
      const e = emailTokens.find((x) => x.tokenHash === hash && x.kind === kind && !x.used && x.expiresAt > new Date());
      if (!e) return null;
      e.used = true;
      return { user_id: e.userId };
    },
  };
}
