// 保留中の項目と台帳の資産について、取り返しのつかない操作の前に出す知らせを見る。
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { mount, unmount, type Component } from 'svelte';
import { db } from '../db/db';
import { BOOK_TABLES } from '../backup/parts';
import { toIndexable } from '../lib/decimal';
import { setSetting } from '../lib/settings';
import { takeSettingsTarget } from '../lib/settings-target';
import { ledger } from '../stores/ledger.svelte';
import { m } from '../paraglide/messages';
import { ACCOUNTS_2026 } from '../tax-schema/2026';
import type { PendingItem } from '../db/types';
import JournalList from './JournalList.svelte';
import Reports from './Reports.svelte';
import Settings from './Settings.svelte';

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('waitFor タイムアウト');
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

let container: HTMLElement | undefined;
let instance: Record<string, unknown> | undefined;
let originalScrollIntoView: typeof Element.prototype.scrollIntoView;
const scrolled: HTMLElement[] = [];

function show(component: Component): HTMLElement {
  container = document.createElement('div');
  document.body.appendChild(container);
  instance = mount(component, { target: container, props: {} });
  return container;
}

const pending = (id: string, date: string): PendingItem => ({
  id,
  type: 'undecided',
  kind: 'expense',
  description: '保留',
  date,
  amount: '100',
  createdAt: 1,
  updatedAt: 1,
});

beforeEach(async () => {
  await db.delete();
  await db.open();
  await db.accounts.bulkPut(ACCOUNTS_2026.map((a) => ({ ...a })));
  await setSetting('currentYear', 2026);
  await waitFor(() => ledger.currentYear === 2026);
  originalScrollIntoView = Element.prototype.scrollIntoView;
  scrolled.length = 0;
  Element.prototype.scrollIntoView = function (this: HTMLElement) {
    scrolled.push(this);
  };
});

afterEach(async () => {
  if (instance !== undefined) {
    unmount(instance);
    instance = undefined;
  }
  container?.remove();
  container = undefined;
  // 画面を閉じても続く読み取りが、閉じたデータベースに当たらないように待つ
  await new Promise((r) => setTimeout(r, 200));
  Element.prototype.scrollIntoView = originalScrollIntoView;
  vi.restoreAllMocks();
  await db.delete();
});

describe('訂正の確認', () => {
  async function openReverseDialog(): Promise<void> {
    const year = ledger.currentYear;
    await db.journalEntries.add({
      id: 'buy',
      date: `${year}-${String(new Date().getMonth() + 1).padStart(2, '0')}-15`,
      year,
      description: '資産の購入',
      status: 'confirmed',
      source: 'manual',
      createdAt: 1,
      confirmedAt: 1,
    });
    await db.journalLines.bulkAdd(
      (['debit', 'credit'] as const).map((side) => ({
        id: side,
        entryId: 'buy',
        side,
        accountCode: side === 'debit' ? '1510' : '1130',
        amount: '250000',
        amountIndexed: toIndexable('250000'),
        taxRate: 0,
        taxIncluded: true,
        invoiceCompliant: false,
      })),
    );
    const root = show(JournalList);
    await waitFor(() => (root.textContent ?? '').includes('資産の購入'));
    (
      [...root.querySelectorAll('tbody tr')].find((tr) =>
        (tr.textContent ?? '').includes('資産の購入'),
      ) as HTMLElement
    ).click();
    const button = () =>
      [...root.querySelectorAll('button')].find((b) =>
        (b.textContent ?? '').includes(m.journal_list_reverse_button()),
      );
    await waitFor(() => button() !== undefined);
    button()!.click();
    await waitFor(() =>
      (document.body.textContent ?? '').includes(m.journal_list_reverse_confirm_title()),
    );
  }

  const notice = () => document.body.querySelector('[data-testid="reverse-asset-notice"]');

  test('台帳に登録した資産がある仕訳は、残ることを知らせて台帳へ案内する', async () => {
    await db.fixedAssets.add({
      id: 'f1',
      name: 'パソコン',
      acquisitionDate: '2026-04-01',
      acquisitionCost: '250000',
      usefulLifeYears: 4,
      depreciationMethod: 'straight-line',
      accountCode: '1510',
      purchaseEntryId: 'buy',
    });
    await waitFor(() => ledger.fixedAssets.length === 1);

    await openReverseDialog();

    expect(notice()?.textContent).toContain(m.journal_list_reverse_asset_notice());
    const link = notice()!.querySelector('a')!;
    expect(link.getAttribute('href')).toBe('/settings');
    link.click();
    expect(takeSettingsTarget()).toBe('assets');
    window.history.pushState(null, '', '/');
  });

  test('登録していない仕訳には出さない', async () => {
    await openReverseDialog();

    expect(notice()).toBeNull();
  });
});

