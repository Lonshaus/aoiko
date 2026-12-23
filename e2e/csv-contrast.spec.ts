import { expect, test, type Locator, type Page } from '@playwright/test';
import { acceptDisclaimer, contrast } from './helpers';
// ライトとダークの両方で、CSV の画面の色付きの文が地の色に対して 4.5:1 以上になる。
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

async function expectReadable(label: string, target: Locator): Promise<void> {
  await expect(target.first(), label).toBeVisible();
  // ダイアログが現れる途中は半透明なので、動きが終わってから測る
  await target.first().evaluate(async (el) => {
    const running = el.closest('[role="alertdialog"]')?.getAnimations() ?? [];
    await Promise.all(running.map((a) => a.finished));
  });
  const ratio = await contrast(target.first());
  test.info().annotations.push({ type: 'contrast', description: `${label} ${ratio.toFixed(2)}` });
  expect.soft(ratio, label).toBeGreaterThanOrEqual(4.5);
}

async function upload(page: Page, area: string, content: string | Buffer): Promise<void> {
  await page.locator(`${area}input[type="file"][accept*=".csv"]`).setInputFiles({
    name: 'sample.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(content),
  });
}

for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`${colorScheme} の配色`, () => {
    test.use({ colorScheme });

    test('免責の同意画面', async ({ page }) => {
      await page.goto('/');
      await expectReadable('免責の注意', page.locator('[role="dialog"] section > div > p').first());
    });

    test('編集画面の注意と問題の文', async ({ page }) => {
      await enableFormats(page);
      await seedFormats(page, [
        { id: customId(1), displayName: '自作の一', accountCode: '9999' },
        { id: customId(2), displayName: '自作の二', description: ['摘要', '無い列'] },
      ]);
      await openFormats(page);
      await page.locator(`[name="csvFormatEdit"][value="${customId(1)}"]`).click();
      const name = page.locator('[name="csvFormatDisplayName"]');
      await expectReadable('科目が無い注意', page.getByText('9999:', { exact: false }));
      await name.fill('PayPay（クレジット決済）');
      await name.fill('住信SBIネット銀行');
      await name.fill('自作の二');
      await expectReadable('自作と同じ名前の注意', page.locator('form p[role="status"]').first());
      const builtinName = await page.evaluate(async () => {
        const url = '/src/parsers/index.ts';
        const { BUILTIN_DEFINITIONS } = await import(/* @vite-ignore */ url);
        return BUILTIN_DEFINITIONS.get('paypay').displayName as string;
      });
      await name.fill(builtinName);
      await expectReadable(
        '組み込みと同じ名前の注意',
        page.locator('form p[role="status"]').first(),
      );
      await name.fill('');
      await expectReadable('欄の問題', page.locator('[id^="csvFormatProblem-"]'));
      await expectReadable('問題の件数', page.locator('form p[role="status"]').last());
      await upload(page, '#csvFormatSample ', Buffer.from([0x82, 0xa0, 0x82, 0xa2]));
      await expectReadable('見本を読めない文', page.locator('#csvFormatSample + p'));
      await page.locator('[name="csvFormatDiscard"]').click();
      await page.locator('[name="csvFormatDialogConfirm"]').click();
      await page.locator(`[name="csvFormatEdit"][value="${customId(2)}"]`).click();
      await upload(page, '#csvFormatSample ', IMPORT_CSV);
      await expectReadable('見本に無い列の注意', page.getByTestId('csv-format-preview-missing'));
      await expectReadable('削除の記号', page.locator('form button.text-destructive:enabled'));
    });

    test('読み込みの確認の注意', async ({ page }) => {
      await enableFormats(page);
      await openFormats(page);
      const definition = await page.evaluate(async () => {
        const url = '/src/parsers/index.ts';
        const { BUILTIN_DEFINITIONS } = await import(/* @vite-ignore */ url);
        return { ...BUILTIN_DEFINITIONS.get('paypay'), accountCode: '9999' };
      });
      await page.locator('#csvFormatImport input[type="file"]').setInputFiles({
        name: 'formats.json',
        mimeType: 'application/json',
        buffer: Buffer.from(
          JSON.stringify({ format: 'aoiko-csv-formats', version: 1, formats: [{ definition }] }),
        ),
      });
      const entry = page.getByTestId('csv-format-import-entries').locator('li').first();
      await expectReadable('同じ名前の印', entry.locator('.font-semibold'));
      await expectReadable('科目が無い印', entry.locator('span.text-destructive'));
    });

    test('削除の確認のボタンと、一覧の削除の文字', async ({ page }) => {
      await enableFormats(page);
      await seedFormats(page, [{ id: customId(1), displayName: '自作の一' }]);
      await openFormats(page);
      const remove = page.locator('[name="csvFormatDelete"]');
      await remove.hover();
      // 色の切り替えは少しかけて変わる
      await page.waitForTimeout(400);
      await expectReadable('削除の文字（重ねたとき）', remove);
      await remove.click();
      const confirm = page.locator('[name="csvFormatDialogConfirm"]');
      await page.mouse.move(0, 0);
      await page.waitForTimeout(400);
      await expectReadable('確認のボタン', confirm);
      await confirm.hover();
      await page.waitForTimeout(400);
      await expectReadable('確認のボタン（重ねたとき）', confirm);
      await page.mouse.move(0, 0);
      await confirm.focus();
      await page.waitForTimeout(400);
      await expectReadable('確認のボタン（選んだとき）', confirm);
    });

    test('編集画面の削除の記号に重ねたとき', async ({ page }) => {
      await enableFormats(page);
      await seedFormats(page, [
        {
          id: customId(1),
          displayName: '自作の一',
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
        },
      ]);
      await openFormats(page);
      await page.locator(`[name="csvFormatEdit"][value="${customId(1)}"]`).click();
      for (const selector of [
        'button[name="csvFormatDescriptionRemove"]',
        'button[name="csvFormatAmountSourceRemove"]',
        'button[name="csvFormatMemoPartRemove"]',
      ]) {
        const button = page.locator(`form ${selector}:enabled`).first();
        await button.hover();
        await expect
          .soft(button, selector)
          .toHaveCSS('text-decoration-line', 'underline', { timeout: 500 });
        await expectReadable(selector, button);
      }
    });

    test('主な操作のボタンに重ねたとき', async ({ page }) => {
      await enableFormats(page);
      await openFormats(page);
      const create = page.locator('[name="csvFormatNew"]');
      await create.hover();
      await page.waitForTimeout(400);
      await expectReadable('新規作成のボタン', create);
    });

    test('取込画面の注意と失敗の文', async ({ page }) => {
      await enableFormats(page);
      await seedFormats(page, [{ id: customId(1), displayName: '科目無し', accountCode: '9999' }]);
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
      await page.locator('a[href="/csv-formats"]').click();
      await page.goto('/import');
      await page.locator('[name="importParser"]').selectOption('sbi-shinsei');
      await upload(page, '', IMPORT_CSV);
      await expect(page.locator('[name="import-1-counterpart"]')).toBeVisible({ timeout: 15_000 });
      await expectReadable('判定できなかった印', page.getByText('ルール判定できず'));
      await expectReadable('未分類の件数', page.locator('span.text-xs', { hasText: '未' }).last());
      await expectReadable('読めない金額', page.locator('tbody span.text-destructive.text-xs'));
      await expectReadable('出金の金額', page.locator('tbody span.text-destructive:not(.text-xs)'));
      await page.goto('/import');
      await page.locator('[name="importParser"]').selectOption(customId(1));
      await upload(page, '', IMPORT_CSV);
      await expectReadable('科目が無い失敗', page.locator('[role="alert"].bg-destructive\\/10'));
    });
  });
}
