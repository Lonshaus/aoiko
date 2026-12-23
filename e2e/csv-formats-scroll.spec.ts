import { expect, test, type Locator, type Page } from '@playwright/test';
import { acceptDisclaimer } from './helpers';
// 編集画面は一覧と同じページで入れ替わるため、実際のレイアウトでスクロール位置を確かめる。
const WIDE = { width: 1280, height: 720 };
const NARROW = { width: 402, height: 800 };

async function scrollY(page: Page): Promise<number> {
  return page.evaluate(() => window.scrollY);
}

async function openLastBuiltin(page: Page): Promise<number> {
  const edit = page.locator('#csvFormatBuiltinList > li').last().locator('[name="csvFormatEdit"]');
  await edit.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  const before = await scrollY(page);
  expect(before).toBeGreaterThan(0);
  await edit.click();
  await expect(page.locator('[name="csvFormatSave"]')).toBeAttached();
  await expect.poll(() => scrollY(page)).toBe(0);
  return before;
}

async function scrollToBottom(page: Page): Promise<void> {
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  expect(await scrollY(page)).toBeGreaterThan(0);
}

async function expectListAt(page: Page, y: number): Promise<void> {
  await expect(page.locator('#csvFormatBuiltinList')).toBeAttached();
  await expect.poll(() => scrollY(page)).toBe(y);
  // ダイアログの後始末や保存後の一覧の更新は遅れて走るため、少し待ってもう一度確かめる
  await page.waitForTimeout(400);
  expect(await scrollY(page)).toBe(y);
}
// 更新案内は本物の Service Worker が要るので、dev server が返す登録用モジュールを差し替えて出す。
const PWA_REGISTER_STUB = `
export function registerSW(options) {
  window.addEventListener('e2e-need-refresh', () => {
    Object.defineProperty(navigator.serviceWorker, 'controller', { configurable: true, get: () => ({}) });
    options.onNeedRefresh();
  });
  return async () => {};
}
`;

async function showUpdateCard(page: Page): Promise<void> {
  await page.evaluate(() => window.dispatchEvent(new Event('e2e-need-refresh')));
  await expect(page.getByText('新しいバージョンがあります')).toBeVisible();
}
// 画面が読み込んだものと同じ URL を import すると、同じストアを操作できる。
async function showToasts(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const url = '/src/stores/analysis.svelte.ts';
    const { analysis } = await import(/* @vite-ignore */ url);
    for (const kind of ['receipt', 'order', 'classify']) {
      analysis.finish(analysis.begin(kind), 'done');
    }
  });
  await expect(page.locator('[data-analysis-toast]')).toHaveCount(3);
}
// 結果の文がほかの下端の表示や header と重なっていれば、その名前を返す。
async function overlaps(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const message = document.querySelector('#csvFormatMessages')!.getBoundingClientRect();
    const others = Array.from(document.querySelectorAll('header, [data-analysis-toast]'));
    const title = Array.from(document.querySelectorAll('p')).find(
      (el) => el.textContent?.trim() === '新しいバージョンがあります',
    );
    if (title) {
      others.push(title.parentElement!);
    }
    return others
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return (
          r.left < message.right &&
          message.left < r.right &&
          r.top < message.bottom &&
          message.top < r.bottom
        );
      })
      .map((el) => el.textContent!.trim().slice(0, 20));
  });
}

async function expectMessageClear(page: Page): Promise<void> {
  await expect.poll(() => overlaps(page)).toEqual([]);
  await expect(page.locator('#csvFormatMessages')).toBeInViewport({ ratio: 1 });
}
// 今の位置、ページの先頭、一番下の順に確かめる
async function expectMessageClearEverywhere(page: Page): Promise<void> {
  await expectMessageClear(page);
  await page.evaluate(() => window.scrollTo(0, 0));
  await expectMessageClear(page);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expectMessageClear(page);
}
// 自作の形式を 1 つ作ってから、保存の通知が出たまま一番下まで送る
async function saveCustomThenGoBottom(page: Page): Promise<Locator> {
  await page.locator('#csvFormatNewBase').selectOption('paypay');
  await page.locator('[name="csvFormatNew"]').click();
  await page.locator('[name="csvFormatSave"]').click();
  const row = page.locator('#csvFormatCustomList > li').first();
  await expect(row).toBeVisible();
  await expect(page.locator('main [role="status"]')).toBeVisible();
  await page.waitForTimeout(400);
  await scrollToBottom(page);
  return row;
}