describe('年度ロックの確認', () => {
  async function openLockDialog(): Promise<void> {
    const root = show(Reports);
    const button = () =>
      [...root.querySelectorAll('button')].find((b) =>
        (b.textContent ?? '').includes(m.reports_lock_button()),
      );
    await waitFor(() => button() !== undefined && !button()!.disabled);
    button()!.click();
    await waitFor(() =>
      (document.body.textContent ?? '').includes(m.reports_lock_confirm_action()),
    );
  }

  const notice = () => document.body.querySelector('[data-testid="lock-pending-items"]');

  test('その年の日付の項目の件数を出す', async () => {
    await db.pendingItems.bulkAdd([
      pending('a', '2026-01-01'),
      pending('b', '2026-12-31'),
      pending('c', '2025-12-31'),
      pending('d', ''),
    ]);
    await waitFor(() => ledger.pendingItems.length === 4);

    await openLockDialog();

    expect(notice()?.textContent?.trim()).toBe(
      m.reports_lock_pending_items({ year: 2026, count: 2 }),
    );
  });

  test('台帳への登録を待つ購入は、未記帳の項目と分けて数える', async () => {
    await db.pendingItems.bulkAdd([
      pending('a', '2026-01-01'),
      { ...pending('b', '2026-02-01'), type: 'assetRegistration' },
    ]);
    await waitFor(() => ledger.pendingItems.length === 2);

    await openLockDialog();

    expect(notice()?.textContent?.trim()).toBe(
      m.reports_lock_pending_items({ year: 2026, count: 1 }),
    );
    expect(
      document.body.querySelector('[data-testid="lock-pending-assets"]')?.textContent?.trim(),
    ).toBe(m.reports_lock_pending_assets({ year: 2026, count: 1 }));
  });

  test('その年の項目が無ければ出さない', async () => {
    await db.pendingItems.add(pending('c', '2025-12-31'));
    await waitFor(() => ledger.pendingItems.length === 1);

    await openLockDialog();

    expect(notice()).toBeNull();
  });
});

describe('設定画面', () => {
  async function choose(tables: Record<string, unknown[]>): Promise<HTMLElement> {
    const root = show(Settings);
    const input = () =>
      root.querySelector<HTMLInputElement>('input[type="file"][accept*=".json"][accept*=".zip"]');
    await waitFor(() => input() !== null);
    const file = new File(
      [
        JSON.stringify({
          version: 1,
          exportedAt: '2026-11-01T00:00:00.000Z',
          parts: ['books', 'attachments', 'business', 'ai'],
          tables: {
            ...Object.fromEntries(BOOK_TABLES.map((name) => [name, []])),
            attachments: [],
            settings: [],
            ...tables,
          },
        }),
      ],
      'backup.json',
      { type: 'application/json' },
    );
    Object.defineProperty(input()!, 'files', { value: [file], configurable: true });
    input()!.dispatchEvent(new Event('change', { bubbles: true }));
    await waitFor(() => (root.textContent ?? '').includes(m.settings_restore_parts_title()));
    return root;
  }

  test('バックアップに無い保留中の項目の件数を、復元の前に出す', async () => {
    await db.pendingItems.bulkAdd([pending('a', ''), pending('b', ''), pending('c', '')]);
    await waitFor(() => ledger.pendingItems.length === 3);

    const root = await choose({ pendingItems: [pending('a', '')] });

    await waitFor(() =>
      (root.textContent ?? '').includes(m.settings_restore_pending_items_dropped({ count: 2 })),
    );
  });

  test('消える項目が無ければ出さない', async () => {
    await db.pendingItems.add(pending('a', ''));
    await waitFor(() => ledger.pendingItems.length === 1);

    const root = await choose({ pendingItems: [pending('a', '')] });

    expect(root.textContent).not.toContain(m.settings_restore_pending_items_dropped({ count: 1 }));
  });

  test('復元で消える登録待ちの購入は、未記帳の項目と分けて数える', async () => {
    await db.pendingItems.add({ ...pending('a', ''), type: 'assetRegistration' });
    await waitFor(() => ledger.pendingItems.length === 1);

    const root = await choose({ pendingItems: [] });

    await waitFor(() =>
      (root.textContent ?? '').includes(m.settings_restore_pending_assets_dropped({ count: 1 })),
    );
    expect(root.textContent).not.toContain(m.settings_restore_pending_items_dropped({ count: 1 }));
  });

  test('台帳への案内から開くと固定資産の欄へ送る', async () => {
    sessionStorage.setItem('aoiko:settings-target', 'assets');

    show(Settings);

    await waitFor(() => scrolled.length > 0);
    expect(scrolled[0]!.querySelector('h3')?.textContent).toBe(m.settings_asset_title());
  });
});
