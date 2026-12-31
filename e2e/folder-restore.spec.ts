import { expect, test, type Page } from '@playwright/test';
import { acceptDisclaimer } from './helpers';
// フォルダの選択（showDirectoryPicker）は Chromium 系のブラウザにしか無い。
test.skip(({ browserName }) => browserName !== 'chromium', 'フォルダの選択は Chromium 系専用');
// 帳簿を失った後は、保存先を選び直すと空のバックアップが一番新しくなる。
// フォルダの選択ダイアログは自動操作できないので、OPFS のフォルダを返すように差し替える。
function installFakeDirectoryPicker(): void {
  const w = window as unknown as { showDirectoryPicker: () => Promise<FileSystemDirectoryHandle> };
  w.showDirectoryPicker = async () =>
    (await navigator.storage.getDirectory()).getDirectoryHandle('SYNC', { create: true });
}

async function seedEntries(page: Page, count: number): Promise<void> {
  await page.evaluate(async (total) => {
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open('aoiko');
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(['journalEntries', 'journalLines'], 'readwrite');
        for (let i = 1; i <= total; i++) {
          tx.objectStore('journalEntries').put({
            id: `e${i}`,
            date: `2026-05-0${i}`,
            year: 2026,
            description: `テスト仕訳${i}`,
            source: 'manual',
            status: 'confirmed',
            createdAt: i,
            confirmedAt: i,
          });
          for (const [side, accountCode] of [
            ['debit', '5200'],
            ['credit', '1110'],
          ] as const) {
            tx.objectStore('journalLines').put({
              id: `e${i}-${side}`,
              entryId: `e${i}`,
              side,
              accountCode,
              amount: '100',
              amountIndexed: '00000000000100.00',
              taxRate: 0,
              taxIncluded: true,
              invoiceCompliant: false,
            });
          }
        }
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
  }, count);
}

async function entryCount(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const req = indexedDB.open('aoiko');
        req.onsuccess = () => {
          const db = req.result;
          const count = db.transaction('journalEntries').objectStore('journalEntries').count();
          count.onsuccess = () => {
            db.close();
            resolve(count.result);
          };
          count.onerror = () => reject(count.error);
        };
        req.onerror = () => reject(req.error);
      }),
  );
}

async function chooseFolder(page: Page): Promise<void> {
  await page.goto('/settings');
  await page.getByRole('button', { name: 'フォルダを選ぶ' }).click();
  // 選んだ直後の書き出しが終わるまで待つ。
  await expect(page.getByRole('button', { name: '今すぐバックアップ' })).toBeEnabled();
}

test('帳簿を失った後でも、仕訳のあるバックアップから復元できる', async ({ page }) => {
  await page.addInitScript(installFakeDirectoryPicker);
  await page.goto('/');
  await acceptDisclaimer(page);
  await seedEntries(page, 3);
  await chooseFolder(page);
  // 別の文書へ移って接続を閉じてから、端末のデータを消す。
  await page.goto('/THIRD_PARTY_LICENSES.txt');
  await page.evaluate(async () => {
    localStorage.clear();
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.deleteDatabase('aoiko');
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  });
  await page.goto('/');
  await acceptDisclaimer(page);
  // スナップショット名は秒単位なので、同じ秒のうちに書くと 1 つ前を上書きする。
  await page.waitForTimeout(1000);
  await chooseFolder(page);

  await page.getByRole('button', { name: '保存先フォルダから復元' }).click();
  const list = page.getByRole('combobox', { name: 'バックアップの日時' });
  await expect(page.getByText('仕訳 3 件', { exact: true })).toBeVisible();
  const names = await list
    .locator('option')
    .evaluateAll((options) => options.map((o) => (o as HTMLOptionElement).value));
  expect(names).toHaveLength(2);
  await expect(list).toHaveValue(names[1]!);

  await list.selectOption(names[0]!);
  await expect(page.getByText('仕訳 0 件', { exact: true })).toBeVisible();
  await list.selectOption(names[1]!);
  await expect(page.getByText('仕訳 3 件', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: '選んだ項目を置換して復元' }).click();
  await page.getByRole('button', { name: '置換して復元', exact: true }).click();
  await expect(page.getByText('テーブル / ')).toBeVisible();
  expect(await entryCount(page)).toBe(3);
});
