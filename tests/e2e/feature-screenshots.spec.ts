import { test } from '@playwright/test';

// Visual capture for the new features. Not assertion-heavy — the goal
// is to eyeball SystemBanner, ToastCenter, and the modal+chat combo.

test.describe.serial('feature screenshots', () => {
  test.beforeEach(async ({ request }) => {
    await request.post('/api/reset').catch(() => undefined);
  });

  test('system banner shows both dimensions down', async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await page.waitForSelector('[data-testid=brand-chip][data-connected="true"]', {
      timeout: 15_000,
    });
    await request.post('/api/emit', {
      data: {
        type: 'system.status',
        status: {
          dimension: 'judge',
          state: 'down',
          detail: 'daemon exited (code=1)',
          updatedAt: Date.now(),
        },
      },
    });
    await request.post('/api/emit', {
      data: {
        type: 'system.status',
        status: {
          dimension: 'llm',
          state: 'degraded',
          detail: 'HTTP 502 upstream',
          updatedAt: Date.now(),
        },
      },
    });
    await page.waitForTimeout(300);
    await page.screenshot({
      path: '/tmp/harness-shots/04-system-banner.png',
      fullPage: false,
    });
  });

  test('toast stack shows warn + error levels', async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await page.waitForSelector('[data-testid=brand-chip][data-connected="true"]', {
      timeout: 15_000,
    });
    for (const toast of [
      {
        id: 't-a',
        level: 'info',
        title: 'Plan submitted',
        body: '5 steps queued',
        at: Date.now(),
        ttlMs: 0,
      },
      {
        id: 't-b',
        level: 'warn',
        title: 'Judge retrying',
        body: 'model timeout · attempt 2/3',
        at: Date.now(),
        ttlMs: 0,
      },
      {
        id: 't-c',
        level: 'error',
        title: 'Web fetch refused',
        body: 'host "internal.corp" not in allowlist',
        at: Date.now(),
        ttlMs: 0,
      },
    ]) {
      await request.post('/api/emit', {
        data: { type: 'toast', toast },
      });
    }
    await page.waitForTimeout(300);
    await page.screenshot({
      path: '/tmp/harness-shots/05-toasts.png',
      fullPage: false,
    });
  });

  test('bubble click opens modal + routes chat panel', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await page.waitForSelector('[data-testid=brand-chip][data-connected="true"]', {
      timeout: 15_000,
    });
    await page.getByTestId('plan-input').fill('deep research and write');
    await page.getByTestId('plan-send').click();
    await page.waitForTimeout(1200);
    await page.getByTestId('bubble-scout').click();
    await page.waitForSelector('[data-testid=step-modal]', { timeout: 5_000 });
    await page.screenshot({
      path: '/tmp/harness-shots/06-modal-and-chat.png',
      fullPage: false,
    });
  });
});
