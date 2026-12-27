import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { db } from '../db/db';
import { getSetting, setSetting } from '../lib/settings';
import { describeStorageError } from '../lib/storage-error';
import { markYearFiled } from '../domain/snapshots';
import { filedYearGuard } from '../lib/filed-year-guard.svelte';
import { m } from '../paraglide/messages';
import type { FixedAsset, JournalEntry } from '../db/types';

const { default: Settings } = await import('./Settings.svelte');

const uncaught: unknown[] = [];
window.addEventListener('error', (e) => uncaught.push(e.error ?? e.message));
window.addEventListener('unhandledrejection', (e) => uncaught.push(e.reason));

async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 4000,
): Promise<void> {
  const start = Date.now();
  while (!(await predicate())) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('waitFor タイムアウト');
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

const MOUNT_SENTINEL = 'ZZZ9';
let container: HTMLElement | undefined;
let instance: Record<string, unknown> | undefined;

function text(): string {
  return container?.textContent ?? '';
}

function section(): HTMLElement {
  return container!.querySelector<HTMLElement>('[data-testid="business-dates-section"]')!;
}

function sectionText(): string {
  return section().textContent ?? '';
}

function field(name: string): HTMLInputElement {
  return container!.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
}

function type(name: string, value: string): void {
  const el = field(name);
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
}

function buttonByText(label: string, root: ParentNode = container!): HTMLButtonElement | undefined {
  return Array.from(root.querySelectorAll('button')).find((b) => b.textContent?.trim() === label);
}

function rowOf(name: string): HTMLTableRowElement {
  return Array.from(container!.querySelectorAll('tbody tr')).find((tr) =>
    tr.querySelector('td')?.textContent?.trim().startsWith(name),
  ) as HTMLTableRowElement;
}

function cell(name: string, index: number): string {
  return rowOf(name).querySelectorAll('td')[index]?.textContent?.trim() ?? '';
}

function yen(s: string): number {
  return Number(s.replace(/[^\d]/g, ''));
}

async function mountSettings(): Promise<void> {
  await db.settings.put({
    key: 'homeOfficeAccountRatios',
    value: { [MOUNT_SENTINEL]: '0.30' },
    updatedAt: Date.now(),
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  instance = mount(Settings, { target: container, props: {} });
  await waitFor(() => text().includes(MOUNT_SENTINEL));
}

function opening(id: string, date: string): JournalEntry {
  return {
    id,
    date,
    year: Number(date.slice(0, 4)),
    description: '開業費計上（開業設定）',
    status: 'confirmed',
    source: 'opening',
    createdAt: 1,
    confirmedAt: 1,
  };
}

function smallAsset(i: number, overrides: Partial<FixedAsset> = {}): FixedAsset {
  return {
    id: `asset-${i}`,
    name: `PC${i}`,
    acquisitionDate: `2026-08-0${i}`,
    acquisitionCost: '290000',
    usefulLifeYears: 4,
    depreciationMethod: 'small-asset-special',
    accountCode: '1510',
    ...overrides,
  };
}

async function screenTotal(names: string[]): Promise<number> {
  await waitFor(() => names.every((n) => cell(n, 4) !== m.common_dash()));
  return names.reduce((s, n) => s + yen(cell(n, 4)), 0);
}

async function bookedTotal(): Promise<number> {
  const lines = await db.journalLines.where('side').equals('debit').toArray();
  return lines.reduce((s, l) => s + Number(l.amount), 0);
}

const SIX = [1, 2, 3, 4, 5, 6];

beforeEach(async () => {
  uncaught.length = 0;
  filedYearGuard.pending = null;
  await db.delete();
  await db.open();
  await setSetting('currentYear', 2026);
});

afterEach(async () => {
  vi.restoreAllMocks();
  if (instance !== undefined) {
    unmount(instance);
    instance = undefined;
  }
  container?.remove();
  container = undefined;
  filedYearGuard.pending = null;
  await db.delete();
});

describe('償却額の表示と仕訳が同じ開業日を使う（G1）', () => {
  test('開業日の設定が無く開業仕訳が 2026-07-01 なら、画面の償却額の合計と書く仕訳の合計はどちらも 1,480,208', async () => {
    await db.journalEntries.add(opening('op', '2026-07-01'));
    await db.fixedAssets.bulkAdd(SIX.map((i) => smallAsset(i)));
    await mountSettings();
    type('depreciationTargetNen', '2026');
    expect(await screenTotal(SIX.map((i) => `PC${i}`))).toBe(1480208);
    buttonByText(m.settings_asset_run_button())!.click();
    await waitFor(() => text().includes(m.settings_asset_run_success({ created: 6 })));
    expect(await bookedTotal()).toBe(1480208);
  });

  test('設定値 2026-01-01 と開業仕訳 2026-07-01 が違えば開業仕訳の日付で計算する', async () => {
    await db.journalEntries.add(opening('op', '2026-07-01'));
    await setSetting('businessStartDate', '2026-01-01');
    await db.fixedAssets.bulkAdd(SIX.map((i) => smallAsset(i)));
    await mountSettings();
    type('depreciationTargetNen', '2026');
    expect(await screenTotal(SIX.map((i) => `PC${i}`))).toBe(1480208);
  });

  test('開業日の読み込みに失敗したら理由を示して減価償却を止め、ほかの設定は読む', async () => {
    const failure = new Error('開業仕訳の読み込み失敗');
    const original = db.journalEntries.orderBy.bind(db.journalEntries);
    vi.spyOn(db.journalEntries, 'orderBy').mockImplementation((index) => {
      if (index === 'date') {
        throw failure;
      }
      return original(index);
    });
    await db.fixedAssets.add(smallAsset(1));
    await mountSettings();
    await waitFor(() =>
      text().includes(m.settings_asset_calc_blocked({ reasons: describeStorageError(failure) })),
    );
    expect(buttonByText(m.settings_asset_run_button())!.disabled).toBe(true);
    expect(cell('PC1', 4)).toBe(m.common_dash());
    expect(text()).toContain(MOUNT_SENTINEL);
  });

  test('計算に影響する問題のある資産があれば、開業日の読み込みに失敗していても減価償却を押せ、仕訳は作らず資産名と原因を示す', async () => {
    const original = db.journalEntries.orderBy.bind(db.journalEntries);
    vi.spyOn(db.journalEntries, 'orderBy').mockImplementation((index) => {
      if (index === 'date') {
        throw new Error('開業仕訳の読み込み失敗');
      }
      return original(index);
    });
    await db.fixedAssets.bulkAdd([
      smallAsset(1),
      smallAsset(2, { name: '壊れた資産', acquisitionCost: 'abc' }),
    ]);
    await mountSettings();
    type('depreciationTargetNen', '2026');
    await waitFor(() => text().includes('壊れた資産'));
    const run = buttonByText(m.settings_asset_run_button())!;
    expect(run.disabled).toBe(false);
    run.click();
    await waitFor(() => text().includes('⚠'));
    expect(text()).toContain(m.fixed_asset_invalid({ name: '壊れた資産', reasons: '' }));
    expect(await db.journalEntries.count()).toBe(0);
  });

  test.each([
    [
      '開業仕訳の日付が日付として読めない',
      async () => db.journalEntries.add(opening('op', '2026-02-30')),
      () => m.business_date_invalid_opening_entry({ value: '2026-02-30' }),
    ],
    [
      '保存された開業日が日付として読めない',
      async () => setSetting('businessStartDate', '2026/07/01'),
      () => m.business_date_invalid_setting_start({ value: '2026/07/01' }),
    ],
    [
      '保存された廃業日が日付として読めない',
      async () => setSetting('businessCloseDate', '2026/12/31'),
      () => m.business_date_invalid_setting_close({ value: '2026/12/31' }),
    ],
  ])('%s とき、一覧の上の警告に理由を示し、減価償却を押せない', async (_label, seed, message) => {
    await seed();
    await db.fixedAssets.add(
      smallAsset(1, { depreciationMethod: 'straight-line', acquisitionDate: '2025-01-01' }),
    );
    await mountSettings();
    type('depreciationTargetNen', '2026');
    await waitFor(() => cell('PC1', 4) === m.common_dash());
    await waitFor(() => text().includes(m.settings_asset_calc_blocked({ reasons: '' })));
    expect(text().split(m.settings_asset_calc_blocked({ reasons: '' }))[1]).toContain(message());
    expect(buttonByText(m.settings_asset_run_button())!.disabled).toBe(true);
  });

  test('問題のある資産があるときは、開業日・廃業日を読み込み中でも警告を出す', async () => {
    const original = db.journalEntries.orderBy.bind(db.journalEntries);
    vi.spyOn(db.journalEntries, 'orderBy').mockImplementation((index) => {
      if (index === 'date') {
        return {
          filter: () => ({ toArray: () => new Promise(() => {}) }),
        } as unknown as ReturnType<typeof original>;
      }
      return original(index);
    });
    await db.fixedAssets.bulkAdd([
      smallAsset(1),
      smallAsset(2, { name: '壊れた資産', acquisitionCost: 'abc' }),
    ]);
    await mountSettings();
    type('depreciationTargetNen', '2026');
    await waitFor(() => text().includes(m.settings_asset_calc_blocked({ reasons: '' })));
    expect(text().split(m.settings_asset_calc_blocked({ reasons: '' }))[1]).toContain('壊れた資産');
    expect(cell('PC1', 4)).toBe(m.common_dash());
  });

  test('セクションは説明と開業・廃業設定へのリンクを示し、日付の入力欄を持たない', async () => {
    await db.fixedAssets.add(smallAsset(1));
    await mountSettings();
    await waitFor(() => sectionText().includes(m.settings_business_dates_effective_title()));
    expect(sectionText()).toContain(m.opening_entry_title());
    expect(sectionText()).toContain(m.opening_entry_intro());
    expect(section().querySelector('input')).toBeNull();
    const link = section().querySelector('a[href="/opening-setup"]');
    expect(link?.textContent?.trim()).toBe(m.opening_entry_action());
  });

  test('読み込み中は「読み込み中…」、読み込めなかったときは理由つきの案内をセクションに示す', async () => {
    const failure = new Error('開業仕訳の読み込み失敗');
    const original = db.journalEntries.orderBy.bind(db.journalEntries);
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    vi.spyOn(db.journalEntries, 'orderBy').mockImplementation((index) => {
      if (index === 'date') {
        return {
          filter: () => ({
            toArray: async () => {
              await gate;
              throw failure;
            },
          }),
        } as unknown as ReturnType<typeof original>;
      }
      return original(index);
    });
    await mountSettings();
    await waitFor(() => section() !== null);
    expect(sectionText()).toContain(m.settings_business_dates_loading());
    release();
    await waitFor(() =>
      sectionText().includes(
        m.settings_business_dates_load_failed({ reason: describeStorageError(failure) }),
      ),
    );
    expect(sectionText()).not.toContain(m.settings_business_dates_loading());
  });

  test('開業仕訳も設定値も無いときは「未設定（通年扱い）」を示す', async () => {
    await mountSettings();
    await waitFor(() => section() !== null);
    await waitFor(() => sectionText().includes(m.settings_business_dates_effective_none()));
  });

  test('読み込み中は償却額を出さず、計算できない旨も出さず、減価償却を押せない', async () => {
    const original = db.journalEntries.orderBy.bind(db.journalEntries);
    vi.spyOn(db.journalEntries, 'orderBy').mockImplementation((index) => {
      if (index === 'date') {
        return {
          filter: () => ({ toArray: () => new Promise(() => {}) }),
        } as unknown as ReturnType<typeof original>;
      }
      return original(index);
    });
    await db.fixedAssets.bulkAdd([
      smallAsset(1, { depreciationMethod: 'straight-line', acquisitionDate: '2024-01-01' }),
      smallAsset(2, {
        depreciationMethod: 'straight-line',
        acquisitionDate: '2024-01-01',
        disposedDate: '2026-06-30',
        disposalType: 'sale',
        salePrice: '100000',
      }),
    ]);
    await mountSettings();
    type('depreciationTargetNen', '2026');
    await new Promise((r) => setTimeout(r, 100));
    expect(cell('PC1', 4)).toBe(m.common_dash());
    expect(buttonByText(m.settings_asset_run_button())!.disabled).toBe(true);
    expect(text()).not.toContain(m.settings_asset_calc_blocked({ reasons: '' }).slice(0, 10));
    expect(text()).not.toContain(m.settings_transfer_income_aggregate_title({ year: 2026 }));
    expect(uncaught).toEqual([]);
  });
});

describe('開業日・廃業日の表示（G7）', () => {
  test('年ごとの開業日と出どころ、廃業日、読めない開業仕訳の日付を並べる', async () => {
    await db.journalEntries.add(opening('op', '2023-05-01'));
    await db.journalEntries.add(opening('bad', '2025-02-30'));
    await setSetting('businessStartDate', '2026-07-01');
    await setSetting('businessCloseDate', '2026-12-31');
    await mountSettings();
    await waitFor(() => sectionText().includes('2023-05-01'));
    expect(sectionText()).toContain(
      m.settings_business_dates_effective_row({
        year: 2023,
        date: '2023-05-01',
        source: m.settings_business_dates_source_opening_entry(),
      }),
    );
    expect(sectionText()).toContain(
      m.settings_business_dates_effective_row({
        year: 2026,
        date: '2026-07-01',
        source: m.settings_business_dates_source_setting(),
      }),
    );
    expect(sectionText()).toContain(
      m.settings_business_dates_effective_close({ date: '2026-12-31' }),
    );
    expect(sectionText()).toContain(
      m.settings_business_dates_opening_entry_unreadable({ value: '2025-02-30' }),
    );
  });

  test('読めない設定値は、開業・廃業設定の画面で直す旨の文を示す', async () => {
    await db.journalEntries.add(opening('op', '2023-05-01'));
    await setSetting('businessStartDate', '2026/07/01');
    await setSetting('businessCloseDate', '2026/12/31');
    await mountSettings();
    await waitFor(() =>
      sectionText().includes(m.business_date_invalid_setting_start({ value: '2026/07/01' })),
    );
    expect(sectionText()).toContain(m.business_date_invalid_setting_close({ value: '2026/12/31' }));
    expect(uncaught).toEqual([]);
  });
});
