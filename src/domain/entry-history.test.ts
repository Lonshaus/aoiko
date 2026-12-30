import { beforeEach, describe, expect, test } from 'vitest';
import { db } from '../db/db';
import { ACCOUNTS_2026 } from '../tax-schema/2026/accounts';
import { findHistory } from './entry-history';
import { emptyLine } from './frequent-items';
import { buildManualEntry, saveManualEntry } from './manual-entry';
import { reverseEntry } from './reverse';

beforeEach(async () => {
  await db.delete();
  await db.open();
  await db.accounts.bulkPut(ACCOUNTS_2026.map((a) => ({ ...a })));
});

async function book(description: string, date: string, code: string, taxRate = 0.1) {
  const built = buildManualEntry({
    date,
    description,
    department: '',
    debits: [{ ...emptyLine(), accountCode: code, amount: '100', taxRate }],
    credits: [{ ...emptyLine(), accountCode: '1110', amount: '100' }],
    now: 1,
  });
  await saveManualEntry({ ...built, allowedFiledYears: [] });
  return built.entry.id;
}
const find = (description: string, accepts: (code: string) => boolean = () => true) =>
  findHistory(description, { chart: ACCOUNTS_2026, ratios: {}, accepts });

describe('findHistory', () => {
  test('摘要が一致する仕訳のうち、日付の新しいものの科目と税率を返す', async () => {
    await book('お茶代', '2026-01-10', '5200');
    await book('お茶代', '2026-02-10', '5170', 0.08);
    await book('お茶代の残り', '2026-03-10', '5150');
    expect(await find('お茶代')).toEqual({
      accountCode: '5170',
      taxRate: 0.08,
      description: 'お茶代',
    });
  });

  test('取消した仕訳と訂正仕訳は使わない', async () => {
    await book('お茶代', '2026-01-10', '5200');
    const newer = await book('お茶代', '2026-02-10', '5170');
    await reverseEntry(newer, { allowedFiledYears: [] });
    expect((await find('お茶代'))?.accountCode).toBe('5200');
  });

  test('選べない科目の仕訳は飛ばし、無ければ null', async () => {
    await book('お茶代', '2026-01-10', '5200');
    await book('お茶代', '2026-02-10', '5170');
    expect((await find('お茶代', (code) => code !== '5170'))?.accountCode).toBe('5200');
    expect(await find('お茶代', () => false)).toBeNull();
    expect(await find('')).toBeNull();
    expect(await find('無い摘要')).toBeNull();
  });
});
