import { expect, test, type Locator, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { m } from '../src/paraglide/messages.js';
import { acceptDisclaimer, setProcessingYear, useDetailedForm } from './helpers';
// 科目の欄の横の検索を、実際のブラウザのダイアログとフォーカスで確かめる。

const finder = (page: Page): Locator => page.getByRole('dialog', { name: /勘定科目を探す/ });

async function start(page: Page): Promise<void> {
  await page.goto('/');
  await acceptDisclaimer(page);
  await setProcessingYear(page, 2026);
  await useDetailedForm(page);
}
async function pickByName(dialog: Locator, query: string, account: string): Promise<void> {
  await dialog.locator('[name="accountFinderSearch"]').fill(query);
  await dialog
    .getByRole('list')
    .getByRole('button', { name: new RegExp(account) })
    .first()
    .press('Enter');
}
// 枠の右端より外へ出た部品と、ページの横の余りを返す
async function overflowing(root: Locator): Promise<string[]> {
  return root.evaluate((el) => {
    const right = el.getBoundingClientRect().right + 0.5;
    const page = document.documentElement;
    const over = page.scrollWidth - page.clientWidth;
    const outside = Array.from(el.querySelectorAll('input:not(.sr-only), select, button, span, p'))
      .filter((c) => !c.closest('.scroll-x'))
      .filter((c) => c.getBoundingClientRect().width > 1 && c.getBoundingClientRect().right > right)
      .map((c) => c.getAttribute('name') ?? c.textContent!.trim().slice(0, 30));
    return over > 0 ? [`page +${over}`, ...outside] : outside;
  });
}

test('キーボードだけで科目を選べて、閉じると開いたボタンに戻る', async ({ page }) => {
  await start(page);
  const opener = page.getByRole('button', { name: '科目を探す：借方' });
  await opener.press('Enter');
  const dialog = finder(page);
  await expect(dialog.locator('[name="accountFinderSearch"]')).toBeFocused();
  await pickByName(dialog, '交際費', '接待交際費');
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
  await expect(page.locator('[name="debit-account-0"]')).toHaveValue('5170');

  await opener.press('Enter');
  await page.keyboard.press('Escape');
  await expect(finder(page)).toHaveCount(0);
  await expect(opener).toBeFocused();
});

test('非表示の科目を選ぶと、欄に出て、そのまま仕訳を追加できる', async ({ page }) => {
  await start(page);
  const select = page.locator('[name="debit-account-0"]');
  await expect(select.locator('option[value="5270"]')).toHaveCount(0);
  await page.getByRole('button', { name: '科目を探す：借方' }).press('Enter');
  await pickByName(finder(page), '外注', '外注工賃');
  await page.getByRole('button', { name: '科目を探す：貸方' }).press('Enter');
  await pickByName(finder(page), '普通預金', '普通預金');
  await expect(select).toHaveValue('5240');
  await expect(page.locator('[name="credit-account-0"]')).toHaveValue('1130');
  await page.locator('[name="debit-amount-0"]').fill('5000');
  await page.locator('[name="entryDescription"]').fill('検索で選んだ仕訳');
  await page.getByRole('button', { name: /仕訳を追加/ }).press('Enter');
  await expect(page.locator('[name="entryDescription"]')).toHaveValue('');
});

test('よく使う項目の登録の上で開き、Escape は検索だけを閉じる', async ({ page }) => {
  await start(page);
  await page.locator('[name="debit-account-0"]').selectOption('5200');
  await page.locator('[name="credit-account-0"]').selectOption('1110');
  await page.locator('[name="debit-amount-0"]').fill('500');
  await page.locator('[name="entryDescription"]').fill('文房具');
  await page.getByRole('button', { name: /仕訳を追加/ }).press('Enter');
  await expect(page.locator('[name="entryDescription"]')).toHaveValue('');
  await page.goto('/journal');
  await page.getByText('文房具').first().click();
  await page.getByRole('button', { name: 'よく使う項目に登録' }).press('Enter');
  const save = page.getByRole('alertdialog');
  await expect(save).toBeVisible();

  const opener = save.getByRole('button', { name: '科目を探す：勘定科目' });
  await opener.press('Enter');
  await expect(finder(page).locator('[name="accountFinderSearch"]')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(finder(page)).toHaveCount(0);
  await expect(save).toBeVisible();
  await expect(opener).toBeFocused();

  await opener.press('Enter');
  await pickByName(finder(page), '通信', '通信費');
  await expect(save.locator('[name="frequentItemAccount"]')).toHaveValue('5150');
  await expect(save).toBeVisible();
});

for (const locale of ['ja', 'en', 'zh-TW'] as const) {
  for (const width of [320, 1280]) {
    test(`${locale} ${width}px: 検索のある欄とダイアログが横にはみ出さない`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.addInitScript((l) => localStorage.setItem('PARAGLIDE_LOCALE', l), locale);
      await start(page);
      await expect(page.locator('html')).toHaveAttribute('lang', locale);
      const main = page.locator('main');
      expect(await overflowing(main)).toEqual([]);

      const field = m.journal_side_debit({}, { locale });
      await page
        .getByRole('button', { name: m.account_finder_open({ field }, { locale }) })
        .press('Enter');
      const dialog = page.getByRole('dialog', { name: m.account_finder_title({}, { locale }) });
      await dialog
        .getByRole('button', { name: m.simple_search_list_open({}, { locale }) })
        .press('Enter');
      expect(await overflowing(dialog)).toEqual([]);
      const computer = locale === 'ja' ? 'パソコン' : locale === 'en' ? 'computer' : '電腦';
      await dialog.locator('[name="accountFinderSearch"]').fill(computer);
      await dialog.getByRole('list').first().getByRole('button').first().press('Enter');
      expect(await overflowing(dialog)).toEqual([]);
      await page.keyboard.press('Escape');

      await page.goto('/settings');
      await expect(page.locator('[name="subAccountParent"]')).toBeAttached();
      for (const name of [
        'subAccountParent',
        'vendorDefaultAccount',
        'ruleAccount',
        'homeOfficeAccount',
        'frequentItemAccount',
        'frequentItemPayment',
      ]) {
        const select = page.locator(`[name="${name}"]`);
        const section = page.locator('section').filter({ has: select });
        await select.scrollIntoViewIfNeeded();
        expect(await overflowing(section.last())).toEqual([]);
      }

      await page.goto('/import');
      await page.locator('[name=importParser]').selectOption('sbi-shinsei');
      await page
        .locator('input[type=file][accept*=".csv"]')
        .setInputFiles(
          fileURLToPath(new URL('../src/parsers/fixtures/sbi-shinsei-sample.csv', import.meta.url)),
        );
      await expect(page.locator('[name="import-0-counterpart"]')).toBeVisible();
      expect(await overflowing(main)).toEqual([]);
      // 行の中で、検索のボタンが列からはみ出さない
      const spill = await page.locator('[name="import-0-counterpart"]').evaluate((el) => {
        const cell = el.closest('td')!;
        const button = cell.querySelector('button')!;
        return button.getBoundingClientRect().right - cell.getBoundingClientRect().right;
      });
      expect(spill).toBeLessThanOrEqual(0);
    });
  }
}
