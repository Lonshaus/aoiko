import { expect, test, type Locator, type Page } from '@playwright/test';
import { acceptDisclaimer, contrast } from './helpers';
// 編集画面は一覧と同じページで入れ替わるため、実際のレイアウトでスクロール位置を確かめる。
const VIEWPORTS = [
  { width: 1280, height: 720 },
  { width: 402, height: 800 },
];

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
async function showToasts(page: Page, kinds: ('receipt' | 'order' | 'classify')[]): Promise<void> {
  await page.evaluate(async (list) => {
    const url = '/src/stores/analysis.svelte.ts';
    const { analysis } = await import(/* @vite-ignore */ url);
    for (const kind of list) {
      analysis.finish(analysis.begin(kind), 'done');
    }
  }, kinds);
  await expect(page.locator('[data-analysis-toast]')).toHaveCount(kinds.length);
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

const BOTTOM_BOXES = [
  { name: '解析の通知', card: false, kinds: ['receipt' as const] },
  { name: '更新案内', card: true, kinds: [] },
  {
    name: '更新案内と解析の通知 3 件',
    card: true,
    kinds: ['receipt' as const, 'order' as const, 'classify' as const],
  },
];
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
// 組み込みの定義を使って、保存済みの行を画面の外から足す
async function addRecords(
  page: Page,
  rows: { id: string; builtin: string; name?: string }[],
): Promise<void> {
  await page.evaluate(async (list) => {
    const dbUrl = '/src/db/db.ts';
    const parsersUrl = '/src/parsers/index.ts';
    const { db } = await import(/* @vite-ignore */ dbUrl);
    const { BUILTIN_DEFINITIONS } = await import(/* @vite-ignore */ parsersUrl);
    await db.csvFormats.bulkAdd(
      list.map(({ id, builtin, name }, i) => ({
        id,
        definition: {
          ...structuredClone(BUILTIN_DEFINITIONS.get(builtin)),
          ...(name === undefined ? {} : { displayName: name }),
        },
        createdAt: i + 1,
        updatedAt: i + 1,
        ...(id.startsWith('builtin:') ? { builtinName: builtin } : {}),
      })),
    );
  }, rows);
}

async function deleteRecord(page: Page, id: string): Promise<void> {
  await page.evaluate(async (key) => {
    const url = '/src/db/db.ts';
    const { db } = await import(/* @vite-ignore */ url);
    await db.csvFormats.delete(key);
  }, id);
}

const CUSTOM_ROWS = [1, 2, 3].map((n) => ({
  id: `custom-00000000-0000-4000-8000-00000000000${n}`,
  builtin: 'paypay',
}));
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
// 別の接続が組み込みの行を書き、確定させずに握る。
async function holdBuiltinWrite(
  page: Page,
  builtin: string,
  name: string,
): Promise<() => Promise<void>> {
  const release = await page.evaluateHandle(
    async ([key, displayName]) => {
      const url = '/src/parsers/index.ts';
      const { BUILTIN_DEFINITIONS } = await import(/* @vite-ignore */ url);
      const idb = await new Promise<IDBDatabase>((resolve) => {
        const request = indexedDB.open('aoiko');
        request.onsuccess = () => resolve(request.result);
      });
      const store = idb.transaction('csvFormats', 'readwrite').objectStore('csvFormats');
      store.put({
        id: `builtin:${key}`,
        builtinName: key,
        definition: { ...structuredClone(BUILTIN_DEFINITIONS.get(key)), displayName },
        createdAt: 1,
        updatedAt: 1,
      });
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
    },
    [builtin, name] as const,
  );
  return async () => {
    await release.evaluate((done) => done());
  };
}

async function recordCount(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const url = '/src/db/db.ts';
    const { db } = await import(/* @vite-ignore */ url);
    return db.csvFormats.count();
  });
}

async function discardChanges(page: Page): Promise<void> {
  await page.locator('[name="csvFormatDiscard"]').click();
  await page.locator('[name="csvFormatDialogConfirm"]').click();
  await expect(page.locator('#csvFormatBuiltinList')).toBeAttached();
}

