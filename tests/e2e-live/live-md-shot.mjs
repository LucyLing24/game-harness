// Snap the live UI after we send a plan that produces markdown-heavy
// output (numeric lists, bold labels). Verifies the audit landed.

import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';

const OUT = '/tmp/harness-live';
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('console', (msg) => {
  if (msg.type() === 'error') console.error('[page error]', msg.text());
});
try {
  await page.goto('http://localhost:5173/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid=brand-chip][data-connected="true"]', {
    timeout: 10_000,
  });
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${OUT}/02-live-with-history.png` });
  console.log('[shot] 02-live-with-history.png');

  // If the previous session left the chat panel populated (real backend
  // persists across restarts), the AGENT replies with markdown should
  // now render as OL / bold / paragraphs, not raw asterisks.

  // Take a second shot after opening the JUDGE panel so evaluation
  // instructions are visible.
  const judgeButton = page.getByText('JUDGE');
  if (await judgeButton.isVisible()) {
    await judgeButton.click();
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${OUT}/03-live-judge-panel.png` });
    console.log('[shot] 03-live-judge-panel.png');
  }
} finally {
  await browser.close();
}
