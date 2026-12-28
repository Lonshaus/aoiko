import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { loadReferencedCodes } from '../domain/account-references';
import { isAccountVisible } from '../domain/account-visibility';
import { toIndexable } from '../lib/decimal';
import { ACCOUNTS_2026 } from '../tax-schema/2026';
import { db } from './db';
import type { Account } from './types';
// v14 は frequentItems 表を足すだけ。v13 の行はそのまま残り、使っている科目は表示されたままになる。
const V13_STORES: Record<string, string> = {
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
};

const ENTRY = {
  id: 'e1',
  date: '2025-04-01',
  year: 2025,
  description: '貸倒れ',
  status: 'confirmed',
  source: 'manual',
  createdAt: 1,
  confirmedAt: 1,
};
const LINES = [
  ['l1', 'debit', '5270'],
  ['l2', 'credit', '5130'],
].map(([id, side, accountCode]) => ({
  id,
  entryId: 'e1',
  side,
  accountCode,
  amount: '1200',
  amountIndexed: toIndexable('1200'),
  taxRate: 0,
  taxIncluded: true,
  invoiceCompliant: false,
}));
const EXPLICIT: Record<string, boolean> = { '1140': true, '5130': false };
const ACCOUNTS: Account[] = ACCOUNTS_2026.map((a) =>
  a.code in EXPLICIT ? { ...a, isActive: EXPLICIT[a.code]! } : { ...a },
);
const ASSET = { id: 'f1', accountCode: '1514', acquisitionDate: '2025-01-01', name: '車' };
const SETTING = { key: 'currentYear', value: 2026, updatedAt: 1 };

async function seedAtV13(): Promise<void> {
  const legacy = new Dexie('aoiko');
  legacy.version(13).stores(V13_STORES);
  await legacy.open();
  await legacy.table('journalEntries').add(ENTRY);
  await legacy.table('journalLines').bulkAdd(LINES);
  await legacy.table('accounts').bulkAdd(ACCOUNTS);
  await legacy.table('fixedAssets').add(ASSET);
  await legacy.table('settings').add(SETTING);
  legacy.close();
}

beforeEach(async () => {
  await db.delete();
});

afterEach(async () => {
  await db.delete();
});

describe('v14 upgrade：frequentItems 表を足す', () => {
  test('v13 の行はすべて同じ内容で残り、frequentItems は空', async () => {
    await seedAtV13();

    await db.open();

    expect(db.verno).toBe(14);
    const byCode = (a: Account, b: Account) => a.code.localeCompare(b.code);
    expect((await db.accounts.toArray()).sort(byCode)).toEqual([...ACCOUNTS].sort(byCode));
    expect(await db.journalEntries.toArray()).toEqual([ENTRY]);
    expect(await db.journalLines.toArray()).toEqual(LINES);
    expect(await db.fixedAssets.toArray()).toEqual([ASSET]);
    expect(await db.settings.toArray()).toEqual([SETTING]);
    await expect(db.frequentItems.count()).resolves.toBe(0);
  });

  test('使っている科目と固定資産の科目は表示され、手動の指定はそのまま効く', async () => {
    await seedAtV13();
    await db.open();
    const accounts = await db.accounts.toArray();

    const referencedCodes = await loadReferencedCodes(accounts, [undefined]);
    const visible = (code: string) =>
      isAccountVisible(
        accounts.find((a) => a.code === code)!,
        {
          profile: undefined,
          referencedCodes,
        },
      );

    expect(['5270', '1514', '1140'].map(visible)).toEqual([true, true, true]);
    expect(['5130', '5280'].map(visible)).toEqual([false, false]);
  });
});
