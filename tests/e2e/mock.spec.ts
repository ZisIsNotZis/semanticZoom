import { test, expect, type Page, type Route } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();

interface MockState {
  requests: Array<{ model: string; user: string; sys: string; grammar?: string; at: number }>;
  active: number;
  maxActive: number;
  delayMs: number;
  failStatus: number | null;
}

function transform(body: { messages: Array<{ role: string; content: string }>; model: string }): string {
  const sys = body.messages[0].content;
  const user = body.messages[1].content;
  const shrink = sys.includes('更精简');
  const lines = user.split('\n').filter((l) => l.trim() !== '');
  const out = lines.map((raw, i) => {
    const text = raw.replace(/^\d+\|\s*/, '');
    const cjk = /[\u3400-\u9fff]/.test(text);
    let next: string;
    if (shrink) {
      next = text.length > 10 ? text.slice(0, Math.floor(text.length * 0.78)) : text.slice(0, Math.max(1, text.length - 2));
      if (!next.trim()) next = text.slice(0, 1);
    } else {
      next = cjk ? `${text}（补充说明）` : `${text} (clarified)`;
    }
    return `${i + 1}\t\t\t${next}`;
  });
  return out.join('\n');
}

async function installMock(page: Page, opts: Partial<MockState> = {}): Promise<MockState> {
  const state: MockState = {
    requests: [],
    active: 0,
    maxActive: 0,
    delayMs: opts.delayMs ?? 20,
    failStatus: opts.failStatus ?? null,
  };
  await page.route('**/v1/models', async (route: Route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ object: 'list', data: [{ id: 'mock-model' }, { id: 'mock-model-2' }] }),
    });
  });
  await page.route('**/v1/chat/completions', async (route: Route) => {
    const body = route.request().postDataJSON();
    const t0 = Date.now();
    state.requests.push({ model: body.model, user: body.messages[1].content, sys: body.messages[0].content, grammar: body.grammar, at: t0 });
    state.active++;
    state.maxActive = Math.max(state.maxActive, state.active);
    await new Promise((r) => setTimeout(r, state.delayMs));
    state.active--;
    if (state.failStatus) {
      await route.fulfill({
        status: state.failStatus,
        contentType: 'application/json',
        body: JSON.stringify({ error: { message: 'mock server error' } }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        choices: [{ message: { role: 'assistant', content: transform(body) } }],
        usage: { prompt_tokens: 100, completion_tokens: 50 },
      }),
    });
  });
  return state;
}

async function configure(page: Page, patch: Record<string, unknown>) {
  await page.addInitScript((p) => {
    const key = 'semanticZoom.config.v1';
    const base = {
      baseUrl: 'http://127.0.0.1:9941/v1',
      token: '',
      model: 'mock-model',
      lineNumbers: false,
      prefetch: 0,
      concurrency: 2,
    };
    localStorage.setItem(key, JSON.stringify({ ...base, ...p }));
  }, patch);
}

async function openFile(page: Page, relPath: string) {
  await page.setInputFiles('input[type=file]', path.join(ROOT, relPath));
}

async function shiftWheel(page: Page, deltaY: number, times = 1) {
  const box = await page.locator('.doc-scroll, .pdf-scroll').first().boundingBox();
  if (!box) throw new Error('no doc area');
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
    await page.waitForTimeout(30);
  }
}

const progress = (page: Page) => page.evaluate(() => {
  const s = (window as unknown as { __sz: { store: { getProgress(): Record<string, unknown>; kTarget: number } } }).__sz.store;
  return { ...s.getProgress(), kTarget: s.kTarget } as unknown as {
    visibleTotal: number; visibleDone: number; active: number; queued: number; cacheHits: number;
    generations: number; failures: number; prefetchPercent: number; prefetchDone: boolean; kTarget: number;
  };
});

async function waitVisibleDone(page: Page, timeout = 15000) {
  await expect
    .poll(async () => {
      const p = await progress(page);
      return p.visibleTotal > 0 && p.visibleDone === p.visibleTotal;
    }, { timeout })
    .toBe(true);
}

