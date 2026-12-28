import { expect, test, type Locator, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { acceptDisclaimer, setProcessingYear } from './helpers';
// ブラウザ標準の矢印が取る幅
const ARROW_PX = 24;
// 名前が最も長い科目（5810）は初めは非表示のため、手動で有効にした状態にする
async function activateLongestAccount(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('aoiko');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction('accounts', 'readwrite');
          const store = tx.objectStore('accounts');
          const request = store.get(['5810', 2026]);
          request.onsuccess = () => store.put({ ...request.result, isActive: true });
          tx.oncomplete = () => {
            open.result.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
  );
}

async function loadSample(page: Page): Promise<Locator> {
  await page.goto('/');
  await acceptDisclaimer(page);
  await setProcessingYear(page, 2026);
  await activateLongestAccount(page);
  await page.goto('/import');
  await page.locator('[name=importParser]').selectOption('sbi-shinsei');
  await page
    .locator('input[type=file][accept*=".csv"]')
    .setInputFiles(
      fileURLToPath(new URL('../src/parsers/fixtures/sbi-shinsei-sample.csv', import.meta.url)),
    );
  const counterpart = page.locator('[name="import-0-counterpart"]');
  await expect(counterpart).toBeVisible();
  return counterpart;
}

test('CSV 取込の相手科目は、選べる科目のうち最も長い名前でも全文が入る幅で出る', async ({
  page,
}) => {
  const counterpart = await loadSample(page);
  // 科目の選択肢は開くまで作られない（AccountSelect）。
  await counterpart.focus();
  await expect(counterpart.locator('option[value="5810"]')).toHaveCount(1);

  const m = await counterpart.evaluate((el: HTMLSelectElement) => {
    const style = getComputedStyle(el);
    const probe = document.createElement('span');
    probe.style.cssText = `position:absolute;visibility:hidden;white-space:nowrap;font:${style.font};letter-spacing:${style.letterSpacing}`;
    document.body.appendChild(probe);
    let longest = { text: '', width: 0 };
    for (const option of Array.from(el.options)) {
      if (option.value === '') {
        continue;
      }
      probe.textContent = option.text;
      const width = probe.getBoundingClientRect().width;
      if (width > longest.width) {
        longest = { text: option.text, width };
      }
    }
    probe.remove();
    return {
      longest,
      room: el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
    };
  });

  expect(m.longest.text).toContain('貸倒引当金繰入額');
  expect(m.longest.width + ARROW_PX).toBeLessThanOrEqual(m.room);
});

test.describe('広い画面', () => {
  test.use({ viewport: { width: 1120, height: 900 } });

  test('スクロールせずに、確認表の全体と相手科目の右端が見える', async ({ page }) => {
    const counterpart = await loadSample(page);
    const m = await counterpart.evaluate((el: HTMLSelectElement) => {
      const scroller = el.closest('.scroll-x')!;
      const table = scroller.querySelector('table')!;
      return {
        scrollLeft: scroller.scrollLeft,
        overflow: scroller.scrollWidth - scroller.clientWidth,
        selectRight: el.getBoundingClientRect().right,
        visibleRight: scroller.getBoundingClientRect().right,
        tableRight: table.getBoundingClientRect().right,
      };
    });
    expect(m.scrollLeft).toBe(0);
    expect(m.overflow).toBeLessThanOrEqual(0);
    expect(m.selectRight).toBeLessThanOrEqual(m.visibleRight);
    expect(m.tableRight).toBeLessThanOrEqual(m.visibleRight);
  });
});
