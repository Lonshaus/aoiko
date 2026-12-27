// 開業・廃業設定の開業日・廃業日：変えた欄だけを書き、書く前にほかの画面での変更と突き合わせる。
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { db } from '../db/db';
import { getSetting, setSetting } from '../lib/settings';
import { markYearFiled } from '../domain/snapshots';
import { generateOpeningEntries } from '../domain/business-opening';
import { filedYearGuard } from '../lib/filed-year-guard.svelte';
import { m } from '../paraglide/messages';
import type { ReportSnapshotData } from '../db/types';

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

const conflictText = (fields: string) => m.settings_business_dates_conflict({ fields });
const startConflict = () => conflictText(m.settings_business_dates_field_start());
const closeConflict = () => conflictText(m.settings_business_dates_field_close());
const bothConflict = () => conflictText(m.settings_business_dates_field_both());
// 保存の結果（完了・食い違い・エラー）のどれかが出るまで待つ
async function waitOutcome(): Promise<void> {
  await waitFor(() => done() || container!.querySelector('.text-destructive') !== null);
  await settle();
}

async function back(): Promise<void> {
  button(m.opening_action_back())!.click();
  flushSync();
}

async function offerRedo(): Promise<void> {
  await seedOpening('2026-04-01');
  await render();
  addExpense();
  preview();
  create();
  await waitFor(() => button(m.opening_redo_button()) !== undefined);
  expect(text()).toContain(m.opening_already_exists());
}

function expectNoRedoOffer(): void {
  expect(button(m.opening_redo_button())).toBeUndefined();
  expect(text()).not.toContain(m.opening_already_exists());
}

async function seedBoth(): Promise<void> {
  await setSetting('businessStartDate', '2026-01-01');
  await setSetting('businessCloseDate', '2026-12-31');
}

