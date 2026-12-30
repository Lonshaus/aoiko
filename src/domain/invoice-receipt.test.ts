import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { db } from '../db/db';
import { newId } from '../lib/id';
import { setSetting } from '../lib/settings';
import { buildPayload } from '../backup';
import { BACKUP_PART_IDS } from '../backup/parts';
import { InvalidPaymentAmountError, OverpaymentError, recordPayment } from './cash-flow';
import { correctEntryDate } from './entry-date-fix';
import { createDraftInvoice, issueInvoice, voidInvoice } from './invoice';
import { openInvoices, receiveInvoicePayment, type InvoiceReceiptInput } from './invoice-receipt';
import { PendingItemGoneError, savePendingItem, type PendingItemInput } from './pending-items';
import { initialState, pendingForm } from './simple-entry';
import { parseBackupJson, restoreFromJson } from './restore';
import { reverseEntry } from './reverse';
import { markYearFiled } from './snapshots';
import type { Invoice } from '../db/types';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

beforeEach(async () => {
  await db.delete();
  await db.open();
});

afterEach(async () => {
  await db.delete();
});

async function issue(unitPrice = '100000', taxRate: 0.1 | 0.08 = 0.1): Promise<Invoice> {
  const vendorId = newId();
  await db.vendors.add({ id: vendorId, name: '取引先A' });
  const draft = createDraftInvoice('invoice', vendorId, '2026-03-01');
  draft.lineItems = [{ id: newId(), name: '制作費', quantity: '1', unitPrice, taxRate }];
  return issueInvoice(draft, 'INV');
}

function input(invoiceId: string, values: Partial<InvoiceReceiptInput> = {}): InvoiceReceiptInput {
  return {
    invoiceId,
    date: '2026-04-10',
    received: '110000',
    withheld: '',
    fee: '',
    feeInvoice: '',
    into: { accountCode: '1130' },
    allowedFiledYears: [],
    ...values,
  };
}

async function linesOf(entryId: string) {
  const rows = await db.journalLines.where('entryId').equals(entryId).toArray();
  return rows
    .map((l) => ({
      side: l.side,
      accountCode: l.accountCode,
      amount: l.amount,
      taxRate: l.taxRate,
      invoiceCompliant: l.invoiceCompliant,
      ...(l.memo ? { memo: l.memo } : {}),
    }))
    .sort((a, b) => `${a.side}${a.accountCode}`.localeCompare(`${b.side}${b.accountCode}`));
}

async function paidOf(invoice: Invoice): Promise<string | undefined> {
  return (await db.arApEntries.get(invoice.arApEntryId!))?.paidAmount;
}

async function counts(): Promise<number[]> {
  return [
    await db.journalEntries.count(),
    await db.journalLines.count(),
    await db.attachments.count(),
  ];
}

const line = (side: 'debit' | 'credit', accountCode: string, amount: string, taxRate = 0) => ({
  side,
  accountCode,
  amount,
  taxRate,
  invoiceCompliant: false,
});

describe('openInvoices', () => {
  test('残高のある発行済みの請求書だけを返す', async () => {
    const open = await issue();
    const paid = await issue();
    await recordPayment(paid.arApEntryId!, '110000');
    const voided = await issue();
    await voidInvoice(voided.id);
    const unreadable = await issue();
    await db.arApEntries.update(unreadable.arApEntryId!, { paidAmount: 'x' });

    const result = await openInvoices();

    expect(result.map((r) => r.invoice.id)).toEqual([open.id]);
    expect(result[0]!.remaining.toFixed()).toBe('110000');
  });
});