async function top(target: Locator): Promise<number> {
  return target.evaluate((el) => el.getBoundingClientRect().top);
}
// 通知が消えてから出直すまでの一瞬も含めて、画面が変わるたびの対象の位置を集める
async function recordTops(target: Locator): Promise<() => Promise<number[]>> {
  const tops = await target.evaluateHandle((el) => {
    const list = [el.getBoundingClientRect().top];
    new MutationObserver(() => {
      list.push(el.getBoundingClientRect().top);
    }).observe(document.querySelector('main')!, { childList: true, subtree: true });
    return list;
  });
  return async () => [...new Set(await tops.jsonValue())];
}

async function importText(page: Page, text: string): Promise<void> {
  await page.locator('#csvFormatImport input[type="file"]').setInputFiles({
    name: 'formats.json',
    mimeType: 'application/json',
    buffer: Buffer.from(text),
  });
}
// 3 言語のうち、402px 幅でいちばん行数が多くなる文
const LONGEST_MESSAGES = [
  '100 件目の形式の「金額の列の 10 番目 / 符号がないときの貸借」に問題があるため、何も読み込みませんでした（先頭・末尾の空白や連続した空白は使えません）。',
  'Nothing was imported because format 100 has a problem in "Built-in format name" (Spaces at the start or end and consecutive spaces are not allowed).',
  '第 100 個格式的「內建格式的名稱」有問題，因此未匯入任何格式（不能使用控制字元或改變文字方向的符號）。',
];
// 結果の文の下端より上に、最後の欄（JSON の読み書き）が全部残っているか
async function hiddenPixels(page: Page): Promise<number> {
  return page.evaluate(() => {
    const box = document.querySelector('#csvFormatMessages')!.getBoundingClientRect();
    const section = document.querySelector('#csvFormatImport')!.closest('section')!;
    return Math.max(0, Math.round(section.getBoundingClientRect().bottom - box.top));
  });
}
// 組み込みの定義を使って、保存済みの自作を画面の外から足す
async function addRecords(page: Page, ids: string[]): Promise<void> {
  await page.evaluate(async (list) => {
    const dbUrl = '/src/db/db.ts';
    const parsersUrl = '/src/parsers/index.ts';
    const { db } = await import(/* @vite-ignore */ dbUrl);
    const { BUILTIN_DEFINITIONS } = await import(/* @vite-ignore */ parsersUrl);
    await db.csvFormats.bulkAdd(
      list.map((id, i) => ({
        id,
        definition: structuredClone(BUILTIN_DEFINITIONS.get('paypay')),
        createdAt: i + 1,
        updatedAt: i + 1,
      })),
    );
  }, ids);
}