describe('変えた欄だけを書き、ほかの画面での変更を上書きしない', () => {
  test('ここで廃業日を変え、ほかの画面で開業日が変わったら、保存後の開業日はほかの画面の値', async () => {
    await setSetting('businessStartDate', '2026-01-01');
    await render();
    typeClose('2026-12-20');
    await setSetting('businessStartDate', '2026-07-01');
    await settle();
    await saveDates();
    await waitOutcome();
    expect(await storedStart()).toBe('2026-07-01');
    expect(await storedClose()).toBe('2026-12-20');
  });

  test('変えていない欄は、ほかの画面での変更に追従して表示が変わる', async () => {
    await setSetting('businessStartDate', '2026-01-01');
    await render();
    typeClose('2026-12-20');
    await setSetting('businessStartDate', '2026-07-01');
    await waitFor(() => input('jigyoStartDate').value === '2026-07-01');
    expect(input('jigyoCloseDate').value).toBe('2026-12-20');
  });

  test('同じ欄がほかの画面で変わっていたら書かず、食い違いを示して最新の値を出す', async () => {
    await setSetting('businessStartDate', '2026-01-01');
    await render();
    typeStart('2026-03-01');
    await setSetting('businessStartDate', '2026-07-01');
    await settle();
    await saveDates();
    await waitOutcome();
    expect(await storedStart()).toBe('2026-07-01');
    expect(text()).toContain(startConflict());
    await back();
    expect(input('jigyoStartDate').value).toBe('2026-07-01');
  });

  test('食い違いの後に廃業日を入れ直すと、確認画面に前の食い違いの文は残らない', async () => {
    await setSetting('businessCloseDate', '2026-12-31');
    await render();
    typeClose('2026-11-30');
    await setSetting('businessCloseDate', '2026-10-31');
    await settle();
    await saveDates();
    await waitOutcome();
    expect(text()).toContain(closeConflict());
    await back();
    typeClose('2026-09-30');
    preview();
    expect(button(m.settings_action_save())).toBeDefined();
    expect(text()).not.toContain(closeConflict());
  });

  test('作り直しを案内した後に廃業日を変えても、案内の文とボタンはそろって残る', async () => {
    await offerRedo();
    await back();
    typeClose('2026-09-30');
    preview();
    expect(button(m.opening_redo_button())).toBeDefined();
    expect(text()).toContain(m.opening_already_exists());
  });

  test('作り直しを案内した後に項目を全部消すと、廃業日を変えても案内の文とボタンは出ない', async () => {
    await offerRedo();
    await back();
    button(m.settings_action_delete())!.click();
    flushSync();
    typeClose('2026-09-30');
    preview();
    expect(text()).toContain(m.opening_dates_only_title());
    expectNoRedoOffer();
  });

  test('作り直しを案内した後に開業日がほかの画面で別の年に変わると、案内の文とボタンは出ない', async () => {
    await offerRedo();
    await back();
    await setSetting('businessStartDate', '2027-05-01');
    await waitFor(() => input('jigyoStartDate').value === '2027-05-01');
    typeClose('2027-09-30');
    preview();
    expectNoRedoOffer();
  });

  test('作り直しの確認中に開業日がほかの画面で別の年に変わると、食い違いだけを示し、廃業日を変えても案内は出ない', async () => {
    await offerRedo();
    button(m.opening_redo_button())!.click();
    await waitFor(() => button(m.opening_redo_confirm_action(), document.body) !== undefined);
    await setSetting('businessStartDate', '2027-05-01');
    await settle();
    button(m.opening_redo_confirm_action(), document.body)!.click();
    await waitFor(() => text().includes(startConflict()));
    expectNoRedoOffer();
    await back();
    typeClose('2027-09-30');
    preview();
    expect(text()).not.toContain(startConflict());
    expectNoRedoOffer();
  });

  test('ほかの年の選択中に、その年の開業仕訳が作られ開業日も別の年に変わったら、作らず食い違いを示す', async () => {
    await seedOpening('2023-04-01');
    await setSetting('businessStartDate', '2025-04-01');
    await render();
    addExpense();
    preview();
    create();
    const restart = m.opening_cross_year_restart({ year: 2023 });
    await waitFor(() => button(restart, document.body) !== undefined);
    await seedOpening('2025-04-01');
    await setSetting('businessStartDate', '2026-05-01');
    await settle();
    const entries = await db.journalEntries.count();
    button(restart, document.body)!.click();
    await waitFor(() => text().includes(startConflict()));
    expectNoRedoOffer();
    expect(await db.journalEntries.count()).toBe(entries);
  });

  test('作成の申告済みの確認中に開業日がほかの画面で別の年に変わったら、作らず食い違いを示す', async () => {
    await seedOpening('2026-04-01');
    await lockYears(2026);
    await render();
    addExpense();
    preview();
    create();
    await waitFor(() => filedYearGuard.pending !== null);
    await setSetting('businessStartDate', '2027-05-01');
    await settle();
    const entries = await db.journalEntries.count();
    await filedYearGuard.resolve(true);
    await waitFor(() => text().includes(startConflict()));
    expectNoRedoOffer();
    expect(await db.journalEntries.count()).toBe(entries);
  });

  test('開業日の変更としての作り直しの確認中に、作る年の開業仕訳ができ開業日も別の年に変わったら、食い違いを示す', async () => {
    await seedOpening('2023-04-01');
    await setSetting('businessStartDate', '2025-04-01');
    await render();
    addExpense();
    preview();
    create();
    const change = m.opening_cross_year_change({ year: 2023 });
    await waitFor(() => button(change, document.body) !== undefined);
    button(change, document.body)!.click();
    await waitFor(() => button(m.opening_redo_confirm_action(), document.body) !== undefined);
    await seedOpening('2025-04-01');
    await setSetting('businessStartDate', '2026-05-01');
    await settle();
    const entries = await db.journalEntries.count();
    button(m.opening_redo_confirm_action(), document.body)!.click();
    await waitFor(() => text().includes(startConflict()));
    expectNoRedoOffer();
    expect(await db.journalEntries.count()).toBe(entries);
  });

  test('申告済みの確認を開いている間に同じ欄がほかの画面で変わったら、続けても書かない', async () => {
    await lockYears(2026);
    await setSetting('businessStartDate', '2026-01-01');
    await render();
    typeStart('2026-03-01');
    await saveDates();
    await waitFor(() => filedYearGuard.pending !== null);
    await setSetting('businessStartDate', '2026-07-01');
    await filedYearGuard.resolve(true);
    await waitOutcome();
    expect(await storedStart()).toBe('2026-07-01');
    expect(text()).toContain(startConflict());
  });

  test('最初の入力と同時にほかの画面で書かれても、画面に出ていた値と比べて食い違いを見つける', async () => {
    await setSetting('businessStartDate', '2026-01-01');
    await render();
    const write = setSetting('businessStartDate', '2026-07-01');
    typeStart('2026-03-01');
    await write;
    await settle();
    await saveDates();
    await waitOutcome();
    expect(await storedStart()).toBe('2026-07-01');
    expect(text()).toContain(startConflict());
  });

  test('両方の欄を変え、両方が食い違ったら、どちらも書かず最新の値を出す', async () => {
    await seedBoth();
    await render();
    typeStart('2026-03-01');
    typeClose('2026-11-30');
    await setSetting('businessStartDate', '2026-02-01');
    await setSetting('businessCloseDate', '2026-10-31');
    await settle();
    await saveDates();
    await waitOutcome();
    expect(await storedStart()).toBe('2026-02-01');
    expect(await storedClose()).toBe('2026-10-31');
    expect(text()).toContain(bothConflict());
    await back();
    expect(input('jigyoStartDate').value).toBe('2026-02-01');
    expect(input('jigyoCloseDate').value).toBe('2026-10-31');
  });

  test.each([
    ['businessStartDate', '2026-02-01', startConflict, ['2026-02-01', '2026-11-30']],
    ['businessCloseDate', '2026-10-31', closeConflict, ['2026-03-01', '2026-10-31']],
  ] as const)(
    '両方の欄を変えて %s だけ食い違ったら、どちらも書かず、もう片方の入力は残す',
    async (key, value, message, shown) => {
      await seedBoth();
      await render();
      typeStart('2026-03-01');
      typeClose('2026-11-30');
      await setSetting(key, value);
      await settle();
      await saveDates();
      await waitOutcome();
      expect(await storedStart()).toBe(key === 'businessStartDate' ? value : '2026-01-01');
      expect(await storedClose()).toBe(key === 'businessCloseDate' ? value : '2026-12-31');
      expect(text()).toContain(message());
      await back();
      expect([input('jigyoStartDate').value, input('jigyoCloseDate').value]).toEqual(shown);
    },
  );

  test('両方の欄を変えて廃業日の書き込みが失敗したら、どちらの値も変わらない', async () => {
    await seedBoth();
    await render();
    typeStart('2026-04-01');
    typeClose('2026-11-30');
    const original = db.settings.put.bind(db.settings);
    vi.spyOn(db.settings, 'put').mockImplementation(((
      row: Parameters<typeof original>[0],
      key?: Parameters<typeof original>[1],
    ) =>
      row.key === 'businessCloseDate'
        ? Promise.reject(new Error('廃業日の書き込み失敗（試験）'))
        : original(row, key)) as typeof original);
    await saveDates();
    await waitFor(() => text().includes('廃業日の書き込み失敗（試験）'));
    vi.restoreAllMocks();
    expect(await storedStart()).toBe('2026-01-01');
    expect(await storedClose()).toBe('2026-12-31');
    expect(text()).toContain(m.opening_write_failed_nothing_changed());
  });

  test.each([
    ['{}', {}],
    ['空文字列', ''],
  ])(
    '保存済みの廃業日が %s でも、開業日だけ変えて保存すると食い違いにならない',
    async (_l, value) => {
      await db.settings.put({ key: 'businessCloseDate', value, updatedAt: 1 });
      await render();
      typeStart('2026-04-01');
      await saveDates();
      await waitOutcome();
      expect(await storedStart()).toBe('2026-04-01');
      expect([undefined, '']).toContain(await storedClose());
    },
  );

  test('保存済みの開業日 2026/07/01 が読めなければ、入れずに保存すると消える', async () => {
    await db.settings.put({ key: 'businessStartDate', value: '2026/07/01', updatedAt: 1 });
    await render();
    expect(input('jigyoStartDate').value).toBe('');
    await saveDates();
    await waitOutcome();
    expect(done()).toBe(true);
    expect(await storedStart()).toBeUndefined();
  });
});

