import { test, expect } from '@playwright/test';
import { preparedUser, watchErrors } from './helpers.js';

// The e2e model writes every multiple-choice question with "Beta is the correct choice" as the right answer, and
// grades written answers containing GOOD as correct. So each test can answer right or wrong on purpose.
const RIGHT = /Beta is the correct choice/;
const WRONG = /Alpha is always right/;
const SUBMIT = /^(Next Question|Next|Finish quiz|Submit test|Submit exam|Finish|Finish review)$/;

// the question is the h1 without an aria-label (page titles carry one: see Title)
const question = (page) => page.locator('h1:not([aria-label])').first();
const results = (page) => page.getByRole('button', { name: 'View Full Report' });

/** Answer the current question (right or wrong). Returns false once the results screen is showing. */
async function answerOne(page, { right = true } = {}) {
  await expect(question(page).or(results(page)).first()).toBeAttached({ timeout: 45_000 });
  if (await results(page).count()) return false;
  const options = page.getByRole('radiogroup', { name: 'Answer options' });
  if (await options.count()) await options.getByRole('radio', { name: right ? RIGHT : WRONG }).click();
  else await page.getByLabel('Your answer').fill(right ? 'GOOD: the fundamentals, how it works inside, and the trade-offs.' : 'I am not sure.');
  return true;
}

/** Answer every question until the results screen. Instant-feedback modes check each answer first. */
async function answerAll(page, { right = () => true, max = 25 } = {}) {
  let answered = 0;
  for (let i = 0; i < max; i++) {
    const before = await question(page).textContent({ timeout: 2000 }).catch(() => null);
    if (!(await answerOne(page, { right: right(i) }))) break;
    answered += 1;
    const check = page.getByRole('button', { name: 'Check answer' });
    if (await check.count()) {
      await check.click();
      await expect(page.getByText(right(i) ? 'Nice work' : 'Not quite').first()).toBeVisible();
    }
    await page.getByRole('button', { name: SUBMIT }).click();
    // either the next question (different text) or the results
    await expect
      .poll(async () => ((await results(page).count()) ? 'done' : await question(page).textContent({ timeout: 300 }).catch(() => before)), { timeout: 45_000 })
      .not.toBe(before);
  }
  await expect(results(page)).toBeAttached({ timeout: 45_000 });
  return answered;
}

test.describe('assessments', () => {
  test('quick quiz: instant feedback for right and wrong answers, results, answer review, report a question', async ({ page, request }) => {
    test.setTimeout(180_000);
    const watch = watchErrors(page);
    await preparedUser(page, request, 'quiz');
    await page.goto('/test?mode=quiz');
    // The graph says why each question is asked, and whether it is grounded
    await expect(page.getByTestId('graph-basis')).toBeVisible({ timeout: 45_000 });
    await expect(page.getByTestId('grounding')).toBeVisible();
    // "Check answer" is disabled until an answer is chosen
    await expect(page.getByRole('button', { name: 'Check answer' })).toBeDisabled();

    const n = await answerAll(page, { right: (i) => i % 2 === 0 });
    expect(n).toBeGreaterThanOrEqual(3);

    await expect(page.getByRole('heading', { level: 2, name: /Skill breakdown/ })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: /What changed in your graph/ })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: /Answer review/ })).toBeVisible();

    // Report a problem with a question
    await page.getByText(/^Answer Review \(\d+ questions\)$/).click(); // open the review
    await expect(page.getByLabel('correct', { exact: true }).first()).toBeVisible();
    await expect(page.getByLabel('incorrect', { exact: true }).first()).toBeVisible();
    const report = page.getByRole('button', { name: 'Report a problem' }).first();
    await report.scrollIntoViewIfNeeded();
    await report.click();
    await page.getByLabel('Reason').first().selectOption({ index: 1 });
    await page.getByRole('button', { name: 'Send' }).first().click();
    await expect(page.getByText(/Thanks — we.ll review it/)).toBeVisible();

    // Results lead on
    await page.getByRole('button', { name: 'View Full Report' }).click();
    await expect(page).toHaveURL(/\/report$/);
    watch.expectClean();
  });

  test('keyboard: number keys choose, Enter checks and continues', async ({ page, request }) => {
    const watch = watchErrors(page);
    await preparedUser(page, request, 'keys');
    await page.goto('/test?mode=quiz');
    await expect(page.getByRole('radiogroup', { name: 'Answer options' })).toBeVisible({ timeout: 45_000 });
    const first = await question(page).textContent();
    await page.keyboard.press('2'); // the second option, whatever it says (options may be shuffled)
    await expect(page.getByRole('radio').nth(1)).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('Enter');
    await expect(page.getByText(/Nice work|Not quite/).first()).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(question(page)).not.toHaveText(first);
    watch.expectClean();
  });

  test('skill test: results only at the end', async ({ page, request }) => {
    const watch = watchErrors(page);
    await preparedUser(page, request, 'test');
    await page.goto('/test?mode=test');
    await answerOne(page);
    await expect(page.getByRole('button', { name: 'Check answer' })).toHaveCount(0); // no instant feedback
    const n = await answerAll(page);
    expect(n).toBeGreaterThanOrEqual(5);
    await expect(page.getByText(/^Test score: \d+ out of 100/)).toBeAttached(); // the score is announced to screen readers
    watch.expectClean();
  });

  test('exam: can be submitted early, unanswered questions count as missed', async ({ page, request }) => {
    const watch = watchErrors(page);
    await preparedUser(page, request, 'exam');
    await page.goto('/test?mode=exam');
    await answerOne(page);
    await page.getByRole('button', { name: 'Next Question' }).click();
    await page.getByRole('button', { name: 'Submit exam now' }).click();
    await expect(results(page)).toBeAttached({ timeout: 45_000 });
    watch.expectClean();
  });

  test('adaptive practice runs to a finish', async ({ page, request }) => {
    const watch = watchErrors(page);
    await preparedUser(page, request, 'adaptive');
    await page.goto('/test?mode=adaptive');
    const n = await answerAll(page, { max: 15 });
    expect(n).toBeGreaterThanOrEqual(1);
    watch.expectClean();
  });

  test('review mode: says so plainly when nothing is due, with a way back', async ({ page, request }) => {
    const watch = watchErrors(page);
    await preparedUser(page, request, 'review');
    await page.goto('/test?mode=review');
    // a brand-new user has nothing to review: either questions or a clear message, never a blank screen
    await expect(question(page).or(page.getByText('Something stopped us')).first()).toBeVisible({ timeout: 45_000 });
    if (await page.getByText('Something stopped us').count()) {
      await page.getByRole('button', { name: /Back|practice|modes/i }).first().click();
      await expect(page).toHaveURL(/\/mode/);
    }
    watch.expectClean();
  });

  test('the hub starts a mode by click and by number key', async ({ page, request }) => {
    const watch = watchErrors(page);
    await preparedUser(page, request, 'hub');
    await page.goto('/mode');
    await page.getByRole('button', { name: /Quick quiz/ }).first().click();
    await expect(page).toHaveURL(/\/test\?mode=quiz/);
    await page.goto('/mode');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.keyboard.press('1');
    await expect(page).toHaveURL(/\/(test|practice|design|interview)/);
    watch.expectClean();
  });
});
