import { test, expect } from '@playwright/test';
import { signedInUser } from './helpers.js';

const WRITING = {
  requirements: 'Requirements: users create short links and anyone opening a short link is redirected. Custom aliases and expiry are optional and analytics are out of scope for version one. Redirects must be fast and highly available for all users.',
  estimates: 'About 100 million new links a month is roughly 40 writes per second and 4,000 reads per second on average with higher peaks.',
};

test.describe('system design round', () => {
  test('draw a design, submit it, and read the review', async ({ page, request }) => {
    await signedInUser(page, request, 'design');
    await page.goto('/design');
    await page.getByRole('button', { name: /Start this problem/ }).first().click(); // URL shortener
    await expect(page.getByRole('heading', { name: 'Design a URL shortener' })).toBeVisible();
    await expect(page.getByText('There is no timer', { exact: false })).toBeVisible();

    // Written parts
    await page.getByRole('tab', { name: 'Requirements' }).click();
    await page.getByLabel('Requirements and assumptions').fill(WRITING.requirements);
    await page.getByLabel('Capacity estimates').fill(WRITING.estimates);
    await expect(page.getByText(/Saved/)).toBeVisible();

    // The diagram, built entirely with the forms (no mouse dragging needed)
    await page.getByRole('tab', { name: 'Diagram' }).click();
    const palette = page.getByRole('group', { name: 'Add a component' });
    for (const label of ['Client', 'Load balancer', 'Service', 'Cache', 'Relational database']) await palette.getByRole('button', { name: label, exact: true }).click();
    const connections = page.getByRole('region', { name: 'Connections' });
    const link = async (from, to, label) => {
      await connections.getByLabel(/^FromChoose/).selectOption({ label: from });
      await connections.getByLabel(/^ToChoose/).selectOption({ label: to });
      await connections.getByLabel('What flows').fill(label);
      await connections.getByRole('button', { name: /Add connection/ }).click();
    };
    await link('Client', 'Load balancer', 'HTTPS');
    await link('Load balancer', 'Service', 'HTTP');
    await link('Service', 'Cache', 'lookup');
    await link('Service', 'Relational database', 'lookup on miss');
    await expect(connections.getByText('Service → Cache (lookup)')).toBeVisible();
    await expect(page.getByRole('group', { name: /5 components and 4 connections/ })).toBeVisible();

    // Submit
    await page.getByRole('tab', { name: 'Trade-offs' }).click();
    await page.getByLabel('Trade-offs and alternatives').fill('An alternative is hashing the long url but a counter in base62 avoids collisions, at the cost of a coordinated id service. Redirect speed matters more than exact click counts.');
    await expect(page.getByText(/Diagram: 5 components/)).toBeVisible();
    await page.getByRole('button', { name: 'Submit for review' }).click();

    await expect(page.getByText('How each area scored')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(/Recorded in your knowledge graph/)).toBeVisible();
    await expect(page.getByText('Be ready for these next')).toBeVisible();
    // the diagram analysis flagged the single database and single cache
    await expect(page.getByText(/Single database instance/)).toBeVisible();
  });

  test('a draft is kept when you leave and come back', async ({ page, request }) => {
    await signedInUser(page, request, 'draft');
    await page.goto('/design');
    await page.getByRole('button', { name: /Start this problem/ }).first().click();
    await page.getByRole('tab', { name: 'Requirements' }).click();
    await page.getByLabel('Requirements and assumptions').fill('my unfinished thoughts');
    await expect(page.getByText('Saved')).toBeVisible();
    await page.goto('/design');
    await page.getByRole('button', { name: /Design a URL shortener/ }).click();
    await page.getByRole('tab', { name: 'Requirements' }).click();
    await expect(page.getByLabel('Requirements and assumptions')).toHaveValue('my unfinished thoughts');
  });

  test('it will not review an almost empty answer', async ({ page, request }) => {
    await signedInUser(page, request, 'thin');
    await page.goto('/design');
    await page.getByRole('button', { name: /Start this problem/ }).first().click();
    await expect(page.getByRole('button', { name: 'Submit for review' })).toBeDisabled();
  });
});
