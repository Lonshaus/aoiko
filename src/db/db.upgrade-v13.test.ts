import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { db } from './db';
// v13 は csvFormats 表を足すだけ。v12 までの行がそのまま残ることを押さえる。
const DB_NAME = 'aoiko';

const V12_STORES: Record<string, string> = {
  journalEntries:
    'id, date, year, status, originalEntryId, sourceImportId, department, [year+date], [date+status]',
  journalLines:
    'id, entryId, accountCode, vendorId, side, amountIndexed, [entryId+side], [accountCode+vendorId], [accountCode+amountIndexed], [vendorId+amountIndexed]',
  accounts: '[code+year], year, category, parentCode',
  subAccounts: 'id, accountCode, name',
  vendors: 'id, name, invoiceNumber, entityType, *aliases',
  fixedAssets: 'id, acquisitionDate, accountCode',
  parserRules: 'id, matchType, vendorId, accountCode, priority',
  importBatches: 'id, parserName, fileHash, importedAt',
  reportSnapshots: 'id, year, type, status, [year+type+status]',
  settings: 'key, updatedAt',
  personalDeductions: 'year',
  inventoryItems: 'id, name',
  attachments: 'id, entryId, sha256',
  budgets: '[year+month], year',
  arApEntries: 'id, type, dueDate',
  invoices: 'id, documentType, status, vendorId, date, [documentType+date]',
  stamps: 'id, at, createdAt',
};

const ENTRY = {
  id: 'e1',
  date: '2026-04-01',
  year: 2026,
  description: '売上',
  status: 'confirmed',
  source: 'csv',
  sourceImportId: 'b1',
  createdAt: 1,
  confirmedAt: 1,
};
const LINE = {
  id: 'l1',
  entryId: 'e1',
  side: 'debit',
  accountCode: '2120',
  amount: '1200',
  amountIndexed: '00000000001200.00',
  taxRate: 0.1,
  taxIncluded: true,
  invoiceCompliant: false,
};
const BATCH = {
  id: 'b1',
  parserName: 'paypay',
  fileName: 'paypay.csv',
  fileHash: 'h',
  importedAt: 1,
  rowCount: 1,
};
const RULE = {
  id: 'r1',
  matchType: 'description-includes',
  pattern: '電気',
  accountCode: '5130',
  priority: 1,
  hitCount: 0,
};
const SETTING = { key: 'currentYear', value: 2026, updatedAt: 1 };
const STAMP = { id: 's1', at: '2026-08-01', createdAt: 1, shape: 'yarn', color: 'orange' };

async function seedAtV12(): Promise<void> {
  const legacy = new Dexie(DB_NAME);
  legacy.version(12).stores(V12_STORES);
  await legacy.open();
  await legacy.table('journalEntries').add(ENTRY);
  await legacy.table('journalLines').add(LINE);
  await legacy.table('importBatches').add(BATCH);
  await legacy.table('parserRules').add(RULE);
  await legacy.table('settings').add(SETTING);
  await legacy.table('stamps').add(STAMP);
  legacy.close();
}

beforeEach(async () => {
  await db.delete();
});

afterEach(async () => {
  await db.delete();
});

describe('v13 upgrade：csvFormats 表を足す', () => {
  test('v12 の行はすべて残り、csvFormats は空', async () => {
    await seedAtV12();

    await db.open();

    expect(db.verno).toBe(13);
    expect(await db.journalEntries.toArray()).toEqual([ENTRY]);
    expect(await db.journalLines.toArray()).toEqual([LINE]);
    expect(await db.importBatches.toArray()).toEqual([BATCH]);
    expect(await db.parserRules.toArray()).toEqual([RULE]);
    expect(await db.settings.toArray()).toEqual([SETTING]);
    expect(await db.stamps.toArray()).toEqual([STAMP]);
    await expect(db.csvFormats.count()).resolves.toBe(0);
  });

  test('v12 の索引はそのまま使える', async () => {
    await seedAtV12();

    await db.open();

    expect(await db.journalEntries.where('sourceImportId').equals('b1').count()).toBe(1);
    expect(await db.importBatches.where('parserName').equals('paypay').count()).toBe(1);
  });

  test('csvFormats は id を主キーに読み書きできる', async () => {
    await seedAtV12();
    await db.open();

    await db.csvFormats.put({
      id: 'builtin:paypay',
      builtinName: 'paypay',
      definition: {
        schemaVersion: 1,
        displayName: 'PayPay',
        accountCode: '2120',
        encoding: 'utf-8',
        header: { mode: 'firstRow', requiredColumns: ['取引日'] },
        emptyValues: [],
        date: '取引日',
        rowFilter: 'dateNotEmpty',
        description: ['取引日'],
        amount: { mode: 'signed', sources: [{ column: '取引日', defaultSide: 'credit' }] },
        memo: { parts: [], separator: '' },
      },
      createdAt: 1,
      updatedAt: 1,
    });

    expect((await db.csvFormats.get('builtin:paypay'))?.builtinName).toBe('paypay');
    expect(db.csvFormats.schema.primKey.keyPath).toBe('id');
  });
});
