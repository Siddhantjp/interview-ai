import { test, expect } from '@playwright/test';
import { signedInUser } from './helpers.js';

test.describe('sharing a report', () => {
  test('create a private link, open it with no account, then withdraw it', async ({ page, request, browser }) => {
    const user = await signedInUser(page, request, 'share');
    const made = await request.post('http://localhost:3200/__e2e/report', { data: { email: user.email } });
    expect(made.ok()).toBe(true);

    await page.goto('/report');
    await page.getByRole('link', { name: /Report .*72\/100/ }).first().click();
    await expect(page.getByRole('heading', { name: /Data Engineer/ })).toBeVisible();

    // Create the link: it is shown once
    await page.getByRole('button', { name: 'Create link' }).click();
    const url = await page.getByLabel('Private link').inputValue();
    expect(url).toMatch(/\/shared\/[A-Za-z0-9_-]{40,}$/);
    await expect(page.getByText(/cannot be shown again/)).toBeVisible();

    // A completely separate browser, not signed in, can read it, without the owner's name
    const stranger = await browser.newContext();
    const open = await stranger.newPage();
    await open.goto(url);
    await expect(open.getByRole('heading', { name: /Data Engineer/ })).toBeVisible();
    await expect(open.getByText('Nearly ready')).toBeVisible();
    await expect(open.getByText('E2E Candidate')).toHaveCount(0);
    await expect(open.getByRole('link', { name: /Download PDF/ })).toBeVisible();

    // The owner withdraws it; it stops working straight away and says nothing about why
    await page.getByRole('button', { name: 'Withdraw' }).click();
    await open.reload();
    await expect(open.getByText('This link is not available')).toBeVisible();
    await stranger.close();
  });

  test('a link that never existed looks the same as a withdrawn one', async ({ page }) => {
    await page.goto('/shared/not-a-real-token-not-a-real-token-1234567890');
    await expect(page.getByText('This link is not available')).toBeVisible();
  });
});
