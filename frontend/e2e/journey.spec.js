import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PASSWORD, uniqueEmail, signIn } from './helpers.js';

const resumePdf = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'resume.pdf');

test.describe('the first-time journey', () => {
  test('create an account, upload a resume, add a job description, reach the practice modes, sign out and back in', async ({ page }) => {
    const email = uniqueEmail('journey');

    // Sign-up through the real form
    await page.goto('/');
    await expect(page).toHaveURL(/\/login/); // not signed in: the app sends you to sign in
    await page.getByRole('link', { name: /create|sign up|register/i }).first().click();
    await page.getByLabel('Name').fill('E2E Candidate');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('heading', { name: 'Upload Your Resume' })).toBeVisible();

    // Resume: the file picker has an accessible name, and processing runs in the background
    await page.getByLabel(/Choose your resume file/).setInputFiles(resumePdf);
    await page.getByRole('button', { name: /^Upload/ }).click();
    // the profile is built from the resume itself (the header always shows the account name, so check the page)
    await expect(page.getByRole('heading', { level: 1, name: /profiled/ })).toBeVisible({ timeout: 45_000 });
    await expect(page.locator('main').getByText('Data Analyst').first()).toBeVisible();

    // Job description: pasted text is analysed and compared with the resume
    await page.goto('/job');
    await page.getByPlaceholder(/Paste the full job description/).fill('We are hiring a Data Engineer. You will write SQL pipelines and automate reporting in Python. Strong SQL is required; Python is a plus. Two or more years of experience. '.repeat(2));
    await page.getByRole('button', { name: 'Analyze Job Description' }).click();
    await expect(page.getByRole('heading', { level: 1, name: /Data Engineer/ })).toBeVisible({ timeout: 45_000 });
    await expect(page.getByRole('img', { name: /requirements matched/ })).toBeVisible();

    // The practice modes are all there
    await page.goto('/mode');
    for (const name of ['Code Practice', 'System Design Round', 'Mock Interview']) await expect(page.getByRole('heading', { name })).toBeVisible();

    // Sign out and sign back in
    await page.getByRole('button', { name: /sign out|log out/i }).click();
    await expect(page).toHaveURL(/\/login/);
    await signIn(page, { email, password: PASSWORD });
    await expect(page.getByRole('link', { name: 'Progress' })).toBeVisible();
  });

  test('wrong credentials say so, and protected pages send you to sign in', async ({ page }) => {
    await page.goto('/login');
    await page.getByLabel('Email').fill('nobody@example.com');
    await page.getByLabel('Password').fill('Not-The-Password-1!');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    await page.goto('/progress');
    await expect(page).toHaveURL(/\/login/);
  });
});
