// 読み込みの失敗を知らせる帯。閉じた後の新しい失敗では戻り、回復では戻らない。
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { ParserRule } from './db/types';
import { ACCOUNTS_2026 } from './tax-schema/2026';

type Database = typeof import('./db/db').db;

let close: (() => void) | undefined;

const settle = () => new Promise((r) => setTimeout(r, 100));
async function waitFor(predicate: () => unknown, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`waitFor タイムアウト: ${predicate.toString()}`);
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}
// message を持つ間だけ、その表の並べ替えの読み取りを失敗させる
function failable(db: Database, table: 'vendors' | 'parserRules') {
  const state: { message: string | undefined } = { message: undefined };
  const orderBy = db[table].orderBy.bind(db[table]);
  vi.spyOn(db[table], 'orderBy').mockImplementation(((index: string) => {
    const { message } = state;
    if (message === undefined) {
      return orderBy(index);
    }
    const chain = {
      reverse: () => chain,
      toArray: () => Promise.reject(new Error(message)),
    };
    return chain;
  }) as unknown as (typeof db)[typeof table]['orderBy']);
  return state;
}
// ストアと画面を読み直して、作った直後からの読み込みを扱う
async function load() {
  vi.resetModules();
  const { db } = await import('./db/db');
  await db.delete();
  await db.open();
  close = () => db.close();
  const { DISCLAIMER_VERSION } = await import('./lib/settings');
  await db.accounts.bulkAdd(ACCOUNTS_2026.map((a) => ({ ...a })));
  await db.settings.bulkPut(
    Object.entries({
      currentYear: 2026,
      entryFormMode: 'detailed',
      disclaimerAcceptedAt: 1,
      disclaimerAcceptedVersion: DISCLAIMER_VERSION,
    }).map(([key, value]) => ({ key, value, updatedAt: 1 })),
  );
  const vendors = failable(db, 'vendors');
  const parserRules = failable(db, 'parserRules');

  const mountApp = async () => {
    const { ledger } = await import('./stores/ledger.svelte');
    const { flushSync, mount, unmount } = await import('svelte');
    const { m } = await import('./paraglide/messages');
    const { default: App } = await import('./App.svelte');
    const container = document.createElement('div');
    document.body.appendChild(container);
    const instance = mount(App, { target: container, props: {} });
    flushSync();
    close = () => {
      unmount(instance);
      container.remove();
      db.close();
    };
    const banner = () =>
      Array.from(container.querySelectorAll('span')).find(
        (s) => s.textContent === m.error_banner_message(),
      )?.parentElement;
    const dismiss = () => {
      banner()!.querySelector('button')!.click();
      flushSync();
      expect(banner()).toBeUndefined();
    };
    const amount = () => container.querySelector<HTMLInputElement>('[name="debit-amount-0"]');
    return { ledger, flushSync, container, banner, dismiss, amount };
  };
  return { db, vendors, parserRules, mountApp };
}

afterEach(async () => {
  // 画面の後続の読み取りが、閉じたデータベースに当たらないように待つ
  await new Promise((r) => setTimeout(r, 200));
  close?.();
  close = undefined;
  vi.restoreAllMocks();
});

