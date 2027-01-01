// 所得控除の画面の年度は暦の年ではなく処理年度で始まる。
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { db } from '../db/db';
import { setSetting } from '../lib/settings';
import { ledger } from '../stores/ledger.svelte';
import { m } from '../paraglide/messages';
import type { PersonalDeductionInput } from '../db/types';

const { default: IncomeDeductions } = await import('./IncomeDeductions.svelte');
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

let container: HTMLElement | undefined;
let instance: Record<string, unknown> | undefined;

function field(name: string): HTMLInputElement {
  return container!.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
}

function type(name: string, value: string): void {
  const el = field(name);
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
}

function saveButton(): HTMLButtonElement {
  return Array.from(container!.querySelectorAll('button')).find(
    (b) => b.textContent?.trim() === m.income_deductions_save(),
  )!;
}

async function render(today: string, processingYear: number): Promise<void> {
  vi.setSystemTime(new Date(`${today}T12:00:00`));
  await setSetting('currentYear', processingYear);
  await waitFor(() => ledger.currentYear === processingYear);
  container = document.createElement('div');
  document.body.appendChild(container);
  instance = mount(IncomeDeductions, { target: container, props: {} });
  flushSync();
  await waitFor(() => !saveButton().disabled);
}

async function saveAndWait(year: number, paid: string): Promise<void> {
  saveButton().click();
  await waitFor(async () => (await db.personalDeductions.get(year))?.socialInsurancePaid === paid);
}

function stored(year: number, socialInsurancePaid: string): PersonalDeductionInput {
  return {
    year,
    socialInsurancePaid,
    smallBusinessMutualAidPaid: '0',
    lifeInsurance: {},
    earthquakeInsurancePaid: '0',
    oldLongTermInsurancePaid: '0',
    medicalExpensePaid: '0',
    medicalInsuranceReimbursement: '0',
    donationAmount: '0',
    casualtyLossDeduction: '0',
    isDisabled: false,
    isSpecialDisabled: false,
    isSingleParent: false,
    isWidow: false,
    isWorkingStudent: false,
    dependents: [],
    updatedAt: 1,
  };
}

beforeEach(async () => {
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
  vi.useRealTimers();
  await db.delete();
});

describe('所得控除の画面の年度', () => {
  test.each([
    [2026, '2027-01-15'],
    [2027, '2028-01-15'],
  ])('処理年度 %i・今日 %s なら、処理年度で開いてその年に保存する', async (year, today) => {
    await render(today, year);
    expect(field('deductionNen').value).toBe(String(year));
    type('socialInsurancePaid', '12345');
    await saveAndWait(year, '12345');
    expect(await db.personalDeductions.toCollection().primaryKeys()).toEqual([year]);
  });

  test('未保存の入力がある間に処理年度が変わっても、年度と入力はそのまま', async () => {
    await render('2027-01-15', 2026);
    type('socialInsurancePaid', '12345');
    await setSetting('currentYear', 2027);
    await waitFor(() => ledger.currentYear === 2027);
    await new Promise((r) => setTimeout(r, 100));
    flushSync();
    expect(field('deductionNen').value).toBe('2026');
    expect(field('socialInsurancePaid').value).toBe('12345');
    await saveAndWait(2026, '12345');
    expect(await db.personalDeductions.toCollection().primaryKeys()).toEqual([2026]);
  });

  test('手で打った年度は、その年の記録を読み込んで保存する', async () => {
    await db.personalDeductions.put(stored(2025, '777'));
    await render('2027-01-15', 2026);
    type('deductionNen', '2025');
    await waitFor(() => field('socialInsurancePaid').value === '777' && !saveButton().disabled);
    type('socialInsurancePaid', '888');
    await saveAndWait(2025, '888');
    expect(await db.personalDeductions.toCollection().primaryKeys()).toEqual([2025]);
  });
});
