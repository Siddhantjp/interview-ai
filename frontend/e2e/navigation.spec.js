import { test, expect } from '@playwright/test';
import { PASSWORD, createUser, preparedUser, uniqueEmail, watchErrors } from './helpers.js';

// Every destination in the dock, with the URL it must reach.
/** Open the palette once the page has loaded (its shortcut listener is part of the app shell). */
async function openPalette(page) {
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible({ timeout: 45_000 });
  await page.keyboard.press('Control+k');
  await expect(page.getByRole('dialog', { name: 'Jump to' })).toBeVisible();
}

const DOCK = [
  ['Resume', /\/$/], ['Target role', /\/job$/], ['Calibrate', /\/onboarding$/],
  ['Practice hub', /\/mode$/], ['Skill test', /\/test/], ['Code', /\/practice\/code$/], ['System design', /\/design$/], ['Mock interview', /\/interview$/],
  ['Report', /\/report$/], ['Progress', /\/progress$/], ['Compare roles', /\/compare$/], ['Resume tips', /\/resume-feedback$/],
];

test.describe('getting around', () => {
  test('every dock link opens its page, each with a page heading', async ({ page, request }) => {
    test.setTimeout(150_000);
    const watch = watchErrors(page);
    await preparedUser(page, request, 'dock');
    const dock = page.getByRole('navigation', { name: 'Main' });
    for (const [name, url] of DOCK) {
      await page.goto('/mode'); // start each hop from the same place
      await dock.getByRole('link', { name, exact: true }).click();
      await expect(page, name).toHaveURL(url);
      await expect(page.getByRole('heading', { level: 1 }).first(), name).toBeVisible({ timeout: 45_000 });
      await expect(dock.getByRole('link', { name, exact: true })).toHaveAttribute('aria-current', 'page');
    }
    watch.expectClean();
  });

  test('the command palette: Ctrl+K, search, keyboard choice, Escape', async ({ page, request }) => {
    const watch = watchErrors(page);
    await preparedUser(page, request, 'palette');
    await page.goto('/mode');
    const dialog = page.getByRole('dialog', { name: 'Jump to' });
    await openPalette(page);
    await page.getByRole('combobox', { name: 'Search pages and actions' }).fill('progress');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/progress$/);
    await expect(dialog).toBeHidden();

    // actions, not only pages; chosen with the arrow keys
    await page.getByRole('button', { name: 'Jump to a page' }).click();
    await page.getByRole('combobox', { name: 'Search pages and actions' }).fill('quick quiz');
    await expect(page.getByRole('option', { name: /Start a quick quiz/ })).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/test\?mode=quiz/);

    // Escape closes without going anywhere
    await page.goto('/compare');
    await openPalette(page);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(/\/compare$/);

    // a search with no match says so
    await openPalette(page);
    await page.getByRole('combobox', { name: 'Search pages and actions' }).fill('zzzz-nothing');
    await expect(page.getByRole('option')).toHaveCount(0);
    await page.keyboard.press('Escape');
    watch.expectClean();
  });

  test('the logo goes home, an unknown address falls back, and signing out ends the session', async ({ page, request }) => {
    const watch = watchErrors(page);
    await preparedUser(page, request, 'shell');
    await page.goto('/progress');
    await page.getByRole('link', { name: 'InterviewAI home' }).click();
    await expect(page).toHaveURL(/\/mode$/);
    await page.goto('/this-page-does-not-exist');
    await expect(page).toHaveURL(/\/$/);
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/login/);
    // the old session is really gone: protected pages send you back to sign in
    await page.goto('/report');
    await expect(page).toHaveURL(/\/login/);
    watch.expectClean();
  });

  test('the palette can sign out too', async ({ page, request }) => {
    await preparedUser(page, request, 'palout');
    await page.goto('/mode');
    await openPalette(page);
    await page.getByRole('combobox', { name: 'Search pages and actions' }).fill('sign out');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/login/);
  });
});

test.describe('accounts', () => {
  test('registration checks the fields and refuses an e-mail already in use', async ({ page, request }) => {
    const watch = watchErrors(page);
    const taken = await createUser(request, 'taken');
    await page.goto('/register');
    await expect(page.getByText('At least 10 characters, with a letter and a number.')).toBeVisible();
    // a weak password is refused before anything is created
    await page.getByLabel('Name').fill('Someone');
    await page.getByLabel('Email').fill(uniqueEmail('weak'));
    await page.getByLabel('Password').fill('short');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page).toHaveURL(/\/register/);
    // an address already registered
    await page.getByLabel('Email').fill(taken.email);
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('alert').first()).toBeVisible();
    await expect(page).toHaveURL(/\/register/);
    // and the link back to sign in
    await page.getByRole('link', { name: /sign in/i }).click();
    await expect(page).toHaveURL(/\/login/);
    watch.expectClean();
  });

  test('forgot password never reveals whether an account exists', async ({ page, request }) => {
    const watch = watchErrors(page);
    const user = await createUser(request, 'forgot');
    for (const email of [user.email, uniqueEmail('nobody')]) {
      await page.goto('/login');
      await page.getByRole('link', { name: 'Forgot password?' }).click();
      await expect(page).toHaveURL(/\/forgot-password/);
      await page.getByLabel('Email').fill(email);
      await page.getByRole('button', { name: 'Send reset link' }).click();
      await expect(page.getByText(/If an account exists for that address/)).toBeVisible();
    }
    await page.getByRole('link', { name: /sign in|back/i }).first().click();
    await expect(page).toHaveURL(/\/login/);
    watch.expectClean();
  });

  test('reset and verification links: missing or bad tokens are handled', async ({ page }) => {
    const watch = watchErrors(page);
    await page.goto('/reset-password');
    await expect(page.getByRole('heading', { name: /Invalid reset link/ })).toBeVisible();
    await page.getByRole('link', { name: 'Request a new link' }).click();
    await expect(page).toHaveURL(/\/forgot-password/);

    await page.goto('/reset-password?token=not-a-real-token');
    await page.getByRole('textbox', { name: 'New password' }).fill(PASSWORD);
    await page.getByRole('button', { name: 'Update password' }).click();
    await expect(page.getByRole('alert').first()).toBeVisible();

    await page.goto('/verify-email?token=not-a-real-token');
    await expect(page.getByText(/Verifying…|invalid|expired|could not|not valid/i).last()).toBeVisible();
    await expect(page.getByText('Your email is verified.')).toHaveCount(0);
    watch.expectClean();
  });
});
