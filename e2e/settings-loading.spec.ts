import { expect, test, type Locator, type Page } from '@playwright/test';
import { acceptDisclaimer } from './helpers';
// inert は script からの click() や dispatchEvent を止めないため、実際のマウスとキーボードで確かめる。
const STORED = [
  ['aiEngine', 'openai-compatible'],
  ['openaiBaseUrl', 'http://localhost:11434/v1'],
  ['openaiOcrModel', 'ocr-model'],
  ['openaiClassifyModel', 'classify-model'],
  ['openaiApiKey', 'stored-key'],
  ['backupParts', ['books', 'filer']],
] as const;

type HeldWindow = Window & { holdSettings: () => void; releaseSettings: () => void };
// 設定の読み込みの完了通知を、テストが解除するまで届けないようにする。
function installSettingsHold(): void {
  let held: (() => void)[] | null = null;
  const get = IDBObjectStore.prototype.get;
  IDBObjectStore.prototype.get = function (key) {
    const request = get.call(this, key);
    if (this.name === 'settings' && held !== null) {
      let handler: ((event: Event) => void) | null = null;
      Object.defineProperty(request, 'onsuccess', {
        get: () => null,
        set: (value: (event: Event) => void) => {
          handler = value;
        },
      });
      const queue = held;
      request.addEventListener('success', (event) => {
        queue.push(() => handler?.(event));
      });
    }
    return request;
  };
  const w = window as unknown as HeldWindow;
  w.holdSettings = () => {
    held = [];
  };
  w.releaseSettings = () => {
    const queue = held ?? [];
    held = null;
    for (const run of queue) {
      run();
    }
  };
}

async function storedRows(page: Page): Promise<unknown[]> {
  return page.evaluate(
    (keys) =>
      new Promise<unknown[]>((resolve, reject) => {
        const req = indexedDB.open('aoiko');
        req.onsuccess = () => {
          const db = req.result;
          const all = db.transaction('settings').objectStore('settings').getAll();
          all.onsuccess = () => {
            db.close();
            const rows = all.result as { key: string; value: unknown }[];
            resolve(keys.map((k) => rows.find((r) => r.key === k)?.value));
          };
          all.onerror = () => reject(all.error);
        };
        req.onerror = () => reject(req.error);
      }),
    STORED.map(([key]) => key as string),
  );
}

async function putRows(page: Page, rows: (readonly [string, unknown])[]): Promise<void> {
  await page.evaluate(async (entries) => {
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open('aoiko');
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('settings', 'readwrite');
        for (const [key, value] of entries) {
          tx.objectStore('settings').put({ key, value, updatedAt: 1 });
        }
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
  }, rows);
}

async function mouseClick(page: Page, target: Locator): Promise<void> {
  await target.scrollIntoViewIfNeeded();
  const box = (await target.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

test('設定を読み終えるまで、マウスとキーボードで保存済みの値を変えられない', async ({ page }) => {
  await page.addInitScript(installSettingsHold);
  await page.goto('/');
  await acceptDisclaimer(page);
  await putRows(page, [...STORED]);
  const before = STORED.map(([, value]) => value);
  await page.evaluate(() => (window as unknown as HeldWindow).holdSettings());
  await page.locator('a[href="/settings"]').first().click();

  const engine = page.locator('[name=aiEngine]');
  const save = page
    .locator('section')
    .filter({ has: engine })
    .getByRole('button', { name: '保存', exact: true });
  const filer = page.locator('[name=backup-parts-filer]');

  await mouseClick(page, save);
  await mouseClick(page, filer);
  // 書き込みがあれば反映されるまで待ってから比べる。
  await page.waitForTimeout(500);
  expect(await storedRows(page)).toEqual(before);
  await engine.focus();
  await expect(engine).not.toBeFocused();
  await page.keyboard.press('o');
  await expect(engine).toHaveValue('gemini');

  await page.evaluate(() => (window as unknown as HeldWindow).releaseSettings());
  await expect(engine).toHaveValue('openai-compatible');
  await expect(page.locator('[name=openaiBaseUrl]')).toHaveValue('http://localhost:11434/v1');
  await expect(page.locator('[name=openaiApiKey]')).toHaveValue('stored-key');
  await expect(filer).toBeChecked();
  await expect(page.locator('[name=backup-parts-business]')).not.toBeChecked();
  await expect(page.locator('[inert]')).toHaveCount(0);
  expect(await storedRows(page)).toEqual(before);

  await mouseClick(page, filer);
  await expect.poll(async () => (await storedRows(page))[5]).toEqual(['books']);
  await engine.focus();
  await expect(engine).toBeFocused();
  await page.keyboard.press('g');
  await expect(engine).toHaveValue('gemini');
  await mouseClick(page, save);
  await expect.poll(async () => (await storedRows(page))[0]).toBe('gemini');
});

test('ブラウザ内蔵の AI が応答しなくても、設定画面は操作できるようになる', async ({ page }) => {
  await page.addInitScript(() => {
    (window as unknown as { LanguageModel: unknown }).LanguageModel = {
      availability: () => new Promise(() => {}),
      create: () => new Promise(() => {}),
    };
  });
  await page.goto('/');
  await acceptDisclaimer(page);
  await page.goto('/settings');
  const form = page.locator('form').filter({ has: page.locator('[name=jigyoYago]') });
  await expect(form).toHaveAttribute('inert', '');
  await expect(form).not.toHaveAttribute('inert', '', { timeout: 10_000 });
});
