import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { db } from '../db/db';
import { m } from '../paraglide/messages';
import type { Invoice, InvoiceLineItem } from '../db/types';

const { default: Invoices } = await import('./Invoices.svelte');

let container: HTMLElement | undefined;
let instance: Record<string, unknown> | undefined;
let printed = false;
const originalPrint = (window as unknown as { print?: () => void }).print;

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const start = performance.now();
  while (!predicate()) {
    if (performance.now() - start > timeoutMs) {
      throw new Error('waitFor タイムアウト');
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

function button(label: string): HTMLButtonElement | undefined {
  return Array.from(container!.querySelectorAll('button')).find(
    (b) => b.textContent?.trim() === label,
  );
}

function rate(id: string): HTMLSelectElement {
  return container!.querySelector<HTMLSelectElement>(`select[name="invoice-item-${id}-tax-rate"]`)!;
}

const values = (id: string): string[] => Array.from(rate(id).options).map((o) => o.value);
const text = (): string => container!.textContent ?? '';

function setDate(value: string): void {
  const el = container!.querySelector<HTMLInputElement>('input[name="invoiceDate"]')!;
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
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

function chooseRate(id: string, value: string): void {
  pick(rate(id), value);
}

const item = (id: string, taxRate: InvoiceLineItem['taxRate']): InvoiceLineItem => ({
  id,
  name: `品目${id}`,
  quantity: '1',
  unitPrice: '1000',
  taxRate,
});

function record(overrides: Partial<Invoice>): Invoice {
  return {
    id: 'inv-1',
    documentType: 'invoice',
    status: 'draft',
    number: '',
    vendorId: 'v-1',
    date: '2027-05-01',
    lineItems: [item('a', 0.1)],
    createdAt: 1,
    ...overrides,
  };
}

async function render(invoice: Invoice): Promise<void> {
  await db.invoices.add(invoice);
  instance = mount(Invoices, { target: container!, props: {} });
  if (invoice.documentType === 'quote') {
    await waitFor(() => button(m.invoices_tab_quote()) !== undefined);
    button(m.invoices_tab_quote())!.click();
  }
}

async function openEditor(invoice: Invoice): Promise<void> {
  await render(invoice);
  await waitFor(() => button(m.invoices_action_edit()) !== undefined);
  button(m.invoices_action_edit())!.click();
  await waitFor(() => button(m.invoices_action_issue()) !== undefined);
}

async function openPrint(): Promise<void> {
  await waitFor(() => button(m.invoices_action_print()) !== undefined);
  button(m.invoices_action_print())!.click();
  await waitFor(() => container!.querySelector('tbody td') !== null && printed);
}

beforeEach(async () => {
  printed = false;
  (window as unknown as { print: () => void }).print = () => {
    printed = true;
  };
  await db.delete();
  await db.open();
  await db.vendors.add({ id: 'v-1', name: '取引先A' });
  container = document.createElement('div');
  document.body.appendChild(container);
});

afterEach(async () => {
  vi.useRealTimers();
  if (instance !== undefined) {
    unmount(instance);
    instance = undefined;
  }
  container?.remove();
  container = undefined;
  (window as unknown as { print?: () => void }).print = originalPrint!;
  await db.delete();
});

describe('請求書の飲食料品の税率', () => {
  test('請求書の 1% は日付が 2027 年 4 月 1 日以降のときに選べ、日付を戻しても選択は残る', async () => {
    await openEditor(record({ date: '2027-03-31' }));
    expect(values('a')).toEqual(['0.1', '0.08']);
    setDate('2027-04-01');
    expect(values('a')).toEqual(['0.1', '0.08', '0.01']);
    chooseRate('a', '0.01');
    expect(text()).not.toContain(m.tax_rate_hint_one());
    setDate('2027-03-31');
    expect(rate('a').value).toBe('0.01');
    expect(text()).toContain(m.tax_rate_hint_one());
  });

  test('期間内の 8% の行には注記が出る', async () => {
    await openEditor(record({ lineItems: [item('a', 0.08)] }));
    expect(text()).toContain(m.tax_rate_hint_eight());
    setDate('2027-03-31');
    expect(text()).not.toContain(m.tax_rate_hint_eight());
  });

  test.each([
    [[0.01, 0.1], '1%', 1],
    [[0.08, 0.1], '8%', 1],
    [[0.01, 0.08, 0.1], '1%・8%', 2],
  ] as const)('税率 %j の印刷画面は「%s」の注記と※を出す', async (rates, label, marks) => {
    await render(
      record({
        status: 'issued',
        number: 'INV-2027-0001',
        lineItems: rates.map((r, i) => item(String(i), r)),
      }),
    );
    await openPrint();
    expect(text()).toContain(m.invoices_print_reduced_note({ rates: label }));
    expect(text().match(/品目\d ※/g)).toHaveLength(marks);
  });

  test('10% だけの印刷画面には注記を出さない', async () => {
    await render(record({ status: 'issued', number: 'INV-2027-0001' }));
    await openPrint();
    expect(text()).not.toContain('※');
  });

  test('2027 年 3 月 15 日の見積書に 1% を入れて発行し、4 月 2 日に請求書へ変換しても 1% のまま', async () => {
    await openEditor(record({ documentType: 'quote', date: '2027-03-15' }));
    expect(values('a')).toEqual(['0.1', '0.08', '0.01']);
    chooseRate('a', '0.01');
    expect(text()).toContain(m.tax_rate_hint_one());
    button(m.invoices_action_issue())!.click();
    await waitFor(() => button(m.invoices_action_convert()) !== undefined);
    expect((await db.invoices.get('inv-1'))?.lineItems[0]?.taxRate).toBe(0.01);

    await openPrint();
    expect(text()).toContain(m.invoices_print_reduced_note({ rates: '1%' }));
    expect(text()).toContain(m.invoices_print_tax_at_rate({ rate: 1 }));
    expect(text()).toContain('¥10');
    unmount(instance!);
    instance = undefined;

    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-04-02T12:00:00'));
    instance = mount(Invoices, { target: container!, props: {} });
    await waitFor(() => button(m.invoices_tab_quote()) !== undefined);
    button(m.invoices_tab_quote())!.click();
    await waitFor(() => button(m.invoices_action_convert()) !== undefined);
    button(m.invoices_action_convert())!.click();
    await waitFor(() => button(m.invoices_action_save_draft()) !== undefined);
    expect(container!.querySelector<HTMLInputElement>('input[name="invoiceDate"]')!.value).toBe(
      '2027-04-02',
    );
    expect(container!.querySelector<HTMLSelectElement>('select[name$="-tax-rate"]')!.value).toBe(
      '0.01',
    );
    expect(text()).not.toContain(m.tax_rate_hint_eight());
    expect(text()).not.toContain(m.tax_rate_hint_one());
  });
});
