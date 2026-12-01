import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { db } from './db';
import { uniqueIndexKeys } from './unique-index-keys';
import type { Account, JournalEntry } from './types';

function entry(id: string, year: number, overrides: Partial<JournalEntry> = {}): JournalEntry {
  return {
    id,
    date: `${year}-01-01`,
    year,
    description: 'テスト仕訳',
    status: 'confirmed',
    source: 'manual',
    createdAt: 0,
    confirmedAt: 0,
    ...overrides,
  };
}

function account(code: string, year: number): Account {
  return { code, year, name: 'テスト', category: 'expense', displayOrder: 1 };
}

const CURSOR_METHODS = ['openCursor', 'openKeyCursor'] as const;
const CURSOR_OWNERS = ['IDBIndex', 'IDBObjectStore'] as const;

function rejectUniqueCursors(): () => void {
  const restores: (() => void)[] = [];
  for (const owner of CURSOR_OWNERS) {
    const proto = (globalThis as unknown as Record<string, { prototype: Record<string, unknown> }>)[
      owner
    ]?.prototype;
    if (proto === undefined) {
      throw new Error(`${owner} がない`);
    }
    for (const method of CURSOR_METHODS) {
      const original = proto[method] as (...args: unknown[]) => unknown;
      proto[method] = function (this: unknown, ...args: unknown[]) {
        const direction = args[1];
        if (direction === 'nextunique' || direction === 'prevunique') {
          throw new DOMException('Unable to open cursor', 'UnknownError');
        }
        return original.apply(this, args);
      };
      restores.push(() => {
        proto[method] = original;
      });
    }
  }
  return () => {
    restores.forEach((restore) => restore());
  };
}

let restoreCursors: (() => void) | undefined;

beforeEach(async () => {
  await db.delete();
  await db.open();
});

afterEach(async () => {
  restoreCursors?.();
  restoreCursors = undefined;
  await db.delete();
});

describe('uniqueIndexKeys', () => {
  test('空のテーブルは空配列', async () => {
    expect(await uniqueIndexKeys(db.journalEntries.orderBy('year'))).toEqual([]);
  });

  test('インデックスの値を持つ行が無いときは空配列', async () => {
    await db.journalEntries.bulkAdd([entry('a', 2026), entry('b', 2025)]);
    expect(await uniqueIndexKeys(db.journalEntries.orderBy('department'))).toEqual([]);
  });

  test('重複を畳み昇順で返す', async () => {
    await db.journalEntries.bulkAdd([
      entry('a', 2026),
      entry('b', 2025),
      entry('c', 2026),
      entry('d', 2024),
    ]);
    expect(await uniqueIndexKeys(db.journalEntries.orderBy('year'))).toEqual([2024, 2025, 2026]);
  });

  test('文字列キーも畳む', async () => {
    await db.journalEntries.bulkAdd([
      entry('a', 2026, { department: '営業' }),
      entry('b', 2026, { department: '営業' }),
      entry('c', 2026, { department: '製造' }),
    ]);
    expect(await uniqueIndexKeys(db.journalEntries.orderBy('department'))).toEqual([
      '営業',
      '製造',
    ]);
  });

  test('重複を除くカーソルが失敗する環境でも空のテーブルと空のインデックスは空配列', async () => {
    restoreCursors = rejectUniqueCursors();
    expect(await uniqueIndexKeys(db.journalEntries.orderBy('year'))).toEqual([]);
    await db.journalEntries.bulkAdd([entry('a', 2026)]);
    expect(await uniqueIndexKeys(db.journalEntries.orderBy('department'))).toEqual([]);
    expect(await uniqueIndexKeys(db.journalEntries.orderBy('year'))).toEqual([2026]);
  });

  test('同じ環境では uniqueKeys が失敗する', async () => {
    restoreCursors = rejectUniqueCursors();
    await expect(db.journalEntries.orderBy('year').uniqueKeys()).rejects.toThrow();
    await db.accounts.bulkAdd([account('1000', 2026)]);
    expect(await uniqueIndexKeys(db.accounts.orderBy('year'))).toEqual([2026]);
  });
});
