import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { signedInUser } from './helpers.js';

// axe-core in a REAL browser, so colour contrast is checked too (it cannot be in jsdom).
const PUBLIC = ['/login', '/register', '/forgot-password', '/shared/not-a-real-token-not-a-real-token-1234567890'];
const SIGNED_IN = ['/', '/job', '/mode', '/onboarding', '/practice/code', '/design', '/progress', '/compare', '/resume-feedback', '/report', '/interview', '/account'];

async function violations(page) {
  const { violations: v } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  return v.map((x) => `${x.id} (${x.impact}): ${x.help} -> ${x.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
}

test.describe('accessibility in a real browser (WCAG 2.1 A and AA)', () => {
  for (const url of PUBLIC) {
    test(`public ${url}`, async ({ page }) => {
      await page.goto(url);
      await page.waitForLoadState('networkidle');
      expect(await violations(page)).toEqual([]);
    });
  }

  test('signed-in screens', async ({ page, request }) => {
    await signedInUser(page, request, 'a11y');
    const failures = {};
    for (const url of SIGNED_IN) {
      await page.goto(url);
      await page.waitForLoadState('networkidle');
      const v = await violations(page);
      if (v.length) failures[url] = v;
    }
    expect(failures).toEqual({});
  });

  test('keyboard only: you can reach and operate the sign-in form without a mouse', async ({ page }) => {
    await page.goto('/login');
    await expect(page.getByLabel('Email')).toBeVisible(); // the page is lazily loaded
    await page.keyboard.press('Tab');
    const focused = await page.evaluate(() => document.activeElement?.tagName + ':' + (document.activeElement?.getAttribute('type') || ''));
    expect(focused).not.toBe('BODY:');
    await page.getByLabel('Email').focus();
    await page.keyboard.type('someone@example.com');
    await page.keyboard.press('Tab');
    await page.keyboard.type('x');
    await page.keyboard.press('Enter'); // submits the form
    await expect(page.getByRole('alert')).toBeVisible();
  });
});
