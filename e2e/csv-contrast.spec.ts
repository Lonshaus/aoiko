import { expect, test, type Locator, type Page } from '@playwright/test';
import { acceptDisclaimer, contrast } from './helpers';
// ライトとダークの両方で、CSV の画面の色付きの文が地の色に対して 4.5:1 以上になる。
const SCHEMES = ['light', 'dark'] as const;
const CATASTROPHIC = '^(a+)+$';
const IMPORT_CSV = [
  '"取引日","摘要","出金金額","入金金額","残高","メモ"',
  `"2026/03/03","${'a'.repeat(40)}!","450","","",""`,
  '"2026/03/04","plain row","700","","",""',
  '"2026/03/05","huge row","100000000000000","","",""',
].join('\n');

interface Seed {
  id: string;
  displayName: string;
  accountCode?: string;
  description?: string[];
  amount?: unknown;
  memo?: unknown;
}

async function seedFormats(page: Page, seeds: Seed[]): Promise<void> {
  await page.evaluate(async (list) => {
    const dbUrl = '/src/db/db.ts';
    const parsersUrl = '/src/parsers/index.ts';
    const { db } = await import(/* @vite-ignore */ dbUrl);
    const { BUILTIN_DEFINITIONS } = await import(/* @vite-ignore */ parsersUrl);
    await db.csvFormats.bulkAdd(
      list.map(({ id, ...changes }) => ({
        id,
        definition: { ...structuredClone(BUILTIN_DEFINITIONS.get('sbi-shinsei')), ...changes },
        createdAt: 1,
        updatedAt: 1,
      })),
    );
  }, seeds);
}

