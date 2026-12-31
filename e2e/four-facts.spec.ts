import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { importFixtureFor, signIn } from './session';

/**
 * A diver who wrote down a site, a date, a depth and a duration.
 *
 * It is the most common logbook there is and the one a demo account never
 * looks like. Every screen has to hold up on those four facts, and none may
 * invent a fifth: a dive with no recorded time was stored at midnight and shown
 * as starting at 00:00.
 */

const MIDNIGHT = /\b00:00\b/;

const newDiver = (): string =>
  `four-facts-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@mydivelog.invalid`;

test('no page shows a start time nobody recorded', async ({ page, context }) => {
  const email = newDiver();
  await importFixtureFor(email, 'four-facts.csv');
  await signIn(context, email);

  await page.goto('/logbook');
  const rows = page.locator('tbody tr');
  await expect(rows).toHaveCount(7);
  await expect(page.locator('main')).not.toContainText(MIDNIGHT);

  await page.locator('tbody th a').first().click();
  await expect(page.locator('h1')).toContainText('Dive #');
  await expect(page.locator('main')).toContainText('2025-08-16');
  await expect(page.locator('main')).not.toContainText(MIDNIGHT);

  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(violations.map((v) => v.id)).toEqual([]);

  for (const path of ['/stats', '/sites', '/trips']) {
    await page.goto(path);
    await expect(page.locator('h1')).toBeVisible();
    await expect(page.locator('main')).not.toContainText(MIDNIGHT);
  }
});

test('two dives that look alike on one day are a question, not a merge', async ({
  page,
  context,
}) => {
  const email = newDiver();
  await importFixtureFor(email, 'four-facts.csv');
  await signIn(context, email);

  await page.goto('/import');
  await page.setInputFiles('input[type=file]', {
    name: 'one-more.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      'Date,Dive Site,Max Depth (m),Duration (minutes)\n2025-08-16,North Wall,20.5,31\n',
    ),
  });
  await page.waitForURL(/\/import\/[0-9a-f-]{36}/);

  await expect(page.locator('main')).toContainText('1 needs your decision');
  await expect(page.locator('main')).toContainText('no start time');
  await expect(page.locator('main')).not.toContainText(MIDNIGHT);
  await expect(page.getByRole('button', { name: '1 still to decide' })).toBeDisabled();

  await page.getByRole('button', { name: 'Add as new' }).click();
  await page.getByRole('button', { name: 'Add 1 dive to my logbook' }).click();
  // The page that offers to undo it is the one that means it has been written.
  await expect(page.getByRole('button', { name: /undo/i })).toBeVisible();

  await page.goto('/logbook');
  await expect(page.locator('tbody tr')).toHaveCount(8);
});
