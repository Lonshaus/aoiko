// 減価償却の対象年度は暦の年ではなく処理年度で始まる。
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { db } from '../db/db';
import { getSetting, setSetting } from '../lib/settings';
import { markYearFiled } from '../domain/snapshots';
import { filedYearGuard } from '../lib/filed-year-guard.svelte';
import { ledger } from '../stores/ledger.svelte';
import { m } from '../paraglide/messages';
import type { FixedAsset, ReportSnapshotData } from '../db/types';

const { default: Settings } = await import('./Settings.svelte');
// Date を固定するので、経過時間は performance で測る。
async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 4000,
): Promise<void> {
  const start = performance.now();
  while (!(await predicate())) {
    if (performance.now() - start > timeoutMs) {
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

function field(name: string): HTMLInputElement {
  return container!.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
}

function type(name: string, value: string): void {
  const el = field(name);
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
}

function buttonByText(label: string, root: ParentNode = container!): HTMLButtonElement {
  return Array.from(root.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)!;
}

function runButton(): HTMLButtonElement {
  return buttonByText(m.settings_asset_run_button());
}

function targetYearText(): string {
  return field('depreciationTargetNen').closest('label')!.textContent ?? '';
}

function asset(acquisitionDate: string, overrides: Partial<FixedAsset> = {}): FixedAsset {
  return {
    id: 'a1',
    name: 'テスト資産',
    acquisitionDate,
    acquisitionCost: '290000',
    usefulLifeYears: 4,
    depreciationMethod: 'straight-line',
    accountCode: '1510',
    ...overrides,
  };
}

async function lockYear(year: number): Promise<void> {
  const pl: ReportSnapshotData & { type: 'pl' } = {
    type: 'pl',
    data: { rows: [], totalRevenue: '0', totalExpense: '0', netIncome: '0' },
  };
  const monthlySales: ReportSnapshotData & { type: 'monthly-sales' } = {
    type: 'monthly-sales',
    data: { months: [] },
  };
  await markYearFiled(year, { monthlySales, pl }, `${year}-12-31`);
}

async function render(today: string, processingYear: number): Promise<void> {
  vi.setSystemTime(new Date(`${today}T12:00:00`));
  await setSetting('currentYear', processingYear);
  await waitFor(() => ledger.currentYear === processingYear);
  await db.settings.put({
    key: 'homeOfficeAccountRatios',
    value: { [MOUNT_SENTINEL]: '0.30' },
    updatedAt: Date.now(),
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  instance = mount(Settings, { target: container, props: {} });
  await waitFor(() => text().includes(MOUNT_SENTINEL));
  await waitFor(async () => {
    const count = await db.fixedAssets.count();
    return count === 0 || (!runButton().disabled && text().includes('テスト資産'));
  });
}
// 基本情報の保存は、処理年度の切り替えのあとも設定を書き続けるので、最後の項目まで待つ
async function saveProcessingYear(year: number): Promise<void> {
  type('currentTaxNen', String(year));
  field('currentTaxNen')
    .closest('form')!
    .querySelector<HTMLButtonElement>('button[type="submit"]')!
    .click();
  await waitFor(async () => (await getSetting('quoteNumberPrefix')) !== undefined);
  await waitFor(() => ledger.currentYear === year);
  flushSync();
}

async function runAndReadDates(): Promise<string[]> {
  runButton().click();
  await waitFor(() => text().includes(m.settings_asset_run_success({ created: 1 })));
  return (await db.journalEntries.toArray()).map((e) => e.date);
}

beforeEach(async () => {
  filedYearGuard.pending = null;
  await db.delete();
  await db.open();
  vi.useFakeTimers({ toFake: ['Date'] });
});

afterEach(async () => {
  if (instance !== undefined) {
    unmount(instance);
    instance = undefined;
  }
  container?.remove();
  container = undefined;
  filedYearGuard.pending = null;
  vi.useRealTimers();
  await db.delete();
});

describe('減価償却の対象年度', () => {
  test.each([
    [2026, '2027-01-15'],
    [2027, '2028-01-15'],
  ])('処理年度 %i・今日 %s なら、仕訳は処理年度の日付になる', async (year, today) => {
    await db.fixedAssets.add(asset(`${year}-01-10`));
    await render(today, year);
    expect(field('depreciationTargetNen').value).toBe(String(year));
    expect(await runAndReadDates()).toEqual([`${year}-12-31`]);
  });

  test('同じ画面で処理年度を保存すると、手で打った年から新しい処理年度へ移る', async () => {
    await db.fixedAssets.add(asset('2026-01-10'));
    await render('2027-01-15', 2026);
    type('depreciationTargetNen', '2025');
    await saveProcessingYear(2027);
    expect(field('depreciationTargetNen').value).toBe('2027');
    expect(await runAndReadDates()).toEqual(['2027-12-31']);
  });

  test.each(['2026', '2027'])(
    '対象年度 %s のあとに読めない値を入れても、処理年度の保存で新しい年に戻る',
    async (typed) => {
      await db.fixedAssets.add(asset('2026-01-10'));
      await render('2027-01-15', 2026);
      type('depreciationTargetNen', typed);
      type('depreciationTargetNen', '20');
      const invalid = m.common_integer_invalid({ min: 2020, max: 2099 });
      expect(targetYearText()).toContain(invalid);
      expect(runButton().disabled).toBe(true);
      await saveProcessingYear(2027);
      expect(field('depreciationTargetNen').value).toBe('2027');
      expect(targetYearText()).not.toContain(invalid);
      expect(runButton().disabled).toBe(false);
    },
  );

  test('手で打った年度で仕訳を作る', async () => {
    await db.fixedAssets.add(asset('2026-01-10'));
    await render('2027-01-15', 2026);
    type('depreciationTargetNen', '2027');
    expect(await runAndReadDates()).toEqual(['2027-12-31']);
  });

  test('確認を開いている間に処理年度が変わっても、確認した年の仕訳を作る', async () => {
    await db.fixedAssets.add(asset('2026-01-10'));
    await lockYear(2026);
    await render('2027-01-15', 2026);
    runButton().click();
    await waitFor(() => filedYearGuard.pending !== null);
    expect(filedYearGuard.pending?.years).toEqual([2026]);
    await setSetting('currentYear', 2027);
    await waitFor(() => ledger.currentYear === 2027);
    flushSync();
    expect(field('depreciationTargetNen').value).toBe('2027');
    await filedYearGuard.resolve(true);
    await waitFor(() => text().includes(m.settings_asset_run_success({ created: 1 })));
    const entries = await db.journalEntries.toArray();
    expect(entries.map((e) => [e.year, e.date])).toEqual([[2026, '2026-12-31']]);
  });
});

describe('処理年度が今年より前でも、今年までの申告済みの年を確認に出す', () => {
  test('耐用年数・リース期間の修正', async () => {
    await db.fixedAssets.add(
      asset('2025-01-10', { depreciationMethod: 'lease-period-straight-line' }),
    );
    await lockYear(2026);
    await render('2027-01-15', 2025);
    buttonByText(m.settings_asset_fix_button()).click();
    flushSync();
    type('assetFixLeaseTermMonths', '36');
    buttonByText(m.settings_action_save(), field('assetFixLeaseTermMonths').closest('td')!).click();
    await waitFor(() => filedYearGuard.pending !== null);
    expect(filedYearGuard.pending?.years).toEqual([2026]);
    await filedYearGuard.resolve(false);
  });

  test('開業日の変更', async () => {
    await setSetting('businessStartDate', '2025-07-01');
    await db.fixedAssets.bulkAdd(
      [1, 2, 3, 4, 5, 6].map((i) =>
        asset(`2025-08-0${i}`, {
          id: `a${i}`,
          name: `テスト資産${i}`,
          depreciationMethod: 'small-asset-special',
        }),
      ),
    );
    await lockYear(2026);
    await render('2027-01-15', 2025);
    await waitFor(() => field('businessStartDateSetting').value === '2025-07-01');
    type('businessStartDateSetting', '2025-04-01');
    buttonByText(
      m.settings_action_save(),
      container!.querySelector('[data-testid="business-dates-section"]')!,
    ).click();
    await waitFor(() => filedYearGuard.pending !== null);
    expect(filedYearGuard.pending?.years).toEqual([2026]);
    await filedYearGuard.resolve(false);
  });
});
