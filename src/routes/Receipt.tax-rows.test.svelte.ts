import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import { db } from '../db/db';
import { setLocale } from '../paraglide/runtime';
import { setSetting } from '../lib/settings';
import { toIndexable } from '../lib/decimal';
import { receiptDraft } from '../stores/receipt-draft.svelte';
import { m } from '../paraglide/messages';
import type { ReceiptExtracted } from '../domain/ocr';

const state = vi.hoisted(() => ({ result: undefined as unknown as ReceiptExtracted }));

vi.mock('../lib/receipt-extractor', () => ({
  createReceiptExtractor: async () => ({
    external: false,
    destinationHost: '',
    downscale: false,
    engine: 'gemini',
    extract: async () => state.result,
  }),
}));

const { default: Receipt } = await import('./Receipt.svelte');

let container: HTMLElement | undefined;
let instance: Record<string, unknown> | undefined;
// 証憑として保存するとき先頭バイトで画像かを確かめるため、PNG の署名だけを持つ合成の入力を使う。
const PNG_HEADER = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

const mixed: ReceiptExtracted = {
  date: '2026-05-01',
  vendorName: 'テスト商店',
  totalAmount: '1640',
  items: [],
  invoiceNumber: 'T1234567890123',
  amountsByRate: [
    { rate: 0.08, amount: '540' },
    { rate: 0.1, amount: '1100' },
  ],
};

const plain: ReceiptExtracted = {
  date: '2026-05-01',
  vendorName: 'テスト商店',
  totalAmount: '980',
  items: [],
};

beforeEach(async () => {
  setLocale('ja', { reload: false });
  await db.delete();
  await db.open();
  await setSetting('skipAttachmentConfirm', true);
  await setSetting('skipExternalSendConfirm', true);
  await setSetting('receiptMethod', 'rule');
});

afterEach(async () => {
  if (instance !== undefined) {
    unmount(instance);
    instance = undefined;
  }
  if (container !== undefined) {
    container.remove();
    container = undefined;
  }
  await db.delete();
  receiptDraft.reset();
  receiptDraft.success = '';
});

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('waitFor タイムアウト');
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}
// 画面の読み込みが終わる前にテストを終えると、後始末で閉じたデータベースを読んで未処理の rejection になる
async function renderReceipt(): Promise<HTMLElement> {
  container = document.createElement('div');
  document.body.appendChild(container);
  instance = mount(Receipt, { target: container, props: {} });
  await waitFor(() =>
    (container!.textContent ?? '').includes(
      m.receipt_rule_engine_notice({ engine: m.receipt_rule_engine_name_tesseract() }),
    ),
  );
  return container;
}

async function analyze(c: HTMLElement, result: ReceiptExtracted): Promise<void> {
  state.result = result;
  const input = c.querySelector('input[type="file"]') as HTMLInputElement;
  const dt = new DataTransfer();
  dt.items.add(new File([PNG_HEADER], 'receipt.png', { type: 'image/png' }));
  Object.defineProperty(input, 'files', { value: dt.files, configurable: true });
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await waitFor(() => findButton(c, m.receipt_analyze_button()) !== undefined);
  flushSync();
  button(c, m.receipt_analyze_button()).click();
  await waitFor(() => c.textContent?.includes(m.receipt_step_extracted()) === true);
}

function findButton(c: HTMLElement, label: string): HTMLButtonElement | undefined {
  return Array.from(c.querySelectorAll('button')).find((b) =>
    (b.textContent ?? '').includes(label),
  );
}

function button(c: HTMLElement, label: string): HTMLButtonElement {
  const found = findButton(c, label);
  if (found === undefined) {
    throw new Error(`ボタンが見つからない: ${label}`);
  }
  return found;
}

function amountInputs(c: HTMLElement): HTMLInputElement[] {
  return Array.from(c.querySelectorAll<HTMLInputElement>('input[name^="receiptTaxRowAmount-"]'));
}

function rateSelects(c: HTMLElement): HTMLSelectElement[] {
  return Array.from(c.querySelectorAll<HTMLSelectElement>('select[name^="receiptTaxRowRate-"]'));
}

function removeButtons(c: HTMLElement): HTMLButtonElement[] {
  return Array.from(
    c.querySelectorAll<HTMLButtonElement>(`button[aria-label="${m.receipt_tax_row_remove()}"]`),
  );
}

