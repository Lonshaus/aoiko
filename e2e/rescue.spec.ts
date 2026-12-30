import { expect, test, type Locator, type Page } from '@playwright/test';
import { m } from '../src/paraglide/messages.js';
import { buildFormAuditBackup, readDisclaimerVersion } from './fixtures/form-audit-seed';
import { acceptDisclaimer, setProcessingYear } from './helpers';
// 帳簿の写し。満杯の端末の代わりに、目印を書き、ページを閉じている間にデータベースを消す。
const MARKER_KEY = 'aoiko:rescue-marker';
const REPLACE_KEY = 'aoiko:rescue-replace';
const MARKER = { id: 'e2e', since: 1, starts: 0 };
// アプリを動かさずに、同じオリジンの保存領域だけを触れるページ。
const OUTSIDE = '/icons/icon-192.png';

async function start(page: Page): Promise<Locator> {
  await page.goto('/');
  await acceptDisclaimer(page);
  await setProcessingYear(page, 2026);
  const form = page.getByTestId('simple-entry-form');
  await expect(form).toBeVisible();
  return form;
}

async function record(form: Locator, amount: string): Promise<void> {
  for (const [name, value] of [
    ['simpleKind', 'movement'],
    ['simpleMovement', 'cardSettlement'],
  ]) {
    const radio = form.locator(`input[name="${name}"][value="${value}"]`);
    await radio.press('Space');
    await expect(radio).toBeChecked();
  }
  await form.locator('[name="simpleDate"]').fill('2026-06-30');
  await form.locator('[name="simple-amount"]').fill(amount);
  await expect(form.locator('button[type="submit"]')).toBeEnabled();
  await form.evaluate((el) => (el as HTMLFormElement).requestSubmit());
  await expect(form.getByText('仕訳を追加しました。')).toBeVisible();
}

async function setMarker(page: Page): Promise<void> {
  await page.evaluate(([key, value]) => localStorage.setItem(key!, value!), [
    MARKER_KEY,
    JSON.stringify(MARKER),
  ] as const);
}

async function addPhoto(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('aoiko');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction(['journalEntries', 'attachments'], 'readwrite');
          const entries = tx.objectStore('journalEntries').getAllKeys();
          entries.onsuccess = () => {
            tx.objectStore('attachments').put({
              id: 'photo',
              entryId: entries.result[0],
              blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
              mimeType: 'image/png',
              fileName: 'a.png',
              createdAt: 1,
            });
          };
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
  );
}

interface Ledger {
  amounts: string[];
  photo: number[] | null;
  year: unknown;
}

async function readLedger(page: Page): Promise<Ledger> {
  return page.evaluate(async () => {
    const request = <T>(r: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    const db = await request(indexedDB.open('aoiko'));
    const tx = db.transaction(['journalLines', 'attachments', 'settings']);
    const [lines, photo, year] = await Promise.all([
      request(tx.objectStore('journalLines').getAll()),
      request(tx.objectStore('attachments').get('photo')),
      request(tx.objectStore('settings').get('currentYear')),
    ]);
    db.close();
    return {
      amounts: lines.map((l: { side: string; amount: string }) => `${l.side} ${l.amount}`).sort(),
      photo: photo && [...new Uint8Array(await photo.blob.arrayBuffer())],
      year: year?.value,
    };
  });
}

async function deleteLedger(page: Page): Promise<void> {
  await page.goto(OUTSIDE);
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.deleteDatabase('aoiko');
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
      }),
  );
}

async function manifest(
  page: Page,
): Promise<{ time: number; counts: Record<string, number> } | null> {
  return page.evaluate(async () => {
    try {
      const root = await navigator.storage.getDirectory();
      const folder = await root.getDirectoryHandle('rescue');
      const file = await (await folder.getFileHandle('manifest.json')).getFile();
      return JSON.parse(await file.text());
    } catch {
      return null;
    }
  });
}

const copiedEntries = async (page: Page) => (await manifest(page))?.counts.journalEntries;
const notice = (page: Page, kind: string) => page.locator(`[data-rescue="${kind}"]`);
const shownTime = (page: Page, time: number, locale: string) =>
  page.evaluate(([t, l]) => new Date(t).toLocaleString(l), [time, locale] as const);