function customId(n: number): string {
  return `custom-00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}
// 別の場所で行を消し、画面が使うストアから消えるまで待つ
async function deleteElsewhere(page: Page, id: string): Promise<void> {
  await page.evaluate(async (key) => {
    const url = '/src/db/db.ts';
    const { db } = await import(/* @vite-ignore */ url);
    await db.csvFormats.delete(key);
  }, id);
  await expect
    .poll(() =>
      page.evaluate(async (key) => {
        const url = '/src/stores/csv-formats.svelte.ts';
        const { csvFormats } = await import(/* @vite-ignore */ url);
        return csvFormats.stored.some((f: { recordId: string | null }) => f.recordId === key);
      }, id),
    )
    .toBe(false);
}
// 一番下で行の編集を開き、戻り先の位置を返す。
async function editFromBottom(page: Page, row: Locator): Promise<number> {
  await scrollToBottom(page);
  const edit = row.locator('[name="csvFormatEdit"]');
  await expect(edit).toBeInViewport({ ratio: 1 });
  const before = await scrollY(page);
  await edit.click();
  await expect.poll(() => scrollY(page)).toBe(0);
  return before;
}
// csvFormats への書き込みを握ったままにして、保存を終わらせない。
async function holdWrites(page: Page): Promise<() => Promise<void>> {
  const release = await page.evaluateHandle(async () => {
    const idb = await new Promise<IDBDatabase>((resolve) => {
      const request = indexedDB.open('aoiko');
      request.onsuccess = () => resolve(request.result);
    });
    const store = idb.transaction('csvFormats', 'readwrite').objectStore('csvFormats');
    let held = true;
    await new Promise<void>((started) => {
      function spin(): void {
        store.count().onsuccess = () => {
          started();
          if (held) {
            spin();
          } else {
            idb.close();
          }
        };
      }
      spin();
    });
    return () => {
      held = false;
    };
  });
  return async () => {
    await release.evaluate((done) => done());
  };
}

test.beforeEach(async ({ page }) => {
  await page.route(/virtual:pwa-register/, (route) =>
    route.fulfill({ contentType: 'text/javascript', body: PWA_REGISTER_STUB }),
  );
  await page.goto('/settings');
  await acceptDisclaimer(page);
  await page.locator('[name="customCsvFormatsEnabled"]').check();
  await page.locator('a[href="/csv-formats"]').click();
  await expect(page.locator('#csvFormatBuiltinList > li').first()).toBeVisible();
});

test.describe(`CSV 形式の編集画面（${WIDE.width}x${WIDE.height}）`, () => {
  test.use({ viewport: WIDE });

  test('送った一覧から編集すると先頭で開き、破棄の確定で元の位置へ戻る', async ({ page }) => {
    const before = await openLastBuiltin(page);
    await page.locator('[name="csvFormatDisplayName"]').fill('変更した名前');
    await scrollToBottom(page);
    await page.locator('[name="csvFormatDiscard"]').scrollIntoViewIfNeeded();
    const at = await scrollY(page);
    await page.locator('[name="csvFormatDiscard"]').click();
    await page.locator('[name="csvFormatDialogCancel"]').click();
    await expect(page.locator('[name="csvFormatDialogCancel"]')).toHaveCount(0);
    await page.waitForTimeout(400);
    expect(await scrollY(page)).toBe(at);
    await expect(page.locator('[name="csvFormatSave"]')).toBeAttached();
    await page.locator('[name="csvFormatDiscard"]').click();
    await page.locator('[name="csvFormatDialogConfirm"]').click();
    await expectListAt(page, before);
  });

  test('保存すると元の位置へ戻り、結果の文が画面内に全部見える', async ({ page }) => {
    const before = await openLastBuiltin(page);
    await page.locator('[name="csvFormatDisplayName"]').fill('変更した名前');
    await scrollToBottom(page);
    await page.locator('[name="csvFormatSave"]').click();
    await expectListAt(page, before);
    await expect(page.locator('main [role="status"]')).toBeInViewport({ ratio: 1 });
  });

  test('保存の直前に別の場所で行が消えても、一覧を読み直して一番下へ戻る', async ({ page }) => {
    const rows = page.locator('#csvFormatCustomList > li');
    // 戻る位置を記録してから新規作成の画面を開く
    async function newFromBottom(): Promise<number> {
      await scrollToBottom(page);
      const before = await scrollY(page);
      await page.locator('#csvFormatNewBase').evaluate((el: HTMLSelectElement) => {
        el.value = 'paypay';
        el.dispatchEvent(new Event('change', { bubbles: true }));
      });
      // 新規作成のボタンは画面の外にあるため、位置を変えずに押す
      await page.locator('[name="csvFormatNew"]').evaluate((el: HTMLButtonElement) => el.click());
      await expect.poll(() => scrollY(page)).toBe(0);
      return before;
    }

    await test.step('自作が無い一覧から新規作成して保存する', async () => {
      const before = await newFromBottom();
      await page.locator('[name="csvFormatSave"]').click();
      await expectListAt(page, before);
      await expect(rows).toHaveCount(1);
    });

    await test.step('新規作成を保存する', async () => {
      const id = (await rows.first().getAttribute('id'))!.replace('csvFormatRow-', '');
      const before = await newFromBottom();
      await deleteElsewhere(page, id);
      await page.locator('[name="csvFormatSave"]').click();
      await expectListAt(page, before);
      await expect(rows).toHaveCount(1);
    });

    await test.step('新しい形式として保存する', async () => {
      const id = (await rows.first().getAttribute('id'))!.replace('csvFormatRow-', '');
      const before = await editFromBottom(page, rows.first());
      await deleteElsewhere(page, id);
      await page.locator('[name="csvFormatSave"]').click();
      await page.locator('[name="csvFormatSaveAsNew"]').click();
      await expectListAt(page, before);
      await expect(rows).toHaveCount(1);
    });
  });

  test('保存中の入力は受け付けず、失敗したら入力とフォーカスが戻る', async ({ page }) => {
    await addRecords(
      page,
      Array.from({ length: 200 }, (_, i) => customId(i)),
    );
    // 上限まで保存してあるので、新規作成の保存は失敗する
    await page.locator('#csvFormatNewBase').selectOption('mufg');
    await page.locator('[name="csvFormatNew"]').click();
    const name = page.locator('[name="csvFormatDisplayName"]');
    await name.fill('失敗する名前');
    const fields = page.locator('form input, form select');
    const values = () =>
      fields.evaluateAll((list) => list.map((el) => (el as HTMLInputElement).value));
    const entered = await values();
    const release = await holdWrites(page);
    await name.press('Enter');
    await expect(page.locator('[name="csvFormatSave"]')).toBeDisabled();
    await page.keyboard.type('消える文字');
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.type('消える文字');
    await name.click({ force: true });
    await page.keyboard.type('消える文字');
    expect(await values()).toEqual(entered);
    await expect(page.locator('[name="csvFormatDiscard"]')).toBeEnabled();
    // 戻すのはフォーカスがどこにも無いときだけなので、離す直前の操作は入力欄を押すことにする
    await name.click({ force: true });
    await release();
    await expect(page.locator('form [role="alert"]')).toBeVisible();
    await expect(name).toBeFocused();
    await expect(name).toHaveValue('失敗する名前');
    await page.keyboard.press('End');
    await page.keyboard.type('の続き');
    await expect(name).toHaveValue('失敗する名前の続き');
  });
});

test.describe(`CSV 形式の一覧の結果の文（${NARROW.width}x${NARROW.height}）`, () => {
  test.use({ viewport: NARROW });

  test('文が出たまま一番下で編集して破棄しても、複製しても、行は動かない', async ({ page }) => {
    const row = await saveCustomThenGoBottom(page);
    const before = await scrollY(page);
    const rowTop = await top(row);
    await row.locator('[name="csvFormatEdit"]').click();
    await expect.poll(() => scrollY(page)).toBe(0);
    await page.locator('[name="csvFormatDiscard"]').click();
    await expectListAt(page, before);
    expect(await top(row)).toBe(rowTop);

    const tops = await recordTops(row);
    await row.locator('[name="csvFormatDuplicate"]').click();
    await expect(page.locator('#csvFormatCustomList > li')).toHaveCount(2);
    await page.waitForTimeout(400);
    expect(await scrollY(page)).toBe(before);
    expect(await tops()).toEqual([rowTop]);
  });

  test('更新案内や解析の通知が出ていても、結果の文は重ならず全部見える', async ({ page }) => {
    const before = await openLastBuiltin(page);
    await page.locator('[name="csvFormatDisplayName"]').fill('変更した名前');
    await page.locator('[name="csvFormatSave"]').click();
    await expectListAt(page, before);

    await test.step('更新案内だけ', async () => {
      await showUpdateCard(page);
      await expectMessageClearEverywhere(page);
    });

    await test.step('更新案内と解析の通知 3 件', async () => {
      await showToasts(page);
      await expectMessageClearEverywhere(page);
    });
  });

  test('一番下では、長い失敗の文が出ても操作する部品を隠さない', async ({ page }) => {
    await importText(
      page,
      JSON.stringify({
        format: 'aoiko-csv-formats',
        version: 1,
        formats: [{ definition: { schemaVersion: 2 } }],
      }),
    );
    const message = page.locator('main [role="alert"]');
    await expect(message).toBeVisible();
    await scrollToBottom(page);
    await expect.poll(() => hiddenPixels(page)).toBe(0);
    for (const text of LONGEST_MESSAGES) {
      await message.evaluate((el, t) => {
        el.textContent = t;
      }, text);
      await scrollToBottom(page);
      expect(await hiddenPixels(page)).toBe(0);
      await expect(page.locator('#csvFormatMessages')).toBeInViewport({ ratio: 1 });
    }
  });
});
