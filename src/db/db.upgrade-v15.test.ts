import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { db } from './db';
// v15 は pendingItems 表と仕訳の摘要の索引を足すだけ。v14 の行はそのまま残る。
const V14_STORES: Record<string, string> = {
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
  csvFormats: 'id',
  frequentItems: 'id, name',
};

const ROWS: Record<string, Record<string, unknown>> = {
  journalEntries: {
    id: 'e1',
    date: '2025-04-01',
    year: 2025,
    description: '家賃',
    status: 'confirmed',
    source: 'manual',
    createdAt: 1,
    confirmedAt: 1,
  },
  journalLines: {
    id: 'l1',
    entryId: 'e1',
    side: 'debit',
    accountCode: '5260',
    amount: '1200',
    amountIndexed: '00000000001200.00',
    taxRate: 0,
    taxIncluded: true,
    invoiceCompliant: false,
  },
  fixedAssets: { id: 'f1', accountCode: '1514', acquisitionDate: '2025-01-01', name: '車' },
  arApEntries: { id: 'a1', type: 'receivable', dueDate: '2025-05-01', paidAmount: '0' },
  attachments: { id: 'p1', entryId: 'e1', mimeType: 'image/png', fileName: 'a.png', sha256: 's' },
  frequentItems: { id: 'i1', name: '家賃', accountCode: '5260', createdAt: 1, updatedAt: 1 },
  settings: { key: 'currentYear', value: 2026, updatedAt: 1 },
};

async function seedAtV14(): Promise<void> {
  const legacy = new Dexie('aoiko');
  legacy.version(14).stores(V14_STORES);
  await legacy.open();
  for (const [name, row] of Object.entries(ROWS)) {
    await legacy.table(name).add(row);
  }
  legacy.close();
}

beforeEach(async () => {
  await db.delete();
});

afterEach(async () => {
  await db.delete();
});

describe('v15 upgrade：pendingItems 表と摘要の索引を足す', () => {
  test('v14 の行はすべて同じ内容で残り、pendingItems は空', async () => {
    await seedAtV14();

    await db.open();

    expect(db.verno).toBe(15);
    for (const [name, row] of Object.entries(ROWS)) {
      expect(await db.table(name).toArray(), name).toEqual([row]);
    }
    await expect(db.pendingItems.count()).resolves.toBe(0);
  });

  test('以前の仕訳を摘要で引ける', async () => {
    await seedAtV14();
    await db.open();

    const found = await db.journalEntries.where('description').equals('家賃').toArray();

    expect(found.map((e) => e.id)).toEqual(['e1']);
  });
});
