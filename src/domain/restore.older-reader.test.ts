import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { buildPayload } from '../backup';
import {
  BACKUP_PART_IDS,
  BOOK_TABLES,
  BOOK_TABLES_ADDED_LATER,
  BUSINESS_SETTING_KEYS,
  RESTORABLE_SETTING_KEYS,
} from '../backup/parts';
import { db } from '../db/db';
import { getSetting, setSetting } from '../lib/settings';
import { parseBackupJson, restoreFromJson } from './restore';
import { PRIMARY_KEY } from './restore-validate';
// 新しい表と設定キーを知らないバージョンが、新しいバックアップを読む場合。
// その一覧の状態を、このファイルの中だけで作る。
function forgetNewNames(): void {
  (BOOK_TABLES as unknown as string[]).splice(
    (BOOK_TABLES as readonly string[]).indexOf('frequentItems'),
    1,
  );
  (BOOK_TABLES_ADDED_LATER as Set<string>).delete('frequentItems');
  (BUSINESS_SETTING_KEYS as unknown as string[]).splice(
    (BUSINESS_SETTING_KEYS as readonly string[]).indexOf('accountProfile'),
    1,
  );
  (RESTORABLE_SETTING_KEYS as Set<string>).delete('accountProfile');
  delete (PRIMARY_KEY as Record<string, unknown>).frequentItems;
}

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

beforeEach(async () => {
  await db.delete();
  await db.open();
});

afterEach(async () => {
  await db.delete();
});

describe('新しいバックアップを以前の一覧で読む', () => {
  test('復元でき、帳簿は同じになる', async () => {
    await db.journalEntries.add(ENTRY);
    await db.frequentItems.add({
      id: 'i1',
      name: '家賃',
      accountCode: '5260',
      createdAt: 1,
      updatedAt: 1,
    });
    await setSetting('accountProfile', { industries: ['it'] });
    const payload = parseBackupJson(
      JSON.stringify(await buildPayload({ parts: new Set(BACKUP_PART_IDS) })),
    );
    await db.journalEntries.clear();
    await db.frequentItems.clear();
    await db.settings.clear();
    forgetNewNames();

    await restoreFromJson(payload);

    const restored: Record<string, unknown[]> = {};
    for (const name of BOOK_TABLES) {
      restored[name] = await db.table(name).toArray();
    }
    expect(restored.journalEntries).toEqual([ENTRY]);
    expect(Object.values(restored).flat()).toEqual([ENTRY]);
    await expect(db.frequentItems.count()).resolves.toBe(0);
    await expect(getSetting('accountProfile')).resolves.toBeUndefined();
  });
});
