import { expect, test, type Locator, type Page } from '@playwright/test';
import { acceptDisclaimer, setProcessingYear } from './helpers';
// 業種で科目の表示を変え、よく使う項目を登録して記帳するまで。

test('業種を選んで適用し、項目を登録して記帳する', async ({ page }) => {
  await page.goto('/');
  await acceptDisclaimer(page);
  await setProcessingYear(page, 2026);
  const debit = page.locator('select[name="debit-account-0"]');
  await expect(debit.locator('option[value="5200"]')).toHaveCount(1);
  await expect(debit.locator('option[value="1530"]')).toHaveCount(0);

  await page.getByRole('link', { name: '勘定科目の設定を開く' }).click();
  await page.locator('[name="profileIndustry-design"]').check();
  await page.getByRole('button', { name: '変更を確認' }).click();
  await expect(page.getByTestId('account-profile-appear')).toContainText('1530 開業費');
  await page.getByRole('button', { name: '適用' }).click();
  await expect(page.getByText('保存しました。')).toBeVisible();

  const form = page.getByTestId('frequent-item-form');
  await form.locator('[name="frequentItemName"]').fill('開業前の名刺代');
  for (const [name, value] of [
    ['frequentItemAccount', '1530'],
    ['frequentItemPayment', '1110'],
  ] as const) {
    const select = form.locator(`select[name="${name}"]`);
    // 科目の選択肢は開くまで作られない（AccountSelect）。
    await select.focus();
    await select.selectOption(value);
  }
  await form.locator('[name="frequentItemAmount"]').fill('3000');
  await form.getByRole('button', { name: '追加' }).click();
  await expect(page.getByText('1530 開業費 / 1110 現金')).toBeVisible();

  await page.goto('/');
  await expect(debit.locator('option[value="1530"]')).toHaveCount(1);
  await page.locator('[name="frequentItem"]').selectOption({ label: '開業前の名刺代' });
  await expect(debit).toHaveValue('1530');
  await expect(page.locator('select[name="credit-account-0"]')).toHaveValue('1110');
  await page.locator('input[type="date"]').first().fill('2026-06-30');
  await page.getByRole('button', { name: /仕訳を追加/ }).click();
  await expect(page.getByText('開業前の名刺代').last()).toBeVisible();
  await expect(debit).toHaveValue('');

  await page.reload();
  await expect(page.getByText('開業前の名刺代').last()).toBeVisible();
  await expect(debit.locator('option[value="1530"]')).toHaveCount(1);
});

async function seed(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('aoiko');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const stores = ['frequentItems', 'journalEntries', 'journalLines', 'settings'];
          const tx = open.result.transaction(stores, 'readwrite');
          const date = `2026-${String(new Date().getMonth() + 1).padStart(2, '0')}-15`;
          tx.objectStore('settings').put({ key: 'currentYear', value: 2026, updatedAt: 1 });
          tx.objectStore('frequentItems').put({
            id: 'long',
            name: 'とても長い項目名'.repeat(7),
            accountCode: '5810',
            paymentAccountCode: '1130',
            taxRate: 0.1,
            amount: '99999999999999',
            createdAt: 1,
            updatedAt: 1,
          });
          tx.objectStore('journalEntries').put({
            id: 'e1',
            date,
            year: 2026,
            description: '横幅の確認',
            status: 'confirmed',
            source: 'manual',
            createdAt: 1,
            confirmedAt: 1,
          });
          for (const [side, accountCode] of [
            ['debit', '5260'],
            ['credit', '1130'],
          ]) {
            tx.objectStore('journalLines').put({
              id: side,
              entryId: 'e1',
              side,
              accountCode,
              subAccountId: side === 'credit' ? 's1' : undefined,
              amount: '99999999999999',
              amountIndexed: '99999999999999.00',
              taxRate: 0,
              taxIncluded: true,
              invoiceCompliant: false,
            });
          }
          tx.oncomplete = () => {
            open.result.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
  );
  await page.reload();
}
// 右端が枠より外へ出ている部品を返す。
async function overflowing(container: Locator): Promise<string[]> {
  return container.evaluate((root) => {
    const right = root.getBoundingClientRect().right + 0.5;
    const outside = Array.from(
      root.querySelectorAll('input, select, button, label, li, p, fieldset, a'),
    )
      .filter((el) => el.getBoundingClientRect().right > right)
      .map((el) => el.getAttribute('name') ?? el.textContent?.trim().slice(0, 20) ?? el.tagName);
    if (root.scrollWidth > root.clientWidth) {
      outside.push(`scrollWidth ${root.scrollWidth} > ${root.clientWidth}`);
    }
    return outside;
  });
}

async function pageOverflow(page: Page): Promise<number> {
  return page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
}

for (const locale of ['ja', 'en', 'zh-TW']) {
  for (const width of [320, 1280]) {
    test(`${locale} ${width}px: 追加した画面が横にはみ出さない`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.addInitScript((l) => localStorage.setItem('PARAGLIDE_LOCALE', l), locale);
      await page.goto('/');
      await acceptDisclaimer(page);
      await expect(page.locator('html')).toHaveAttribute('lang', locale);
      await seed(page);

      await page.locator('[name="frequentItem"]').selectOption('long');
      await expect(page.locator('select[name="debit-account-0"]')).toHaveValue('5810');
      const entryForm = page.locator('form').filter({ has: page.locator('[name="entryDate"]') });
      expect(await overflowing(entryForm)).toEqual([]);

      await page.goto('/settings');
      const profile = page.getByTestId('account-profile');
      for (const industry of ['it', 'retail', 'food']) {
        await profile.locator(`[name="profileIndustry-${industry}"]`).check();
      }
      await profile.locator('[name="profileQuestion-loans"][value="no"]').check();
      await profile.locator('[name="profileQuestion-bills"][value="yes"]').check();
      await profile.locator('button').first().click();
      await expect(profile.getByTestId('account-profile-preview')).toBeVisible();
      expect(await overflowing(profile)).toEqual([]);
      const itemForm = page.getByTestId('frequent-item-form');
      const items = page.locator('section').filter({ has: itemForm });
      await expect(items.locator('li')).toHaveCount(1);
      expect(await overflowing(items)).toEqual([]);
      expect(await pageOverflow(page)).toBeLessThanOrEqual(0);

      await page.goto('/journal');
      await page.getByRole('cell', { name: '横幅の確認' }).click();
      // 展開した行の中で「よく使う項目に登録」はこのボタンだけ
      await page.locator('tbody button.border:not(.text-destructive)').last().click();
      const dialog = page.getByRole('alertdialog');
      await expect(dialog).toBeVisible();
      await dialog.locator('[name="frequentItemUseAmount"]').check();
      expect(await overflowing(dialog)).toEqual([]);
      const box = (await dialog.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
    });
  }
}
