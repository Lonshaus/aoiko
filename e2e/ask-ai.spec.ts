import { expect, test, type Locator, type Page, type Request } from '@playwright/test';
import { m } from '../src/paraglide/messages.js';
import { acceptDisclaimer, setProcessingYear } from './helpers';
// 「AI に候補を聞く」。宛先への通信はすべてここで受け止め、外へは出さない。
const HOST = 'generativelanguage.googleapis.com';
const QUERY = 'ヌイグルミ QZ1';

async function interceptAi(page: Page): Promise<Request[]> {
  const requests: Request[] = [];
  await page.route(`https://${HOST}/**`, (route) => {
    requests.push(route.request());
    return route.fulfill({
      json: { candidates: [{ content: { parts: [{ text: '{"accounts":["5200","5170"]}' }] } }] },
    });
  });
  return requests;
}
async function configureAi(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('aoiko');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction('settings', 'readwrite');
          for (const [key, value] of [
            ['aiEngine', 'gemini'],
            ['geminiApiKey', 'e2e-dummy-key'],
            ['geminiModel', 'gemini-2.5-flash'],
          ]) {
            tx.objectStore('settings').put({ key, value, updatedAt: Date.now() });
          }
          tx.onerror = () => reject(tx.error);
          tx.oncomplete = () => {
            open.result.close();
            resolve();
          };
        };
      }),
  );
}
async function overflow(root: Locator): Promise<number> {
  return root.evaluate((el) => el.scrollWidth - el.clientWidth);
}

for (const locale of ['ja', 'en', 'zh-TW'] as const) {
  for (const width of [320, 1280]) {
    test(`${locale} ${width}px: 確認してから 1 回だけ送り、候補を選ぶと科目が決まる`, async ({
      page,
    }) => {
      const requests = await interceptAi(page);
      await page.setViewportSize({ width, height: 900 });
      await page.addInitScript((l) => localStorage.setItem('PARAGLIDE_LOCALE', l), locale);
      await page.goto('/');
      await acceptDisclaimer(page);
      await configureAi(page);
      await setProcessingYear(page, 2026);
      const form = page.getByTestId('simple-entry-form');
      await expect(form).toBeVisible();
      if (width === 320) {
        await form.getByRole('button', { name: m.simple_next({}, { locale }) }).press('Enter');
      }
      await form.locator('[name="simpleSearch"]').fill(QUERY);
      const ask = form.getByRole('button', { name: m.suggest_button({}, { locale }) });
      await ask.press('Enter');

      const dialog = page.getByRole('alertdialog');
      await expect(dialog).toContainText(HOST);
      await expect(dialog).toContainText(QUERY);
      expect(await overflow(dialog)).toBeLessThanOrEqual(0);
      expect(requests).toHaveLength(0);
      await dialog
        .getByRole('button', { name: m.cloud_send_confirm_proceed({}, { locale }) })
        .press('Enter');

      const results = form.getByRole('list', { name: m.suggest_results({}, { locale }) });
      await expect(results.getByRole('button')).toHaveCount(2);
      expect(await overflow(form)).toBeLessThanOrEqual(0);
      expect(requests).toHaveLength(1);
      await results.getByRole('button').first().press('Enter');
      await expect(
        form.getByText(m.simple_account_label({ account: '消耗品費' }, { locale })),
      ).toBeVisible();
      await expect(form.locator('[name="simpleSearch"]')).toHaveCount(0);
    });
  }
}
