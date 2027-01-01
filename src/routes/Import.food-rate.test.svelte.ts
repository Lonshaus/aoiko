import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { db } from '../db/db';
import { m } from '../paraglide/messages';
import type { CsvParser } from '../parsers/types';

const { parser } = vi.hoisted(() => {
  const parser: CsvParser = {
    name: 'parser-food',
    displayName: 'パーサー',
    accountCode: '1130',
    encoding: 'utf-8',
    parse: () =>
      ['2027-03-31', '2027-04-01', '2027-04-02'].map((date) => ({
        date,
        description: date,
        amount: '1000',
        side: 'debit' as const,
        rawRow: {},
      })),
  };
  return { parser };
});

vi.mock('../stores/csv-formats.svelte', async () => {
  const { FakeCsvFormatsStore } = await import('../stores/csv-formats.test-helper');
  return { csvFormats: new FakeCsvFormatsStore([parser]) };
});
vi.mock('../db/year-accounts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../db/year-accounts')>()),
  findYearsMissingAccount: async () => [],
}));

const { default: Import } = await import('./Import.svelte');
const { importDraft } = await import('../stores/import-draft.svelte');

let container: HTMLElement | undefined;
let instance: Record<string, unknown> | undefined;

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('waitFor タイムアウト');
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

function rate(index: number): HTMLSelectElement {
  return container!.querySelector<HTMLSelectElement>(`select[name="import-${index}-tax-rate"]`)!;
}

function values(index: number): string[] {
  return Array.from(rate(index).options).map((o) => o.value);
}
// happy-dom は option を :checked で選べないため、選択中の option を返して Svelte の change 処理に渡す
function pick(el: HTMLSelectElement, value: string): void {
  const original = el.querySelector.bind(el);
  el.querySelector = ((selector: string) =>
    selector === ':checked'
      ? (el.selectedOptions[0] ?? null)
      : original(selector)) as typeof el.querySelector;
  el.value = value;
  el.dispatchEvent(new Event('change', { bubbles: true }));
  flushSync();
}

function choose(index: number, value: string): void {
  pick(rate(index), value);
}

const count = (text: string): number => (container!.textContent ?? '').split(text).length - 1;

beforeEach(async () => {
  await db.delete();
  await db.open();
  importDraft.selectedParserName = parser.name;
  container = document.createElement('div');
  document.body.appendChild(container);
  instance = mount(Import, { target: container, props: {} });
  const input = container.querySelector('input[type="file"]') as HTMLInputElement;
  Object.defineProperty(input, 'files', {
    value: [new File(['dummy'], 'a.csv', { type: 'text/csv' })],
    configurable: true,
  });
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await waitFor(() => container!.querySelector('select[name="import-0-tax-rate"]') !== null);
});

afterEach(async () => {
  if (instance !== undefined) {
    unmount(instance);
    instance = undefined;
  }
  container?.remove();
  container = undefined;
  await db.delete();
  importDraft.reset();
  importDraft.success = '';
});

describe('CSV 取込の飲食料品の税率', () => {
  test('1% は行の日付が 2027 年 4 月 1 日以降のときに選べる', () => {
    expect(values(0)).toEqual(['0.1', '0.08', '0']);
    expect(values(1)).toEqual(['0.1', '0.08', '0.01', '0']);
  });

  test('注記は該当する行があれば表の上に 1 回だけ出る', () => {
    expect(count(m.tax_rate_hint_eight())).toBe(0);
    choose(0, '0.08');
    expect(count(m.tax_rate_hint_eight())).toBe(0);
    choose(1, '0.08');
    choose(2, '0.08');
    expect(count(m.tax_rate_hint_eight())).toBe(1);
    choose(1, '0.01');
    expect(count(m.tax_rate_hint_one())).toBe(0);
  });
});
