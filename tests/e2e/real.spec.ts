import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const GPU_URL = process.env.LLM_GPU_URL ?? 'http://127.0.0.1:9941/v1';
const CPU_URL = process.env.LLM_CPU_URL ?? 'http://127.0.0.1:9942/v1';

async function healthy(url: string): Promise<boolean> {
  try {
    const res = await fetch(`${url}/health`, { signal: AbortSignal.timeout(2000) });
    return res.ok;
  } catch {
    return false;
  }
}

async function configure(page: Page, baseUrl: string, patch: Record<string, unknown> = {}) {
  await page.addInitScript(({ url, p }) => {
    localStorage.setItem(
      'semanticZoom.config.v1',
      JSON.stringify({ baseUrl: url, token: '', model: '', lineNumbers: false, prefetch: 0, concurrency: 2, ...p }),
    );
  }, { url: baseUrl, p: patch });
}

async function openFile(page: Page, rel: string) {
  await page.setInputFiles('input[type=file]', path.join(ROOT, rel));
}

async function shiftWheel(page: Page, deltaY: number, times = 1) {
  const box = await page.locator('.doc-scroll').first().boundingBox();
  if (!box) throw new Error('no doc');
  const x = box.x + box.width / 2;
  const y = box.y + 200;
  await page.mouse.move(x, y);
  for (let i = 0; i < times; i++) {
    await page.evaluate(
      ({ dy, cx, cy }) => {
        const target = document.elementFromPoint(cx, cy) ?? document.body;
        target.dispatchEvent(new WheelEvent('wheel', { deltaY: dy, shiftKey: true, bubbles: true, cancelable: true, clientX: cx, clientY: cy }));
      },
      { dy: deltaY, cx: x, cy: y },
    );
    await page.waitForTimeout(40);
  }
}

async function clickRetryIfFailed(page: Page) {
  const chip = page.locator('.failure-chip');
  if ((await chip.count()) > 0) {
    await chip.click();
    await page.waitForTimeout(100);
  }
}

async function waitLevelDone(page: Page, bid: string, level: number, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = await page.evaluate(({ b, lv }) => {
      const store = (window as any).__sz.store;
      const p = store.getProgress();
      const has = store.versions.get(b)?.has(lv) ?? (lv === 0);
      return { has, visibleDone: p.visibleDone, visibleTotal: p.visibleTotal, failures: p.failures };
    }, { b: bid, lv: level });
    if (state.has && state.visibleTotal > 0 && state.visibleDone === state.visibleTotal) return state;
    await clickRetryIfFailed(page);
    await page.waitForTimeout(150);
  }
  throw new Error(`level ${level} for ${bid} not complete in ${timeoutMs}ms`);
}

async function readMetrics(page: Page) {
  return page.evaluate(() => {
    const store = (window as any).__sz.store;
    const m = store.getMetrics();
    return {
      requests: m.requests,
      wheelLatencies: m.wheelLatencies,
      commitLatencies: m.commitLatencies,
      progress: store.getProgress(),
      kTarget: store.kTarget,
    };
  });
}

