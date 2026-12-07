import { expect, test, type Page } from '@playwright/test';
import { acceptDisclaimer, setProcessingYear } from './helpers';
// 時間のかかる正規表現ルールがあっても、取込画面は固まらずに表を出し、ほかの行は従来どおり分類する。
const CATASTROPHIC = '^(a+)+$';
const SLOW_ROW = `${'a'.repeat(40)}!`;

const CSV = [
  '"取引日","摘要","出金金額","入金金額","残高","メモ"',
  `"2026/03/03","${SLOW_ROW}","450","","",""`,
  '"2026/03/04","aaaa shop","500","","",""',
  '"2026/03/05","ordinary charge","600","","",""',
  '"2026/03/06","plain row","700","","",""',
].join('\n');

async function seed(page: Page): Promise<void> {
  await page.evaluate(
    async ({ catastrophic }) => {
      await new Promise<void>((resolve, reject) => {
        const req = indexedDB.open('aoiko');
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(['parserRules', 'vendors'], 'readwrite');
          const rules = tx.objectStore('parserRules');
          rules.put({
            id: 'e2e-catastrophic',
            matchType: 'regex',
            pattern: catastrophic,
            accountCode: '5200',
            priority: 20,
            hitCount: 0,
          });
          rules.put({
            id: 'e2e-ordinary',
            matchType: 'regex',
            pattern: '^ordinary',
            accountCode: '5110',
            priority: 15,
            hitCount: 0,
          });
          rules.put({
            id: 'e2e-includes',
            matchType: 'description-includes',
            pattern: 'aaaa',
            accountCode: '5150',
            priority: 10,
            hitCount: 0,
          });
          tx.objectStore('vendors').put({
            id: 'e2e-vendor',
            name: 'aaaa',
            defaultAccountCode: '5130',
          });
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
        req.onerror = () => reject(req.error);
      });
    },
    { catastrophic: CATASTROPHIC },
  );
}

test('時間のかかる正規表現ルールがあっても取込画面は応答し、ほかの行は分類される', async ({
  page,
  browserName,
}) => {
  await page.goto('/');
  await acceptDisclaimer(page);
  await setProcessingYear(page, 2026);
  await seed(page);
  await page.goto('/import');
  await page.locator('[name=importParser]').selectOption('sbi-shinsei');
  const started = Date.now();
  await page.locator('input[type=file][accept*=".csv"]').setInputFiles({
    name: 'regex-rules.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(CSV),
  });
  // 評価の間も主スレッドは塞がらない。
  const probe = Date.now();
  await page.evaluate(() => 1);
  expect(Date.now() - probe).toBeLessThan(1000);

  const counterpart = (i: number) => page.locator(`[name="import-${i}-counterpart"]`);
  await expect(counterpart(3)).toBeVisible({ timeout: 15_000 });
  expect(Date.now() - started).toBeLessThan(15_000);
  // 表が出た後も操作できる。
  const skip = page.locator('tbody tr').nth(3).locator('input[type=checkbox]').last();
  await skip.click();
  await expect(skip).toBeChecked();
  // ほかの行は従来どおり：上位の正規表現ルールで止まらない行は下位のルールへ、^ordinary は自分の科目へ。
  await expect(counterpart(1)).toHaveValue('5150');
  await expect(counterpart(2)).toHaveValue('5110');
  await expect(counterpart(3)).toHaveValue('');
  await expect(page.locator('tbody tr').nth(1)).toContainText('ルール');
  await expect(page.locator('tbody tr').nth(2)).toContainText('ルール');
  const warning = page.getByText(
    `正規表現のルール「${CATASTROPHIC}」の照合に時間がかかりすぎたため`,
  );
  if (browserName === 'webkit') {
    // JavaScriptCore は 1 回の照合に上限（matchLimit）があり、上限に達すると不一致として返す（従来からの挙動）。
    // その場合は watchdog より先に終わり、従来どおり下位の「内容に含む」ルールに落ちて警告は出ない。
    // 上限より先に watchdog が働けば、ほかのエンジンと同じく判定できなかった行になる。どちらも正しい結果として受け入れる。
    const fellThrough = (await counterpart(0).inputValue()) === '5150';
    test.info().annotations.push({
      type: 'webkit-outcome',
      description: fellThrough ? 'matchLimit で不一致（下位ルールへ）' : 'watchdog で判定できず',
    });
    if (fellThrough) {
      await expect(page.locator('tbody tr').nth(0)).toContainText('ルール');
      await expect(warning).toHaveCount(0);
      return;
    }
  }
  await expect(warning).toBeVisible();
  await expect(warning).toContainText('判定できなかった 1 件');
  await expect(counterpart(0)).toHaveValue('');
  await expect(page.locator('tbody tr').nth(0)).toContainText('ルール判定できず');
  await expect(page.getByText('正規表現のルールを実行できませんでした')).toHaveCount(0);
});