describe('請求書の入金', () => {
  test('全額：預金と売掛金の仕訳を書き、同じ額を消し込む', async () => {
    const invoice = await issue();

    const id = await receiveInvoicePayment(input(invoice.id));

    expect(await linesOf(id)).toEqual([
      line('credit', '1310', '110000'),
      line('debit', '1130', '110000'),
    ]);
    const entry = (await db.journalEntries.get(id))!;
    expect(entry).toMatchObject({
      date: '2026-04-10',
      year: 2026,
      source: 'manual',
      status: 'confirmed',
      settlement: { arApEntryId: invoice.arApEntryId, amount: '110000' },
    });
    expect(entry.description).toContain('取引先A');
    const credit = (await db.journalLines.where('entryId').equals(id).toArray()).find(
      (l) => l.side === 'credit',
    );
    expect(credit?.vendorId).toBe(invoice.vendorId);
    expect(await paidOf(invoice)).toBe('110000');
    await expect(openInvoices()).resolves.toEqual([]);
  });

  test('一部：残りは開いたまま', async () => {
    const invoice = await issue();

    await receiveInvoicePayment(input(invoice.id, { received: '40000' }));

    expect(await paidOf(invoice)).toBe('40000');
    expect((await openInvoices())[0]!.remaining.toFixed()).toBe('70000');
  });

  test('源泉徴収と手数料：借方に分けて書き、合計を消し込む', async () => {
    const invoice = await issue();

    const id = await receiveInvoicePayment(
      input(invoice.id, {
        received: '99,350',
        withheld: '10210',
        fee: '440',
        feeInvoice: 'yes',
        into: { accountCode: '1130', subAccountId: 'sub-1' },
      }),
    );

    expect(await linesOf(id)).toEqual([
      line('credit', '1310', '110000'),
      line('debit', '1130', '99350'),
      line('debit', '1610', '10210'),
      { ...line('debit', '5910', '440', 0.1), invoiceCompliant: true },
    ]);
    const bank = (await db.journalLines.where('entryId').equals(id).toArray()).find(
      (l) => l.accountCode === '1130',
    );
    expect(bank?.subAccountId).toBe('sub-1');
    expect(await paidOf(invoice)).toBe('110000');
  });

  test('手数料の理由の上限は手数料の額で見る', async () => {
    const invoice = await issue();

    const id = await receiveInvoicePayment(
      input(invoice.id, { received: '109560', fee: '440', feeInvoice: 'vending' }),
    );

    const fee = (await db.journalLines.where('entryId').equals(id).toArray()).find(
      (l) => l.accountCode === '5910',
    );
    expect(fee).toMatchObject({
      invoiceCompliant: true,
      memo: '請求書不要（3万円未満の自動販売機・自動サービス機）',
    });
  });

  test('残高を超えると断り、何も書かない', async () => {
    const invoice = await issue();
    const before = await counts();

    await expect(
      receiveInvoicePayment(input(invoice.id, { received: '110000', fee: '1' })),
    ).rejects.toThrow(OverpaymentError);

    expect(await counts()).toEqual(before);
    expect(await paidOf(invoice)).toBe('0');
  });

  test.each([
    ['0 円', { received: '0' }],
    ['空欄だけ', { received: '' }],
    ['負の額', { received: '-1' }],
    ['読めない額', { received: 'abc' }],
    ['端数のある手数料', { received: '1000', fee: '0.5' }],
    ['残高に満たない端数', { received: '1000.5' }],
  ])('%s は断る', async (_name, values) => {
    const invoice = await issue();
    const before = await counts();

    await expect(receiveInvoicePayment(input(invoice.id, values))).rejects.toThrow(
      InvalidPaymentAmountError,
    );

    expect(await counts()).toEqual(before);
  });

  test('残高ちょうどなら端数のある受取額を受け付ける', async () => {
    const invoice = await issue();
    await db.arApEntries.update(invoice.arApEntryId!, { originalAmount: '1000.5' });

    await receiveInvoicePayment(input(invoice.id, { received: '1000.5' }));

    expect(await paidOf(invoice)).toBe('1000.5');
  });

  test('取り消した請求書と実在しない日付は断る', async () => {
    const invoice = await issue();
    await expect(
      receiveInvoicePayment(input(invoice.id, { date: '2026-02-30' })),
    ).rejects.toThrow();
    await voidInvoice(invoice.id);
    const before = await counts();

    await expect(receiveInvoicePayment(input(invoice.id))).rejects.toThrow();

    expect(await counts()).toEqual(before);
  });

  test('同時に 2 回受けても残高を超えない', async () => {
    const invoice = await issue();

    const results = await Promise.allSettled([
      receiveInvoicePayment(input(invoice.id)),
      receiveInvoicePayment(input(invoice.id)),
    ]);

    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await paidOf(invoice)).toBe('110000');
    // 発行の仕訳と入金の仕訳
    await expect(db.journalEntries.count()).resolves.toBe(2);
  });

  test('申告済みの年度は、確認で見せた年度を渡したときだけ書ける', async () => {
    const invoice = await issue();
    await markYearFiled(
      2026,
      {
        monthlySales: { type: 'monthly-sales', data: { months: [] } },
        pl: {
          type: 'pl',
          data: { rows: [], totalRevenue: '0', totalExpense: '0', netIncome: '0' },
        },
      },
      '2026-12-31',
    );

    await expect(receiveInvoicePayment(input(invoice.id))).rejects.toThrow();
    expect(await paidOf(invoice)).toBe('0');
    await receiveInvoicePayment(input(invoice.id, { allowedFiledYears: [2026] }));
    expect(await paidOf(invoice)).toBe('110000');
  });
});