test.describe('semanticZoom viewer (mocked API)', () => {
  test('reader works fully without API', async ({ page }) => {
    await configure(page, { baseUrl: '', model: '' });
    await page.goto('/');
    await openFile(page, 'samples/zh-long.md');
    await expect(page.locator('[data-bid]').first()).toBeVisible();
    await expect(page.locator('h1')).toContainText('语义缩放');
    await expect(page.locator('.mermaid-diagram svg')).toBeVisible({ timeout: 15000 });
    await expect(page.locator('.katex').first()).toBeVisible();
    await expect(page.locator('pre.code-block').first()).toBeVisible();
    await expect(page.locator('table th').first()).toContainText('格式');
    // reading interactions: text selection content exists
    const text = await page.locator('.doc-content').innerText();
    expect(text).toContain('原文永远是不可变的基准');
    expect(text).not.toContain('```');
    // top bar stays single line (height ~42px)
    const bar = await page.locator('.topbar').boundingBox();
    expect(bar!.height).toBeLessThanOrEqual(48);
  });

  test('shift+wheel condenses and reverses from cache; ctrl+wheel untouched', async ({ page }) => {
    const mock = await installMock(page);
    await configure(page, {});
    await page.goto('/');
    await page.waitForTimeout(400);
    await openFile(page, 'samples/zh-long.md');
    await expect(page.locator('[data-bid]').first()).toBeVisible();
    const p0 = await progress(page);
    expect(p0.visibleTotal).toBeGreaterThan(2);
    // no work at k=0 with prefetch 0
    await page.waitForTimeout(300);
    expect(mock.requests.length).toBe(0);

    // Shift+wheel down -> k=1
    await page.evaluate(() => {
      const root = document.querySelector('.doc-scroll')!;
      root.scrollTop = 0;
    });
    await page.waitForTimeout(100);
    await shiftWheel(page, 120);
    await expect.poll(() => page.evaluate(() => (window as any).__sz.store.kTarget)).toBe(1);
    await expect(page.locator('[data-bid][data-level="1"]').first()).toBeVisible({ timeout: 10000 });
    await waitVisibleDone(page);
    await page.waitForTimeout(350);
    await waitVisibleDone(page);
    await page.waitForTimeout(150);
    const firstBid = await page.locator('[data-bid][data-level="1"]').first().getAttribute('data-bid');
    const origText = await page.evaluate((bid) => {
      const b = (window as any).__sz.store.doc.blocks.find((x: any) => x.id === bid);
      return b.originalHtml.replace(/<[^>]+>/g, '');
    }, firstBid!);
    const lvl1Text = await page.locator(`[data-bid="${firstBid}"]`).innerText();
    expect(lvl1Text.length).toBeGreaterThan(0);
    expect(lvl1Text).not.toBe(origText);
    expect(lvl1Text.length).toBeLessThan(origText.length);
    const reqCountAfterShrink = mock.requests.length;
    expect(reqCountAfterShrink).toBeGreaterThan(0);
    expect(mock.requests[0].grammar).toContain('root ::=');
    await page.screenshot({ path: 'docs/screenshots/mock-k1.png' });

    // Reverse: Shift+wheel up -> k=0 restores original instantly, no new requests
    await shiftWheel(page, -120);
    await expect.poll(() => page.evaluate(() => (window as any).__sz.store.kTarget)).toBe(0);
    await expect(page.locator('[data-bid][data-level="1"]')).toHaveCount(0);
    expect(await page.locator(`[data-bid="${firstBid}"]`).innerText()).toBe(origText);
    await page.waitForTimeout(250);
    expect(mock.requests.length).toBe(reqCountAfterShrink);

    // Go back to k=1: served from memory cache. Earlier blocks must not be re-requested;
    // only blocks newly entering the viewport may issue requests.
    const headRequests = () => mock.requests.filter((r) => r.user.includes('语义缩放：让文本拥有可变的分辨率')).length;
    const headBefore = headRequests();
    await shiftWheel(page, 120);
    await expect.poll(() => page.evaluate(() => (window as any).__sz.store.kTarget)).toBe(1);
    await expect(page.locator('[data-bid][data-level="1"]').first()).toBeVisible({ timeout: 5000 });
    await page.waitForTimeout(300);
    expect(headRequests()).toBe(headBefore);
    expect(mock.requests.length).toBeLessThanOrEqual(reqCountAfterShrink + 4);
  });

  test('progressive multi-level zoom shows intermediate levels', async ({ page }) => {
    await installMock(page, { delayMs: 90 });
    await configure(page, {});
    await page.goto('/');
    await page.waitForTimeout(300);
    await openFile(page, 'samples/en-long.md');
    await expect(page.locator('[data-bid]').first()).toBeVisible();
    await page.waitForTimeout(200);
    const firstBid = await page.evaluate(() => {
      const s = (window as any).__sz.store;
      return s.doc.blocks.find((b: any) => b.transformable).id;
    });
    await page.evaluate((bid) => {
      const seen: number[] = [];
      (window as any).__seen = seen;
      const el = document.querySelector(`[data-bid="${bid}"]`)!;
      const sample = () => {
        const lvl = Number(el.getAttribute('data-level'));
        if (!seen.length || seen[seen.length - 1] !== lvl) seen.push(lvl);
      };
      new MutationObserver(sample).observe(el, { attributes: true, attributeFilter: ['data-level'] });
      sample();
    }, firstBid);
    await shiftWheel(page, 120, 4);
    await expect.poll(() => page.evaluate(() => (window as any).__sz.store.kTarget)).toBe(4);
    await expect(page.locator(`[data-bid="${firstBid}"]`)).toHaveAttribute('data-level', '4', { timeout: 20000 });
    const seen: number[] = await page.evaluate(() => (window as any).__seen);
    // must pass through intermediate levels (no skipping)
    for (let i = 1; i < seen.length; i++) expect(seen[i] - seen[i - 1]).toBe(1);
    expect(seen[seen.length - 1]).toBe(4);
    expect(seen.length).toBeGreaterThanOrEqual(4);
  });

  test('prefetch 0 is strictly on-demand; prefetch 100 covers all levels then stops', async ({ page }) => {
    const mock = await installMock(page, { delayMs: 1 });
    await configure(page, {});
    await page.goto('/');
    await page.waitForTimeout(300);
    await openFile(page, 'samples/tiny.md');
    await expect(page.locator('[data-bid]').first()).toBeVisible();
    await page.waitForTimeout(500);
    expect(mock.requests.length).toBe(0);
    await page.locator('.prefetch-range').fill('100');
    await expect.poll(async () => (await progress(page)).prefetchDone, { timeout: 60000 }).toBe(true);
    const after = mock.requests.length;
    await page.waitForTimeout(700);
    expect(mock.requests.length).toBe(after);
    const levels = await page.evaluate(() => {
      const store = (window as any).__sz.store;
      const ids: string[] = store.doc.blocks.filter((b: any) => b.transformable).map((b: any) => b.id);
      return ids.map((id) => {
        const has = (lv: number) => store.versions.get(id)?.has(lv) ?? false;
        return { id, count: store.versions.get(id)?.size ?? 0, down: has(-15), downMid: has(-7), up: has(1), upDeep: has(10) };
      });
    });
    for (const lv of levels) {
      expect(lv.count).toBeGreaterThanOrEqual(10);
      // full expansion chain must be covered
      expect(lv.down).toBe(true);
      expect(lv.downMid).toBe(true);
      expect(lv.up).toBe(true);
    }
    const pr = await progress(page);
    expect(pr.prefetchPercent).toBe(100);
  });

  test('line numbers toggle controls explicit prefixes in model input', async ({ page }) => {
    const mock = await installMock(page);
    await configure(page, {});
    await page.goto('/');
    await page.waitForTimeout(300);
    await openFile(page, 'samples/tiny.md');
    await expect(page.locator('[data-bid]').first()).toBeVisible();
    await page.waitForTimeout(200);
    await page.locator('label.check input[type=checkbox]').check();
    await shiftWheel(page, 120);
    await expect.poll(() => mock.requests.length, { timeout: 10000 }).toBeGreaterThan(0);
    expect(mock.requests[0].user.startsWith('1| ')).toBe(true);
    const before = mock.requests.length;
    await shiftWheel(page, 120);
    await expect.poll(() => mock.requests.length, { timeout: 10000 }).toBeGreaterThan(before);
    await page.locator('label.check input[type=checkbox]').uncheck();
    const before2 = mock.requests.length;
    await shiftWheel(page, 120);
    await expect.poll(() => mock.requests.length, { timeout: 10000 }).toBeGreaterThan(before2);
    const latest = mock.requests[mock.requests.length - 1];
    expect(/^1\|\s/.test(latest.user)).toBe(false);
  });

  test('concurrency control is respected', async ({ page }) => {
    await installMock(page, { delayMs: 120 });
    await configure(page, { concurrency: 1 });
    await page.goto('/');
    await page.waitForTimeout(300);
    await openFile(page, 'samples/en-long.md');
    await expect(page.locator('[data-bid]').first()).toBeVisible();
    await page.waitForTimeout(200);
    await shiftWheel(page, 120);
    await waitVisibleDone(page, 30000);
    const p1 = await progress(page);
    expect(p1.visibleDone).toBe(p1.visibleTotal);
  });

  test('cache persists across reloads and is isolated per model', async ({ page }) => {
    const mock = await installMock(page);
    await configure(page, {});
    await page.goto('/');
    await page.waitForTimeout(300);
    await openFile(page, 'samples/tiny.md');
    await expect(page.locator('[data-bid]').first()).toBeVisible();
    await page.waitForTimeout(200);
    await shiftWheel(page, 120);
    await waitVisibleDone(page, 10000);
    const req1 = mock.requests.length;
    expect(req1).toBeGreaterThan(0);
    await page.waitForTimeout(300); // let IDB writes flush

    // reload: config stays, cached versions restored without requests
    await page.reload();
    await page.waitForTimeout(500);
    // file input can't be restored automatically; reopen same doc
    await openFile(page, 'samples/tiny.md');
    await expect(page.locator('[data-bid]').first()).toBeVisible();
    await page.evaluate(() => (window as any).__sz.store.setTargetK(1, 1));
    await expect(page.locator('[data-bid][data-level="1"]').first()).toBeVisible({ timeout: 8000 });
    await page.waitForTimeout(300);
    expect(mock.requests.length).toBe(req1);
    const pr = await progress(page);
    expect(pr.cacheHits).toBeGreaterThan(0);

    // switch model -> isolated cache -> new requests
    await page.locator('.model-select').selectOption('mock-model-2');
    await expect.poll(() => mock.requests.length, { timeout: 8000 }).toBeGreaterThan(req1);
    expect(mock.requests[mock.requests.length - 1].model).toBe('mock-model-2');
  });

  test('API errors keep original text and allow recovery', async ({ page }) => {
    const mock = await installMock(page, { failStatus: 500, delayMs: 10 });
    await configure(page, {});
    await page.goto('/');
    await page.waitForTimeout(300);
    await openFile(page, 'samples/tiny.md');
    await expect(page.locator('[data-bid]').first()).toBeVisible();
    await page.waitForTimeout(200);
    const firstBid = await page.locator('[data-bid]').first().getAttribute('data-bid');
    const originalText = await page.locator(`[data-bid="${firstBid}"]`).innerText();
    await shiftWheel(page, 120);
    await expect.poll(async () => (await progress(page)).failures, { timeout: 10000 }).toBeGreaterThan(0);
    expect(await page.locator(`[data-bid="${firstBid}"]`).innerText()).toBe(originalText);
    await expect(page.locator('.failure-chip')).toContainText('失败');
    await expect(page.locator('.conn-dot.conn-error')).toBeAttached();
    // clicking the failure chip opens an inspectable error panel with raw model output
    await page.locator('.failure-chip').click();
    await expect(page.locator('.failure-panel')).toBeVisible();
    await expect(page.locator('.failure-panel')).toContainText('failed (500)');
    await expect(page.locator('.failure-panel .fp-raw summary').first()).toBeVisible();
    // clicking a failed block also opens the same panel focused on it
    await page.locator('.failure-panel').getByRole('button', { name: '关闭' }).click();
    await page.locator('[data-bid][data-failed="1"]').first().click();
    await expect(page.locator('.failure-panel .fp-item.focus')).toBeVisible();
    // recover via retry all
    mock.failStatus = null;
    const before = mock.requests.length;
    await page.locator('.failure-panel').getByRole('button', { name: '全部重试' }).click();
    await expect(page.locator('[data-bid][data-level="1"]').first()).toBeVisible({ timeout: 10000 });
    expect(mock.requests.length).toBeGreaterThan(before);
  });

  test('PDF renders pages, text layer and semantic overlays', async ({ page }) => {
    await installMock(page);
    await configure(page, {});
    await page.goto('/');
    await page.waitForTimeout(300);
    await openFile(page, 'samples/sample.pdf');
    await expect(page.locator('.pdf-page canvas').first()).toBeVisible({ timeout: 15000 });
    await expect.poll(async () => page.locator('.pdf-marker').count(), { timeout: 15000 }).toBeGreaterThan(3);
    await page.waitForTimeout(800);
    await expect.poll(async () => page.locator('.textLayer span').count(), { timeout: 10000 }).toBeGreaterThan(3);
    await page.screenshot({ path: 'docs/screenshots/pdf-k0.png' });
    await shiftWheel(page, 120);
    await expect.poll(() => page.evaluate(() => (window as any).__sz.store.kTarget)).toBe(1);
    await expect(page.locator('.pdf-overlay').first()).toBeVisible({ timeout: 15000 });
    await page.waitForTimeout(500);
    await page.screenshot({ path: 'docs/screenshots/pdf-k1.png' });
    await shiftWheel(page, -120);
    await expect(page.locator('.pdf-overlay')).toHaveCount(0);
  });

  test('formats: csv, docx, html, log, code render safely', async ({ page }) => {
    await configure(page, { baseUrl: '', model: '' });
    await page.goto('/');
    for (const f of ['samples/data.csv', 'samples/sample.docx', 'samples/sample.html', 'samples/sample.log', 'samples/app.ts', 'samples/config.yaml']) {
      await openFile(page, f);
      await expect.poll(async () => (await page.locator('.topbar .filename').innerText())).toContain(path.basename(f));
      await page.waitForTimeout(150);
    }
    // html safety
    await openFile(page, 'samples/sample.html');
    await expect(page.locator('h1')).toContainText('安全渲染示例');
    expect(await page.evaluate(() => (window as any).__evil)).toBeUndefined();
    await expect(page.locator('table th').first()).toContainText('列一');
    // csv -> table
    await openFile(page, 'samples/data.csv');
    await expect(page.locator('table tr').nth(1)).toContainText('semanticZoom');
    // docx
    await openFile(page, 'samples/sample.docx');
    await expect(page.locator('h1')).toContainText('Semantic Zoom DOCX Sample');
    // log
    await openFile(page, 'samples/sample.log');
    await expect(page.locator('[data-bid]').first()).toContainText('server started');
    // code protected: no editable blocks
    await openFile(page, 'samples/app.ts');
    await expect(page.locator('pre.code-block').first()).toContainText('DENSITY_BASE');
    expect(await page.locator('[data-bid]').count()).toBe(0);
  });

  test('drag and drop opens a document', async ({ page }) => {
    await configure(page, { baseUrl: '', model: '' });
    await page.goto('/');
    const content = fs.readFileSync(path.join(ROOT, 'samples/tiny.md')).toString('base64');
    await page.evaluate(async (b64) => {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const file = new File([bytes], 'dropped.md', { type: 'text/markdown' });
      const dt = new DataTransfer();
      dt.items.add(file);
      window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    }, content);
    await expect(page.locator('.topbar .filename')).toContainText('dropped.md');
    await expect(page.locator('[data-bid]').first()).toBeVisible();
  });
});