function totalInput(c: HTMLElement): HTMLInputElement {
  return c.querySelector<HTMLInputElement>('input[name="receiptTotalAmount"]')!;
}

function typeInto(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
}

function chooseRate(select: HTMLSelectElement, value: string): void {
  select.value = value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
  flushSync();
}

async function save(c: HTMLElement): Promise<void> {
  button(c, m.receipt_submit()).click();
  await waitFor(() => c.textContent?.includes('仕訳を登録しました') === true);
}

async function storedLines() {
  const lines = await db.journalLines.toArray();
  return {
    debits: lines.filter((l) => l.side === 'debit'),
    credits: lines.filter((l) => l.side === 'credit'),
  };
}

describe('Receipt: 税率ごとの行', () => {
  test('税率別の金額がある結果は 10% を先に 2 行並べる', async () => {
    const c = await renderReceipt();
    await analyze(c, mixed);

    expect(amountInputs(c).map((i) => i.value)).toEqual(['1100', '540']);
    expect(rateSelects(c).map((s) => s.value)).toEqual(['0.1', '0.08']);
  });

  test('2 行で確定すると、税率ごとの借方 2 行と貸方 1 行を作る', async () => {
    const c = await renderReceipt();
    await analyze(c, mixed);
    await save(c);

    expect(await db.journalEntries.count()).toBe(1);
    const { debits, credits } = await storedLines();
    expect(
      debits
        .map((l) => ({ amount: l.amount, taxRate: l.taxRate, taxIncluded: l.taxIncluded }))
        .sort((a, b) => b.taxRate - a.taxRate),
    ).toEqual([
      { amount: '1100', taxRate: 0.1, taxIncluded: true },
      { amount: '540', taxRate: 0.08, taxIncluded: true },
    ]);
    expect(debits.every((l) => l.invoiceCompliant)).toBe(true);
    expect(credits).toHaveLength(1);
    expect(credits[0]).toMatchObject({ amount: '1640', taxRate: 0, accountCode: '1110' });
  });

  describe.each([
    ['未指定', undefined, '0'],
    ['10%', 0.1, '0.1'],
    ['8%', 0.08, '0.08'],
    ['対象外', 0, '0'],
    ['5%', 0.05, '0.05'],
  ])('税率別の金額が無く、税率が %s', (_, taxRate, selected) => {
    const result: ReceiptExtracted = taxRate === undefined ? { ...plain } : { ...plain, taxRate };

    test('抽出した税率のまま 1 行になる', async () => {
      const c = await renderReceipt();
      await analyze(c, result);

      expect(amountInputs(c).map((i) => i.value)).toEqual(['980']);
      expect(rateSelects(c).map((s) => s.value)).toEqual([selected]);
      expect(button(c, m.receipt_submit()).disabled).toBe(false);
    });

    test('行に触れずに確定すると、従来と同じ仕訳行になる', async () => {
      const c = await renderReceipt();
      await analyze(c, result);
      await save(c);

      const { debits, credits } = await storedLines();
      expect(debits).toHaveLength(1);
      expect(credits).toHaveLength(1);
      const { id: debitId, entryId, ...debit } = debits[0]!;
      const { id: creditId, entryId: creditEntryId, ...credit } = credits[0]!;
      expect(debitId).not.toBe(creditId);
      expect(entryId).toBe(creditEntryId);
      expect(debit).toEqual({
        side: 'debit',
        accountCode: '5910',
        amount: '980',
        amountIndexed: toIndexable('980'),
        taxRate: taxRate ?? 0,
        taxIncluded: true,
        invoiceCompliant: false,
      });
      expect(credit).toEqual({
        side: 'credit',
        accountCode: '1110',
        amount: '980',
        amountIndexed: toIndexable('980'),
        taxRate: 0,
        taxIncluded: true,
        invoiceCompliant: false,
      });
    });
  });

  test('標準にも軽減にも対象外にも当たらない税率は、その税率の選択肢を足す', async () => {
    const c = await renderReceipt();
    await analyze(c, { ...plain, taxRate: 0.05 });

    const labels = Array.from(rateSelects(c)[0]!.options).map((o) => o.textContent?.trim());
    expect(labels).toEqual([
      m.receipt_tax_rate_10(),
      m.receipt_tax_rate_8(),
      m.receipt_tax_rate_0(),
      m.receipt_tax_rate_other({ percent: '5' }),
    ]);
  });

  test('標準・軽減・対象外の税率には選択肢を足さない', async () => {
    const c = await renderReceipt();
    await analyze(c, { ...plain, taxRate: 0.1 });

    expect(rateSelects(c)[0]!.options).toHaveLength(3);
  });

  test('1 行のときは合計金額の編集に行の金額が従う', async () => {
    const c = await renderReceipt();
    await analyze(c, plain);

    typeInto(totalInput(c), '1200');

    expect(amountInputs(c).map((i) => i.value)).toEqual(['1200']);
    expect(button(c, m.receipt_submit()).disabled).toBe(false);
  });

  test('行を足し、税率と金額を入力して確定すると、入力した文字列のまま保存する', async () => {
    const c = await renderReceipt();
    await analyze(c, plain);

    button(c, m.receipt_tax_row_add()).click();
    flushSync();
    expect(rateSelects(c).map((s) => s.value)).toEqual(['0', '0.1']);

    chooseRate(rateSelects(c)[0]!, '0.08');
    chooseRate(rateSelects(c)[1]!, '0.1');
    typeInto(amountInputs(c)[0]!, '280');
    typeInto(amountInputs(c)[1]!, '700');
    expect(button(c, m.receipt_submit()).disabled).toBe(false);
    await save(c);

    const { debits, credits } = await storedLines();
    expect(
      debits
        .map((l) => ({
          amount: l.amount,
          amountIndexed: l.amountIndexed,
          taxRate: l.taxRate,
        }))
        .sort((a, b) => a.taxRate - b.taxRate),
    ).toEqual([
      { amount: '280', amountIndexed: toIndexable('280'), taxRate: 0.08 },
      { amount: '700', amountIndexed: toIndexable('700'), taxRate: 0.1 },
    ]);
    expect(debits.every((l) => typeof l.amount === 'string')).toBe(true);
    expect(credits).toHaveLength(1);
    expect(credits[0]).toMatchObject({ amount: '980', amountIndexed: toIndexable('980') });
  });

  test('行を足してから消して確定すると、残した行の税率と金額で保存する', async () => {
    const c = await renderReceipt();
    await analyze(c, { ...plain, taxRate: 0.08 });

    button(c, m.receipt_tax_row_add()).click();
    flushSync();
    expect(removeButtons(c)).toHaveLength(2);
    removeButtons(c)[1]!.click();
    flushSync();
    expect(amountInputs(c).map((i) => i.value)).toEqual(['980']);
    expect(removeButtons(c)).toHaveLength(0);
    await save(c);

    const { debits, credits } = await storedLines();
    expect(debits.map((l) => [l.amount, l.taxRate])).toEqual([['980', 0.08]]);
    expect(credits.map((l) => l.amount)).toEqual(['980']);
  });

  test('2 行の結果から 1 行を消し、合計を直して確定すると、残した行で保存する', async () => {
    const c = await renderReceipt();
    await analyze(c, mixed);

    removeButtons(c)[0]!.click();
    flushSync();
    expect(amountInputs(c).map((i) => i.value)).toEqual(['540']);
    expect(c.textContent).toContain(m.receipt_tax_rows_mismatch());
    typeInto(totalInput(c), '540');
    await save(c);

    const { debits, credits } = await storedLines();
    expect(debits.map((l) => [l.amount, l.taxRate])).toEqual([['540', 0.08]]);
    expect(credits.map((l) => l.amount)).toEqual(['540']);
  });

  test('合計と合わなくなるとエラーが出て、確定できない', async () => {
    const c = await renderReceipt();
    await analyze(c, mixed);

    typeInto(amountInputs(c)[1]!, '500');

    expect(c.textContent).toContain(m.receipt_tax_rows_mismatch());
    expect(button(c, m.receipt_submit()).disabled).toBe(true);

    typeInto(amountInputs(c)[1]!, '540');
    expect(c.textContent).not.toContain(m.receipt_tax_rows_mismatch());
    expect(button(c, m.receipt_submit()).disabled).toBe(false);
  });

  test('同じ税率の行が重なるとエラーが出て、確定できない', async () => {
    const c = await renderReceipt();
    await analyze(c, mixed);

    chooseRate(rateSelects(c)[1]!, '0.1');

    expect(c.textContent).toContain(m.receipt_tax_rows_duplicate());
    expect(button(c, m.receipt_submit()).disabled).toBe(true);
  });

  test('足したばかりの空の行はエラーになり、確定できない', async () => {
    const c = await renderReceipt();
    await analyze(c, plain);

    button(c, m.receipt_tax_row_add()).click();
    flushSync();

    expect(c.textContent).toContain(m.receipt_tax_rows_invalid());
    expect(button(c, m.receipt_submit()).disabled).toBe(true);
  });

  test.each(['-500', '1,640'])(
    '合計が「%s」のときは行のエラーを出さず、確定は合計の検証で止まる',
    async (total) => {
      const c = await renderReceipt();
      await analyze(c, { ...plain, totalAmount: total });

      expect(c.textContent).not.toContain(m.receipt_tax_rows_invalid());
      expect(c.textContent).not.toContain(m.receipt_tax_rows_mismatch());
      expect(button(c, m.receipt_submit()).disabled).toBe(false);
      button(c, m.receipt_submit()).click();
      flushSync();
      expect(c.textContent).toContain(m.receipt_amount_required());
      expect(await db.journalEntries.count()).toBe(0);
    },
  );

  test('2 行の結果で合計金額を空にしても画面は崩れず、確定は合計の検証で止まる', async () => {
    const c = await renderReceipt();
    await analyze(c, mixed);

    typeInto(totalInput(c), '');

    expect(amountInputs(c)).toHaveLength(2);
    button(c, m.receipt_submit()).click();
    flushSync();
    expect(c.textContent).toContain(m.receipt_amount_required());
    expect(await db.journalEntries.count()).toBe(0);
  });

  test('合計が 0 のときは従来と同じ文言で止まり、仕訳を書かない', async () => {
    const c = await renderReceipt();
    await analyze(c, { ...plain, totalAmount: '0' });

    expect(c.textContent).not.toContain(m.receipt_tax_rows_invalid());
    expect(button(c, m.receipt_submit()).disabled).toBe(false);
    button(c, m.receipt_submit()).click();
    await waitFor(() => c.textContent?.includes('entry total is zero') === true);
    expect(await db.journalEntries.count()).toBe(0);
    expect(await db.journalLines.count()).toBe(0);
  });
});