describe('開いている確認の間に、入力していない開業日がほかの画面で変わったら何も書かない', () => {
  async function snapshotState(): Promise<unknown[]> {
    return [await db.journalEntries.toArray(), await db.fixedAssets.toArray(), await storedClose()];
  }

  async function expectNothingWritten(before: unknown[]): Promise<void> {
    await waitFor(() => text().includes(startConflict()));
    await settle();
    expect(await snapshotState()).toEqual(before);
    expect(await storedStart()).toBe('2026-05-01');
    expect(text()).not.toContain(m.opening_done_message());
    expect(done()).toBe(false);
  }

  test('日付だけ（申告済みの確認）', async () => {
    await lockYears(2026);
    await setSetting('businessStartDate', '2026-03-01');
    await render();
    typeClose('2026-12-31');
    const before = await snapshotState();
    await saveDates();
    await waitFor(() => filedYearGuard.pending !== null);
    await setSetting('businessStartDate', '2026-05-01');
    await settle();
    await filedYearGuard.resolve(true);
    await expectNothingWritten(before);
  });

  test('作成（申告済みの確認）。確認画面は次に使う開業日を示す', async () => {
    await lockYears(2026);
    await setSetting('businessStartDate', '2026-03-01');
    await render();
    addExpense();
    const before = await snapshotState();
    preview();
    create();
    await waitFor(() => filedYearGuard.pending !== null);
    await setSetting('businessStartDate', '2026-05-01');
    await settle();
    await filedYearGuard.resolve(true);
    await expectNothingWritten(before);
    expect(text()).toContain(m.opening_preview_start_date({ date: '2026-05-01' }));
  });

  test('作成（ほかの年の選択）', async () => {
    await seedOpening('2023-04-01');
    await setSetting('businessStartDate', '2026-03-01');
    await render();
    addExpense();
    const before = await snapshotState();
    preview();
    create();
    const restart = m.opening_cross_year_restart({ year: 2023 });
    await waitFor(() => button(restart, document.body) !== undefined);
    await setSetting('businessStartDate', '2026-05-01');
    await settle();
    button(restart, document.body)!.click();
    await expectNothingWritten(before);
  });

  test('作り直し（作り直しの確認）', async () => {
    await seedOpening('2026-07-01');
    await setSetting('businessStartDate', '2026-01-05');
    await render();
    expect(input('jigyoStartDate').value).toBe('2026-07-01');
    addExpense();
    preview();
    create();
    await waitFor(() => button(m.opening_redo_button()) !== undefined);
    const before = await snapshotState();
    button(m.opening_redo_button())!.click();
    await waitFor(() => button(m.opening_redo_confirm_action(), document.body) !== undefined);
    await setSetting('businessStartDate', '2026-05-01');
    await settle();
    button(m.opening_redo_confirm_action(), document.body)!.click();
    await expectNothingWritten(before);
    expect(text()).toContain(m.opening_preview_start_date({ date: '2026-07-01' }));
  });

  test('ほかの年の選択から開業日の変更を選んだ作り直し', async () => {
    await seedOpening('2023-04-01');
    await setSetting('businessStartDate', '2026-03-01');
    await render();
    addExpense();
    const before = await snapshotState();
    preview();
    create();
    const change = m.opening_cross_year_change({ year: 2023 });
    await waitFor(() => button(change, document.body) !== undefined);
    button(change, document.body)!.click();
    await waitFor(() => button(m.opening_redo_confirm_action(), document.body) !== undefined);
    await setSetting('businessStartDate', '2026-05-01');
    await settle();
    button(m.opening_redo_confirm_action(), document.body)!.click();
    await expectNothingWritten(before);
  });
});