describe('入金の仕訳の訂正', () => {
  test('訂正すると消込が戻り、請求書を取り消せる', async () => {
    const invoice = await issue();
    const id = await receiveInvoicePayment(input(invoice.id));

    await reverseEntry(id);

    expect(await paidOf(invoice)).toBe('0');
    await voidInvoice(invoice.id);
    await expect(db.invoices.get(invoice.id)).resolves.toMatchObject({ status: 'voided' });
  });

  test('訂正仕訳は消込の情報を持たない', async () => {
    const invoice = await issue();
    const id = await receiveInvoicePayment(input(invoice.id));

    const reversalId = await reverseEntry(id);

    expect((await db.journalEntries.get(reversalId))!.settlement).toBeUndefined();
  });

  test('二重に押しても戻すのは 1 回だけ', async () => {
    const invoice = await issue();
    await receiveInvoicePayment(input(invoice.id, { received: '50000' }));
    const id = await receiveInvoicePayment(input(invoice.id, { received: '60000' }));

    const results = await Promise.allSettled([reverseEntry(id), reverseEntry(id)]);

    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await paidOf(invoice)).toBe('50000');
  });

  test('消込済みの額が少なければ 0 で止める', async () => {
    const invoice = await issue();
    const id = await receiveInvoicePayment(input(invoice.id));
    await db.arApEntries.update(invoice.arApEntryId!, { paidAmount: '1000' });

    await reverseEntry(id);

    expect(await paidOf(invoice)).toBe('0');
  });

  test('売掛金の行が無くても訂正できる', async () => {
    const invoice = await issue();
    const id = await receiveInvoicePayment(input(invoice.id));
    await db.arApEntries.delete(invoice.arApEntryId!);

    await reverseEntry(id);

    await expect(db.journalEntries.get(id)).resolves.toMatchObject({ status: 'reversed' });
    await expect(db.arApEntries.count()).resolves.toBe(0);
  });

  test('日付を直した仕訳は消込の情報を引き継ぎ、残高は変わらない', async () => {
    const invoice = await issue();
    const id = await receiveInvoicePayment(input(invoice.id));
    await db.journalEntries.update(id, { date: '2026/4/10' });

    const { newEntryId } = await correctEntryDate(id, '2026-04-10');

    expect(await paidOf(invoice)).toBe('110000');
    expect((await db.journalEntries.get(newEntryId))!.settlement).toEqual({
      arApEntryId: invoice.arApEntryId,
      amount: '110000',
    });
    await reverseEntry(newEntryId);
    expect(await paidOf(invoice)).toBe('0');
  });
});

const ref = async (id: string) => ({
  id,
  updatedAt: (await db.pendingItems.get(id))?.updatedAt ?? 0,
});

const PENDING: PendingItemInput = {
  kind: 'income',
  description: '後で決める売上',
  date: '2026-04-10',
  amount: '110000',
  form: { ...pendingForm(initialState('')), payment: '1130', rate: 0.1 },
};

describe('保留中の項目から請求書の入金にする', () => {
  test('写真の付いた 1 件の仕訳になり、2 回目は何も変えない', async () => {
    const invoice = await issue();
    const pendingId = await savePendingItem(PENDING, [
      new File([PNG], 'a.png', { type: 'image/png' }),
    ]);

    const pending = await ref(pendingId);

    const id = await receiveInvoicePayment(input(invoice.id, { received: '40000', pending }));

    expect((await db.attachments.toArray()).map((a) => a.entryId)).toEqual([id]);
    await expect(db.pendingItems.count()).resolves.toBe(0);
    expect(await paidOf(invoice)).toBe('40000');
    const before = [await db.journalEntries.toArray(), await db.arApEntries.toArray()];

    await expect(
      receiveInvoicePayment(input(invoice.id, { received: '40000', pending })),
    ).rejects.toThrow(PendingItemGoneError);

    expect([await db.journalEntries.toArray(), await db.arApEntries.toArray()]).toEqual(before);
  });
});

describe('バックアップ', () => {
  async function backupJson() {
    return JSON.stringify(await buildPayload({ parts: new Set(BACKUP_PART_IDS) }));
  }

  test('消込の情報を持つ仕訳は、そのまま復元して訂正で戻せる', async () => {
    const invoice = await issue();
    const id = await receiveInvoicePayment(input(invoice.id));
    const json = await backupJson();
    await db.delete();
    await db.open();
    await setSetting('currentYear', 2026);

    await restoreFromJson(parseBackupJson(json));

    expect((await db.journalEntries.get(id))!.settlement?.amount).toBe('110000');
    await reverseEntry(id);
    expect(await paidOf(invoice)).toBe('0');
  });

  test('消込の情報が無い以前のバックアップも復元できる', async () => {
    const invoice = await issue();
    const payload = JSON.parse(await backupJson()) as {
      tables: Record<string, Record<string, unknown>[]>;
    };
    delete payload.tables.pendingItems;

    await restoreFromJson(parseBackupJson(JSON.stringify(payload)));

    await expect(db.journalEntries.count()).resolves.toBe(1);
    expect(await paidOf(invoice)).toBe('0');
  });

  test.each([
    ['額が数値でない', { arApEntryId: 'a', amount: 'x' }],
    ['行の id が無い', { amount: '1' }],
    ['オブジェクトでない', 'a'],
  ])('消込の情報が壊れた仕訳（%s）は復元を断り、帳簿を残す', async (_name, settlement) => {
    const invoice = await issue();
    await receiveInvoicePayment(input(invoice.id));
    const payload = JSON.parse(await backupJson()) as {
      tables: Record<string, Record<string, unknown>[]>;
    };
    payload.tables.journalEntries![0]!.settlement = settlement;
    const before = await db.journalEntries.toArray();

    await expect(restoreFromJson(parseBackupJson(JSON.stringify(payload)))).rejects.toThrow(
      'settlement',
    );

    expect(await db.journalEntries.toArray()).toEqual(before);
  });
});
