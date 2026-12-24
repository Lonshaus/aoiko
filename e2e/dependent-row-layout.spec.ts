import { expect, test } from '@playwright/test';
import { m } from '../src/paraglide/messages.js';
import { acceptDisclaimer } from './helpers';

const LOCALES = ['ja', 'en', 'zh-TW'] as const;
const WIDTHS = [390, 768, 1280];

for (const locale of LOCALES) {
  for (const width of WIDTHS) {
    test(`${locale} ${width}px: 扶養親族の行の部品が行の中に収まる`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.addInitScript((l) => localStorage.setItem('PARAGLIDE_LOCALE', l), locale);
      await page.goto('/');
      await acceptDisclaimer(page);
      await page.goto('/income-deductions');
      await expect(page.locator('html')).toHaveAttribute('lang', locale);
      // 同じ文言の追加ボタンが並ぶため、見出しと同じ行のボタンを押す。
      await page
        .getByRole('heading', {
          name: m.income_deductions_dependents_title({}, { locale }),
          exact: true,
        })
        .locator('..')
        .getByRole('button', { name: m.income_deductions_dependent_add({}, { locale }) })
        .click();
      const row = page.locator('div.grid', { has: page.locator('input[name$="-claimedByOther"]') });
      await expect(row).toHaveCount(1);
      const overflows = await row.evaluate((el) => {
        const right = el.getBoundingClientRect().right;
        return Array.from(el.querySelectorAll('input, select, button, label'))
          .map((c) => ({
            text: c.getAttribute('name') ?? c.textContent!.trim(),
            over: Math.round(c.getBoundingClientRect().right - right),
          }))
          .filter((c) => c.over > 0);
      });
      expect(overflows).toEqual([]);
    });
  }
}
