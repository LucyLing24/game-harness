import { test, expect } from '@playwright/test';

// Verifies the markdown-rendering audit: every surface that shows
// agent- or judge-emitted text (ChatPanel, StepModal recent activity,
// StepModal evidence, JudgePanel instruction, JudgePanel evidence,
// TaskBoard description, TaskBoard judge note) renders `**bold**`,
// `1.  item` numeric lists, `---` HRs, and `[link](url)` as proper
// HTML — not as raw punctuation.

test.describe('markdown rendering', () => {
  test.beforeEach(async ({ request }) => {
    await request.post('/api/reset').catch(() => undefined);
  });

  test('chat AGENT text renders lists and bold, not raw ** and 1.  ', async ({
    page,
    request,
  }) => {
    await page.goto('/');
    await expect(page.getByTestId('brand-chip')).toHaveAttribute(
      'data-connected',
      'true',
      { timeout: 10_000 },
    );
    // Push a rich agent message directly.
    await request.post('/api/emit', {
      data: {
        type: 'chat.message',
        agentId: 'plan',
        sessionId: 'main',
        role: 'agent',
        text:
          '## 结果\n\n找到 **3 篇** 论文：\n\n1. 第一篇 · [link](https://example.com/a)\n2. 第二篇\n3. 第三篇\n\n---\n\n**结论**: 材料充足。',
        at: Date.now(),
      },
    });
    const chat = page.getByTestId('chat-panel');
    await expect(chat).toBeVisible();
    // OL rendered → we get real <li>s.
    await expect(chat.locator('li')).toHaveCount(3, { timeout: 3_000 });
    // Bold rendered → we get <strong>.
    await expect(chat.locator('strong').first()).toBeVisible();
    // HR rendered → <hr> present.
    await expect(chat.locator('hr')).toBeVisible();
    // Link rendered → <a href>.
    await expect(chat.getByRole('link', { name: 'link' })).toHaveAttribute(
      'href',
      'https://example.com/a',
    );
    // Raw punctuation must NOT be visible as literal text. We accept
    // that `**` might appear anywhere else (e.g. label), but inside the
    // chat area we should not see the two-asterisk sequence uncollapsed.
    const raw = await chat.textContent();
    expect(raw).not.toMatch(/\*\*结论\*\*/);
  });

  test('step modal evidence renders markdown lists', async ({ page, request }) => {
    await page.goto('/');
    await expect(page.getByTestId('brand-chip')).toHaveAttribute(
      'data-connected',
      'true',
      { timeout: 10_000 },
    );
    // Kick a real plan so a step exists.
    await page.getByTestId('plan-input').fill('please review carefully');
    await page.getByTestId('plan-send').click();
    const bubble = page.getByTestId('bubble-scout');
    await expect(bubble).toHaveAttribute('data-blocked', 'true', {
      timeout: 10_000,
    });
    // Override the evaluation on the blocked step with markdown-rich
    // instruction + evidence so we can verify the modal renders it.
    await request.post('/api/emit', {
      data: {
        type: 'evaluation.updated',
        evaluation: {
          id: 'ev-md-1',
          agentId: 'scout',
          taskId: 's1',
          taskTitle: 'Recon A',
          requestedAt: Date.now(),
          completedAt: Date.now(),
          outcome: 'succeeded',
          verdict: 'REVIEW',
          nextAction: 'HUMAN_REVIEW',
          confidence: 0.4,
          progressScore: 0.4,
          reasonCode: 'EVIDENCE_CONFLICT',
          instruction: '**建议**：让 scout 重跑，或跳过。',
          advancePlan: false,
          requiresHumanReview: true,
          evidence: [
            '第 **1** 条：来源缺失',
            '第 **2** 条：日期不一致 · [ref](https://example.com/x)',
          ],
          attempt: 1,
          reviewDecision: 'pending',
        },
      },
    });
    await request.post('/api/emit', {
      data: {
        type: 'step.updated',
        step: {
          id: 's1',
          title: 'Recon A',
          owner: 'scout',
          dependsOn: [],
          status: 'blocked',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          attempt: 1,
          evaluationId: 'ev-md-1',
          bubbleText: 'REVIEW · needs your call',
        },
      },
    });
    await bubble.click();
    const modal = page.getByTestId('step-modal');
    await expect(modal).toBeVisible();
    // Expand evidence <details>.
    await modal.locator('summary', { hasText: 'evidence' }).click();
    // Two <li>s inside the evidence list; each contains a <strong>.
    const evidenceList = modal.locator('details ul li');
    await expect(evidenceList).toHaveCount(2);
    await expect(evidenceList.locator('strong').first()).toBeVisible();
    // Instruction rendered with strong.
    await expect(modal.locator('strong', { hasText: '建议' })).toBeVisible();
    // Link inside evidence.
    await expect(
      modal.getByRole('link', { name: 'ref' }),
    ).toHaveAttribute('href', 'https://example.com/x');
  });

  test('judge panel evidence renders markdown', async ({ page, request }) => {
    await page.goto('/');
    await expect(page.getByTestId('brand-chip')).toHaveAttribute(
      'data-connected',
      'true',
      { timeout: 10_000 },
    );
    await request.post('/api/emit', {
      data: {
        type: 'evaluation.updated',
        evaluation: {
          id: 'ev-jp-1',
          agentId: 'writer',
          taskId: 'sx',
          taskTitle: 'Draft',
          requestedAt: Date.now(),
          completedAt: Date.now(),
          outcome: 'succeeded',
          verdict: 'WARN',
          nextAction: 'CONTINUE_WITH_LOG',
          confidence: 0.7,
          progressScore: 0.7,
          reasonCode: 'MINOR_ISSUE',
          instruction: '**注意**：三段结构不完整。',
          advancePlan: true,
          requiresHumanReview: false,
          evidence: [
            '- 段一 OK\n- 段二 OK\n- **段三缺失**',
          ],
          attempt: 1,
        },
      },
    });
    // Open the JUDGE panel from the left column.
    await page.getByText('JUDGE', { exact: true }).click();
    const jp = page.getByTestId('judge-panel');
    await expect(jp).toBeVisible();
    // Instruction has <strong>注意</strong>.
    await expect(jp.locator('strong', { hasText: '注意' })).toBeVisible();
    // Expand evidence.
    await jp.locator('summary', { hasText: 'evidence' }).click();
    // The single evidence string contained a 3-item UL.
    await expect(jp.locator('details ul li').first()).toBeVisible();
    // Raw ** must not show.
    const raw = await jp.textContent();
    expect(raw).not.toMatch(/\*\*注意\*\*/);
  });
});
