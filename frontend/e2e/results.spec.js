import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { JD_TEXT, preparedUser, watchErrors } from './helpers.js';

test.describe('results', () => {
  test('readiness report: generate, read, download the PDF, list, and start a new one', async ({ page, request }) => {
    test.setTimeout(150_000);
    const watch = watchErrors(page);
    await preparedUser(page, request, 'report');
    await page.goto('/report');
    await expect(page.getByRole('heading', { level: 1, name: /Readiness report/ })).toBeVisible();
    await expect(page.getByText('No reports yet.')).toBeVisible();
    await page.getByRole('button', { name: 'Generate report' }).click();

    await expect(page).toHaveURL(/\/report\/[0-9a-f-]{36}$/, { timeout: 60_000 });
    await expect(page.getByRole('heading', { level: 1, name: /Data Engineer/ })).toBeVisible();
    for (const label of ['Summary', 'Skills against the job description', 'Practice assessments', 'Mock interview', 'Your study plan']) {
      await expect(page.getByRole('heading', { level: 2, name: new RegExp(label) })).toBeVisible();
    }
    // Every skill bar has a readable label
    await expect(page.getByRole('img', { name: /^SQL: / })).toBeVisible();

    // The PDF really downloads and really is a PDF
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download PDF' }).click()]);
    expect(download.suggestedFilename()).toMatch(/^interview-readiness-\d{4}-\d{2}-\d{2}\.pdf$/);
    const file = await download.path();
    expect(fs.readFileSync(file).subarray(0, 5).toString()).toBe('%PDF-');

    // Links on the document lead into practice
    await expect(page.getByRole('link', { name: 'Take a quiz or test' })).toHaveAttribute('href', '/mode');
    await expect(page.getByRole('link', { name: 'Start one' })).toHaveAttribute('href', '/interview');

    // The list shows it, and opens it again
    await page.getByRole('link', { name: '← All reports' }).click();
    const row = page.getByRole('link', { name: /Data Engineer.*\d+\/100/ });
    await expect(row).toBeVisible();
    await row.click();
    await expect(page).toHaveURL(/\/report\/[0-9a-f-]{36}$/);
    await page.getByRole('link', { name: 'New report' }).click();
    await expect(page).toHaveURL(/\/report$/);
    // Practise leaves the document for the hub
    await page.goto('/report');
    watch.expectClean();
  });

  test('a report that does not exist says so, with a way back', async ({ page, request }) => {
    const watch = watchErrors(page);
    await preparedUser(page, request, 'noreport');
    await page.goto('/report/00000000-0000-4000-8000-000000000000');
    await expect(page.getByText(/not found|Report not found/i).first()).toBeVisible();
    await page.getByRole('link', { name: 'Back to reports' }).click();
    await expect(page).toHaveURL(/\/report$/);
    watch.expectClean();
  });

  test('progress: totals link to their pages and the reminder switch turns off and on', async ({ page, request }) => {
    const watch = watchErrors(page);
    await preparedUser(page, request, 'progress');
    await page.goto('/progress');
    await expect(page.getByRole('heading', { level: 1, name: /Your progress/ })).toBeVisible();
    const toggle = page.getByRole('button', { name: /E-mail reminders when reviews are due/ });
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await page.reload();
    await expect(page.getByRole('button', { name: /E-mail reminders when reviews are due/ })).toHaveAttribute('aria-pressed', 'false');
    await page.getByRole('button', { name: /E-mail reminders when reviews are due/ }).click();
    await expect(page.getByRole('button', { name: /E-mail reminders when reviews are due/ })).toHaveAttribute('aria-pressed', 'true');
    // the activity grid is described for screen readers
    await expect(page.getByRole('img', { name: /active days in the last 8 weeks/ })).toBeVisible();
    // each total opens its page
    await page.getByRole('link', { name: /Tests completed/i }).click();
    await expect(page).not.toHaveURL(/\/progress$/);
    watch.expectClean();
  });

  test('compare two jobs: pick, compare, and read the shared gaps', async ({ page, request }) => {
    test.setTimeout(150_000);
    const watch = watchErrors(page);
    const { api } = await preparedUser(page, request, 'compare');
    const second = await api.call('POST', '/jobdescription', { data: { raw_text: `${JD_TEXT} Also: build dashboards.` } });
    expect(second.status).toBe(202);
    await api.waitJob(second.body.job_id);

    await page.goto('/compare');
    const compare = page.getByRole('button', { name: /^Compare/ });
    await expect(compare).toBeDisabled();
    const boxes = page.getByRole('checkbox');
    const pick = (i) => boxes.nth(i).locator('xpath=ancestor::label').click(); // the visible row, as a person clicks it
    await expect(boxes).toHaveCount(2);
    await pick(0);
    await expect(boxes.nth(0)).toBeChecked();
    await expect(compare).toBeDisabled(); // one is not enough
    await pick(1);
    await expect(compare).toHaveText(/Compare 2 jobs/);
    await compare.click();
    await expect(page.getByRole('heading', { level: 2, name: /Side by side/ })).toBeVisible({ timeout: 45_000 });
    await expect(page.getByRole('heading', { level: 2, name: 'Data Engineer' })).toHaveCount(2);
    // un-ticking works too
    await pick(1);
    await expect(boxes.nth(1)).not.toBeChecked();
    await expect(compare).toBeDisabled();
    watch.expectClean();
  });

  test('resume feedback: checks, missing skills and a rewrite that only rewords', async ({ page, request }) => {
    const watch = watchErrors(page);
    await preparedUser(page, request, 'feedback');
    await page.goto('/resume-feedback');
    await page.getByLabel('Against a job (optional)').selectOption({ index: 1 });
    await page.getByRole('button', { name: /Review my resume/ }).click();
    await expect(page.getByRole('heading', { level: 2, name: /Checks/ })).toBeVisible({ timeout: 45_000 });
    await expect(page.getByLabel(/Passed|Needs attention/).first()).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: /Missing from your resume/ })).toBeVisible();
    await expect(page.getByText('Cut manual reporting work by 30% by building SQL reports')).toBeVisible();
    await expect(page.getByText(/placeholder for a real figure/)).toBeVisible();
    // general checks only, without a job
    await page.getByLabel('Against a job (optional)').selectOption('');
    await page.getByRole('button', { name: /Review my resume/ }).click();
    await expect(page.getByRole('heading', { level: 2, name: /Missing from your resume/ })).toHaveCount(0, { timeout: 45_000 });
    watch.expectClean();
  });
});
