import Dexie from 'dexie';
import { beforeEach, describe, expect, test } from 'vitest';
import { db } from '../db/db';
import { buildPayload } from '../backup';
import { BACKUP_PART_IDS } from '../backup/parts';
import { parseBackupJson, restoreFromJson } from '../domain/restore';
import { createDraftInvoice, issueInvoice } from '../domain/invoice';
import { decideEntryFormMode } from './settings-migration';
import { getSetting, setSetting } from './settings';
import { newId } from './id';

beforeEach(async () => {
  await db.delete();
  await db.open();
});

async function addEntry(source: 'manual' | 'csv' | 'opening' = 'manual') {
  await db.journalEntries.add({
    id: newId(),
    date: '2026-03-01',
    year: 2026,
    description: '内容',
    status: 'confirmed',
    source,
    createdAt: 1,
    confirmedAt: 1,
  });
}

describe('入力方法の初期値', () => {
  test('仕訳の無い帳簿は簡易入力', async () => {
    await decideEntryFormMode();
    expect(await getSetting('entryFormMode')).toBe('simple');
  });

  test('仕訳のある帳簿は借方・貸方', async () => {
    await addEntry();
    await decideEntryFormMode();
    expect(await getSetting('entryFormMode')).toBe('detailed');
  });

  test('仕訳のあるバージョン 14 の帳簿を開くと借方・貸方', async () => {
    await db.delete();
    const legacy = new Dexie('aoiko');
    legacy.version(14).stores({ journalEntries: 'id, date, year', settings: 'key, updatedAt' });
    await legacy.open();
    await legacy.table('journalEntries').add({ id: 'e1', date: '2025-04-01', year: 2025 });
    legacy.close();
    await db.open();

    await decideEntryFormMode();

    expect(await getSetting('entryFormMode')).toBe('detailed');
  });

  for (const source of ['opening', 'csv'] as const) {
    test(`一度決めた後は、${source} の仕訳が増えても変えない`, async () => {
      await decideEntryFormMode();
      await addEntry(source);
      await decideEntryFormMode();
      expect(await getSetting('entryFormMode')).toBe('simple');
    });
  }

  test('請求書を発行した新しい帳簿も簡易入力のまま', async () => {
    await decideEntryFormMode();
    await db.vendors.add({ id: 'v', name: '取引先' });
    const draft = createDraftInvoice('invoice', 'v', '2026-03-01');
    draft.lineItems = [{ id: 'l', name: '制作費', quantity: '1', unitPrice: '100', taxRate: 0.1 }];
    await issueInvoice(draft, 'INV');
    await decideEntryFormMode();
    expect(await getSetting('entryFormMode')).toBe('simple');
  });

  test('読めない値は決め直す', async () => {
    await db.settings.put({ key: 'entryFormMode', value: 'other', updatedAt: 1 });
    await decideEntryFormMode();
    expect(await getSetting('entryFormMode')).toBe('simple');
  });

  async function backup(): Promise<string> {
    return JSON.stringify(await buildPayload({ parts: new Set(BACKUP_PART_IDS) }));
  }

  test('古いバックアップの復元は値を消し、次の起動で復元した帳簿から決め直す', async () => {
    await addEntry();
    const payload = JSON.parse(await backup()) as { tables: { settings: { key: string }[] } };
    payload.tables.settings = payload.tables.settings.filter((r) => r.key !== 'entryFormMode');
    await setSetting('entryFormMode', 'simple');
    await restoreFromJson(parseBackupJson(JSON.stringify(payload)));
    expect(await getSetting('entryFormMode')).toBeUndefined();
    await decideEntryFormMode();
    expect(await getSetting('entryFormMode')).toBe('detailed');
  });

  test('新しいバックアップの復元は選んだ入力方法を戻す', async () => {
    await setSetting('entryFormMode', 'simple');
    await addEntry();
    const json = await backup();
    await setSetting('entryFormMode', 'detailed');
    await restoreFromJson(parseBackupJson(json));
    await decideEntryFormMode();
    expect(await getSetting('entryFormMode')).toBe('simple');
  });
});
