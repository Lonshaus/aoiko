import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { acceptDisclaimer, setProcessingYear, useDetailedForm } from './helpers';
// UI でのデータ投入 → /reports → .xtx 書き出しまでを 1 本で通す。過去の回帰（exportYear のずれ・
// BS 欄の取り違え・リバースチャージの配線漏れ）は「unit は各自緑・繋ぐと壊れる」結合部分だったため、
// 出力フロー全体を通して .xtx 出力後の値・ファイル名・文書構造を確かめる。
// ドメイン計算そのものは Vitest（xtx.test.ts 等）で網羅済み。ここは統合のみ。
// JournalEntryForm へ 1 仕訳を UI 操作で投入する（journal.spec.ts と同じ操作パターン）。
async function addEntry(
  page: import('@playwright/test').Page,
  opts: {
    date: string;
    description: string;
    debitCode: string;
    creditCode: string;
    amount: string;
  },
): Promise<void> {
  await page.locator('input[type="date"]').first().fill(opts.date);
  await page.getByPlaceholder('例：電気代').fill(opts.description);
  // required は科目 select のみ。税区分・用途区分 select の増減に影響されず借方/貸方を特定できる。
  await page.locator('form select[required]').nth(0).selectOption(opts.debitCode);
  await page.getByPlaceholder('金額').nth(0).fill(opts.amount);
  await page.locator('form select[required]').nth(1).selectOption(opts.creditCode);
  await page.getByPlaceholder('金額').nth(1).fill(opts.amount);
  await page.getByRole('button', { name: /仕訳を追加/ }).click();
  await expect(page.getByText(opts.description).first()).toBeVisible({ timeout: 5000 });
}

test('UI で入力した仕訳が .xtx 出力に反映され、年・売上・経費・文書構造が一致する', async ({
  page,
}) => {
  await page.goto('/');
  await acceptDisclaimer(page);
  await setProcessingYear(page, 2026);
  await useDetailedForm(page);
  // 申告者情報（IT部で必須）が欠けると downloadXtx は lockError を出して中断する。ここは
  // 検証対象（仕訳→数字）ではない前提設定なので、UI を通さず設定テーブルへ直接入れる。
  await page.evaluate(async () => {
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open('aoiko');
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('settings', 'readwrite');
        const store = tx.objectStore('settings');
        const now = Date.now();
        const put = (key: string, value: string) => store.put({ key, value, updatedAt: now });
        put('userRiyoshaId', '1234567890123456');
        put('userFilerName', '青井 太郎');
        put('userFilerZip', '1800001');
        put('userFilerAddress', '東京都武蔵野市〇〇1-2-3');
        put('userZeimushoCode', '01101');
        put('userZeimushoName', '麹町');
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
  });
  // 売上 550,000（借方現金／貸方売上高）と経費の消耗品費 11,000（借方消耗品費／貸方現金）。
  // aoiko は税込経理で PL は仕訳金額をそのまま集計するため、.xtx 出力後の leaf は税抜換算されず
  // この金額がそのまま入る（xtx-mapping-koa020/210 の toKingaku は整数化のみ）。
  // 仕訳日は、処理年度の既定（2026 年）に含まれる固定日にする。
  const today = '2026-06-30';
  await addEntry(page, {
    date: today,
    description: 'e2e売上 550000',
    debitCode: '1110',
    creditCode: '4110',
    amount: '550000',
  });
  await addEntry(page, {
    date: today,
    description: 'e2e消耗品費 11000',
    debitCode: '5200',
    creditCode: '1110',
    amount: '11000',
  });

  await page.goto('/reports');
  const downloadButton = page.getByRole('button', { name: '.xtx を書き出す', exact: true });
  await expect(downloadButton).toBeVisible();

  const downloadPromise = page.waitForEvent('download');
  await downloadButton.click();
  const download = await downloadPromise;
  // ファイル名の年は処理年度（既定は 2026）と一致する（#169 exportYear のずれの回帰防止）。
  const processYear = 2026;
  expect(download.suggestedFilename()).toBe(`aoiko-${processYear}.xtx`);

  const path = await download.path();
  const xml = readFileSync(path, 'utf-8');
  // 整形式 XML（ブラウザの DOMParser で parsererror が出ない）。xtx.test.ts と同じ判定。
  const parseErrorCount = await page.evaluate((content) => {
    const doc = new DOMParser().parseFromString(content, 'text/xml');
    return doc.getElementsByTagName('parsererror').length;
  }, xml);
  expect(parseErrorCount).toBe(0);
  // 売上 550,000 が第一表（営業等の金額）と決算書 KOA210（売上（収入）金額）の leaf に入る。
  expect(xml).toContain('>550000<');
  // 経費の消耗品費 11,000 が KOA210 損益計算書の消耗品費の行に入る。
  expect(xml).toContain('>11000<');
  // 文書構造の要：手続 RKO0010・申告書 KOA020 と青色決算書 KOA210 の併載。
  expect(xml).toContain('<procedure_CD>RKO0010</procedure_CD>');
  expect(xml).toMatch(/<KOA020 VR="24\.0"/);
  expect(xml).toMatch(/<KOA210 VR="12\.0"/);
});
