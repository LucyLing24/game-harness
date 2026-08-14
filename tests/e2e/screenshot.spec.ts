import { test } from '@playwright/test';

// Non-assertive screenshot capture — used to compare current UI against
// design mockups. Runs against the mock bridge.

test.describe.serial('ui screenshots', () => {
  test.beforeEach(async ({ request }) => {
    await request.post('/api/reset').catch(() => undefined);
  });
  test('initial map (no plan yet)', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await page.waitForSelector('[data-testid=brand-chip][data-connected="true"]', { timeout: 15_000 });
    await page.waitForTimeout(1000);
    await page.screenshot({ path: '/tmp/harness-shots/01-initial.png', fullPage: false });
  });

  test('after plan.send — step hexes rendered', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await page.waitForSelector('[data-testid=brand-chip][data-connected="true"]', { timeout: 15_000 });
    await page.getByTestId('plan-input').fill('research and draft an intro');
    await page.getByTestId('plan-send').click();
    // Wait long enough for step transitions to complete.
    await page.waitForTimeout(1500);
    await page.screenshot({ path: '/tmp/harness-shots/02-after-send.png', fullPage: false });
  });

  test('review pending (blocked hex)', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await page.waitForSelector('[data-testid=brand-chip][data-connected="true"]', { timeout: 15_000 });
    await page.getByTestId('plan-input').fill('please review this');
    await page.getByTestId('plan-send').click();
    // Approve button lives inside the step modal now — wait for the
    // bubble to enter blocked state, then open the modal for the shot.
    await page.waitForSelector('[data-testid=bubble-scout][data-blocked="true"]', {
      timeout: 10_000,
    });
    await page.getByTestId('bubble-scout').click();
    await page.waitForSelector('[data-testid=step-modal]', { timeout: 5_000 });
    await page.screenshot({ path: '/tmp/harness-shots/03-review-pending.png', fullPage: false });
  });
});
