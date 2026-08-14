import { test, expect } from '@playwright/test';

// Regression test for a bug reported live: sending a follow-up in the
// ChatPanel's plan input was firing `plan.send`, which archives the
// current session and wipes chat. The fix routes ChatPanel plan
// messages through `agent.reply`, which the bridge handles as a
// session continuation instead of a session reset.

test.describe('chat continuation', () => {
  test.beforeEach(async ({ request }) => {
    await request.post('/api/reset').catch(() => undefined);
  });

  test('chat panel follow-up does NOT wipe existing chat history', async ({
    page,
    request,
  }) => {
    await page.goto('/');
    await expect(page.getByTestId('brand-chip')).toHaveAttribute(
      'data-connected',
      'true',
      { timeout: 10_000 },
    );
    // Seed some chat history for plan by faking a couple of turns.
    await request.post('/api/emit', {
      data: {
        type: 'chat.message',
        agentId: 'plan',
        sessionId: 'main',
        role: 'user',
        text: '第一次请求',
        at: Date.now(),
      },
    });
    await request.post('/api/emit', {
      data: {
        type: 'chat.message',
        agentId: 'plan',
        sessionId: 'main',
        role: 'agent',
        text: 'Plan submitted — 3 steps.',
        at: Date.now(),
      },
    });
    const chat = page.getByTestId('chat-panel');
    await expect(chat).toBeVisible();
    await expect(chat.getByText('第一次请求')).toBeVisible();
    await expect(chat.getByText('Plan submitted — 3 steps.')).toBeVisible();

    // Send a follow-up into the plan chat. Old buggy behaviour would
    // fire plan.send → session.reset → chats wiped. Correct behaviour:
    // append user's line via agent.reply, previous history stays.
    await page.getByTestId('chat-plan-input').fill('再问一个问题');
    await page.getByTestId('chat-plan-send').click();

    // mock-bridge's agent.reply appends the user turn and fakes a
    // "noted: 再问一个问题" reply. So the phrase itself shows twice —
    // once in the user turn, once inside the fake agent reply. What
    // matters for the regression is that the PRIOR history survived.
    await page.waitForTimeout(200);
    await expect(chat.getByText('第一次请求')).toBeVisible();
    await expect(chat.getByText('Plan submitted — 3 steps.')).toBeVisible();
    await expect(chat.getByText('再问一个问题').first()).toBeVisible();
  });

  test('top command bar still submits a plan and grows the map', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.getByTestId('brand-chip')).toHaveAttribute(
      'data-connected',
      'true',
      { timeout: 10_000 },
    );
    // Top command bar is the ONE place that starts a fresh plan session
    // via plan.send. The mock bridge doesn't broadcast session.reset,
    // so we can't observe the archive+clear directly — but we can
    // observe the plan graph appearing, which is what plan.send drives.
    await page.getByTestId('plan-input').fill('build me an intro');
    await page.getByTestId('plan-send').click();
    await expect(page.getByText('Recon A').first()).toBeVisible({
      timeout: 5_000,
    });
  });
});
