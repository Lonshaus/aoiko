import { expect, test, type Page } from '@playwright/test';
import { acceptDisclaimer, setProcessingYear } from './helpers';

async function storedYears(page: Page): Promise<{ deductions: number[]; entries: string[] }> {
  return page.evaluate(async () => {
    const read = <T>(req: IDBRequest<T>): Promise<T> =>
      new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    const db = await read(indexedDB.open('aoiko'));
    const tx = db.transaction(['personalDeductions', 'journalEntries']);
    const [deductions, entries] = await Promise.all([
      read(tx.objectStore('personalDeductions').getAllKeys()),
      read(tx.objectStore('journalEntries').getAll() as IDBRequest<{ date: string }[]>),
    ]);
    db.close();
    return { deductions: deductions.map(Number), entries: entries.map((e) => e.date) };
  });
}
// 2026 年分を翌年の 1 月に作業する。アドレスから直接開いた画面でも、処理年度に保存されること。
test('処理年度 2026 を 2027 年 1 月に開くと、所得控除も減価償却も 2026 年に入る', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date('2027-01-15T12:00:00'));
  await page.goto('/');
  await acceptDisclaimer(page);
  await setProcessingYear(page, 2026);

  await page.goto('/income-deductions');
  await expect(page.locator('[name=deductionNen]')).toHaveValue('2026');
  await page.locator('[name=socialInsurancePaid]').fill('120000');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByText('保存しました')).toBeVisible();

  await page.goto('/settings');
  await expect(page.locator('[name=depreciationTargetNen]')).toHaveValue('2026');
  await page.locator('[name=assetTitle]').fill('テスト機材');
  await page.locator('[name=assetAcquisitionDate]').fill('2026-04-01');
  await page.locator('[name=assetAcquisitionCost]').fill('600000');
  await page
    .locator('form')
    .filter({ has: page.locator('[name=assetTitle]') })
    .getByRole('button', { name: '追加' })
    .click();
  await page.getByRole('button', { name: '減価償却仕訳を生成' }).click();

  await expect
    .poll(() => storedYears(page))
    .toEqual({ deductions: [2026], entries: ['2026-12-31'] });
});
