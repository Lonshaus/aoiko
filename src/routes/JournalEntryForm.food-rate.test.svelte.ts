import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { db } from '../db/db';
import { m } from '../paraglide/messages';

const { default: JournalEntryForm } = await import('./JournalEntryForm.svelte');

let container: HTMLElement | undefined;
let instance: Record<string, unknown> | undefined;

function setDate(value: string): void {
  const el = container!.querySelector<HTMLInputElement>('input[name="entryDate"]')!;
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
}

function select(name: string): HTMLSelectElement {
  return container!.querySelector<HTMLSelectElement>(`select[name="${name}"]`)!;
}

function values(name: string): string[] {
  return Array.from(select(name).options).map((o) => o.value);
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

function choose(name: string, value: string): void {
  pick(select(name), value);
}

function addAccount(name: string, code: string): void {
  const el = select(name);
  const option = document.createElement('option');
  option.value = code;
  el.appendChild(option);
  choose(name, code);
}

const hints = (): string => container!.textContent ?? '';

beforeEach(async () => {
  await db.delete();
  await db.open();
  container = document.createElement('div');
  document.body.appendChild(container);
  instance = mount(JournalEntryForm, { target: container, props: {} });
});

afterEach(async () => {
  if (instance !== undefined) {
    unmount(instance);
    instance = undefined;
  }
  container?.remove();
  container = undefined;
  await db.delete();
});

describe('仕訳フォームの飲食料品の税率', () => {
  test.each(['debit-tax-rate-0', 'credit-tax-rate-0'])(
    '%s は 2027 年 4 月 1 日から 1% を選べる',
    (name) => {
      setDate('2027-03-31');
      expect(values(name)).toEqual(['0.1', '0.08', '0']);
      setDate('2027-04-01');
      expect(values(name)).toEqual(['0.1', '0.08', '0.01', '0']);
    },
  );

  test('1% を選んだ後で日付を戻しても選択は残り、期間外の注記が出る', () => {
    setDate('2027-05-01');
    choose('debit-tax-rate-0', '0.01');
    expect(hints()).not.toContain(m.tax_rate_hint_one());
    setDate('2027-03-31');
    expect(values('debit-tax-rate-0')).toContain('0.01');
    expect(select('debit-tax-rate-0').value).toBe('0.01');
    expect(hints()).toContain(m.tax_rate_hint_one());
  });

  test('期間内の 8% には注記が出る', () => {
    setDate('2027-03-31');
    choose('debit-tax-rate-0', '0.08');
    expect(hints()).not.toContain(m.tax_rate_hint_eight());
    setDate('2027-04-01');
    expect(hints()).toContain(m.tax_rate_hint_eight());
    expect(select('debit-tax-rate-0').value).toBe('0.08');
  });

  test('輸入消費税 1% の区分も 2027 年 4 月 1 日から選べる', () => {
    addAccount('debit-account-0', '5200');
    setDate('2027-03-31');
    expect(values('debit-tax-category-0')).not.toContain('importTax1');
    setDate('2027-04-01');
    expect(values('debit-tax-category-0')).toContain('importTax1');
    choose('debit-tax-category-0', 'importTax1');
    setDate('2027-03-31');
    expect(select('debit-tax-category-0').value).toBe('importTax1');
  });
});
