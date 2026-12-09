import { test, expect } from '@playwright/test';
import { signedInUser } from './helpers.js';

// Runs at phone width (Pixel 5, 393 px). A page must never need sideways scrolling.
const PAGES = ['/login', '/register', '/', '/job', '/mode', '/practice/code', '/design', '/progress', '/compare', '/resume-feedback', '/report', '/account'];

async function overflow(page) {
  return page.evaluate(() => {
    const doc = document.documentElement;
    const wide = [...document.querySelectorAll('body *')].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.right > window.innerWidth + 1 && !el.closest('pre, table, svg, [class*="overflow"]');
    }).slice(0, 4).map((el) => `${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]}`);
    return { scrollWidth: doc.scrollWidth, innerWidth: window.innerWidth, wide };
  });
}

test.describe('phone-width layout', () => {
  test('no page needs sideways scrolling', async ({ page, request }) => {
    await signedInUser(page, request, 'phone');
    const problems = {};
    for (const url of PAGES) {
      await page.goto(url);
      await page.waitForLoadState('networkidle');
      const o = await overflow(page);
      if (o.scrollWidth > o.innerWidth + 1) problems[url] = o;
    }
    expect(problems).toEqual({});
  });

  test('the phone dock and full menu take you everywhere, and sign you out', async ({ page, request }) => {
    await signedInUser(page, request, 'phonemenu');
    const dock = page.getByRole('navigation', { name: 'Quick' });
    await expect(dock).toBeVisible();

    // The dock shortcuts (Skill test starts a session, so it is covered elsewhere).
    for (const [label, path] of [['Practice hub', '/mode'], ['Mock interview', '/interview'], ['Report', '/report']]) {
      await dock.getByRole('link', { name: label }).click();
      await expect(page).toHaveURL(new RegExp(`${path}$`));
      await expect(dock.getByRole('link', { name: label })).toHaveAttribute('aria-current', 'page');
    }

    // The full menu: open, go somewhere, it closes behind you.
    await dock.getByRole('button', { name: 'Open menu' }).click();
    const menu = page.getByRole('dialog', { name: 'Menu' });
    await expect(menu).toBeVisible();
    await menu.getByRole('link', { name: /^Progress/ }).click();
    await expect(page).toHaveURL(/\/progress$/);
    await expect(menu).toHaveCount(0);

    // Close without choosing.
    await dock.getByRole('button', { name: 'Open menu' }).click();
    await expect(menu).toBeVisible();
    await menu.getByRole('button', { name: 'Close menu' }).click();
    await expect(menu).toHaveCount(0);
    await expect(page).toHaveURL(/\/progress$/);

    // Sign out from the menu.
    await dock.getByRole('button', { name: 'Open menu' }).click();
    await menu.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/login/);
  });

  test('a coding problem is usable on a phone: editor, run and results all fit', async ({ page, request }) => {
    await signedInUser(page, request, 'phone2');
    await page.goto('/practice/code');
    await page.getByRole('button', { name: /Duplicate emails/ }).first().click();
    const editor = page.getByLabel(/Your SQL solution/);
    await editor.fill('SELECT email FROM users WHERE email IS NOT NULL GROUP BY email HAVING COUNT(*) > 1');
    await page.getByRole('button', { name: 'Run examples' }).click();
    await expect(page.getByText('All tests passed')).toBeVisible();
    const o = await overflow(page);
    expect(o.scrollWidth).toBeLessThanOrEqual(o.innerWidth + 1);
  });
});
