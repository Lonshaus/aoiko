import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { db } from '../db/db';
import { setSetting } from '../lib/settings';
import { ensureAccountsForYears } from '../db/year-accounts';

const { ledger } = await import('../stores/ledger.svelte');
const { default: JournalEntryForm } = await import('./JournalEntryForm.svelte');

let container: HTMLElement;
let instance: Record<string, unknown>;

const invoiceSelect = () =>
  container.querySelector<HTMLSelectElement>('select[name="debit-invoice-0"]');
// 科目などの選択肢は DB の読み込み後に届くので、選びたい欄と選択肢が現れるまで待つ。
async function pick(name: string, choose: (o: HTMLOptionElement) => boolean): Promise<void> {
  const select = await vi.waitFor(() => {
    const found = container.querySelector<HTMLSelectElement>(`select[name="${name}"]`)!;
    expect(Array.from(found.options).some(choose)).toBe(true);
    return found;
  });
  const options = Array.from(select.options);
  const disabled = options.map((o) => o.disabled);
  options.forEach((o) => (o.disabled = !choose(o)));
  select.value = options.find(choose)!.value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
  flushSync();
  options.forEach((o, i) => (o.disabled = disabled[i]!));
}

async function fill(amount: string): Promise<void> {
  await pick('debit-account-0', (o) => o.value === '5200');
  await pick('credit-account-0', (o) => o.value === '1110');
  await pick('debit-tax-rate-0', (o) => o === o.parentElement!.children[2]);
  type('debit-amount-0', amount);
}

function type(name: string, value: string): void {
  const el = container.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
}

async function submit() {
  type('entryDescription', '切符');
  container.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
  return vi.waitFor(async () => {
    const debit = (await db.journalLines.toArray()).find((l) => l.side === 'debit');
    expect(debit).toBeDefined();
    return debit!;
  });
}

async function start(taxRegistration: 'taxable' | 'tax-free'): Promise<void> {
  await ensureAccountsForYears([2026]);
  await setSetting('taxRegistration', taxRegistration);
  instance = mount(JournalEntryForm, { target: container, props: {} });
  flushSync();
}

beforeEach(async () => {
  await db.delete();
  await db.open();
  container = document.createElement('div');
  document.body.appendChild(container);
});

afterEach(async () => {
  unmount(instance);
  container.remove();
  await db.delete();
});

describe('適格請求書の欄', () => {
  test('本則課税の経費にだけ出て、初めは受け取っていない', async () => {
    await start('taxable');
    expect(invoiceSelect()).toBeNull();
    await fill('1200');
    await vi.waitFor(() => expect(invoiceSelect()?.value).toBe('no'));
    const debit = await submit();
    expect(debit.invoiceCompliant).toBe(false);
    expect(debit.memo).toBeUndefined();
  });

  test('理由を選ぶと摘要を残して保存し、上限を超える理由は選べない', async () => {
    await start('taxable');
    await fill('30000');
    await vi.waitFor(() => expect(invoiceSelect()).not.toBeNull());
    const offered = () => Array.from(invoiceSelect()!.options).map((o) => o.value);
    expect(offered()).toEqual(['no', 'yes', 'post']);
    type('debit-amount-0', '1200');
    type('credit-amount-0', '1200');
    expect(offered()).toEqual(['no', 'yes', 'transport', 'vending', 'post']);
    await pick('debit-invoice-0', (o) => o.value === 'transport');
    const debit = await submit();
    expect(debit.invoiceCompliant).toBe(true);
    expect(debit.memo).toBe('請求書不要（3万円未満の公共交通機関）');
  });

  test('免税事業者には出ない', async () => {
    await start('tax-free');
    await fill('1200');
    // 設定が届く前は欄がまだ出ないだけなので、届いたことを確かめてから見る。
    await vi.waitFor(() => expect(ledger.invoiceSettings.taxRegistration).toBe('tax-free'));
    flushSync();
    expect(invoiceSelect()).toBeNull();
  });
});
