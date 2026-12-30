// 科目一覧のチェックは表示の状態を示し、復元で消える内容は確定の前に知らせる。
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { db } from '../db/db';
import { BOOK_TABLES } from '../backup/parts';
import { setSetting } from '../lib/settings';
import { stashSettingsTarget } from '../lib/settings-target';
import { m } from '../paraglide/messages';
import { ledger } from '../stores/ledger.svelte';
import { ACCOUNTS_2026 } from '../tax-schema/2026';

const { default: Settings } = await import('./Settings.svelte');

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('waitFor タイムアウト');
    }
    await new Promise((r) => setTimeout(r, 10));
  }
  flushSync();
}

let container: HTMLElement | undefined;
let instance: Record<string, unknown> | undefined;
let scrolled: Element[] = [];
const originalScrollIntoView = Element.prototype.scrollIntoView;

async function mountSettings(): Promise<void> {
  container = document.createElement('div');
  document.body.appendChild(container);
  instance = mount(Settings, { target: container, props: {} });
  await waitFor(() => (container!.textContent ?? '').includes('5270'));
}

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  await db.accounts.bulkAdd(ACCOUNTS_2026);
  await waitFor(
    () =>
      ledger.accounts.some((a) => a.code === '5200') &&
      !ledger.accounts.some((a) => a.code === '5270') &&
      ledger.frequentItems.length === 0 &&
      ledger.accountProfile === undefined,
  );
  scrolled = [];
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this);
  };
});

afterEach(() => {
  if (instance !== undefined) {
    unmount(instance);
    instance = undefined;
  }
  container?.remove();
  container = undefined;
  Element.prototype.scrollIntoView = originalScrollIntoView;
});

function accountRow(code: string): HTMLLIElement {
  return Array.from(container!.querySelectorAll('li')).find(
    (li) => li.querySelector('.font-mono')?.textContent?.trim() === code,
  ) as HTMLLIElement;
}

const checkbox = (code: string) => accountRow(code).querySelector('input')!;

describe('勘定科目の一覧', () => {
  test('チェック・件数・打ち消し線は表示の状態を示す', async () => {
    await mountSettings();

    expect(checkbox('5200').checked).toBe(true);
    expect(checkbox('5270').checked).toBe(false);
    expect(accountRow('5270').querySelector('.line-through')).not.toBeNull();
    const assets = ACCOUNTS_2026.filter((a) => a.category === 'asset');
    expect(container!.textContent).toContain(
      m.settings_account_active_count({ active: 5, total: assets.length }),
    );
  });

  test('切り替えると、表示の逆の値を指定として保存する', async () => {
    await mountSettings();

    const visible = () => ledger.accounts.map((a) => a.code);

    checkbox('5270').click();
    await waitFor(() => visible().includes('5270'));
    checkbox('5200').click();
    await waitFor(() => !visible().includes('5200'));

    expect((await db.accounts.get(['5270', 2026]))?.isActive).toBe(true);
    expect((await db.accounts.get(['5200', 2026]))?.isActive).toBe(false);
    expect((await db.accounts.get(['1110', 2026]))?.isActive).toBeUndefined();
  });

  test('仕訳の画面からの案内は、勘定科目の欄へ送る', async () => {
    stashSettingsTarget('accounts');

    await mountSettings();
    await waitFor(() => scrolled.length > 0);

    expect(scrolled[0]!.querySelector('h3')?.textContent).toBe(m.settings_account_title());
  });
});

describe('復元で消える内容の知らせ', () => {
  function bookTables(overrides: Record<string, unknown[]> = {}): Record<string, unknown[]> {
    const names = BOOK_TABLES.filter((n) => n !== 'frequentItems');
    return { ...Object.fromEntries(names.map((n) => [n, []])), ...overrides };
  }

  async function choose(tables: Record<string, unknown[]>): Promise<void> {
    const input = container!.querySelector<HTMLInputElement>(
      'input[type="file"][accept*=".json"][accept*=".zip"]',
    )!;
    const file = new File(
      [JSON.stringify({ version: 1, exportedAt: '2026-11-01T00:00:00.000Z', tables })],
      'backup.json',
    );
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await waitFor(() => container!.querySelector('input[name="restore-parts-books"]') !== null);
  }

  async function seedLocal(): Promise<void> {
    for (const id of ['a', 'b', 'c']) {
      await db.frequentItems.add({
        id,
        name: id,
        accountCode: '5200',
        createdAt: 1,
        updatedAt: 1,
      });
    }
    await setSetting('accountProfile', { industries: ['it'] });
    await waitFor(() => ledger.frequentItems.length === 3 && ledger.accountProfile !== undefined);
  }

  const text = () => container!.textContent ?? '';
  const itemNotice = () => m.settings_restore_frequent_items_dropped({ count: 3 });

  test('項目と設定の無いバックアップは、件数と未設定に戻ることを知らせる', async () => {
    await seedLocal();
    await mountSettings();

    await choose(bookTables({ settings: [] }));

    expect(text()).toContain(itemNotice());
    expect(text()).toContain(m.settings_restore_profile_dropped());
    for (const part of ['books', 'business']) {
      container!.querySelector<HTMLInputElement>(`input[name="restore-parts-${part}"]`)!.click();
      flushSync();
    }
    expect(text()).not.toContain(itemNotice());
    expect(text()).not.toContain(m.settings_restore_profile_dropped());
  });

  test('バックアップに項目と設定があれば知らせない', async () => {
    await seedLocal();
    await mountSettings();

    await choose(
      bookTables({
        frequentItems: [{ id: 'x', name: 'x', accountCode: '5200', createdAt: 1, updatedAt: 1 }],
        settings: [{ key: 'accountProfile', value: { industries: [] }, updatedAt: 1 }],
      }),
    );

    expect(text()).not.toContain(itemNotice());
    expect(text()).not.toContain(m.settings_restore_profile_dropped());
  });

  test('この端末に項目も設定も無ければ知らせない', async () => {
    await mountSettings();

    await choose(bookTables({ settings: [] }));

    expect(text()).not.toContain(m.settings_restore_frequent_items_dropped({ count: 0 }));
    expect(text()).not.toContain(m.settings_restore_profile_dropped());
  });
});
