import { expect, test } from '@playwright/test';
import { acceptDisclaimer } from './helpers';
// 開業設定：開業費・転用資産を入力 → 確認 → 作成 → 仕訳一覧に反映されるまでのゴールデンパス。
// 未償却残高の計算式そのものは Vitest（business-opening.test.ts）で網羅済み、ここは UI フロー中心。
test('開業費・転用資産を登録 → 仕訳一覧に反映される', async ({ page }) => {
  await page.goto('/');
  await acceptDisclaimer(page);

  await page.goto('/opening-setup');
  // 開業日を固定し、未償却残高の期待値（255,180）を実行時刻に依存させない。
  const dateInputs = page.locator('input[type=date]');
  await dateInputs.nth(0).fill('2022-01-01');

  await page.getByPlaceholder('項目名（例：名刺作成）').fill('名刺作成');
  await page.getByPlaceholder('金額').first().fill('10000');
  await page.getByRole('button', { name: '追加' }).first().click();
  await expect(page.getByText('名刺作成')).toBeVisible();

  await page.getByPlaceholder('名前（例：MacBook Pro）').fill('パソコン');
  await page.getByTitle('購入日', { exact: true }).fill('2020-11-01');
  await page.getByPlaceholder('取得価額').fill('300000');
  await page.locator('input[name="convertedAssetUsefulLife"]').fill('4');
  await page.getByRole('button', { name: '追加' }).nth(1).click();
  await expect(page.getByText('私用期間の減価額 ¥44,820／開業時未償却残高 ¥255,180')).toBeVisible();

  await page.getByRole('button', { name: '確認画面へ' }).click();
  await expect(page.getByText('転用資産：1 件')).toBeVisible();

  await page.getByRole('button', { name: '作成する' }).click();
  await expect(page.getByText('開業時の仕訳・固定資産を作成しました。')).toBeVisible();

  await page.goto('/journal');
  await page.locator('input[type=number]').first().fill('2022');
  await page.locator('input[type=number]').first().press('Tab');
  await page.locator('select').first().selectOption({ label: '全月' });
  await expect(page.getByText('開業費計上（開業設定）')).toBeVisible();
  await expect(page.getByText('開業時資産計上（開業設定）')).toBeVisible();
  await expect(page.getByText('¥255,180').first()).toBeVisible();
});

test('開業日だけを保存すると、仕訳を作らず設定画面に開業日が出る', async ({ page }) => {
  await page.goto('/');
  await acceptDisclaimer(page);

  await page.goto('/opening-setup');
  await page.locator('input[name="jigyoStartDate"]').fill('2022-04-01');
  await page.getByRole('button', { name: '確認画面へ' }).click();
  await expect(page.getByText('日付だけを保存します。仕訳は作成しません')).toBeVisible();
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByText('開業日・廃業日を保存しました。')).toBeVisible();

  await page.getByRole('link', { name: '設定へ' }).click();
  await expect(page.getByText('2022 年：2022-04-01（設定値）')).toBeVisible();
});

const CROSS_YEAR_LABELS = [
  {
    locale: 'ja',
    preview: '確認画面へ',
    confirm: '作成する',
    done: '開業時の仕訳・固定資産を作成しました。',
  },
  {
    locale: 'en',
    preview: 'Review',
    confirm: 'Create',
    done: 'Opening entries and fixed assets have been created.',
  },
  {
    locale: 'zh-TW',
    preview: '前往確認畫面',
    confirm: '建立',
    done: '開業時的傳票與固定資產已經建立。',
  },
] as const;

for (const { locale, preview, confirm, done } of CROSS_YEAR_LABELS) {
  test(`${locale}: 別の年の開業仕訳を知らせるダイアログで、文とボタンが枠内に収まる`, async ({
    page,
  }) => {
    await page.addInitScript((l) => localStorage.setItem('PARAGLIDE_LOCALE', l), locale);
    await page.goto('/');
    await acceptDisclaimer(page);

    async function submitOpening(startDate: string): Promise<void> {
      await page.goto('/opening-setup');
      await page.locator('input[name="jigyoStartDate"]').fill(startDate);
      await page.locator('input[name="openingKeihiTitle"]').fill('x');
      await page.locator('input[name="openingKeihiAmount"]').fill('10000');
      await page.locator('input[name="openingKeihiAmount"]').press('Enter');
      await page.getByRole('button', { name: preview, exact: true }).click();
      await page.getByRole('button', { name: confirm, exact: true }).click();
    }

    await submitOpening('2022-01-01');
    await expect(page.getByText(done)).toBeVisible();
    await submitOpening('2024-04-01');
    const dialog = page.locator('[data-slot="alert-dialog-content"]');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('button')).toHaveCount(3);

    for (const width of [320, 375, 640, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await expect
        .poll(
          () =>
            dialog.evaluate((el) => {
              const frame = el.getBoundingClientRect();
              const problems: string[] = [];
              if (frame.left < -1 || frame.right > window.innerWidth + 1) {
                problems.push('dialog outside window');
              }
              const buttons = Array.from(el.querySelectorAll('button'));
              const parts = [
                el.querySelector('[data-slot="alert-dialog-title"]')!,
                el.querySelector('[data-slot="alert-dialog-description"]')!,
                ...buttons,
              ];
              parts.forEach((part, i) => {
                const rect = part.getBoundingClientRect();
                if (rect.left < frame.left - 1 || rect.right > frame.right + 1) {
                  problems.push(`part ${i} outside dialog`);
                }
              });
              buttons.forEach((button, i) => {
                if (
                  button.scrollWidth > button.clientWidth ||
                  button.scrollHeight > button.clientHeight
                ) {
                  problems.push(`button ${i} content overflows`);
                }
              });
              const rects = buttons
                .map((button) => button.getBoundingClientRect())
                .sort((a, b) => a.top - b.top);
              for (let i = 1; i < rects.length; i++) {
                if (rects[i]!.top < rects[i - 1]!.bottom - 1) {
                  problems.push('buttons overlap vertically');
                }
              }
              return problems;
            }),
          { message: `${width}px` },
        )
        .toEqual([]);
    }
  });
}
