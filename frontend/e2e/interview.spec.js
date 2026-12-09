import { test, expect } from '@playwright/test';
import { preparedUser, signedInUser, watchErrors } from './helpers.js';

// a panel turn is labelled with its speaker's name
const PANEL = /^(Morgan|Priya|Alex|Sam|Jordan)$/;
const ANSWER = 'At Acme I used SQL window functions to remove duplicate events in our reporting pipeline, which cut the nightly job from two hours to twenty minutes. I would add tests for the edge cases next time.';

test.describe('mock interview', () => {
  test('set up, answer the panel, end early, and read the feedback', async ({ page, request }) => {
    test.setTimeout(150_000);
    const watch = watchErrors(page);
    await preparedUser(page, request, 'interview');
    await page.goto('/interview');

    // Setup: the panel and a length you can change
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const length = page.locator('#len');
    await length.focus();
    await page.keyboard.press('ArrowRight');
    await page.getByRole('button', { name: /Start interview/ }).click();

    // The panel speaks first; the composer counts characters and only sends real answers
    const transcript = page.getByRole('region', { name: 'Transcript' });
    await expect(transcript.getByText(PANEL).first()).toBeVisible({ timeout: 45_000 });
    const send = page.getByRole('button', { name: 'Send' });
    await expect(send).toBeDisabled();
    await page.locator('#answer').fill('   ');
    await expect(send).toBeDisabled();
    const before = await transcript.getByText(PANEL).count();
    await page.locator('#answer').fill(ANSWER);
    await expect(page.getByText(new RegExp(`^${ANSWER.length} / `))).toBeVisible();
    await send.click();
    await expect(transcript.getByText(ANSWER)).toBeVisible();
    await expect.poll(() => transcript.getByText(PANEL).count(), { timeout: 45_000 }).toBeGreaterThan(before);
    await expect(page.locator('#answer')).toHaveValue('');

    // A second answer, sent with Ctrl+Enter
    const count2 = await transcript.getByText(PANEL).count();
    await page.locator('#answer').fill(`${ANSWER} Second answer.`);
    await page.locator('#answer').press('Control+Enter');
    await expect.poll(() => transcript.getByText(PANEL).count(), { timeout: 45_000 }).toBeGreaterThan(count2);

    // End early asks first: cancelling keeps the interview going…
    page.once('dialog', (d) => {
      expect(d.message()).toMatch(/End the interview now\?/);
      d.dismiss();
    });
    await page.getByRole('button', { name: 'End interview' }).click();
    await expect(page.locator('#answer')).toBeVisible();
    // …confirming shows the feedback
    page.once('dialog', (d) => d.accept());
    await page.getByRole('button', { name: 'End interview' }).click();
    await expect(page.getByRole('heading', { level: 1, name: /Interview feedback/ })).toBeVisible({ timeout: 60_000 });
    for (const label of ['Summary', 'Scores', 'Answer by answer']) {
      await expect(page.getByRole('heading', { level: 2, name: new RegExp(label) })).toBeVisible();
    }
    await page.getByRole('button', { name: 'Another interview' }).click();
    await expect(page.getByRole('button', { name: /Start interview/ })).toBeVisible();
    watch.expectClean();
  });

  test('without a job description the interview asks for one first', async ({ page, request }) => {
    const watch = watchErrors(page);
    await signedInUser(page, request, 'nojd');
    await page.goto('/interview');
    await expect(page.getByText(/Add a job description first/)).toBeVisible();
    await expect(page.getByRole('button', { name: /Start interview/ })).toHaveCount(0);
    watch.expectClean();
  });
});
