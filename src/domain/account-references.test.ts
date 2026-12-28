import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { db } from '../db/db';
import { toIndexable } from '../lib/decimal';
import { ACCOUNTS_2026 } from '../tax-schema/2026';
import { loadReferencedCodes } from './account-references';

beforeEach(async () => {
  await db.delete();
  await db.open();
});

afterEach(async () => {
  await db.delete();
});

describe('使用中の科目コード', () => {
  test('帳簿と登録内容の参照をすべて数える', async () => {
    await db.journalLines.add({
      id: 'l1',
      entryId: 'e1',
      side: 'debit',
      accountCode: '5270',
      amount: '1',
      amountIndexed: toIndexable('1'),
      taxRate: 0,
      taxIncluded: true,
      invoiceCompliant: false,
    });
    await db.subAccounts.add({ id: 's1', accountCode: '1120', name: '補助' });
    await db.vendors.add({ id: 'v1', name: '店', defaultAccountCode: '1140' });
    await db.parserRules.add({
      id: 'r1',
      matchType: 'description-includes',
      pattern: 'a',
      accountCode: '1320',
      priority: 0,
      hitCount: 0,
    });
    await db.settings.put({
      key: 'homeOfficeAccountRatios',
      value: { '5190': '0.3' },
      updatedAt: 1,
    });
    await db.csvFormats.add({
      id: 'custom-1',
      definition: { accountCode: '1330' } as never,
      createdAt: 1,
      updatedAt: 1,
    });
    await db.fixedAssets.add({ id: 'f1', accountCode: '1514' } as never);
    await db.frequentItems.add({
      id: 'i1',
      name: '項目',
      accountCode: '5280',
      paymentAccountCode: '1410',
      createdAt: 1,
      updatedAt: 1,
    });

    const codes = await loadReferencedCodes(ACCOUNTS_2026, [undefined]);

    expect([...codes].sort()).toEqual([
      '1120',
      '1140',
      '1320',
      '1330',
      '1410',
      '1514',
      '5190',
      '5270',
      '5280',
    ]);
  });

  test('渡したプロフィールのどれかで非表示になる科目は、仕訳明細も調べる', async () => {
    await db.journalLines.add({
      id: 'l1',
      entryId: 'e1',
      side: 'credit',
      accountCode: '2160',
      amount: '1',
      amountIndexed: toIndexable('1'),
      taxRate: 0,
      taxIncluded: true,
      invoiceCompliant: false,
    });

    const current = await loadReferencedCodes(ACCOUNTS_2026, [undefined]);
    const both = await loadReferencedCodes(ACCOUNTS_2026, [
      undefined,
      { industries: [], loans: false },
    ]);

    expect(current.has('2160')).toBe(false);
    expect(both.has('2160')).toBe(true);
  });
});
