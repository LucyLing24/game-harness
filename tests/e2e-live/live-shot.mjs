// One-shot screenshot of the LIVE dev server (bridge on 7173, web on
// 5173). Not part of the CI test set — just a visual smoke check the
// user asked for.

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
  // Give the WS a moment to connect and snapshot to arrive.
  await page.waitForSelector('[data-testid=brand-chip][data-connected="true"]', {
    timeout: 10_000,
  });
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${OUT}/01-live-initial.png`, fullPage: false });
  console.log('[shot] 01-live-initial.png');
} finally {
  await browser.close();
}
