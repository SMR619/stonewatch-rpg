import { expect, test } from '@playwright/test';

test('the game opens to the title screen with no errors', async ({ page }) => {
  const problems: string[] = [];
  page.on('pageerror', (err) => problems.push(`page error: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') problems.push(`console error: ${msg.text()}`);
  });

  await page.goto('/');
  await page.waitForFunction(() => (window as unknown as { __GAME_READY__?: boolean }).__GAME_READY__ === true);

  const canvas = page.locator('#game canvas');
  await expect(canvas).toHaveCount(1);
  const size = await canvas.evaluate((c: HTMLCanvasElement) => ({ w: c.width, h: c.height }));
  expect(size).toEqual({ w: 1280, h: 800 });

  expect(problems, problems.join('\n')).toEqual([]);
});
