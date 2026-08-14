import { test, expect } from '@playwright/test';

// New-flow smoke: user types a request into the plan command bar,
// mock bridge emits a canned plan graph, hexes appear per step, and
// workers move through them. Also covers the REVIEW blocked path.

test.describe('game harness smoke', () => {
  // Reset the mock bridge before each test so a prior test's plan doesn't
  // put the App into task-selector mode (which hides plan-input).
  test.beforeEach(async ({ request }) => {
    await request.post('/api/reset').catch(() => undefined);
  });
  test('boots, connects, shows the plan command bar', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByText('◆ GAME HARNESS')).toBeVisible();
    await expect(page.getByTestId('brand-chip')).toHaveAttribute(
      'data-connected',
      'true',
      { timeout: 10_000 },
    );
    await expect(page.getByTestId('plan-input')).toBeVisible();
  });

  test('submitting a plan spawns step hexes with titles', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByTestId('brand-chip')).toHaveAttribute(
      'data-connected',
      'true',
      { timeout: 10_000 },
    );

    await page.getByTestId('plan-input').fill('build me an intro');
    await page.getByTestId('plan-send').click();

    // Mock plan step titles must render somewhere (hex tile labels).
    await expect(page.getByText('Recon').first()).toBeVisible({ timeout: 5_000 });
    await expect(page.getByText('Draft').first()).toBeVisible({ timeout: 5_000 });
  });

  test('worker bubble appears and clicking it opens the step modal', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByTestId('brand-chip')).toHaveAttribute(
      'data-connected',
      'true',
      { timeout: 10_000 },
    );
    await page.getByTestId('plan-input').fill('go');
    await page.getByTestId('plan-send').click();

    // Wait for scout worker's bubble to appear.
    const bubble = page.getByTestId('bubble-scout');
    await expect(bubble).toBeVisible({ timeout: 5_000 });
    await bubble.click();
    // Step modal opens; clicking Open chat inside it routes to ChatPanel.
    const modal = page.getByTestId('step-modal');
    await expect(modal).toBeVisible();
    await page.getByTestId('bubble-chat-scout').click();
    await expect(page.getByTestId('chat-panel')).toBeVisible();
    await expect(page.getByText('◈ scout')).toBeVisible();
  });

  test('REVIEW blocked step opens modal with Approve/Reject; approve advances', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByTestId('brand-chip')).toHaveAttribute(
      'data-connected',
      'true',
      { timeout: 10_000 },
    );
    // "review" keyword makes the mock's scout step end in REVIEW.
    await page.getByTestId('plan-input').fill('please review carefully');
    await page.getByTestId('plan-send').click();

    const bubble = page.getByTestId('bubble-scout');
    // Wait for scout bubble to enter the blocked state.
    await expect(bubble).toHaveAttribute('data-blocked', 'true', {
      timeout: 10_000,
    });
    // Approve now lives inside the step modal; click bubble to open it.
    await bubble.click();
    await expect(page.getByTestId('step-modal')).toBeVisible();
    await page.getByTestId('bubble-approve-scout').click();
    // Modal closes after approval; blocked flag on bubble should clear.
    await expect(page.getByTestId('step-modal')).toHaveCount(0);
    await expect(bubble).not.toHaveAttribute('data-blocked', 'true', {
      timeout: 5_000,
    });
  });
});
