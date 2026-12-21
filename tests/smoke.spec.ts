import { expect, test } from '@playwright/test';
import path from 'node:path';

/**
 * Playwright UI smoke test for MetaScope.
 * Run after building & starting the server (`npm run build && npm start`)
 * and generating the corpus (`npx tsx scripts/make-corpus.ts`).
 *
 * Requires @playwright/test + Chromium (`npx playwright install chromium`).
 */
const CORPUS_DIR = path.resolve('tests/corpus');
const BASE_URL = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:3000';

test.describe('MetaScope UI smoke tests', () => {
  test('defaults to light mode, uploads a valid file, and shows inspection results', async ({ page }) => {
    await page.goto(BASE_URL);

    // Light mode only by default
    const isDark = await page.evaluate(() => document.documentElement.classList.contains('dark'));
    expect(isDark).toBe(false);

    // Upload a valid file through the hidden file input
    const fileInput = page.locator('input[type="file"]').first();
    await fileInput.setInputFiles(path.join(CORPUS_DIR, 'stripped_1200.jpg'));

    // Expect results view with filename and SHA-256 hash
    await expect(page.getByText('stripped_1200.jpg').first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(/SHA-256/i).first()).toBeVisible();
  });

  test('uploads a corrupt file and displays a clear error or damaged-file banner', async ({ page }) => {
    await page.goto(BASE_URL);

    const fileInput = page.locator('input[type="file"]').first();
    await fileInput.setInputFiles(path.join(CORPUS_DIR, 'corrupt.jpg'));

    // In strict mode: red "Inspection failed" alert; in non-strict mode: red damaged-file banner
    const alert = page.locator('[role="alert"], [data-testid="damaged-file-banner"]').first();
    await expect(alert).toBeVisible({ timeout: 20_000 });
    await expect(alert).toContainText(/corrupt|unreadable|damaged|failed/i);
  });
});
