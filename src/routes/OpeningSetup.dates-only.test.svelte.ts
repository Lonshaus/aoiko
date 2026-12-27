// 開業・廃業設定：日付だけの保存、進めない理由、確認画面の案内、各確認。
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { db } from '../db/db';
import { getSetting, setSetting } from '../lib/settings';
import { markYearFiled } from '../domain/snapshots';
import { generateOpeningEntries } from '../domain/business-opening';
import { filedYearGuard } from '../lib/filed-year-guard.svelte';
import { ledger } from '../stores/ledger.svelte';
import { m } from '../paraglide/messages';
import type { JournalEntry, ReportSnapshotData } from '../db/types';
import { loadEffectiveBusinessDates } from '../domain/depreciation';
import { hasUnsavedChanges } from '../router.svelte';
import { smallAssetAnnualCap } from '../tax-schema/2026/limits';

const { default: OpeningSetup } = await import('./OpeningSetup.svelte');

const ALL_YEARS = Array.from({ length: 80 }, (_, i) => 2020 + i);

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

const settle = () => new Promise((r) => setTimeout(r, 100));

let container: HTMLElement | undefined;
let instance: Record<string, unknown> | undefined;

const text = () => container?.textContent ?? '';
const bodyText = () => document.body.textContent ?? '';

function button(label: string, root: ParentNode = container!): HTMLButtonElement | undefined {
  return [...root.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent?.trim() === label,
  );
}

function input(name: string): HTMLInputElement {
  return container!.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
}

function type(name: string, value: string): void {
  const el = input(name);
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
}

const typeStart = (value: string) => type('jigyoStartDate', value);
const typeClose = (value: string) => type('jigyoCloseDate', value);

async function render(): Promise<void> {
  container = document.createElement('div');
  document.body.appendChild(container);
  instance = mount(OpeningSetup, { target: container, props: {} });
  await waitFor(() => container!.querySelector('input[name="jigyoStartDate"]') !== null);
}

function destroy(): void {
  if (instance !== undefined) {
    unmount(instance);
    instance = undefined;
  }
  container?.remove();
  container = undefined;
}

function addExpense(): void {
  type('openingKeihiTitle', '名刺');
  type('openingKeihiAmount', '10000');
  input('openingKeihiAmount')
    .closest('form')!
    .querySelector<HTMLButtonElement>('button[type="submit"]')!
    .click();
  flushSync();
}

function preview(): void {
  button(m.opening_action_preview())!.click();
  flushSync();
}
// 項目が無ければ「保存」、あれば「作成する」
function act(label: string = m.settings_action_save()): void {
  button(label)!.click();
}

const create = () => act(m.opening_action_confirm());

async function saveDates(): Promise<void> {
  preview();
  act();
}

async function seedOpening(start: string): Promise<void> {
  await generateOpeningEntries(
    {
      businessStartDate: start,
      expenses: [{ name: '名刺', amount: '10000' }],
      expenseAmortization: 'immediate',
      convertedAssets: [],
      customItems: [],
    },
    { allowedFiledYears: ALL_YEARS },
  );
}

