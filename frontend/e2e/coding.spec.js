import { test, expect } from '@playwright/test';
import { signedInUser } from './helpers.js';

// The code runs in the real SQL and Python sandboxes; only the knowledge graph and the language model are stubbed.
test.describe('code practice', () => {
  test('SQL: a wrong query is explained, the right one passes the hidden tests, and the pass is recorded', async ({ page, request }) => {
    await signedInUser(page, request, 'sql');
    await page.goto('/practice/code');
    await expect(page.getByText('Recommended for you')).toBeVisible();
    await page.getByRole('button', { name: /Duplicate emails/ }).first().click();
    await expect(page.getByRole('heading', { name: 'Duplicate emails' })).toBeVisible();
    await expect(page.getByText(/more tests are hidden/)).toBeVisible();

    const editor = page.getByLabel(/Your SQL solution/);
    await editor.fill('SELECT email FROM users');
    await page.getByRole('button', { name: 'Run examples' }).click();
    await expect(page.getByText('Some tests failed')).toBeVisible();
    await expect(page.getByText(/Expected 2 row/)).toBeVisible();

    await editor.fill('SELECT email FROM users WHERE email IS NOT NULL GROUP BY email HAVING COUNT(*) > 1');
    await page.getByRole('button', { name: 'Submit' }).click();
    await expect(page.getByText('All tests passed')).toBeVisible();
    await expect(page.getByText(/Recorded in your knowledge graph: sql at 7\/10/)).toBeVisible();
    await expect(page.getByText('Explanation')).toBeVisible();
  });

  test('SQL: a syntax error and a hard-coded answer are caught', async ({ page, request }) => {
    await signedInUser(page, request, 'sql2');
    await page.goto('/practice/code');
    await page.getByRole('button', { name: /Duplicate emails/ }).first().click();
    const editor = page.getByLabel(/Your SQL solution/);
    await editor.fill('SELECT email FORM users');
    await page.getByRole('button', { name: 'Submit' }).click();
    await expect(page.getByText('Your query has a problem')).toBeVisible();
    await editor.fill("SELECT 'a@x.com' AS email UNION SELECT 'c@x.com'");
    await page.getByRole('button', { name: 'Submit' }).click();
    await expect(page.getByText('Some tests failed')).toBeVisible();
    await expect(page.getByText('Hidden test 2')).toBeVisible();
  });

  test('Python: runs in the real sandbox against hidden tests', async ({ page, request }) => {
    await signedInUser(page, request, 'py');
    await page.goto('/practice/code');
    await page.getByRole('button', { name: /^Python$/ }).click();
    await page.getByRole('button', { name: /Not solved Valid parentheses/ }).click();
    const editor = page.getByLabel(/Your Python solution/);
    await editor.fill('def is_valid(s):\n    return True\n');
    await page.getByRole('button', { name: 'Submit' }).click();
    await expect(page.getByText('Some tests failed')).toBeVisible({ timeout: 60_000 });

    await editor.fill("def is_valid(s):\n    pairs = {')': '(', ']': '[', '}': '{'}\n    stack = []\n    for ch in s:\n        if ch in pairs:\n            if not stack or stack.pop() != pairs[ch]:\n                return False\n        else:\n            stack.append(ch)\n    return not stack\n");
    await page.getByRole('button', { name: 'Submit' }).click();
    await expect(page.getByText('All tests passed')).toBeVisible({ timeout: 60_000 });
  });

  test('Python: an infinite loop is stopped, not left hanging', async ({ page, request }) => {
    await signedInUser(page, request, 'loop');
    await page.goto('/practice/code');
    await page.getByRole('button', { name: /^Python$/ }).click();
    await page.getByRole('button', { name: /Not solved Valid parentheses/ }).click();
    await page.getByLabel(/Your Python solution/).fill('def is_valid(s):\n    while True:\n        pass\n');
    await page.getByRole('button', { name: 'Submit' }).click();
    await expect(page.getByText(/Your code took too long \(0\/\d+\)/)).toBeVisible({ timeout: 60_000 });
  });
});
