import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { buildPayload, type BackupPayload } from '../backup';
import { BACKUP_PART_IDS, BOOK_TABLES, BUSINESS_SETTING_KEYS } from '../backup/parts';
import { db } from '../db/db';
import type { AccountProfile, FrequentItem } from '../db/types';
import { getSetting, setSetting } from '../lib/settings';
import { toIndexable } from '../lib/decimal';
import { parseBackupJson, restoreFromJson } from './restore';
import { BackupValidationError } from './restore-validate';

const PROFILE: AccountProfile = { industries: ['design'], stock: false, loans: true };
const ITEM: FrequentItem = {
  id: 'i1',
  name: '家賃',
  accountCode: '5260',
  paymentAccountCode: '1130',
  taxRate: 0.1,
  amount: '80000',
  createdAt: 1,
  updatedAt: 2,
};
const ENTRY = {
  id: 'e1',
  date: '2026-04-01',
  year: 2026,
  description: '売上',
  status: 'confirmed' as const,
  source: 'manual' as const,
  createdAt: 1,
  confirmedAt: 1,
};
const LINES = (['debit', 'credit'] as const).map((side) => ({
  id: side,
  entryId: 'e1',
  side,
  accountCode: side === 'debit' ? '1130' : '4110',
  amount: '100',
  amountIndexed: toIndexable('100'),
  taxRate: 0,
  taxIncluded: true,
  invoiceCompliant: false,
}));

async function seed(): Promise<void> {
  await db.journalEntries.add(ENTRY);
  await db.journalLines.bulkAdd(LINES);
  await db.accounts.add({
    code: '1130',
    year: 2026,
    name: '普通預金',
    category: 'asset',
    displayOrder: 130,
    isActive: true,
  });
  await db.frequentItems.add(ITEM);
  await setSetting('accountProfile', PROFILE);
}

async function books(): Promise<Record<string, unknown[]>> {
  const out: Record<string, unknown[]> = {};
  for (const name of BOOK_TABLES) {
    out[name] = await db.table(name).toArray();
  }
  return out;
}

async function backup(): Promise<BackupPayload> {
  return parseBackupJson(JSON.stringify(await buildPayload({ parts: new Set(BACKUP_PART_IDS) })));
}
// 表とキーを足す前のバージョンが書き出した形
function withoutNewData(payload: BackupPayload, version: 1 | 2): BackupPayload {
  const { frequentItems: _items, ...tables } = payload.tables;
  const settings = (tables.settings as { key: string }[]).filter((r) => r.key !== 'accountProfile');
  return { ...payload, version, tables: { ...tables, settings } };
}

beforeEach(async () => {
  await db.delete();
  await db.open();
});

afterEach(async () => {
  await db.delete();
});

describe('科目の表示の設定とよく使う項目のバックアップ', () => {
  test('帳簿データと業務の設定に入っている', () => {
    expect(BOOK_TABLES).toContain('frequentItems');
    expect(BUSINESS_SETTING_KEYS).toContain('accountProfile');
  });

  test.each([1, 2] as const)(
    '新しい表とキーの無い version %i は復元でき、帳簿はバックアップの行と同じになる',
    async (version) => {
      await seed();
      const expected = await books();
      const old = withoutNewData(await backup(), version);
      await db.journalEntries.add({ ...ENTRY, id: 'local' });

      await restoreFromJson(old);

      expect(await books()).toEqual({ ...expected, frequentItems: [] });
      await expect(getSetting('accountProfile')).resolves.toBeUndefined();
    },
  );

  test('往復すると、設定と項目を含めて同じに戻る', async () => {
    await seed();
    const expected = await books();
    const payload = await backup();
    await db.frequentItems.clear();
    await setSetting('accountProfile', { industries: [] });

    await restoreFromJson(payload);

    expect(await books()).toEqual(expected);
    await expect(getSetting('accountProfile')).resolves.toEqual(PROFILE);
  });

  test('知らない業種の id があっても復元できる', async () => {
    await seed();
    await setSetting('accountProfile', { industries: ['space'] });
    const payload = await backup();

    await expect(restoreFromJson(payload)).resolves.toBeDefined();
  });

  test.each([
    ['名前が無い', { name: undefined }],
    ['科目が数値', { accountCode: 5200 }],
    ['税率が範囲外', { taxRate: 0.05 }],
    ['金額が数値でない', { amount: 'x' }],
    ['id が空', { id: '' }],
  ])('%s項目は、消す前に断り、今の帳簿を残す', async (_label, damage) => {
    await seed();
    const payload = await backup();
    payload.tables.frequentItems = [{ ...ITEM, ...damage }];
    await db.journalEntries.add({ ...ENTRY, id: 'local' });
    const before = await books();

    await expect(restoreFromJson(payload)).rejects.toBeInstanceOf(BackupValidationError);

    expect(await books()).toEqual(before);
    await expect(getSetting('accountProfile')).resolves.toEqual(PROFILE);
  });
});
