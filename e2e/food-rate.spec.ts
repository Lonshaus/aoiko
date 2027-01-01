import { expect, test, type Page } from '@playwright/test';
import { acceptDisclaimer, setProcessingYear } from './helpers';

async function addEntry(
  page: Page,
  entry: { date: string; description: string; amount: string; debit: string; credit: string },
  taxedSide: 'debit' | 'credit',
): Promise<void> {
  await page.locator('input[name="entryDate"]').fill(entry.date);
  await page.getByPlaceholder('例：電気代').fill(entry.description);
  await page.locator('form select[required]').nth(0).selectOption(entry.debit);
  await page.locator('form select[required]').nth(1).selectOption(entry.credit);
  await page.getByPlaceholder('金額').nth(0).fill(entry.amount);
  await page.locator(`select[name="${taxedSide}-tax-rate-0"]`).selectOption('0.01');
  await page.getByRole('button', { name: /仕訳を追加/ }).click();
  await expect(page.getByText(entry.description).first()).toBeVisible({ timeout: 5000 });
}

test('2027 年 5 月の 1% の売上げと仕入れ、1% と 10% の請求書がレポートの消費税に入る', async ({
  page,
}) => {
  await page.goto('/');
  await acceptDisclaimer(page);
  await setProcessingYear(page, 2027);

  await addEntry(
    page,
    {
      date: '2027-05-10',
      description: '弁当の売上 e2e',
      amount: '1010000',
      debit: '1130',
      credit: '4110',
    },
    'credit',
  );
  await addEntry(
    page,
    {
      date: '2027-05-11',
      description: '食品の仕入 e2e',
      amount: '404000',
      debit: '5200',
      credit: '1130',
    },
    'debit',
  );

  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('aoiko');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction('vendors', 'readwrite');
          tx.objectStore('vendors').put({ id: 'vendor-e2e', name: '取引先' });
          tx.oncomplete = () => {
            open.result.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
  );

  await page.goto('/invoices');
  await page.getByRole('button', { name: '新規作成' }).click();
  await page.locator('select[name="invoiceVendor"]').selectOption('vendor-e2e');
  await page.locator('input[name="invoiceDate"]').fill('2027-05-20');
  await page.getByRole('button', { name: '＋ 明細を追加' }).click();
  const names = page.locator('input[name$="-title"]');
  const prices = page.locator('input[name$="-tanka"]');
  await names.nth(0).fill('弁当');
  await prices.nth(0).fill('1000');
  await page.locator('select[name$="-tax-rate"]').nth(0).selectOption('0.01');
  await names.nth(1).fill('容器');
  await prices.nth(1).fill('1000');
  await page.getByRole('button', { name: '発行する' }).click();
  await expect(page.getByRole('button', { name: '印刷' })).toBeVisible({ timeout: 5000 });

  await page.evaluate(() => {
    window.print = () => {};
  });
  await page.getByRole('button', { name: '印刷' }).click();
  await expect(page.getByText('※は軽減税率（1%）の対象品目')).toBeAttached();

  await page.goto('/reports');
  // 1% の課税標準額 1,001,000 と 10% の 1,000
  await expect(page.getByText('¥1,002,000').first()).toBeVisible({ timeout: 10_000 });
  // 本則課税の申告書相当額：国税 5,700 と地方 1,600
  const general = page.getByRole('row').filter({ hasText: '本則課税' }).first();
  await expect(general).toContainText('¥7,300');
});
