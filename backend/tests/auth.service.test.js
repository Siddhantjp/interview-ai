import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createRequire } from 'node:module';
import { createFakeUsers } from './helpers/fakeUsers.js';

const require = createRequire(import.meta.url);
const { createAuthService } = require('../src/services/auth.service.js');
const security = require('../src/lib/security.js');

const config = {
  accessSecret: 'x'.repeat(40),
  refreshPepper: 'y'.repeat(40),
  accessTtlSeconds: 900,
  refreshTtlDays: 30,
};

const PASSWORD = 'correct-horse-9';
const creds = { email: 'Ada@Example.com', name: 'Ada', password: PASSWORD };

let users;
let mailer;
let auth;

beforeEach(() => {
  users = createFakeUsers();
  mailer = { verifyEmail: vi.fn().mockResolvedValue(), resetPassword: vi.fn().mockResolvedValue() };
  auth = createAuthService({ users, mailer, security, config, log: { error() {}, warn() {} } });
});

describe('register', () => {
  it('creates a user, normalizes the email, hashes the password and sends a verification email', async () => {
    const s = await auth.register(creds);
    expect(s.user.email).toBe('ada@example.com');
    expect(s.accessToken).toBeTruthy();
    expect(s.refreshToken).toBeTruthy();
    const stored = [...users._state.users.values()][0];
    expect(stored.password_hash).not.toContain(PASSWORD);
    expect(stored.password_hash.startsWith('$argon2id$')).toBe(true);
    expect(mailer.verifyEmail).toHaveBeenCalledOnce();
  });

  it('rejects a duplicate email regardless of case', async () => {
    await auth.register(creds);
    await expect(auth.register({ ...creds, email: 'ADA@example.com' })).rejects.toMatchObject({
      status: 409,
      code: 'EMAIL_TAKEN',
    });
  });

  it('still succeeds when the verification email fails to send', async () => {
    mailer.verifyEmail.mockRejectedValue(new Error('smtp down'));
    await expect(auth.register(creds)).resolves.toBeTruthy();
  });
});

describe('login', () => {
  beforeEach(() => auth.register(creds));

  it('returns a session for correct credentials', async () => {
    const s = await auth.login({ email: 'ada@example.com', password: PASSWORD });
    expect(auth.verifyAccessToken(s.accessToken).sub).toBe(s.user.id);
  });

  it('uses the same error for unknown email and wrong password', async () => {
    const a = await auth.login({ email: 'nobody@example.com', password: PASSWORD }).catch((e) => e);
    const b = await auth.login({ email: 'ada@example.com', password: 'wrong-password-1' }).catch((e) => e);
    expect(a.code).toBe('INVALID_CREDENTIALS');
    expect(b.code).toBe('INVALID_CREDENTIALS');
    expect(a.message).toBe(b.message);
  });

  it('locks the account after repeated failures, even for the right password', async () => {
    for (let i = 0; i < 5; i++) {
      await auth.login({ email: 'ada@example.com', password: 'wrong-password-1' }).catch(() => {});
    }
    await expect(auth.login({ email: 'ada@example.com', password: PASSWORD })).rejects.toMatchObject({
      status: 423,
      code: 'ACCOUNT_LOCKED',
    });
  });
});

describe('access tokens', () => {
  it('rejects garbage and tokens signed with another secret', async () => {
    expect(() => auth.verifyAccessToken('nope')).toThrow(/Invalid access token/);
    const other = createAuthService({ users, mailer, security, config: { ...config, accessSecret: 'z'.repeat(40) } });
    const s = await other.register(creds);
    expect(() => auth.verifyAccessToken(s.accessToken)).toThrow();
  });
});

describe('refresh token rotation', () => {
  it('issues a new token pair and invalidates the old refresh token', async () => {
    const s1 = await auth.register(creds);
    const s2 = await auth.refresh(s1.refreshToken);
    expect(s2.refreshToken).not.toBe(s1.refreshToken);
    expect(s2.user.id).toBe(s1.user.id);
  });

  it('treats reuse of a rotated token as theft and revokes the whole family', async () => {
    const s1 = await auth.register(creds);
    const s2 = await auth.refresh(s1.refreshToken);

    await expect(auth.refresh(s1.refreshToken)).rejects.toMatchObject({ code: 'TOKEN_REUSE' });
    // The legitimately rotated token is now dead too.
    await expect(auth.refresh(s2.refreshToken)).rejects.toMatchObject({ code: 'TOKEN_REUSE' });
  });

  it('rejects unknown and missing tokens', async () => {
    await expect(auth.refresh('does-not-exist')).rejects.toMatchObject({ status: 401 });
    await expect(auth.refresh(undefined)).rejects.toMatchObject({ code: 'NO_REFRESH_TOKEN' });
  });

  it('rejects an expired session', async () => {
    const s = await auth.register(creds);
    const later = createAuthService({
      users, mailer, security, config,
      now: () => new Date(Date.now() + 31 * 86400000),
    });
    await expect(later.refresh(s.refreshToken)).rejects.toMatchObject({ code: 'SESSION_EXPIRED' });
  });

  it('logout revokes the session', async () => {
    const s = await auth.register(creds);
    await auth.logout(s.refreshToken);
    await expect(auth.refresh(s.refreshToken)).rejects.toMatchObject({ status: 401 });
  });
});

describe('email verification and password reset', () => {
  const lastToken = (fn) => fn.mock.calls.at(-1)[1];

  it('verifies the email exactly once', async () => {
    await auth.register(creds);
    const token = lastToken(mailer.verifyEmail);
    await auth.verifyEmail(token);
    expect([...users._state.users.values()][0].email_verified_at).toBeTruthy();
    await expect(auth.verifyEmail(token)).rejects.toMatchObject({ status: 400 });
  });

  it('does not reveal whether an email is registered when requesting a reset', async () => {
    await expect(auth.requestPasswordReset('ghost@example.com')).resolves.toBeUndefined();
    expect(mailer.resetPassword).not.toHaveBeenCalled();
  });

  it('resets the password, signs out all sessions and accepts the new password', async () => {
    const s = await auth.register(creds);
    await auth.requestPasswordReset('ada@example.com');
    await auth.resetPassword(lastToken(mailer.resetPassword), 'brand-new-pass-7');

    await expect(auth.refresh(s.refreshToken)).rejects.toMatchObject({ status: 401 });
    await expect(auth.login({ email: 'ada@example.com', password: PASSWORD })).rejects.toBeTruthy();
    await expect(auth.login({ email: 'ada@example.com', password: 'brand-new-pass-7' })).resolves.toBeTruthy();
  });
});
