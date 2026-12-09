import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import AxeBuilder from '@axe-core/playwright';
import { preparedUser, signedInUser, watchErrors } from './helpers.js';

test.describe('account', () => {
  test('the header avatar opens the account page, and your data downloads as JSON', async ({ page, request }) => {
    const errors = watchErrors(page);
    const { user } = await preparedUser(page, request, 'acctexport');

    await page.getByRole('banner').getByRole('link', { name: /^Account:/ }).click();
    await expect(page).toHaveURL(/\/account$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveAccessibleName(/account/i);
    await expect(page.getByRole('main')).toContainText(user.email);

    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download my data' }).click()]);
    expect(download.suggestedFilename()).toBe('interviewai-export.json');
    const body = JSON.parse(await readFile(await download.path(), 'utf8'));
    expect(JSON.stringify(body)).toContain(user.email);
    errors.expectClean();
  });

  test('deleting your account: guarded by password and DELETE, then you are gone for good', async ({ page, request }) => {
    const errors = watchErrors(page);
    const { user } = await preparedUser(page, request, 'acctdelete');
    await page.goto('/account');

    await page.getByRole('button', { name: /Delete my account/ }).click();
    const submit = page.getByRole('button', { name: 'Permanently delete my account' });
    await expect(submit).toBeDisabled();

    // Cancel closes the form and keeps everything.
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(submit).toHaveCount(0);

    // The confirmation word is required, then the password must be right.
    await page.getByRole('button', { name: /Delete my account/ }).click();
    await page.getByLabel('Your password').fill('not-my-password');
    await expect(submit).toBeDisabled();
    await page.getByLabel(/to confirm/).fill('DELETE');
    await expect(submit).toBeEnabled();
    const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);
    await submit.click();
    await expect(page.getByRole('alert')).toContainText('Nothing was deleted');
    await expect(page).toHaveURL(/\/account$/); // still signed in

    await page.getByLabel('Your password').fill(user.password);
    await submit.click();
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByRole('status')).toContainText('deleted');

    // The account no longer exists.
    await page.getByLabel('Email').fill(user.email);
    await page.getByLabel('Password').fill(user.password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page).toHaveURL(/\/login/);

    // The notice is shown once only.
    await page.reload();
    await expect(page.getByRole('status')).toHaveCount(0);
    errors.expectClean();
  });

  test('the command palette reaches the account page', async ({ page, request }) => {
    await signedInUser(page, request, 'acctnav');
    await page.goto('/mode');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.keyboard.press('Control+k');
    await page.keyboard.type('account');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/account$/);
  });
});
