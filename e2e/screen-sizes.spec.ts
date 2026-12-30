import { expect, test, type Locator, type Page } from '@playwright/test';
import { m } from '../src/paraglide/messages.js';
import { acceptDisclaimer } from './helpers';

const LOCALES = ['ja', 'en', 'zh-TW'] as const;
// 一覧の高さの上限（max-h-64）
const LIST_LIMIT = 256;

async function start(page: Page, locale: (typeof LOCALES)[number]): Promise<void> {
  await page.addInitScript((l) => localStorage.setItem('PARAGLIDE_LOCALE', l), locale);
  await page.goto('/');
  await acceptDisclaimer(page);
}

async function setUpOpening(page: Page, locale: (typeof LOCALES)[number], year: number) {
  await page.goto('/opening-setup');
  await page.locator('input[name="jigyoStartDate"]').fill(`${year}-01-01`);
  const title = page.locator('[name="openingKeihiTitle"]');
  await title.fill('x');
  await page.locator('[name="openingKeihiAmount"]').fill('10000');
  await page.locator('form', { has: title }).locator('button[type="submit"]').click();
  await page.getByRole('button', { name: m.opening_action_preview({}, { locale }) }).click();
  await page.getByRole('button', { name: m.opening_action_confirm({}, { locale }) }).click();
}
// 開いている対話が 3 通りの画面で横にはみ出さず、低い画面では中に収まって端のボタンまで押せる
async function expectUsable(page: Page, title: string): Promise<Locator> {
  // 閉じていく対話は数えない
  const dialog = page.locator('[role="alertdialog"][data-state="open"]');
  await expect(dialog.getByRole('heading', { name: title })).toBeVisible();
  for (const [width, height] of [
    [1280, 800],
    [320, 568],
    [568, 320],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect
      .poll(() => dialog.evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeLessThanOrEqual(0);
    // 左へはみ出した分は scrollWidth に出ないので、ボタンの位置でも調べる
    await expect
      .poll(() =>
        dialog.evaluate((el) => {
          const box = el.getBoundingClientRect();
          return [...el.querySelectorAll('button')].filter((b) => {
            const own = b.getBoundingClientRect();
            return own.left < box.left - 0.5 || own.right > box.right + 0.5;
          }).length;
        }),
      )
      .toBe(0);
  }
  // 開くときの拡大の動きが終わってから測る
  await expect
    .poll(async () => {
      const box = (await dialog.boundingBox())!;
      return box.y >= 0 && box.y + box.height <= 320;
    })
    .toBe(true);
  await dialog.getByRole('button').first().click({ trial: true });
  await dialog.getByRole('button').last().click({ trial: true });
  return dialog;
}

for (const locale of LOCALES) {
  test(`開業設定の確認の対話は、低い画面でも使えて横にはみ出さない（${locale}）`, async ({
    page,
  }) => {
    await start(page, locale);
    await setUpOpening(page, locale, 2024);
    await expect(page.locator('main a[href="/journal"].bg-primary')).toBeVisible();
    await setUpOpening(page, locale, 2025);
    const crossYear = await expectUsable(page, m.opening_cross_year_title({}, { locale }));
    await crossYear.getByRole('button').last().click();
    const redo = await expectUsable(page, m.opening_redo_confirm_title({}, { locale }));
    await redo.getByRole('button').first().click();
    // 打消しだけが済んだ形にして、戻す操作と閉じる操作の対話を出す
    await page.evaluate(async () => {
      const path = '/src/domain/business-opening.ts';
      const opening = await import(/* @vite-ignore */ path);
      await opening.removeOpeningEntries(2024);
    });
    await page.goto('/opening-setup');
    await page.getByTestId('opening-restore-2024').click();
    const restore = await expectUsable(
      page,
      m.opening_restore_confirm_title({ year: 2024 }, { locale }),
    );
    await restore.getByRole('button').first().click();
    await page.getByTestId('opening-dismiss-2024').click();
    const dismiss = await expectUsable(
      page,
      m.opening_interrupted_dismiss_confirm_title({ year: 2024 }, { locale }),
    );
    await dismiss.getByRole('button').first().click();
  });

  test(`開業設定への行が幅 320px に収まる（${locale}）`, async ({ page }) => {
    await start(page, locale);
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto('/settings');
    const link = page.locator('main a[href="/opening-setup"]');
    await expect(link).toBeVisible();
    // ページ全体は広がらないので、行の内側の右端からはみ出していないかで調べる
    await expect
      .poll(() =>
        link.evaluate((el) => {
          const row = el.parentElement!;
          const edge =
            row.getBoundingClientRect().right - parseFloat(getComputedStyle(row).paddingRight);
          return el.getBoundingClientRect().right - edge;
        }),
      )
      .toBeLessThanOrEqual(0);
  });
}

test('登録した項目が 200 件でも、項目の一覧は高さを抑える', async ({ page }) => {
  await start(page, 'ja');
  await expect(page.getByTestId('simple-entry-form')).toBeVisible();
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('aoiko');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction('frequentItems', 'readwrite');
          for (let i = 0; i < 200; i++) {
            tx.objectStore('frequentItems').put({
              id: `i${i}`,
              name: `自分の項目${String(i).padStart(3, '0')}`,
              accountCode: '5200',
              createdAt: 1,
              updatedAt: 1,
            });
          }
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
  );
  await page.reload();
  const form = page.getByTestId('simple-entry-form');
  const chips = form.getByRole('group', { name: m.simple_frequent_title({}, { locale: 'ja' }) });
  const height = (box: Locator) => box.evaluate((el) => el.getBoundingClientRect().height);
  // 上限を超える分は中で送って、最後の項目まで使える
  const expectScrolls = async (list: Locator) => {
    await expect.poll(() => height(list)).toBeLessThanOrEqual(LIST_LIMIT);
    expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    const last = list.getByRole('button').last();
    await last.focus();
    await expect(last).toBeInViewport();
  };

  await expect(chips.getByRole('button')).toHaveCount(200);
  await expectScrolls(chips.locator('div'));

  await form.getByRole('button', { name: m.simple_search_list_open({}, { locale: 'ja' }) }).click();
  const listed = form.locator('section section ul').first();
  await expect(listed.getByRole('button')).toHaveCount(200);
  await expectScrolls(listed);

  await form.locator('[name="simpleSearch"]').fill('自分の項目');
  const results = form.getByRole('list', { name: m.simple_search_results({}, { locale: 'ja' }) });
  const own = results.locator('ul');
  await expect(own.getByRole('button')).toHaveCount(200);
  await expectScrolls(own);
});