describe('読み込みの失敗の帯', { timeout: 20_000 }, () => {
  test.each([
    ['boom-vendors', 'boom-accounts'],
    ['boom-same', 'boom-same'],
  ])('帯を閉じた後の別の失敗で、入力を残したまま帯が戻る（%s / %s）', async (first, second) => {
    const loaded = await load();
    loaded.vendors.message = first;
    const app = await loaded.mountApp();
    await waitFor(() => app.banner() && app.amount());
    app.dismiss();

    const input = app.amount()!;
    input.value = '1234';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    app.flushSync();

    const get = loaded.db.settings.get.bind(loaded.db.settings);
    vi.spyOn(loaded.db.settings, 'get').mockImplementation(((key: 'currentYear') =>
      (key as string) === 'accountProfile'
        ? Promise.reject(new Error(second))
        : get(key)) as unknown as typeof loaded.db.settings.get);
    await loaded.db.settings.put({
      key: 'accountProfile',
      value: { industries: [] },
      updatedAt: 2,
    });
    await waitFor(() => app.banner());
    expect(app.amount()).toBe(input);
    expect(input.value).toBe('1234');
  });

  test('帯を閉じた後は、後の失敗が直っても前の失敗が残っているだけでは戻らない', async () => {
    const loaded = await load();
    loaded.vendors.message = 'boom-first';
    const app = await loaded.mountApp();
    await waitFor(() => app.banner() && app.amount());
    await loaded.db.parserRules.add({ id: 'p1', priority: 1 } as ParserRule);
    await waitFor(() => app.ledger.parserRules.length === 1);

    loaded.parserRules.message = 'boom-later';
    await loaded.db.parserRules.add({ id: 'p2', priority: 2 } as ParserRule);
    await waitFor(() => app.ledger.lastError === 'boom-later');
    app.flushSync();
    app.dismiss();

    loaded.parserRules.message = undefined;
    await loaded.db.parserRules.add({ id: 'p3', priority: 3 } as ParserRule);
    await waitFor(() => app.ledger.parserRules.length === 3);
    await settle();
    app.flushSync();
    expect(app.ledger.lastError).toBe('boom-first');
    expect(app.banner()).toBeUndefined();
  });

  test('画面を出す前に直った失敗では、帯を出さない', async () => {
    const loaded = await load();
    const { ledger } = await import('./stores/ledger.svelte');
    await loaded.db.parserRules.add({ id: 'p1', priority: 1 } as ParserRule);
    await waitFor(() => ledger.parserRules.length === 1);
    loaded.parserRules.message = 'boom';
    await loaded.db.parserRules.add({ id: 'p2', priority: 2 } as ParserRule);
    await waitFor(() => ledger.errorCount === 1);
    loaded.parserRules.message = undefined;
    await loaded.db.parserRules.add({ id: 'p3', priority: 3 } as ParserRule);
    await waitFor(() => ledger.parserRules.length === 3);
    expect(ledger.lastError).toBeNull();

    const app = await loaded.mountApp();
    await waitFor(() => app.amount());
    await settle();
    app.flushSync();
    expect(app.banner()).toBeUndefined();
  });
});

describe('捕まえられなかった失敗の帯', { timeout: 30_000 }, () => {
  // モジュールを読み直した後のものを使う。
  async function open() {
    const loaded = await load();
    const app = await loaded.mountApp();
    const { m } = await import('./paraglide/messages');
    const { closedError, fullError } = await import('./lib/storage-error.test-helper');
    await waitFor(() => app.amount());
    const shown = () => app.container.querySelector('.sticky > div > span')?.textContent ?? null;
    const reject = (reason: unknown) => {
      window.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason }));
      app.flushSync();
    };
    const close = () => {
      app.container.querySelector<HTMLButtonElement>('.sticky > div > button')!.click();
      app.flushSync();
    };
    return { loaded, app, m, closedError, fullError, shown, reject, close };
  }

  test.each([
    ['unhandledrejection', '容量不足'],
    ['unhandledrejection', '接続の切断'],
    ['error', '容量不足'],
  ])('%s の%sは、原因の文言を出す', async (type, cause) => {
    const banner = await open();
    const full = cause === '容量不足';
    const thrown = full ? banner.fullError() : banner.closedError();
    if (type === 'error') {
      window.dispatchEvent(new ErrorEvent('error', { error: thrown, message: 'x' }));
      banner.app.flushSync();
    } else {
      banner.reject(thrown);
    }
    expect(banner.shown()).toBe(
      full ? banner.m.common_storage_full() : banner.m.common_storage_closed(),
    );
  });

  test('原因の分からない失敗は、これまでの文言を出す', async () => {
    const banner = await open();
    banner.reject(new Error('boom'));
    expect(banner.shown()).toBe(banner.m.error_banner_message());
  });

  test('原因を出している間は、原因の分からない失敗で置き換えない', async () => {
    const banner = await open();
    banner.reject(banner.fullError());
    banner.reject(new Error('boom'));
    expect(banner.shown()).toBe(banner.m.common_storage_full());
  });

  test('閉じた後の原因の分からない失敗は、これまでの文言を出す', async () => {
    const banner = await open();
    banner.reject(banner.fullError());
    banner.close();
    expect(banner.shown()).toBeNull();
    banner.reject(new Error('boom'));
    expect(banner.shown()).toBe(banner.m.error_banner_message());
  });

  test('帳簿の購読の失敗は、これまでの文言を出す', async () => {
    const banner = await open();
    banner.loaded.parserRules.message = 'DatabaseClosedError';
    await banner.loaded.db.parserRules.add({ id: 'p1', priority: 1 } as ParserRule);
    await waitFor(() => banner.shown() !== null);
    expect(banner.shown()).toBe(banner.m.error_banner_message());
  });
});
