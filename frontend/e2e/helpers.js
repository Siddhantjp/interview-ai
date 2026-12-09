import { expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const API = 'http://localhost:3200/api';
export const PASSWORD = 'E2e-Test-Pass-91!';
export const RESUME_PDF = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'resume.pdf');
export const JD_TEXT =
  'We are hiring a Data Engineer. You will write SQL pipelines and automate reporting in Python. Strong SQL is required; Python is a plus. Two or more years of experience. '.repeat(2);
let n = 0;
export const uniqueEmail = (tag = 'u') => `e2e-${tag}-${Date.now()}-${++n}@example.com`;

/** Create an account through the API (fast), without signing in a browser. */
export async function createUser(request, tag) {
  const email = uniqueEmail(tag);
  const res = await request.post(`${API}/auth/register`, { data: { email, password: PASSWORD, name: 'E2E Candidate' } });
  expect(res.ok(), await res.text()).toBe(true);
  return { email, password: PASSWORD };
}

/** Sign in through the real form. */
export async function signIn(page, { email, password }) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

export async function signedInUser(page, request, tag) {
  const user = await createUser(request, tag);
  await signIn(page, user);
  return user;
}

/** An API client for one user (bearer token), for setting up state quickly. */
export async function apiAs(request, { email, password }) {
  const res = await request.post(`${API}/auth/login`, { data: { email, password } });
  expect(res.ok(), await res.text()).toBe(true);
  const token = (await res.json()).data.accessToken;
  const headers = { Authorization: `Bearer ${token}` };
  const call = async (method, url, opts = {}) => {
    const r = await request.fetch(`${API}${url}`, { method, headers, ...opts });
    const body = await r.json().catch(() => null);
    return { status: r.status(), body };
  };
  const waitJob = async (id) => {
    for (let i = 0; i < 120; i++) {
      const { body } = await call('GET', `/jobs/${id}`);
      if (body?.data?.status === 'succeeded') return body.data;
      if (body?.data?.status === 'failed') throw new Error(`job ${id} failed: ${JSON.stringify(body.data.error)}`);
      await new Promise((r) => setTimeout(r, 400));
    }
    throw new Error(`job ${id} did not finish`);
  };
  return { call, waitJob, token };
}

/** Upload the fixture resume and analyse a job description through the API; returns their ids. */
export async function prepare(request, user, { jdText = JD_TEXT } = {}) {
  const api = await apiAs(request, user);
  const up = await api.call('POST', '/resume/upload', {
    multipart: { resume: { name: 'resume.pdf', mimeType: 'application/pdf', buffer: fs.readFileSync(RESUME_PDF) } },
  });
  expect(up.status, JSON.stringify(up.body)).toBe(202);
  await api.waitJob(up.body.job_id);
  const jd = await api.call('POST', '/jobdescription', { data: { raw_text: jdText } });
  expect(jd.status, JSON.stringify(jd.body)).toBe(202);
  await api.waitJob(jd.body.job_id);
  return { api, resumeId: up.body.resume_id, jdId: jd.body.jd_id };
}

/** Finish onboarding through the API (goals + one rating). */
export async function onboard(api) {
  const answers = await api.call('PUT', '/onboarding/answers', {
    data: {
      profile: { target_role: 'Data Engineer', timeline_weeks: 8, weekly_hours: 5, self_level: 'mid', learning_style: 'practice' },
      ratings: [{ skill: 'SQL', level: 3 }],
    },
  });
  expect(answers.status, JSON.stringify(answers.body)).toBe(200);
  const done = await api.call('POST', '/onboarding/complete');
  expect(done.status, JSON.stringify(done.body)).toBe(200);
}

/** A signed-in user with a resume and a job description (and, optionally, onboarding finished). */
export async function preparedUser(page, request, tag, { onboarded = true } = {}) {
  const user = await createUser(request, tag);
  const ctx = await prepare(request, user);
  if (onboarded) await onboard(ctx.api);
  await signIn(page, user);
  return { user, ...ctx };
}

/**
 * Fail the test on anything broken behind the scenes: uncaught page errors, console errors, and server errors
 * (5xx). Expected 4xx answers (a 401 before the silent refresh, a 404 for a missing share) are allowed.
 */
export function watchErrors(page, { allowConsole = [] } = {}) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    if (/Failed to load resource: the server responded with a status of 4\d\d/.test(t)) return;
    if (allowConsole.some((re) => re.test(t))) return;
    errors.push(`console: ${t}`);
  });
  page.on('response', (r) => {
    if (r.status() >= 500) errors.push(`HTTP ${r.status()} ${r.request().method()} ${r.url()}`);
  });
  return {
    errors,
    expectClean: () => expect(errors, errors.join('\n')).toEqual([]),
  };
}
