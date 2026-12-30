// CSV 形式の一覧を読めないときに持つ文言。
import Dexie from 'dexie';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { db } from '../db/db';
import { m } from '../paraglide/messages';
import { createCsvFormatsStore, type CsvFormatsStore } from './csv-formats.svelte';

let store: CsvFormatsStore | undefined;

beforeEach(async () => {
  await db.delete();
  await db.open();
});

afterEach(async () => {
  store?.dispose();
  store = undefined;
  vi.restoreAllMocks();
  await db.delete();
});

test.each<[string, () => Error, () => string]>([
  [
    '接続の切断（中身は容量不足）',
    () => new Dexie.OpenFailedError(new DOMException('full', 'QuotaExceededError')),
    () => m.common_storage_closed(),
  ],
  ['アプリ自身の例外', () => new Error('アプリの例外'), () => 'アプリの例外'],
])('購読の%s', async (_name, make, message) => {
  vi.spyOn(db.csvFormats, 'toArray').mockRejectedValue(make());
  store = createCsvFormatsStore();
  await store.whenReady();
  expect(store.error).toBe(message());
});