test('目印の無い普通の起動では、何も増えない', async ({ page }) => {
  await start(page);
  await page.reload();
  await expect(page.getByTestId('simple-entry-form')).toBeVisible();
  await expect(page.getByTestId('rescue-notice')).toHaveCount(0);
  const state = await page.evaluate(
    async (keys) => {
      const locks = await navigator.locks.query();
      return {
        stored: [localStorage.getItem(keys[0]!), sessionStorage.getItem(keys[1]!)],
        locks: [...(locks.held ?? []), ...(locks.pending ?? [])].map(({ name }) => name),
      };
    },
    [MARKER_KEY, REPLACE_KEY],
  );
  expect(state.stored).toEqual([null, null]);
  expect(state.locks.filter((name) => name?.startsWith('aoiko'))).toEqual([]);
  expect(await manifest(page)).toBeNull();
});

test.describe('写しを取り、戻す', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', '写しを取るのは Chromium だけ');

  test('データベースが消えても、仕訳・写真・設定が戻り、件数を知らせる', async ({ page }) => {
    let form = await start(page);
    await record(form, '1200');
    await addPhoto(page);
    await setMarker(page);
    await page.reload();
    await expect(notice(page, 'active')).toContainText(m.rescue_active({}, { locale: 'ja' }));
    form = page.getByTestId('simple-entry-form');
    await record(form, '3400');
    await expect.poll(() => copiedEntries(page)).toBe(2);
    const before = await readLedger(page);
    expect(before.photo).toEqual([1, 2, 3]);
    await deleteLedger(page);
    const { time } = (await manifest(page))!;
    await page.goto('/');
    await expect(notice(page, 'restored')).toContainText(
      m.rescue_restored({ time: await shownTime(page, time, 'ja'), count: 2 }, { locale: 'ja' }),
    );
    await expect(page.getByTestId('disclaimer-accept')).toHaveCount(0);
    expect(await readLedger(page)).toEqual(before);
    await page.reload();
    await expect(notice(page, 'active')).toBeVisible();
    await expect(notice(page, 'restored')).toHaveCount(0);
    expect(await readLedger(page)).toEqual(before);
  });

  async function openOther(page: Page): Promise<void> {
    await record(await start(page), '1200');
    await setMarker(page);
    await page.reload();
    await expect.poll(() => copiedEntries(page)).toBe(1);
    await deleteLedger(page);
    await page.evaluate((key) => localStorage.removeItem(key), MARKER_KEY);
    // 写しより先に別の帳簿ができていた状態にするため、写しのフォルダを隠して始める。
    await page.addInitScript(() => {
      if (sessionStorage.getItem('e2e-hide') !== null) {
        navigator.storage.getDirectory = () => Promise.reject(new DOMException('x', 'x'));
      }
    });
    await page.evaluate(() => sessionStorage.setItem('e2e-hide', '1'));
    await record(await start(page), '5600');
    await page.evaluate(() => sessionStorage.removeItem('e2e-hide'));
    await page.reload();
    await expect(notice(page, 'other')).toBeVisible();
  }

  async function confirmReplace(page: Page): Promise<void> {
    const label = m.rescue_other_put_back({}, { locale: 'ja' });
    await notice(page, 'other').getByRole('button', { name: label }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: label }).click();
  }

  test('確かめてから、写しに入れ替えられる', async ({ page }) => {
    await openOther(page);
    expect((await readLedger(page)).amounts).toEqual(['credit 5600', 'debit 5600']);
    await confirmReplace(page);
    await expect(notice(page, 'restored')).toBeVisible();
    expect((await readLedger(page)).amounts).toEqual(['credit 1200', 'debit 1200']);
  });

  test('入力が残っていてページに留まれば、後で再読み込みしても入れ替わらない', async ({ page }) => {
    await openOther(page);
    await page.locator('input[name="entryFormMode"][value="detailed"]').press('Space');
    await page.locator('[name="debit-amount-0"]').fill('777');
    let asked = 0;
    page.on('dialog', (dialog) => {
      asked++;
      void (asked === 1 ? dialog.dismiss() : dialog.accept());
    });
    await confirmReplace(page);
    await expect.poll(() => asked).toBe(1);
    await page.waitForTimeout(3200);
    const mark = () => page.evaluate((key) => sessionStorage.getItem(key), REPLACE_KEY);
    expect(await mark()).toBeNull();
    await page.reload();
    expect(asked).toBe(2);
    await expect(notice(page, 'other')).toBeVisible();
    expect(await mark()).toBeNull();
    expect((await readLedger(page)).amounts).toEqual(['credit 5600', 'debit 5600']);
  });

  test('全データを削除すると、写しも目印も残らない', async ({ page }) => {
    await record(await start(page), '1200');
    await setMarker(page);
    await page.reload();
    await expect.poll(() => copiedEntries(page)).toBe(1);
    await page.goto('/settings');
    await page
      .getByRole('button', { name: m.settings_data_clear_button({}, { locale: 'ja' }) })
      .click();
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: m.settings_clear_confirm_action({}, { locale: 'ja' }) })
      .click();
    await expect(page.getByTestId('disclaimer-accept')).toBeVisible();
    expect(await manifest(page)).toBeNull();
    expect(await page.evaluate((key) => localStorage.getItem(key), MARKER_KEY)).toBeNull();
    expect((await readLedger(page)).amounts).toEqual([]);
  });

  test('写しが壊れていれば起動を止め、ボタンで写しを消して始められる', async ({ page }) => {
    await record(await start(page), '1200');
    await setMarker(page);
    await page.reload();
    await expect.poll(() => copiedEntries(page)).toBe(1);
    await deleteLedger(page);
    await page.evaluate(async () => {
      const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('rescue');
      for await (const name of folder.keys()) {
        if (name.startsWith('data-')) {
          await folder.removeEntry(name);
        }
      }
    });
    await page.goto('/');
    await expect(page.getByText('写しが壊れています。')).toBeVisible();
    page.on('dialog', (dialog) => void dialog.accept());
    await page.getByRole('button', { name: '写しを使わずに始める' }).click();
    await expect(page.getByTestId('disclaimer-accept')).toBeVisible();
    expect(await manifest(page)).toBeNull();
  });
});
test.describe('帳簿が消えたことの通知', () => {
  const MARK_KEY = 'aoiko:ledger-exists';
  const mark = (page: Page) => page.evaluate((key) => localStorage.getItem(key), MARK_KEY);

  async function lose(page: Page): Promise<void> {
    await record(await start(page), '1200');
    await expect.poll(() => mark(page)).toBe('1');
    await deleteLedger(page);
    await page.goto('/');
    await expect(notice(page, 'lost')).toContainText(m.rescue_lost({}, { locale: 'ja' }));
    // 同意の記録も帳簿と一緒に消えている。
    await acceptDisclaimer(page);
  }

  test('データベースが消えると知らせ、閉じると出ない', async ({ page }) => {
    await lose(page);
    await page.reload();
    await notice(page, 'lost')
      .getByRole('button', { name: m.common_close({}, { locale: 'ja' }) })
      .click();
    await expect(notice(page, 'lost')).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId('simple-entry-form')).toBeVisible();
    await expect(notice(page, 'lost')).toHaveCount(0);
  });

  test('バックアップを復元すると出ない', async ({ page }) => {
    await lose(page);
    await page.goto('/settings');
    await page.locator('input[type=file][accept*=".json"]').setInputFiles({
      name: 'aoiko-backup.json',
      mimeType: 'application/json',
      buffer: Buffer.from(buildFormAuditBackup(readDisclaimerVersion())),
    });
    await page
      .getByRole('button', { name: m.settings_restore_apply({}, { locale: 'ja' }) })
      .click();
    await page
      .getByRole('button', {
        name: m.settings_restore_confirm_action({}, { locale: 'ja' }),
        exact: true,
      })
      .click();
    await expect.poll(() => mark(page)).toBe('1');
    await expect(notice(page, 'lost')).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole('navigation').first()).toBeVisible();
    await expect(notice(page, 'lost')).toHaveCount(0);
  });

  test('全データを削除した後は出ない', async ({ page }) => {
    // 保存領域を持たない実行環境でも削除を最後まで通すため、代わりを差し込む。
    await useFakeOpfs(page);
    await record(await start(page), '1200');
    await expect.poll(() => mark(page)).toBe('1');
    await page.goto('/settings');
    await page
      .getByRole('button', { name: m.settings_data_clear_button({}, { locale: 'ja' }) })
      .click();
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: m.settings_clear_confirm_action({}, { locale: 'ja' }) })
      .click();
    await expect(page.getByTestId('disclaimer-accept')).toBeVisible();
    expect(await mark(page)).toBeNull();
    await expect(notice(page, 'lost')).toHaveCount(0);
  });
});
// 通知の見た目は、写しを取れないブラウザでも確かめられるよう、保存領域の代わりを差し込んで出す。
async function useFakeOpfs(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const KEY = 'e2e-opfs';
    const load = () => JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, string>;
    const save = (files: Record<string, string>) =>
      localStorage.setItem(KEY, JSON.stringify(files));
    const missing = () => new DOMException('missing', 'NotFoundError');
    const folder = (path: string): unknown => ({
      kind: 'directory',
      getDirectoryHandle: async (name: string, options?: { create?: boolean }) => {
        const next = `${path}${name}/`;
        if (!options?.create && !Object.keys(load()).some((key) => key.startsWith(next))) {
          throw missing();
        }
        return folder(next);
      },
      getFileHandle: async (name: string, options?: { create?: boolean }) => {
        const key = path + name;
        if (load()[key] === undefined && !options?.create) {
          throw missing();
        }
        return {
          getFile: async () => {
            const text = atob(load()[key] ?? '');
            return new Blob([Uint8Array.from(text, (c) => c.charCodeAt(0))]);
          },
          createWritable: async () => {
            let text = '';
            return {
              write: async (bytes: Uint8Array) => {
                text = Array.from(bytes, (b) => String.fromCharCode(b)).join('');
              },
              close: async () => save({ ...load(), [key]: btoa(text) }),
              abort: async () => {},
            };
          },
        };
      },
      removeEntry: async (name: string) => {
        const files = load();
        for (const key of Object.keys(files)) {
          if (key === path + name || key.startsWith(`${path}${name}/`)) {
            delete files[key];
          }
        }
        save(files);
      },
      entries: async function* () {
        for (const key of Object.keys(load())) {
          const rest = key.startsWith(path) ? key.slice(path.length) : '/';
          if (!rest.includes('/')) {
            yield [rest, { kind: 'file' }];
          }
        }
      },
    });
    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: {
        getDirectory: async () => {
          if (sessionStorage.getItem('e2e-refuse') !== null) {
            throw new DOMException('refused', 'SecurityError');
          }
          return folder('');
        },
      },
    });
  });
}

