// Visual capture of the markdown fix. Uses the mock bridge on 19173/19174.

import { test } from '@playwright/test';

test.beforeEach(async ({ request }) => {
  await request.post('/api/reset').catch(() => undefined);
});

test('chat + judge markdown visual', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.waitForSelector('[data-testid=brand-chip][data-connected="true"]', {
    timeout: 10_000,
  });

  // Push a rich agent turn into the plan chat.
  await request.post('/api/emit', {
    data: {
      type: 'chat.message',
      agentId: 'plan',
      sessionId: 'main',
      role: 'agent',
      text:
        '## 结果\n\n找到 **3 篇** 论文：\n\n1. Chen et al. (2024) · [link](https://example.com/a)\n2. Liu et al. (2023)\n3. Sato & Kim (2025)\n\n---\n\n**结论**: 材料充足，可以进入下一步。',
      at: Date.now(),
    },
  });

  // Push a rich evaluation into the JUDGE panel.
  await request.post('/api/emit', {
    data: {
      type: 'evaluation.updated',
      evaluation: {
        id: 'ev-md-vis',
        agentId: 'writer',
        taskId: 'sx',
        taskTitle: 'Draft intro',
        requestedAt: Date.now(),
        completedAt: Date.now(),
        outcome: 'succeeded',
        verdict: 'WARN',
        nextAction: 'CONTINUE_WITH_LOG',
        confidence: 0.72,
        progressScore: 0.7,
        reasonCode: 'MINOR_ISSUE',
        instruction: '**建议**：把第 3 段的过渡句加强，另外确认引用格式一致。',
        advancePlan: true,
        requiresHumanReview: false,
        evidence: [
          '- 第一段结构 OK\n- **第二段偏长**：165 字，目标 120 字以内\n- 第三段与第二段主题跳跃',
          'Chen et al. 用 GB/T 7714 格式，Liu et al. 用 APA — 需要统一',
        ],
        attempt: 1,
      },
    },
  });
  await page.getByText('JUDGE', { exact: true }).click();
  await page.locator('summary', { hasText: 'evidence' }).first().click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: '/tmp/harness-shots/07-markdown-chat-judge.png' });
});
