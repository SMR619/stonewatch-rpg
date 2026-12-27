import { expect, test, type Page } from '@playwright/test';

interface Peek { busy: boolean; runner: { result: unknown; length: number; decision: { kind: string } | null } }
const peek = (page: Page) => page.evaluate(() => {
  const s = (window as unknown as { __FIGHT__: () => Peek | null }).__FIGHT__();
  return s && { busy: s.busy, over: !!s.runner.result, n: s.runner.length, kind: s.runner.decision?.kind };
});
const idle = (page: Page) => page.waitForFunction(() => {
  const s = (window as unknown as { __FIGHT__: () => Peek | null }).__FIGHT__();
  return !!s && (!s.busy || !!s.runner.result);
}, undefined, { timeout: 20_000 });

for (const [size, mode] of [[{ name: 'computer', w: 1280, h: 800 }, 'Draw Steel'], [{ name: 'phone', w: 390, h: 844 }, 'Draw Steel'], [{ name: 'computer', w: 1280, h: 800 }, 'D&D 5.5'], [{ name: 'phone', w: 390, h: 844 }, 'D&D 5.5']] as const)
  test(`${mode}: the practice fight plays on a ${size.name} screen, and is kept after a reload`, async ({ page }) => {
    const problems: string[] = [];
    page.on('pageerror', (e) => problems.push(e.message));
    page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
    await page.addInitScript(() => localStorage.setItem('stonewatch-engine:settings', '{"pace":"fast"}'));
    await page.setViewportSize({ width: size.w, height: size.h });
    await page.goto('/fight.html');
    await page.getByRole('button', { name: mode, exact: true }).click();
    await page.getByRole('button', { name: 'Start the fight' }).click();
    for (let i = 0; i < 8; i++) {
      await idle(page);
      if ((await peek(page))?.over) break;
      await page.getByRole('button', { name: 'Hint', exact: true }).click();
      await page.getByRole('button', { name: 'Do it' }).click();
    }
    await idle(page);
    const before = await peek(page);
    expect(before?.n).toBeGreaterThan(5);
    // Nothing on the screen may push it wider than the window.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.reload();
    await page.getByRole('button', { name: /Carry on/ }).click();
    await idle(page);
    expect((await peek(page))?.n).toBe(before?.n);
    expect(problems).toEqual([]);
  });
