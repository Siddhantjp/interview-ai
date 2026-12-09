import { test, expect } from '@playwright/test';
import { JD_TEXT, RESUME_PDF, createUser, prepare, preparedUser, signIn, signedInUser, watchErrors } from './helpers.js';

test.describe('preparing: resume, target role, calibration', () => {
  test('the resume is read into a profile: name, experience and claimed skills', async ({ page, request }) => {
    const watch = watchErrors(page);
    await signedInUser(page, request, 'resume');
    await expect(page.getByRole('heading', { name: 'Upload Your Resume' })).toBeVisible();
    // nothing chosen yet: no upload button
    await expect(page.getByRole('button', { name: /^Upload/ })).toHaveCount(0);
    await page.getByLabel(/Choose your resume file/).setInputFiles(RESUME_PDF);
    // a chosen file can be removed again
    await page.getByRole('button', { name: /Remove/ }).click();
    await expect(page.getByRole('button', { name: /^Upload/ })).toHaveCount(0);
    await page.getByLabel(/Choose your resume file/).setInputFiles(RESUME_PDF);
    await page.getByRole('button', { name: /^Upload/ }).click();

    // The profile, built from what the resume says (not the account name in the header)
    await expect(page.getByRole('heading', { level: 1, name: /profiled/ })).toBeVisible({ timeout: 45_000 });
    const main = page.locator('main');
    await expect(main.getByText('Data Analyst').first()).toBeVisible();
    await expect(main.getByText('Acme').first()).toBeVisible();
    await expect(main.getByText('SQL', { exact: true }).first()).toBeVisible();
    await expect(main.getByText('Python', { exact: true }).first()).toBeVisible();
    // the Prepare checklist ticks "Resume"
    await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Resume', exact: true })).toBeVisible();
    watch.expectClean();
  });

  test('a pasted job description becomes a gap report against the resume', async ({ page, request }) => {
    const watch = watchErrors(page);
    const user = await createUser(request, 'jd');
    const { api } = await prepare(request, user, { jdText: JD_TEXT }); // a first job, so a resume exists
    void api;
    await signIn(page, user);
    await page.goto('/job');
    // the source picker switches between paste, link and file
    await page.getByRole('button', { name: /Link|URL/ }).first().click();
    await page.getByRole('button', { name: /Paste/ }).first().click();
    const analyse = page.getByRole('button', { name: 'Analyze Job Description' });
    await page.getByPlaceholder(/Paste the full job description/).fill(JD_TEXT);
    await analyse.click();
    await expect(page.getByRole('heading', { level: 1, name: /Data Engineer/ })).toBeVisible({ timeout: 45_000 });
    await expect(page.getByRole('img', { name: /requirements matched/ })).toBeVisible();
    await page.getByRole('button', { name: /Continue to Onboarding/ }).click();
    await expect(page).toHaveURL(/\/onboarding/);
    watch.expectClean();
  });

  test('a job description that is too short is refused with a clear message', async ({ page, request }) => {
    const watch = watchErrors(page);
    const user = await createUser(request, 'jdshort');
    await prepare(request, user);
    await signIn(page, user);
    await page.goto('/job');
    await page.getByPlaceholder(/Paste the full job description/).fill('Too short.');
    const analyse = page.getByRole('button', { name: 'Analyze Job Description' });
    if (await analyse.isEnabled()) {
      await analyse.click();
      await expect(page.getByRole('alert')).toBeVisible();
    } else {
      await expect(analyse).toBeDisabled();
    }
    watch.expectClean();
  });

  test('calibration: goals, skill ratings, follow-ups, then the practice hub', async ({ page, request }) => {
    const watch = watchErrors(page);
    await preparedUser(page, request, 'onboard', { onboarded: false });
    await page.goto('/onboarding');
    const next = page.getByRole('button', { name: 'Next: rate your skills' });
    await expect(page.getByPlaceholder('e.g. Backend Engineer')).toBeVisible();
    await page.getByPlaceholder('e.g. Backend Engineer').fill('Data Engineer');
    await page.getByRole('radio', { name: '8 wk', exact: true }).click();
    await page.getByRole('radio', { name: '5 h', exact: true }).click();
    await page.getByRole('radio', { name: 'Mid-level', exact: true }).click();
    await page.getByRole('radio', { name: 'Hands-on practice', exact: true }).click();
    await expect(next).toBeEnabled();
    await next.click();

    // Step 2: rate at least one skill; the button counts them
    const groups = page.getByRole('radiogroup', { name: /^Rate your .* skill$/ });
    await expect(groups.first()).toBeVisible();
    const rated = page.getByRole('button', { name: /^Next \(\d+ of \d+ rated\)$/ });
    await expect(rated).toBeDisabled();
    await groups.first().getByRole('radio').nth(2).click();
    await expect(groups.first().getByRole('radio').nth(2)).toHaveAttribute('aria-checked', 'true');
    await expect(rated).toHaveText(/Next \(1 of \d+ rated\)/);
    // Back keeps the goals
    await page.getByRole('button', { name: 'Back' }).click();
    await expect(page.getByPlaceholder('e.g. Backend Engineer')).toHaveValue('Data Engineer');
    await next.click();
    await rated.click();

    // Step 3: clarifying questions (optional answers), or "everything lines up"
    const finish = page.getByRole('button', { name: /Finish & continue/ });
    await expect(finish).toBeVisible();
    const firstFollowup = page.locator('textarea[id^="fu-"]').first();
    if (await firstFollowup.count()) await firstFollowup.fill('I use SQL daily at work for reporting.');
    await finish.click();
    await expect(page).toHaveURL(/\/mode/);
    watch.expectClean();
  });
});