function openingEntry(id: string, date: string): JournalEntry {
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

async function lockYears(...years: number[]): Promise<void> {
  const pl: ReportSnapshotData & { type: 'pl' } = {
    type: 'pl',
    data: { rows: [], totalRevenue: '0', totalExpense: '0', netIncome: '0' },
  };
  const monthlySales: ReportSnapshotData & { type: 'monthly-sales' } = {
    type: 'monthly-sales',
    data: { months: [] },
  };
  for (const y of years) {
    await markYearFiled(y, { monthlySales, pl }, `${y}-12-31`);
  }
}
// 償却仕訳のある固定資産。日付を変えると確認が出る
async function seedDepreciated(): Promise<void> {
  await db.fixedAssets.add({
    id: 'asset-1',
    name: 'PC1',
    acquisitionDate: '2023-06-01',
    acquisitionCost: '290000',
    usefulLifeYears: 4,
    depreciationMethod: 'small-asset-special',
    accountCode: '1510',
  });
  await db.journalEntries.add({
    ...openingEntry('dep', '2023-12-31'),
    source: 'manual',
    description: '減価償却 PC1 #asset-1',
  });
  await waitFor(() => ledger.fixedAssets.length === 1);
}

async function waitDateChangeDialog(): Promise<void> {
  await waitFor(() => bodyText().includes(m.settings_business_dates_confirm_title()));
}

async function answerDateChange(label: string): Promise<void> {
  await waitDateChangeDialog();
  button(label, document.body)!.click();
  await waitFor(() => !bodyText().includes(m.settings_business_dates_confirm_title()));
}

const acceptDateChange = () => answerDateChange(m.settings_business_dates_confirm_action());
const cancelDateChange = () => answerDateChange(m.common_cancel());

const storedStart = () => getSetting('businessStartDate');
const storedClose = () => getSetting('businessCloseDate');
const done = () => text().includes(m.opening_dates_only_done());

beforeEach(async () => {
  filedYearGuard.pending = null;
  await db.delete();
  await db.open();
});

afterEach(async () => {
  vi.restoreAllMocks();
  destroy();
  filedYearGuard.pending = null;
  await db.delete();
});

function blocked(): string {
  return (
    container!.querySelector('[data-testid="opening-blocked-reason"]')?.textContent?.trim() ?? ''
  );
}

function expectBlocked(reason: string): void {
  expect(blocked()).toBe(reason);
  expect(button(m.opening_action_preview())!.disabled).toBe(true);
}

describe('日付だけの保存', () => {
  test.each([
    ['開業日だけ', {}, { start: '2026-04-01' }, ['2026-04-01', undefined]],
    ['廃業日だけ', {}, { close: '2026-12-31' }, [undefined, '2026-12-31']],
    ['両方', {}, { start: '2026-04-01', close: '2026-12-31' }, ['2026-04-01', '2026-12-31']],
    ['開業日を消す', { start: '2026-04-01' }, { start: '' }, [undefined, undefined]],
    ['廃業日を消す', { close: '2026-12-31' }, { close: '' }, [undefined, undefined]],
  ])('%s：仕訳も固定資産も作らない', async (_label, seed, edit, expected) => {
    const stored = seed as { start?: string; close?: string };
    const typed = edit as { start?: string; close?: string };
    if (stored.start !== undefined) {
      await setSetting('businessStartDate', stored.start);
    }
    if (stored.close !== undefined) {
      await setSetting('businessCloseDate', stored.close);
    }
    await render();
    if (typed.start !== undefined) {
      typeStart(typed.start);
    }
    if (typed.close !== undefined) {
      typeClose(typed.close);
    }
    preview();
    expect(text()).toContain(m.opening_dates_only_title());
    expect(button(m.opening_action_confirm())).toBeUndefined();
    act();
    await waitFor(done);
    expect([await storedStart(), await storedClose()]).toEqual(expected);
    expect(await db.journalEntries.count()).toBe(0);
    expect(await db.fixedAssets.count()).toBe(0);
    expect(container!.querySelector('a[href="/settings"]')).not.toBeNull();
  });

  test('初めて開いたときは開業日が空欄で、廃業日だけでも保存できる', async () => {
    await render();
    expect(input('jigyoStartDate').value).toBe('');
    expect(input('jigyoCloseDate').value).toBe('');
    expectBlocked(m.opening_nothing_to_save());
    typeClose('2026-12-31');
    expect(blocked()).toBe('');
  });

  test('開業仕訳のある年に廃業日だけを変えても、開業仕訳は変えない', async () => {
    await seedOpening('2026-07-01');
    const before = await db.journalEntries.toArray();
    await render();
    typeClose('2026-12-31');
    await saveDates();
    await waitFor(done);
    expect(await storedClose()).toBe('2026-12-31');
    expect(await storedStart()).toBeUndefined();
    expect(await db.journalEntries.toArray()).toEqual(before);
  });

  test('画面は説明と 2 つの欄の見出しを示し、開業仕訳の無い年の開業日と再開業の期間を欄の下に示す', async () => {
    await setSetting('businessStartDate', '2026-05-20');
    await render();
    expect(text()).toContain(m.settings_business_dates_intro());
    expect(text()).toContain(m.opening_start_date_title());
    expect(text()).toContain(m.opening_business_close_date());
    expect(text()).toContain(m.settings_business_dates_start_used({ year: 2026 }));
    expect(text()).not.toContain(m.settings_business_dates_close_reopen());
    typeClose('2026-03-31');
    expect(text()).toContain(m.settings_business_dates_close_reopen());
  });

  test('開業仕訳のある年の廃業日の設定値が開業仕訳より前なら、再開業した期間として計算する旨を示す', async () => {
    await db.journalEntries.add(openingEntry('op', '2026-07-01'));
    await setSetting('businessCloseDate', '2026-03-31');
    await render();
    expect(text()).toContain(m.settings_business_dates_close_reopen());
  });

  test('設定値と開業仕訳の日付が違う年は、欄に開業仕訳の日付を入れる', async () => {
    await db.journalEntries.add(openingEntry('op', '2026-07-01'));
    await setSetting('businessStartDate', '2026-01-01');
    await render();
    expect(input('jigyoStartDate').value).toBe('2026-07-01');
    expect(text()).not.toContain(m.settings_business_dates_start_used({ year: 2026 }));
  });

  test('開業仕訳の無い年の設定値を空欄で保存すると消えて通年になる', async () => {
    await db.journalEntries.add(openingEntry('op', '2023-05-01'));
    await setSetting('businessStartDate', '2026-07-01');
    await render();
    expect(input('jigyoStartDate').value).toBe('2026-07-01');
    expect(text()).toContain(m.settings_business_dates_start_used({ year: 2026 }));
    typeStart('');
    preview();
    expect(text()).toContain(
      m.opening_change_start_row({
        year: 2026,
        before: '2026-07-01',
        after: m.opening_change_none(),
      }),
    );
    act();
    await waitFor(done);
    expect(await storedStart()).toBeUndefined();
    const { businessStartDates } = await loadEffectiveBusinessDates();
    expect(smallAssetAnnualCap(2026, businessStartDates).toString()).toBe('3000000');
  });
});

describe('確認画面へ進めない理由', () => {
  test('日付として読めない値：理由を示し、保存しない', async () => {
    await setSetting('businessStartDate', '2026-05-20');
    await render();
    // 日付の欄に対応しないブラウザは文字として受け取るため、欄を文字の入力に切り替えて再現する
    input('jigyoStartDate').type = 'text';
    typeStart('2026-02-30');
    expectBlocked(m.opening_dates_invalid());
    expect(text().split(m.opening_dates_invalid())).toHaveLength(2);
    preview();
    expect(button(m.settings_action_save())).toBeUndefined();
    expect(await storedStart()).toBe('2026-05-20');
  });

  test('項目があるのに開業日が空欄', async () => {
    await render();
    addExpense();
    expectBlocked(m.opening_start_required());
  });

  test.each([
    ['openingKeihiTitle', '名刺'],
    ['openingKeihiAmount', '100'],
    ['convertedAssetTitle', 'PC'],
    ['convertedAssetAcquisitionCost', '100'],
    ['convertedAssetAcquisitionDate', '2025-01-01'],
    ['customItemTitle', '敷金'],
    ['customItemAmount', '100'],
  ])('項目が無く、追加していない入力（%s）が残っている', async (name, value) => {
    await render();
    typeClose('2026-12-31');
    type(name, value);
    expectBlocked(m.opening_pending_item());
  });

  test('項目が無く、開業仕訳のある年の開業日を入れた（同じ日付でも）', async () => {
    await db.journalEntries.add(openingEntry('op', '2026-07-01'));
    await setSetting('businessStartDate', '2025-01-01');
    await render();
    typeStart('2026-07-01');
    expectBlocked(m.opening_start_has_entry({ year: 2026, date: '2026-07-01' }));
    typeStart('2026-09-01');
    expectBlocked(m.opening_start_has_entry({ year: 2026, date: '2026-07-01' }));
  });

  test('開業仕訳のある年の開業日は、設定値だけを変えることもできない', async () => {
    await db.journalEntries.add(openingEntry('op', '2023-04-01'));
    await setSetting('businessStartDate', '2023-05-01');
    await render();
    typeStart('2023-06-01');
    expectBlocked(m.opening_start_has_entry({ year: 2023, date: '2023-04-01' }));
    expect(await storedStart()).toBe('2023-05-01');
  });

  test('開業仕訳と設定値がどちらも 2026-07-01 で開業日を消しても、設定値は変えない', async () => {
    await db.journalEntries.add(openingEntry('op', '2026-07-01'));
    await setSetting('businessStartDate', '2026-07-01');
    await render();
    typeStart('');
    expectBlocked(m.opening_start_has_entry({ year: 2026, date: '2026-07-01' }));
    expect(await storedStart()).toBe('2026-07-01');
  });

  test('2023 と 2026 に開業仕訳があり 2023 の日付を入れると、変わる行は出さずに止める', async () => {
    await db.journalEntries.bulkAdd([
      openingEntry('a', '2023-04-01'),
      openingEntry('b', '2026-07-01'),
    ]);
    await render();
    typeStart('2023-04-01');
    expectBlocked(m.opening_start_has_entry({ year: 2023, date: '2023-04-01' }));
    preview();
    expect(button(m.settings_action_save())).toBeUndefined();
  });

  test('日付を変えていなければ進めない', async () => {
    await setSetting('businessStartDate', '2026-04-01');
    await render();
    expectBlocked(m.opening_nothing_to_save());
    typeStart('2026-05-01');
    typeStart('2026-04-01');
    expectBlocked(m.opening_nothing_to_save());
  });
});

describe('確認画面の案内', () => {
  test('項目があるときは使う開業日を示し、変わる行と使われなくなる開業日の案内を出す', async () => {
    await setSetting('businessStartDate', '2025-04-01');
    await render();
    typeStart('2026-07-01');
    addExpense();
    preview();
    expect(text()).toContain(m.opening_preview_start_date({ date: '2026-07-01' }));
    expect(text()).toContain(
      m.opening_change_start_row({
        year: 2025,
        before: '2025-04-01',
        after: m.opening_change_none(),
      }),
    );
    expect(text()).toContain(
      m.opening_change_start_row({
        year: 2026,
        before: m.opening_change_none(),
        after: '2026-07-01',
      }),
    );
    expect(text()).toContain(
      m.opening_start_date_replace_notice({ old: '2025-04-01', year: 2025 }),
    );
  });

  test('廃業日を別の年にすると、使われなくなる廃業日の案内と変わる行を出す', async () => {
    await setSetting('businessCloseDate', '2025-03-31');
    await render();
    typeClose('2026-12-31');
    preview();
    expect(text()).toContain(
      m.opening_change_close_row({ before: '2025-03-31', after: '2026-12-31' }),
    );
    expect(text()).toContain(
      m.opening_close_date_replace_notice({ old: '2025-03-31', year: 2025 }),
    );
  });

  test('2026 に開業仕訳があり 2025-10-01 を入れると、再開業ではなく開業仕訳が残る旨を示す', async () => {
    await db.journalEntries.add(openingEntry('op', '2026-07-01'));
    await render();
    typeStart('2025-10-01');
    preview();
    expect(text()).toContain(m.opening_start_before_entries({ years: '2026' }));
    expect(text()).not.toContain(m.opening_start_reopening({ years: '2026', year: 2025 }));
  });

  test('2023 に開業仕訳があり 2026 の開業日を入れると、再開業として計算する旨を示す', async () => {
    await db.journalEntries.add(openingEntry('op', '2023-04-01'));
    await render();
    typeStart('2026-07-01');
    preview();
    expect(text()).toContain(m.opening_start_reopening({ years: '2023', year: 2026 }));
  });

  test('開業仕訳と別の年の使われている設定値は欄に出て、消すと行にその年を示す', async () => {
    await db.journalEntries.add(openingEntry('op', '2023-04-01'));
    await setSetting('businessStartDate', '2026-05-01');
    await render();
    expect(input('jigyoStartDate').value).toBe('2026-05-01');
    typeStart('');
    preview();
    expect(text()).toContain(
      m.opening_change_start_row({
        year: 2026,
        before: '2026-05-01',
        after: m.opening_change_none(),
      }),
    );
    act();
    await waitFor(done);
    expect(await storedStart()).toBeUndefined();
  });

  test('開業仕訳の日付 2026-02-30 を覆っていた設定値を消すと、開業仕訳の問題の文を示し、置換の案内は出さない', async () => {
    await db.journalEntries.add(openingEntry('op', '2026-02-30'));
    await setSetting('businessStartDate', '2026-03-01');
    await render();
    typeStart('');
    preview();
    expect(text()).toContain(m.business_date_invalid_opening_entry({ value: '2026-02-30' }));
    expect(text()).not.toContain(
      m.opening_start_date_replace_notice({ old: '2026-03-01', year: 2026 }),
    );
  });
});

describe('読めない値', () => {
  test('開業仕訳の日付 2026-02-30 が読めなくても、2026 年の開業日を入れると計算が戻る', async () => {
    await db.journalEntries.add(openingEntry('op', '2026-02-30'));
    await render();
    expect(text()).toContain(
      m.settings_business_dates_opening_entry_unreadable({ value: '2026-02-30' }),
    );
    await expect(loadEffectiveBusinessDates()).rejects.toThrow(
      m.business_date_invalid_opening_entry({ value: '2026-02-30' }),
    );
    typeStart('2026-03-01');
    await saveDates();
    await waitFor(done);
    expect((await loadEffectiveBusinessDates()).businessStartDates).toEqual(['2026-03-01']);
  });

  test('読めない開業日の設定値は元の値と説明を示し、入れて保存すると置き換わる', async () => {
    await db.journalEntries.add(openingEntry('op', '2023-05-01'));
    await setSetting('businessStartDate', '2026/07/01');
    await render();
    expect(text()).toContain('2023-05-01');
    expect(text()).toContain(m.settings_business_dates_source_opening_entry());
    expect(text()).toContain(m.settings_business_dates_stored_unreadable({ value: '2026/07/01' }));
    expect(input('jigyoStartDate').value).toBe('');
    typeStart('2026-07-01');
    preview();
    expect(text()).toContain(m.opening_unreadable_removed({ value: '2026/07/01' }));
    act();
    await waitFor(done);
    expect(await storedStart()).toBe('2026-07-01');
    expect((await loadEffectiveBusinessDates()).businessStartDates).toEqual([
      '2023-05-01',
      '2026-07-01',
    ]);
  });

  test('読めない廃業日は、入れて置き換えることも、空欄のまま消すこともできる', async () => {
    await setSetting('businessCloseDate', '2026/12/31');
    await render();
    expect(input('jigyoCloseDate').value).toBe('');
    expect(text()).toContain(m.settings_business_dates_stored_unreadable({ value: '2026/12/31' }));
    preview();
    expect(text()).toContain(m.opening_unreadable_removed({ value: '2026/12/31' }));
    button(m.opening_action_back())!.click();
    flushSync();
    typeClose('2026-11-30');
    await saveDates();
    await waitFor(done);
    expect(await storedClose()).toBe('2026-11-30');
  });

  test('開業仕訳がある間に読めない開業日を消しても、計算は変わらないので確認を出さない', async () => {
    await seedDepreciated();
    await db.journalEntries.add(openingEntry('op', '2023-05-01'));
    await setSetting('businessStartDate', '2026/07/01');
    await lockYears(2023, 2026);
    await render();
    const confirm = vi.spyOn(filedYearGuard, 'confirm');
    await saveDates();
    await waitFor(done);
    expect(await storedStart()).toBeUndefined();
    expect(confirm).not.toHaveBeenCalled();
    expect(bodyText()).not.toContain(m.settings_business_dates_confirm_title());
  });
});

describe('申告済みと償却の確認', () => {
  test('日付だけ：開業日を変える年から今年までを確かめ、どちらの確認を取り消しても書かない', async () => {
    await setSetting('currentYear', 2027);
    await setSetting('businessStartDate', '2026-07-01');
    await seedDepreciated();
    await lockYears(2026, 2027);
    await waitFor(() => ledger.currentYear === 2027);
    await render();
    typeStart('2026-04-01');
    preview();

    act();
    await waitFor(() => filedYearGuard.pending !== null);
    expect(filedYearGuard.pending?.years).toEqual([2026, 2027]);
    expect(filedYearGuard.pending?.detail).toBeNull();
    await filedYearGuard.resolve(false);
    await settle();
    expect(await storedStart()).toBe('2026-07-01');

    act();
    await waitFor(() => filedYearGuard.pending !== null);
    await filedYearGuard.resolve(true);
    await waitDateChangeDialog();
    expect(await storedStart()).toBe('2026-07-01');
    await cancelDateChange();
    await settle();
    expect(await storedStart()).toBe('2026-07-01');
    expect(button(m.settings_action_save())).toBeDefined();

    act();
    await waitFor(() => filedYearGuard.pending !== null);
    await filedYearGuard.resolve(true);
    await acceptDateChange();
    await waitFor(done);
    expect(await storedStart()).toBe('2026-04-01');
  });

  test('日付だけ：開業仕訳のある利用者が廃業日を変えても、同じ範囲の申告済みを確かめる', async () => {
    await setSetting('currentYear', 2027);
    await db.journalEntries.add(openingEntry('op', '2026-07-01'));
    await lockYears(2026, 2027);
    await waitFor(() => ledger.currentYear === 2027);
    await render();
    typeClose('2026-12-31');
    await saveDates();
    await waitFor(() => filedYearGuard.pending !== null);
    expect(filedYearGuard.pending?.years).toEqual([2026, 2027]);
    await filedYearGuard.resolve(true);
    await waitFor(async () => (await storedClose()) === '2026-12-31');
  });

  test('日付だけ：1900 年より前の保存済みの開業日を直すときも、間の申告済みの年を漏らさない', async () => {
    await setSetting('businessStartDate', '1026-04-01');
    await lockYears(2024, 2025, 2026);
    await render();
    typeStart('2024-04-01');
    await saveDates();
    await waitFor(() => filedYearGuard.pending !== null);
    expect(filedYearGuard.pending?.years).toEqual([2024, 2025, 2026]);
    await filedYearGuard.resolve(true);
    await waitFor(done);
    expect(await storedStart()).toBe('2024-04-01');
  });

  test('作成：どちらの確認を取り消しても何も書かない', async () => {
    await seedDepreciated();
    await lockYears(2026);
    await render();
    typeStart('2026-04-01');
    addExpense();
    preview();

    create();
    await waitFor(() => filedYearGuard.pending !== null);
    expect(filedYearGuard.pending?.detail).toBe(
      m.filed_year_warning_detail_opening({ expenses: 1, assets: 0, custom: 0 }),
    );
    await filedYearGuard.resolve(false);
    await settle();
    expect(await db.journalEntries.count()).toBe(1);

    create();
    await waitFor(() => filedYearGuard.pending !== null);
    await filedYearGuard.resolve(true);
    await cancelDateChange();
    await settle();
    expect(await db.journalEntries.count()).toBe(1);
    expect(await storedStart()).toBeUndefined();

    create();
    await waitFor(() => filedYearGuard.pending !== null);
    await filedYearGuard.resolve(true);
    await acceptDateChange();
    await waitFor(() => text().includes(m.opening_done_message()));
    expect(await storedStart()).toBe('2026-04-01');
  });

  test('作り直し：どちらの確認を取り消しても打ち消さない', async () => {
    await seedOpening('2026-07-01');
    await seedDepreciated();
    await lockYears(2026);
    await render();
    typeStart('2026-08-01');
    addExpense();
    preview();
    create();
    await waitFor(() => filedYearGuard.pending !== null);
    await filedYearGuard.resolve(true);
    await waitFor(() => button(m.opening_redo_button()) !== undefined);
    const before = await db.journalEntries.toArray();
    const redo = async (): Promise<void> => {
      button(m.opening_redo_button())!.click();
      await waitFor(() => button(m.opening_redo_confirm_action(), document.body) !== undefined);
      button(m.opening_redo_confirm_action(), document.body)!.click();
      await waitFor(() => filedYearGuard.pending !== null);
    };

    await redo();
    await filedYearGuard.resolve(false);
    await settle();
    expect(await db.journalEntries.toArray()).toEqual(before);

    await redo();
    await filedYearGuard.resolve(true);
    await cancelDateChange();
    await settle();
    expect(await db.journalEntries.toArray()).toEqual(before);
    expect(await storedStart()).toBeUndefined();

    await redo();
    await filedYearGuard.resolve(true);
    await acceptDateChange();
    await waitFor(() => text().includes(m.opening_done_message()));
    expect(await storedStart()).toBe('2026-08-01');
  });
});

describe('離れる前の確認', () => {
  test('日付を変えると未保存になり、元の値に戻すか保存すると未保存でなくなる', async () => {
    await setSetting('businessStartDate', '2026-04-01');
    await render();
    expect(hasUnsavedChanges()).toBe(false);
    typeStart('2026-05-01');
    await waitFor(hasUnsavedChanges);
    typeStart('2026-04-01');
    await waitFor(() => !hasUnsavedChanges());
    typeClose('2026-12-31');
    await waitFor(hasUnsavedChanges);
    await saveDates();
    await waitFor(done);
    await waitFor(() => !hasUnsavedChanges());
  });
});