test.describe('real Qwen3.5-0.8B integration', () => {
  test.beforeAll(async () => {
    const ok = await healthy(GPU_URL);
    if (!ok) test.skip(true, `llama-server not reachable at ${GPU_URL}`);
  });

  test('GPU (CUDA): zoom out and in with real model', async ({ page }) => {
    test.setTimeout(120_000);
    await configure(page, GPU_URL);
    await page.goto('/');
    await expect.poll(() => page.evaluate(() => (window as any).__sz?.store?.status?.connection), { timeout: 15000 }).toBe('ok');
    await expect.poll(() => page.evaluate(() => (window as any).__sz?.store?.config?.model), { timeout: 15000 }).toBeTruthy();
    await openFile(page, 'samples/real-test.md');
    await expect(page.locator('[data-bid]').first()).toBeVisible();
    await page.waitForTimeout(400);

    const firstBid = await page.locator('[data-bid]').first().getAttribute('data-bid');
    const orig = await page.locator(`[data-bid="${firstBid}"]`).innerText();

    // Shrink one level
    const t0 = Date.now();
    await shiftWheel(page, 120);
    await expect(page.locator('[data-bid][data-level="1"]').first()).toBeVisible({ timeout: 30000 });
    const tFirst = Date.now() - t0;
    await waitLevelDone(page, firstBid!, 1, 30000);
    const tViewport = Date.now() - t0;
    const level1 = await page.locator(`[data-bid="${firstBid}"]`).innerText();
    expect(level1.length).toBeGreaterThan(5);
    expect(level1).not.toBe(orig);
    await page.screenshot({ path: 'docs/screenshots/real-gpu-k1.png' });

    // Shrink to level 2 (chain)
    await shiftWheel(page, 120);
    await expect(page.locator('[data-bid][data-level="2"]').first()).toBeVisible({ timeout: 30000 });
    await waitLevelDone(page, firstBid!, 2, 30000);
    const level2 = await page.locator(`[data-bid="${firstBid}"]`).innerText();
    expect(level2.length).toBeLessThanOrEqual(level1.length + 2);
    await page.screenshot({ path: 'docs/screenshots/real-gpu-k2.png' });

    // Reverse back to original (cached)
    await shiftWheel(page, -120, 2);
    await expect.poll(() => page.evaluate(() => (window as any).__sz.store.kTarget)).toBe(0);
    await expect(page.locator('[data-bid][data-level="1"]')).toHaveCount(0);
    expect(await page.locator(`[data-bid="${firstBid}"]`).innerText()).toBe(orig);

    // Expand from original
    await shiftWheel(page, -120);
    await expect(page.locator('[data-bid][data-level="-1"]').first()).toBeVisible({ timeout: 30000 });
    await waitLevelDone(page, firstBid!, -1, 30000);
    const expanded = await page.locator(`[data-bid="${firstBid}"]`).innerText();
    expect(expanded.length).toBeGreaterThan(orig.length);
    await page.screenshot({ path: 'docs/screenshots/real-gpu-expand.png' });

    const metrics = await readMetrics(page);
    fs.mkdirSync(path.join(ROOT, 'docs/evidence'), { recursive: true });
    fs.writeFileSync(
      path.join(ROOT, 'docs/evidence/gpu-e2e.json'),
      JSON.stringify({ firstBlockMs: tFirst, viewportCompleteMs: tViewport, texts: { orig, level1, level2, expanded }, metrics }, null, 2),
    );
  });

  test('CPU: real model latency per level', async ({ page }) => {
    test.setTimeout(120_000);
    test.skip(!(await healthy(CPU_URL)), `llama-server not reachable at ${CPU_URL}`);
    await configure(page, CPU_URL, { concurrency: 1 });
    await page.goto('/');
    await expect.poll(() => page.evaluate(() => (window as any).__sz?.store?.status?.connection), { timeout: 15000 }).toBe('ok');
    await expect.poll(() => page.evaluate(() => (window as any).__sz?.store?.config?.model), { timeout: 15000 }).toBeTruthy();
    await openFile(page, 'samples/real-test.md');
    await expect(page.locator('[data-bid]').first()).toBeVisible();
    await page.waitForTimeout(300);
    const cpuBid = await page.locator('[data-bid]').first().getAttribute('data-bid');
    const t0 = Date.now();
    await shiftWheel(page, 120);
    await expect(page.locator('[data-bid][data-level="1"]').first()).toBeVisible({ timeout: 60000 });
    const firstMs = Date.now() - t0;
    await waitLevelDone(page, cpuBid!, 1, 60000);
    const viewportMs = Date.now() - t0;
    // second level (warm prefix cache) for a P50-ish estimate
    await shiftWheel(page, 120);
    await expect(page.locator('[data-bid][data-level="2"]').first()).toBeVisible({ timeout: 60000 });
    await waitLevelDone(page, cpuBid!, 2, 60000);
    const level2Ms = Date.now() - t0 - viewportMs;
    const metrics = await readMetrics(page);
    fs.mkdirSync(path.join(ROOT, 'docs/evidence'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'docs/evidence/cpu-e2e.json'), JSON.stringify({ firstBlockMs: firstMs, viewportCompleteMs: viewportMs, level2Ms, metrics }, null, 2));
  });
});