const NAMED_ROWS = CUSTOM_ROWS.map((r, i) => ({ ...r, name: `自作${i + 1}` }));
// 表の全行を、ID と定義の中身で取り出す
async function definitions(page: Page): Promise<Record<string, unknown>> {
  return page.evaluate(async () => {
    const url = '/src/db/db.ts';
    const { db } = await import(/* @vite-ignore */ url);
    const rows: { id: string; definition: unknown }[] = await db.csvFormats.toArray();
    return Object.fromEntries(rows.map((r) => [r.id, r.definition]));
  });
}

async function builtinDefinition(page: Page, builtin: string, name: string): Promise<unknown> {
  return page.evaluate(
    async ([key, displayName]) => {
      const url = '/src/parsers/index.ts';
      const { BUILTIN_DEFINITIONS } = await import(/* @vite-ignore */ url);
      return { ...structuredClone(BUILTIN_DEFINITIONS.get(key)), displayName };
    },
    [builtin, name],
  );
}

function editButton(page: Page, value: string): Locator {
  return page.locator(`[name="csvFormatEdit"][value="${value}"]`);
}
// paypay を名前を変えて保存し、終わる前に破棄して一覧へ戻る
async function saveAndDiscard(page: Page): Promise<() => Promise<void>> {
  await editButton(page, 'paypay').click();
  await page.locator('[name="csvFormatDisplayName"]').fill('一つ目');
  const release = await holdWrites(page);
  await page.locator('[name="csvFormatSave"]').click();
  await discardChanges(page);
  return release;
}
// 行の読み込みは握った書き込みの後ろに並ぶため、読み込まずに開ける新規作成を使う
async function openNewFromMufg(page: Page): Promise<void> {
  await page.locator('#csvFormatNewBase').selectOption('mufg');
  await page.locator('[name="csvFormatNew"]').click();
}
// 表から自作の 3 件と指定した行を除いた残りが、名前を付けて足した 1 件だけであること
async function expectOneMore(
  page: Page,
  expected: Record<string, unknown>,
  name: string,
): Promise<void> {
  const rows = await definitions(page);
  const added = Object.keys(rows).filter((id) => !(id in expected));
  expect(added).toHaveLength(1);
  expect(rows).toEqual({
    ...expected,
    [added[0]!]: await builtinDefinition(page, 'mufg', name),
  });
}

