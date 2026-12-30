import { expect, test, type Locator, type Page } from '@playwright/test';
import { m } from '../src/paraglide/messages.js';
import { acceptDisclaimer, setProcessingYear } from './helpers';
// 保存先の失敗の文言。実機で満杯にする代わりに、ページ内の IndexedDB の操作を失敗させる。

async function start(page: Page): Promise<Locator> {
  await page.goto('/');
  await acceptDisclaimer(page);
  await setProcessingYear(page, 2026);
  const form = page.getByTestId('simple-entry-form');
  await expect(form).toBeVisible();
  return form;
}
// 言語に依らない欄だけで、記帳できる入力を作る。
async function fillSettlement(form: Locator): Promise<void> {
  for (const [name, value] of [
    ['simpleKind', 'movement'],
    ['simpleMovement', 'cardSettlement'],
  ]) {
    const radio = form.locator(`input[name="${name}"][value="${value}"]`);
    await radio.press('Space');
    await expect(radio).toBeChecked();
  }
  await form.locator('[name="simpleDate"]').fill('2026-06-30');
  await form.locator('[name="simple-amount"]').fill('48200');
  await expect(form.locator('button[type="submit"]')).toBeEnabled();
}
// 幅が狭いと手順ごとに分かれて押せる欄が減るため、form から送る。
async function submit(form: Locator): Promise<void> {
  await form.evaluate((el) => (el as HTMLFormElement).requestSubmit());
}
async function failWrites(page: Page, errorName: string): Promise<void> {
  await page.evaluate((name) => {
    const { add, put } = IDBObjectStore.prototype;
    const fail = () => {
      throw new DOMException('write failed', name);
    };
    IDBObjectStore.prototype.add = fail;
    IDBObjectStore.prototype.put = fail;
    (window as unknown as { restoreWrites: () => void }).restoreWrites = () => {
      IDBObjectStore.prototype.add = add;
      IDBObjectStore.prototype.put = put;
    };
  }, errorName);
}
// ほかの接続にバージョンを上げさせてアプリの接続を閉じ、開き直しも失敗させる。
async function breakConnection(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open('aoiko', 100000);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        request.result.close();
        resolve();
      };
    });
    IDBFactory.prototype.open = () => {
      throw new DOMException('The connection was closed.', 'AbortError');
    };
  });
}
async function storedAmounts(page: Page): Promise<string[]> {
  return page.evaluate(
    () =>
      new Promise<string[]>((resolve, reject) => {
        const open = indexedDB.open('aoiko');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const request = db.transaction('journalLines').objectStore('journalLines').getAll();
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            db.close();
            const lines = request.result as { side: string; amount: string }[];
            resolve(lines.map((l) => `${l.side} ${l.amount}`).sort());
          };
        };
      }),
  );
}
async function expectFits(page: Page, message: Locator): Promise<void> {
  const box = await message.evaluate((el) => {
    const { left, right } = el.getBoundingClientRect();
    return { left, right, overflow: el.scrollWidth - el.clientWidth };
  });
  expect(box.left).toBeGreaterThanOrEqual(0);
  expect(box.right).toBeLessThanOrEqual(320);
  expect(box.overflow).toBeLessThanOrEqual(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
}

test('容量不足では理由を出し、書けるようになれば同じ入力を記帳できる', async ({ page }) => {
  const form = await start(page);
  await fillSettlement(form);
  await failWrites(page, 'QuotaExceededError');
  await submit(form);
  await expect(form.getByRole('alert')).toHaveText(m.common_storage_full({}, { locale: 'ja' }));
  expect(await storedAmounts(page)).toEqual([]);
  await page.evaluate(() => (window as unknown as { restoreWrites: () => void }).restoreWrites());
  await submit(form);
  await expect.poll(() => storedAmounts(page)).toEqual(['credit 48200', 'debit 48200']);
});

for (const locale of ['ja', 'en', 'zh-TW'] as const) {
  test.describe(`幅 320px（${locale}）`, () => {
    const narrow = { width: 320, height: 640 };
    async function open(page: Page): Promise<Locator> {
      await start(page);
      await page.evaluate((l) => localStorage.setItem('PARAGLIDE_LOCALE', l), locale);
      await page.reload();
      const form = page.getByTestId('simple-entry-form');
      await expect(form).toBeVisible();
      return form;
    }

    test('入力欄の書き込み失敗の文言が収まる', async ({ page }) => {
      const form = await open(page);
      await fillSettlement(form);
      await page.setViewportSize(narrow);
      await failWrites(page, 'DataError');
      await submit(form);
      const alert = form.getByRole('alert');
      await expect(alert).toHaveText(m.common_storage_write_failed({}, { locale }));
      await expectFits(page, alert);
    });

    test('入力欄の接続の文言が収まる', async ({ page }) => {
      const form = await open(page);
      await fillSettlement(form);
      await page.setViewportSize(narrow);
      await breakConnection(page);
      await submit(form);
      const alert = form.getByRole('alert');
      await expect(alert).toHaveText(m.common_storage_closed({}, { locale }));
      await expectFits(page, alert);
    });

    test('帯の接続の文言が収まる', async ({ page }) => {
      await open(page);
      await page.setViewportSize(narrow);
      await page.goto('/settings');
      const registration = page.locator('select[name="taxRegistration"]');
      await expect(registration).toBeVisible();
      await breakConnection(page);
      await registration.selectOption('taxable');
      const message = page.getByText(m.common_storage_closed({}, { locale }), { exact: true });
      await expect(message).toBeVisible();
      await expectFits(page, message);
      await expectFits(page, message.locator('xpath=following-sibling::button'));
    });
  });
}