describe('レシートの飲食料品の税率', () => {
  const values = (select: HTMLSelectElement): string[] =>
    Array.from(select.options).map((o) => o.value);
  function setDate(c: HTMLElement, value: string): void {
    typeInto(c.querySelector<HTMLInputElement>('input[name="receiptDate"]')!, value);
  }

  test('1% は取引日が 2027 年 4 月 1 日以降のときに選べ、日付を戻しても選択は残る', async () => {
    const c = await renderReceipt();
    await analyze(c, { ...plain, date: '2027-03-31' });
    expect(values(rateSelects(c)[0]!)).toEqual(['0.1', '0.08', '0']);
    setDate(c, '2027-04-01');
    expect(values(rateSelects(c)[0]!)).toEqual(['0.1', '0.08', '0.01', '0']);
    chooseRate(rateSelects(c)[0]!, '0.01');
    setDate(c, '2027-03-31');
    expect(rateSelects(c)[0]!.value).toBe('0.01');
    expect(c.textContent).toContain(m.tax_rate_hint_one());
  });

  test('期間内に行を追加すると 10%・8%・1%・対象外の順に使う', async () => {
    const c = await renderReceipt();
    await analyze(c, { ...plain, date: '2027-05-01', taxRate: 0.1 });
    button(c, m.receipt_tax_row_add()).click();
    flushSync();
    button(c, m.receipt_tax_row_add()).click();
    flushSync();
    button(c, m.receipt_tax_row_add()).click();
    flushSync();
    expect(rateSelects(c).map((s) => s.value)).toEqual(['0.1', '0.08', '0.01', '0']);
    expect(c.textContent).toContain(m.tax_rate_hint_eight());
  });

  test('1% の行はそのまま仕訳になる', async () => {
    const c = await renderReceipt();
    await analyze(c, {
      ...mixed,
      date: '2027-05-01',
      amountsByRate: [
        { rate: 0.01, amount: '540' },
        { rate: 0.1, amount: '1100' },
      ],
    });
    expect(rateSelects(c).map((s) => s.value)).toEqual(['0.1', '0.01']);
    await save(c);
    const { debits } = await storedLines();
    expect(debits.map((l) => [l.taxRate, l.amount]).sort()).toEqual([
      [0.01, '540'],
      [0.1, '1100'],
    ]);
  });
});