function customId(n: number): string {
  return `custom-00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

async function enableFormats(page: Page): Promise<void> {
  await page.goto('/settings');
  await acceptDisclaimer(page);
  await page.locator('[name="customCsvFormatsEnabled"]').check();
}

async function openFormats(page: Page): Promise<void> {
  await page.locator('a[href="/csv-formats"]').click();
  await expect(page.locator('#csvFormatBuiltinList > li').first()).toBeVisible();
}

// 色が切り替わる途中を測らないように、動きを止める
async function disableMotion(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(
      '*, *::before, *::after { transition: none !important; animation: none !important; }',
    );
    document.adoptedStyleSheets = [sheet];
  });
}

async function expectReadable(label: string, target: Locator): Promise<void> {
  await expect(target.first(), label).toBeVisible();
  for (const colorScheme of SCHEMES) {
    await target.page().emulateMedia({ colorScheme });
    const name = `${colorScheme} ${label}`;
    const ratio = await contrast(target.first());
    test.info().annotations.push({ type: 'contrast', description: `${name} ${ratio.toFixed(2)}` });
    expect.soft(ratio, name).toBeGreaterThanOrEqual(4.5);
  }
}

async function builtinDisplayName(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const url = '/src/parsers/index.ts';
    const { BUILTIN_DEFINITIONS } = await import(/* @vite-ignore */ url);
    return BUILTIN_DEFINITIONS.get('paypay').displayName as string;
  });
}

async function setFormatsEnabled(page: Page, value: boolean): Promise<void> {
  await page.evaluate(async (next) => {
    const url = '/src/lib/settings.ts';
    const { setSetting } = await import(/* @vite-ignore */ url);
    await setSetting('customCsvFormatsEnabled', next);
  }, value);
}
// 上限を超えるファイルは実物を渡せないため、大きさだけを偽る
async function uploadTooLargeSample(page: Page): Promise<void> {
  await page.locator('#csvFormatSample input[type="file"]').evaluate((el: HTMLInputElement) => {
    const file = new File(['a'], 'large.csv');
    Object.defineProperty(file, 'size', { value: 60 * 1024 * 1024 });
    Object.defineProperty(el, 'files', { value: [file], configurable: true });
    el.dispatchEvent(new Event('change', { bubbles: true }));
    Reflect.deleteProperty(el, 'files');
  });
}

async function upload(page: Page, area: string, content: string | Buffer): Promise<void> {
  await page.locator(`${area}input[type="file"][accept*=".csv"]`).setInputFiles({
    name: 'sample.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(content),
  });
}

const LIST_FORMAT: Seed = {
  id: customId(3),
  displayName: '自作の三',
  description: ['摘要', 'メモ'],
  amount: {
    mode: 'signed',
    sources: [
      { column: '出金金額', defaultSide: 'credit' },
      { column: '入金金額', defaultSide: 'debit' },
    ],
  },
  memo: {
    parts: [
      { column: 'メモ', exclude: [] },
      { column: '摘要', exclude: [] },
    ],
    separator: ' / ',
  },
};

async function checkDisclaimer(page: Page): Promise<void> {
  await page.goto('/');
  await expectReadable('免責の注意', page.locator('[role="dialog"] section > div > p').first());
}
// 自作が 1 件も無いうちに書き出して、失敗の文を出す
async function checkList(page: Page): Promise<void> {
  await page.locator('[name="csvFormatExportAll"]').click();
  await expectReadable('一覧の失敗の文', page.locator('main [role="alert"]'));
  await seedFormats(page, [
    { id: customId(1), displayName: '自作の一', accountCode: '9999' },
    { id: customId(2), displayName: '自作の二', description: ['摘要', '無い列'] },
    LIST_FORMAT,
  ]);
  await page.locator(`[name="csvFormatDuplicate"][value="${customId(1)}"]`).click();
  await expectReadable('一覧の結果の文', page.locator('main [role="status"]'));
  const create = page.locator('[name="csvFormatNew"]');
  await create.hover();
  await expectReadable('新規作成のボタン（重ねたとき）', create);
  const remove = page.locator(`[name="csvFormatDelete"][value="${customId(3)}"]`);
  await remove.hover();
  await expectReadable('削除の文字（重ねたとき）', remove);
  await remove.click();
  const confirm = page.locator('[name="csvFormatDialogConfirm"]');
  // 動きを止める指定が効かないと途中の色を測るため、切り替えに時間をかけるボタンで確かめる
  await expect(confirm).toHaveCSS('transition-duration', '0s');
  await page.mouse.move(0, 0);
  await expectReadable('確認のボタン', confirm);
  await confirm.hover();
  await expectReadable('確認のボタン（重ねたとき）', confirm);
  await page.mouse.move(0, 0);
  await confirm.focus();
  await expectReadable('確認のボタン（選んだとき）', confirm);
  await page.locator('[name="csvFormatDialogCancel"]').click();
  await expect(confirm).toHaveCount(0);
}

async function checkRemoveButtons(page: Page): Promise<void> {
  await page.locator(`[name="csvFormatEdit"][value="${customId(3)}"]`).click();
  for (const selector of [
    'button[name="csvFormatDescriptionRemove"]',
    'button[name="csvFormatAmountSourceRemove"]',
    'button[name="csvFormatMemoPartRemove"]',
  ]) {
    const button = page.locator(`form ${selector}:enabled`).first();
    await page.mouse.move(0, 0);
    await expectReadable(selector, button);
    await button.hover();
    for (const colorScheme of SCHEMES) {
      await page.emulateMedia({ colorScheme });
      await expect
        .soft(button, `${colorScheme} ${selector}`)
        .toHaveCSS('text-decoration-line', 'underline', { timeout: 500 });
    }
    await expectReadable(`${selector}（重ねたとき）`, button);
  }
  await page.mouse.move(0, 0);
  await page.locator('[name="csvFormatDiscard"]').click();
}

async function checkEditorMessages(page: Page): Promise<void> {
  await page.locator(`[name="csvFormatEdit"][value="${customId(1)}"]`).click();
  const name = page.locator('[name="csvFormatDisplayName"]');
  const nameStatus = page.locator('form p[role="status"]').first();
  await expectReadable('科目が無い注意', page.getByText('9999:', { exact: false }));
  await name.fill('自作の二');
  await expectReadable('自作と同じ名前の注意', nameStatus);
  await name.fill(await builtinDisplayName(page));
  await expectReadable('組み込みと同じ名前の注意', nameStatus);
  await name.fill('');
  await expectReadable('欄の問題', page.locator('[id^="csvFormatProblem-displayName"]'));
  await expectReadable('問題の件数', page.locator('form p[role="status"]').last());
  await name.fill('自作の一');
  await page.locator('[name="csvFormatDescriptionAdd"]').click();
  await expectReadable('一覧の欄の問題', page.locator('[id^="csvFormatProblem-description_"]'));
  await page.locator('[name="csvFormatDescriptionRemove"]').last().click();
  await upload(page, '#csvFormatSample ', Buffer.from([0x82, 0xa0, 0x82, 0xa2]));
  await expectReadable('見本を読めない文', page.locator('#csvFormatSample + p'));
  await uploadTooLargeSample(page);
  await expectReadable('見本が大きすぎる文', page.locator('#csvFormatSample + p'));
  await upload(page, '#csvFormatSample ', '年月日,内容,金額\n2026/04/01,店,100');
  await expectReadable('読み取りの失敗の文', page.getByTestId('csv-format-preview-error'));
  // 列の位置で読む形式で、列の数を列の名前より多くすると、一覧そのものに問題が出る
  await page.locator('[name="csvFormatHeaderMode"][value="none"]').check();
  await page.locator('[name="csvFormatMinColumns"]').fill('50');
  await expectReadable(
    '一覧そのものの問題',
    page.locator('[id^="csvFormatProblem-header_columnNames-"]'),
  );
  await page.locator('[name="csvFormatDiscard"]').click();
  await page.locator('[name="csvFormatDialogConfirm"]').click();
  await page.locator(`[name="csvFormatEdit"][value="${customId(2)}"]`).click();
  await upload(page, '#csvFormatSample ', IMPORT_CSV);
  await expectReadable('見本に無い列の注意', page.getByTestId('csv-format-preview-missing'));
  // 編集中に機能がオフになってから保存すると、案内の画面に結果の文が出る
  await name.fill('自作の二の改');
  await setFormatsEnabled(page, false);
  await expect(page.locator('#csvFormatsKeptWhileOff')).toBeVisible();
  await page.locator('[name="csvFormatSave"]').click();
  await expect(page.locator('#csvFormatsDisabled')).toBeVisible();
  await expectReadable('オフの案内に出る結果の文', page.locator('main [role="status"]'));
  await setFormatsEnabled(page, true);
  await expect(page.locator('#csvFormatBuiltinList')).toBeVisible();
}

async function checkImportDialog(page: Page): Promise<void> {
  const definition = await page.evaluate(async () => {
    const url = '/src/parsers/index.ts';
    const { BUILTIN_DEFINITIONS } = await import(/* @vite-ignore */ url);
    return { ...BUILTIN_DEFINITIONS.get('paypay'), accountCode: '9999' };
  });
  const formats = [{ definition }, { definition: { ...definition, displayName: '自作の一' } }];
  await page.locator('#csvFormatImport input[type="file"]').setInputFiles({
    name: 'formats.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 'aoiko-csv-formats', version: 1, formats })),
  });
  const entries = page.getByTestId('csv-format-import-entries').locator('li');
  await expectReadable('組み込みと同じ名前の印', entries.first().locator('.font-semibold'));
  await expectReadable('自作と同じ名前の印', entries.nth(1).locator('.font-semibold'));
  await expectReadable('科目が無い印', entries.first().locator('span.text-destructive'));
  await page.locator('[name="csvFormatImportCancel"]').click();
}

async function checkImportPage(page: Page): Promise<void> {
  await page.evaluate(async (pattern) => {
    const url = '/src/db/db.ts';
    const { db } = await import(/* @vite-ignore */ url);
    await db.parserRules.put({
      id: 'slow',
      matchType: 'regex',
      pattern,
      accountCode: '5200',
      priority: 20,
      hitCount: 0,
    });
  }, CATASTROPHIC);
  const failure = page.locator('[role="alert"].bg-destructive\\/10');
  await page.goto('/import');
  await page.locator('[name="importParser"]').selectOption('sbi-shinsei');
  await upload(page, '', IMPORT_CSV);
  await expect(page.locator('[name="import-1-counterpart"]')).toBeVisible({ timeout: 15_000 });
  await expectReadable('判定できなかった印', page.getByText('ルール判定できず'));
  await expectReadable('未分類の件数', page.locator('span.text-xs', { hasText: '未' }).last());
  await expectReadable('読めない金額', page.locator('tbody span.text-destructive.text-xs'));
  await expectReadable('出金の金額', page.locator('tbody span.text-destructive:not(.text-xs)'));
  await page.goto('/import');
  await page.locator('[name="importParser"]').selectOption('sbi-shinsei');
  await upload(page, '', '年月日,内容,金額\n2026/04/01,店,100');
  await expectReadable('読み込みの失敗', failure);
  await page.goto('/import');
  await page.locator('[name="importParser"]').selectOption(customId(1));
  await upload(page, '', IMPORT_CSV);
  await expectReadable('科目が無い失敗', failure);
}
// 保存できる件数の上限まで足してから、新規作成を保存する
async function checkSaveError(page: Page): Promise<void> {
  await seedFormats(
    page,
    Array.from({ length: 200 }, (_, i) => ({ id: customId(i + 100), displayName: `詰め物${i}` })),
  );
  await page.goto('/csv-formats');
  await page.locator('#csvFormatNewBase').selectOption('mufg');
  await page.locator('[name="csvFormatNew"]').click();
  await page.locator('[name="csvFormatSave"]').click();
  await expectReadable('保存の失敗の文', page.locator('form [role="alert"]'));
}

test.skip(
  ({ browserName }) => browserName !== 'chromium',
  'コントラスト比はブラウザで変わらないため、1 つだけで測る',
);

test('ライトとダークの両方で、色の付いた文とボタンが読める濃さになる', async ({ page }) => {
  // 全部の画面を 1 つのテストで順に回るため、既定の時間では足りないことがある
  test.setTimeout(60_000);
  await disableMotion(page);
  await checkDisclaimer(page);
  await enableFormats(page);
  await openFormats(page);
  await checkList(page);
  await checkRemoveButtons(page);
  await checkEditorMessages(page);
  await checkImportDialog(page);
  await checkImportPage(page);
  await checkSaveError(page);
});