async function expectFits(page: Page, box: Locator): Promise<void> {
  for (const element of [box, ...(await box.locator('p, a, button').all())]) {
    const { left, right, overflow } = await element.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return { left: rect.left, right: rect.right, overflow: el.scrollWidth - el.clientWidth };
    });
    expect(left).toBeGreaterThanOrEqual(0);
    expect(right).toBeLessThanOrEqual(320);
    expect(overflow).toBeLessThanOrEqual(0);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
}

for (const locale of ['ja', 'en', 'zh-TW'] as const) {
  test(`通知が幅 320px に収まる（${locale}）`, async ({ page }) => {
    await useFakeOpfs(page);
    await start(page);
    await page.evaluate((l) => localStorage.setItem('PARAGLIDE_LOCALE', l), locale);
    await setMarker(page);
    await page.setViewportSize({ width: 320, height: 640 });
    await page.reload();
    const active = notice(page, 'active');
    await expect(active).toContainText(m.rescue_active({}, { locale }));
    await expectFits(page, active);
    await active.getByRole('button', { name: m.common_close({}, { locale }) }).click();
    await expect(active).toHaveCount(0);

    await deleteLedger(page);
    const copyTime = async () => shownTime(page, (await manifest(page))!.time, locale);
    const time = await copyTime();
    await page.goto('/');
    const restored = notice(page, 'restored');
    await expect(restored).toContainText(m.rescue_restored({ time, count: 0 }, { locale }));
    await expectFits(page, restored);

    await page.evaluate(() => sessionStorage.setItem('e2e-refuse', '1'));
    await page.reload();
    const blocked = notice(page, 'blocked');
    await expect(blocked).toContainText(m.rescue_blocked({}, { locale }));
    await expectFits(page, blocked);

    await page.evaluate(() => {
      sessionStorage.removeItem('e2e-refuse');
      return new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('aoiko');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction(['settings', 'vendors'], 'readwrite');
          tx.objectStore('settings').put({ key: 'rescueLedgerId', value: 'another', updatedAt: 1 });
          tx.objectStore('vendors').put({ id: 'v', name: '青葉設計' });
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
        };
      });
    });
    await page.reload();
    const other = notice(page, 'other');
    await expect(other).toContainText(
      m.rescue_other({ time: await copyTime(), count: 0 }, { locale }),
    );
    await expectFits(page, other);

    await deleteLedger(page);
    // 写しが残っていると、帳簿が戻されて知らせが出ない
    await page.evaluate(async (key) => {
      const root = await navigator.storage.getDirectory();
      await root.removeEntry('rescue', { recursive: true });
      localStorage.removeItem(key);
      localStorage.setItem('aoiko:ledger-exists', '1');
    }, MARKER_KEY);
    await page.goto('/');
    const lost = notice(page, 'lost');
    await expect(lost).toContainText(m.rescue_lost({}, { locale }));
    await expectFits(page, lost);
  });
}