for (const viewport of VIEWPORTS) {
  test.describe(`CSV 形式の編集画面のスクロール位置（${viewport.width}x${viewport.height}）`, () => {
    test.use({ viewport });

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

    test('変更せずに破棄すると元の位置へ戻る', async ({ page }) => {
      const before = await openLastBuiltin(page);
      await scrollToBottom(page);
      await page.locator('[name="csvFormatDiscard"]').click();
      await expectListAt(page, before);
    });

    test('変更して破棄を確定すると元の位置へ戻る', async ({ page }) => {
      const before = await openLastBuiltin(page);
      await page.locator('[name="csvFormatDisplayName"]').fill('変更した名前');
      await scrollToBottom(page);
      await page.locator('[name="csvFormatDiscard"]').click();
      await page.locator('[name="csvFormatDialogConfirm"]').click();
      await expectListAt(page, before);
    });

    test('破棄を取り消すと編集画面の位置は動かない', async ({ page }) => {
      await openLastBuiltin(page);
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
    });

    for (const boxes of BOTTOM_BOXES) {
      test(`${boxes.name}が出ていても、結果の文は重ならず全部見える`, async ({ page }) => {
        const before = await openLastBuiltin(page);
        await page.locator('[name="csvFormatDisplayName"]').fill('変更した名前');
        await page.locator('[name="csvFormatSave"]').click();
        await expectListAt(page, before);
        if (boxes.card) {
          await showUpdateCard(page);
        }
        if (boxes.kinds.length > 0) {
          await showToasts(page, boxes.kinds);
        }
        await expectMessageClear(page);
        await page.evaluate(() => window.scrollTo(0, 0));
        await expectMessageClear(page);
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        await expectMessageClear(page);
      });
    }

    test('通知が出たまま一番下で編集して破棄すると、行の位置も戻る', async ({ page }) => {
      const row = await saveCustomThenGoBottom(page);
      const before = await scrollY(page);
      const rowTop = await top(row);
      await row.locator('[name="csvFormatEdit"]').click();
      await expect.poll(() => scrollY(page)).toBe(0);
      await page.locator('[name="csvFormatDiscard"]').click();
      await expectListAt(page, before);
      expect(await top(row)).toBe(rowTop);
    });

    test('通知が出たまま一番下で複製しても、行は動かない', async ({ page }) => {
      const row = await saveCustomThenGoBottom(page);
      const before = await scrollY(page);
      const rowTop = await top(row);
      const tops = await recordTops(row);
      await row.locator('[name="csvFormatDuplicate"]').click();
      await expect(page.locator('#csvFormatCustomList > li')).toHaveCount(2);
      await page.waitForTimeout(400);
      expect(await scrollY(page)).toBe(before);
      expect(await tops()).toEqual([rowTop]);
    });

    test('読み込みの失敗を続けて出しても、行は動かない', async ({ page }) => {
      await importText(page, 'x');
      await expect(page.locator('main [role="alert"]')).toBeVisible();
      await scrollToBottom(page);
      const section = page.locator('#csvFormatImport');
      const before = await scrollY(page);
      const at = await top(section);
      const tops = await recordTops(section);
      await importText(page, 'y');
      await page.waitForTimeout(400);
      await expect(page.locator('main [role="alert"]')).toBeVisible();
      expect(await scrollY(page)).toBe(before);
      expect(await tops()).toEqual([at]);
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

    for (const colorScheme of ['light', 'dark'] as const) {
      test(`${colorScheme} の配色で、結果の文が読める濃さになる`, async ({ page }) => {
        await page.emulateMedia({ colorScheme });
        await page.locator('[name="csvFormatExportAll"]').click();
        const error = page.locator('main [role="alert"]');
        await expect(error).toBeVisible();
        expect.soft(await contrast(error)).toBeGreaterThanOrEqual(4.5);
        await saveCustomThenGoBottom(page);
        expect
          .soft(await contrast(page.locator('main [role="status"]')))
          .toBeGreaterThanOrEqual(4.5);
      });
    }

    test('別の場所で消えた自作を新しい形式として保存すると、一番下へ戻る', async ({ page }) => {
      await addRecords(page, CUSTOM_ROWS);
      const rows = page.locator('#csvFormatCustomList > li');
      await expect(rows).toHaveCount(3);
      const id = (await rows.last().getAttribute('id'))!.replace('csvFormatRow-', '');
      const before = await editFromBottom(page, rows.last());
      await deleteRecord(page, id);
      await page.locator('[name="csvFormatSave"]').click();
      await page.locator('[name="csvFormatSaveAsNew"]').click();
      await expectListAt(page, before);
      await expect(rows).toHaveCount(3);
    });

    test('別の場所で元に戻された組み込みを保存すると、一番下へ戻る', async ({ page }) => {
      const row = page.locator('#csvFormatBuiltinList > li').last();
      const name = (await row.getAttribute('id'))!.replace('csvFormatRow-', '');
      await addRecords(page, [{ id: `builtin:${name}`, builtin: name }]);
      await expect(row.locator('[data-badge="edited"]')).toBeVisible();
      const before = await editFromBottom(page, row);
      await deleteRecord(page, `builtin:${name}`);
      await page.locator('[name="csvFormatSave"]').click();
      await expectListAt(page, before);
      await expect(row.locator('[data-badge="edited"]')).toBeVisible();
    });

    test('自作を一番下から編集して保存すると、一番下へ戻る', async ({ page }) => {
      await addRecords(page, CUSTOM_ROWS);
      const rows = page.locator('#csvFormatCustomList > li');
      await expect(rows).toHaveCount(3);
      const before = await editFromBottom(page, rows.last());
      await page.locator('[name="csvFormatSave"]').click();
      await expectListAt(page, before);
    });

    test('一番下の位置で新規作成して保存すると、同じ位置へ戻る', async ({ page }) => {
      await scrollToBottom(page);
      const before = await scrollY(page);
      await page.locator('#csvFormatNewBase').evaluate((el: HTMLSelectElement) => {
        el.value = 'paypay';
        el.dispatchEvent(new Event('change', { bubbles: true }));
      });
      // 新規作成のボタンは画面の外にあるため、位置を変えずに押す
      await page.locator('[name="csvFormatNew"]').evaluate((el: HTMLButtonElement) => el.click());
      await expect.poll(() => scrollY(page)).toBe(0);
      await page.locator('[name="csvFormatSave"]').click();
      await expectListAt(page, before);
      await expect(page.locator('#csvFormatCustomList > li')).toHaveCount(1);
    });

    test('保存の途中で破棄した後に保存が終わっても、一覧は動かない', async ({ page }) => {
      const before = await openLastBuiltin(page);
      await page.locator('[name="csvFormatDisplayName"]').fill('遅い保存');
      const release = await holdWrites(page);
      await page.locator('[name="csvFormatSave"]').click();
      await discardChanges(page);
      await expect.poll(() => scrollY(page)).toBe(before);
      await page.evaluate(() => window.scrollTo(0, 100));
      await release();
      await expect(page.locator('main [role="status"]')).toBeVisible();
      await page.waitForTimeout(400);
      expect(await scrollY(page)).toBe(100);
    });

    test('保存の途中で別の形式を開くと、前の保存が終わっても入力が残る', async ({ page }) => {
      await openLastBuiltin(page);
      const release = await holdWrites(page);
      await page.locator('[name="csvFormatSave"]').click();
      await page.locator('[name="csvFormatDiscard"]').click();
      await openNewFromMufg(page);
      const name = page.locator('[name="csvFormatDisplayName"]');
      await name.fill('二つ目の入力');
      await release();
      await expect.poll(() => recordCount(page)).toBe(1);
      await page.waitForTimeout(400);
      await expect(name).toHaveValue('二つ目の入力');
      await page.locator('[name="csvFormatDiscard"]').click();
      await expect(page.locator('[name="csvFormatDialogConfirm"]')).toBeVisible();
    });

    test('保存の後で押した行の読み込みは、後から開いた形式を置き換えない', async ({ page }) => {
      await addRecords(page, NAMED_ROWS);
      await expect(page.locator('#csvFormatCustomList > li')).toHaveCount(3);
      const original = await definitions(page);
      const release = await saveAndDiscard(page);
      await editButton(page, NAMED_ROWS[0]!.id).click();
      await openNewFromMufg(page);
      const name = page.locator('[name="csvFormatDisplayName"]');
      await name.fill('別物');
      await release();
      await page.waitForTimeout(400);
      await expect.soft(name).toHaveValue('別物');
      await page.locator('[name="csvFormatSave"]').click();
      await expect(page.locator('#csvFormatBuiltinList')).toBeAttached();
      await expectOneMore(
        page,
        { ...original, 'builtin:paypay': await builtinDefinition(page, 'paypay', '一つ目') },
        '別物',
      );
    });

    test('読み込み中に開いた形式を保存しても、ほかの行は変わらない', async ({ page }) => {
      await addRecords(page, NAMED_ROWS);
      await expect(page.locator('#csvFormatCustomList > li')).toHaveCount(3);
      const original = await definitions(page);
      const release = await holdWrites(page);
      await editButton(page, NAMED_ROWS[0]!.id).click();
      await openNewFromMufg(page);
      const name = page.locator('[name="csvFormatDisplayName"]');
      await name.fill('別物');
      await release();
      await page.waitForTimeout(400);
      await expect.soft(name).toHaveValue('別物');
      await page.locator('[name="csvFormatSave"]').click();
      await expect(page.locator('#csvFormatBuiltinList')).toBeAttached();
      await expectOneMore(page, original, '別物');
    });

    test('続けて二つの行を押すと後の行が開き、中身は入れ替わらない', async ({ page }) => {
      await addRecords(page, NAMED_ROWS);
      await expect(page.locator('#csvFormatCustomList > li')).toHaveCount(3);
      const original = await definitions(page);
      const release = await saveAndDiscard(page);
      await editButton(page, NAMED_ROWS[0]!.id).click();
      await editButton(page, NAMED_ROWS[1]!.id).click();
      await release();
      const name = page.locator('[name="csvFormatDisplayName"]');
      await expect(name).toBeVisible();
      await page.waitForTimeout(400);
      await expect.soft(name).toHaveValue('自作2');
      await page.locator('[name="csvFormatSave"]').click();
      await expect(page.locator('#csvFormatBuiltinList')).toBeAttached();
      expect(await definitions(page)).toEqual({
        ...original,
        'builtin:paypay': await builtinDefinition(page, 'paypay', '一つ目'),
      });
    });

    test('保存中にキーボードで打った文字は受け付けず、保存した内容を失わない', async ({ page }) => {
      await editButton(page, 'paypay').click();
      const name = page.locator('[name="csvFormatDisplayName"]');
      await name.fill('保存する名前');
      const release = await holdWrites(page);
      await name.press('Enter');
      await expect(page.locator('[name="csvFormatSave"]')).toBeDisabled();
      await page.keyboard.type('消える文字');
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.type('消える文字');
      await name.click({ force: true });
      await page.keyboard.type('消える文字');
      await expect(name).toHaveValue('保存する名前');
      await expect(page.locator('[name="csvFormatDiscard"]')).toBeEnabled();
      await release();
      await expect(page.locator('#csvFormatBuiltinList')).toBeAttached();
      expect(await definitions(page)).toEqual({
        'builtin:paypay': await builtinDefinition(page, 'paypay', '保存する名前'),
      });
    });

    test('保存に失敗したら、入力とフォーカスが戻って続けて打てる', async ({ page }) => {
      await addRecords(
        page,
        Array.from({ length: 200 }, (_, i) => ({
          id: `custom-00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
          builtin: 'paypay',
        })),
      );
      // 上限まで保存してあるので、新規作成の保存は失敗する
      await page.locator('#csvFormatNewBase').selectOption('mufg');
      await page.locator('[name="csvFormatNew"]').click();
      const name = page.locator('[name="csvFormatDisplayName"]');
      await name.fill('失敗する名前');
      const release = await holdWrites(page);
      await name.press('Enter');
      await expect(page.locator('[name="csvFormatSave"]')).toBeDisabled();
      await page.keyboard.type('消える文字');
      await release();
      await expect(page.locator('form [role="alert"]')).toBeVisible();
      await expect(name).toBeFocused();
      await expect(name).toHaveValue('失敗する名前');
      await page.keyboard.press('End');
      await page.keyboard.type('の続き');
      await expect(name).toHaveValue('失敗する名前の続き');
    });

    test('最初の保存の途中で開き直すと保存した内容が出て、もう一度保存しても戻らない', async ({
      page,
    }) => {
      const release = await saveAndDiscard(page);
      await editButton(page, 'paypay').click();
      await page.waitForTimeout(200);
      await release();
      const name = page.locator('[name="csvFormatDisplayName"]');
      await expect(name).toHaveValue('一つ目');
      await page.locator('[name="csvFormatSave"]').click();
      await expect(page.locator('#csvFormatBuiltinList')).toBeAttached();
      expect(await definitions(page)).toEqual({
        'builtin:paypay': await builtinDefinition(page, 'paypay', '一つ目'),
      });
    });

    test('一覧にまだ出ていない別のタブの行も、開くと読み込む', async ({ page }) => {
      const commit = await holdBuiltinWrite(page, 'paypay', '別のタブの保存');
      await editButton(page, 'paypay').click();
      await page.waitForTimeout(200);
      await commit();
      const name = page.locator('[name="csvFormatDisplayName"]');
      await expect(name).toHaveValue('別のタブの保存');
      await page.locator('[name="csvFormatSave"]').click();
      await expect(page.locator('#csvFormatBuiltinList')).toBeAttached();
      expect(await definitions(page)).toEqual({
        'builtin:paypay': await builtinDefinition(page, 'paypay', '別のタブの保存'),
      });
    });

    test('破棄の後で保存が失敗したら、一覧のまま失敗の文を出す', async ({ page }) => {
      // 上限まで保存してあるので、組み込みの初回の保存は失敗する
      await addRecords(
        page,
        Array.from({ length: 200 }, (_, i) => ({
          id: `custom-00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
          builtin: 'paypay',
        })),
      );
      await editButton(page, 'paypay').click();
      const release = await holdWrites(page);
      await page.locator('[name="csvFormatSave"]').click();
      await page.locator('[name="csvFormatDiscard"]').click();
      await expect(page.locator('#csvFormatBuiltinList')).toBeAttached();
      await page.evaluate(() => window.scrollTo(0, 100));
      await release();
      const message = page.locator('main [role="alert"]');
      await expect(message).toBeInViewport({ ratio: 1 });
      await expect(message).toContainText('200');
      expect(await scrollY(page)).toBe(100);
    });

    test('削除の確認を出すと、読み込み中の行は後ろで開かない', async ({ page }) => {
      await addRecords(page, NAMED_ROWS);
      await expect(page.locator('#csvFormatCustomList > li')).toHaveCount(3);
      const release = await holdWrites(page);
      await editButton(page, NAMED_ROWS[0]!.id).click();
      await page.locator(`[name="csvFormatDelete"][value="${NAMED_ROWS[1]!.id}"]`).click();
      await expect(page.locator('[name="csvFormatDialogConfirm"]')).toBeVisible();
      await release();
      await page.waitForTimeout(400);
      await expect(page.locator('[name="csvFormatSave"]')).toHaveCount(0);
      await page.locator('[name="csvFormatDialogCancel"]').click();
      await page.waitForTimeout(400);
      await expect(page.locator('[name="csvFormatSave"]')).toHaveCount(0);
      await expect(page.locator('#csvFormatCustomList > li')).toHaveCount(3);
    });

    test('破棄の確認中に保存が終わると、確認も閉じて元の位置の一覧を操作できる', async ({
      page,
    }) => {
      const before = await openLastBuiltin(page);
      await page.locator('[name="csvFormatDisplayName"]').fill('遅い保存');
      const release = await holdWrites(page);
      await page.locator('[name="csvFormatSave"]').click();
      await page.locator('[name="csvFormatDiscard"]').click();
      await expect(page.locator('[name="csvFormatDialogConfirm"]')).toBeVisible();
      await release();
      await expect(page.locator('[role="alertdialog"]')).toHaveCount(0);
      await expectListAt(page, before);
      expect(
        await page.evaluate(() => {
          const style = getComputedStyle(document.body);
          const focused = document.activeElement;
          return {
            overflow: style.overflow,
            pointerEvents: style.pointerEvents,
            focusLost: focused !== null && !focused.isConnected,
          };
        }),
      ).toEqual({ overflow: 'visible', pointerEvents: 'auto', focusLost: false });
      await page.locator('#csvFormatBuiltinList > li').last().locator('button').first().click();
      await expect(page.locator('[name="csvFormatSave"]')).toBeAttached();
    });

    test('保存すると元の位置へ戻り、結果の文が画面内に全部見える', async ({ page }) => {
      const before = await openLastBuiltin(page);
      await page.locator('[name="csvFormatDisplayName"]').fill('変更した名前');
      await scrollToBottom(page);
      await page.locator('[name="csvFormatSave"]').click();
      await expectListAt(page, before);
      await expect(page.locator('main [role="status"]')).toBeInViewport({ ratio: 1 });
    });
  });
}
