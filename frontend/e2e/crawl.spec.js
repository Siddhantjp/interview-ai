import { test, expect } from '@playwright/test';
import { preparedUser, watchErrors } from './helpers.js';

// Every page, every button: each distinct button is clicked on a fresh load of its page, and nothing may break:
// no uncaught error, no console error, no 5xx from the server. Then every in-app link found is followed.
const PAGES = ['/', '/job', '/onboarding', '/mode', '/test?mode=quiz', '/practice/code', '/design', '/interview', '/report', '/progress', '/compare', '/resume-feedback', '/account'];
// Buttons that end the session are covered by navigation.spec.js; clicking them here would stop the crawl.
const SKIP = /sign out|log out/i;
const MAX_PER_PAGE = 30;

async function settle(page) {
  await page.waitForLoadState('domcontentloaded');
  await page.getByRole('heading', { level: 1 }).first().waitFor({ timeout: 45_000 }).catch(() => {});
  await page.waitForTimeout(300);
}

async function buttonNames(page) {
  return page.evaluate(() => {
    const seen = new Map();
    for (const b of document.querySelectorAll('button, [role="button"], [role="radio"], [role="tab"], summary')) {
      const r = b.getBoundingClientRect();
      const style = window.getComputedStyle(b);
      if (b.disabled || b.getAttribute('aria-disabled') === 'true' || r.width === 0 || r.height === 0 || style.visibility === 'hidden') continue;
      const name = (b.getAttribute('aria-label') || b.textContent || '').replace(/\s+/g, ' ').trim();
      if (!name) continue;
      seen.set(name, (seen.get(name) || 0) + 1);
    }
    return [...seen.keys()];
  });
}

for (const path of PAGES) {
  test(`every button on ${path}`, async ({ page, request }) => {
    test.setTimeout(420_000);
    const watch = watchErrors(page);
    page.on('dialog', (d) => d.dismiss()); // confirmations are answered "no": nothing destructive happens
    page.on('filechooser', () => {}); // the resume drop zone opens a file picker
    await preparedUser(page, request, `crawl${PAGES.indexOf(path)}`);
    await page.goto(path);
    await settle(page);
    const names = (await buttonNames(page)).filter((n) => !SKIP.test(n)).slice(0, MAX_PER_PAGE);
    expect(names.length, `no buttons found on ${path}`).toBeGreaterThan(0);

    const clicked = [];
    for (const name of names) {
      await page.goto(path);
      await settle(page);
      const target = page
        .locator('button, [role="button"], [role="radio"], [role="tab"], summary')
        .filter({ hasText: name })
        .or(page.getByRole('button', { name, exact: true }))
        .first();
      if (!(await target.isVisible().catch(() => false)) || !(await target.isEnabled().catch(() => false))) continue;
      await target.click({ timeout: 5_000 }).catch(() => {}); // some vanish as the page reacts: fine, errors are what count
      await page.waitForTimeout(700);
      await page.keyboard.press('Escape').catch(() => {}); // close a palette or menu it opened
      clicked.push(name);
    }
    test.info().annotations.push({ type: 'clicked', description: `${clicked.length}: ${clicked.join(' | ')}` });
    expect(clicked.length).toBeGreaterThan(0);
    watch.expectClean();
  });
}

test('every in-app link leads to a working page', async ({ page, request }) => {
  test.setTimeout(300_000);
  const watch = watchErrors(page);
  await preparedUser(page, request, 'links');
  const hrefs = new Set();
  for (const path of PAGES) {
    await page.goto(path);
    await settle(page);
    for (const h of await page.$$eval('a[href^="/"]', (as) => as.map((a) => a.getAttribute('href')))) hrefs.add(h);
  }
  expect(hrefs.size).toBeGreaterThan(10);
  for (const href of hrefs) {
    await page.goto(href);
    await settle(page);
    // an unknown address would fall back to "/"; only "/" itself may land there
    if (href !== '/') expect(new URL(page.url()).pathname, `link ${href}`).not.toBe('/');
    await expect(page.getByRole('heading', { level: 1 }).first(), `link ${href}`).toBeVisible();
  }
  watch.expectClean();
});
