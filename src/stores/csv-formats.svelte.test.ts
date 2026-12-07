import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { db } from '../db/db';
import type { CsvFormatRecord } from '../db/types';
import { setSetting } from '../lib/settings';
import { BUILTIN_DEFINITIONS, PARSERS } from '../parsers';
import { createCsvFormatsStore, type CsvFormatsStore } from './csv-formats.svelte';

const CUSTOM_ID = 'custom-00000000-0000-4000-8000-000000000001';

function customRecord(updatedAt = 2): CsvFormatRecord {
  return {
    id: CUSTOM_ID,
    definition: { ...structuredClone(BUILTIN_DEFINITIONS.get('paypay')!), displayName: '自作' },
    createdAt: 1,
    updatedAt,
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('waitFor タイムアウト');
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

const BUILTIN_NAMES = PARSERS.map((p) => p.name);
let store: CsvFormatsStore | undefined;

function names(): string[] {
  return store!.available.map((f) => f.parser.name);
}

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

describe('最初の結果まで', () => {
  test('届く前は組み込みだけで、届いた後に whenReady が解決する', async () => {
    await db.csvFormats.add(customRecord());
    await setSetting('customCsvFormatsEnabled', true);
    store = createCsvFormatsStore();
    const seen: string[][] = [];
    store.onChange(() => seen.push(names()));
    expect(names()).toEqual(BUILTIN_NAMES);
    expect(store.enabled).toBe(false);
    expect(store.error).toBeNull();

    await store.whenReady();

    expect(seen.length).toBeGreaterThan(0);
    expect(names()).toContain(CUSTOM_ID);
    expect(store.enabled).toBe(true);
  });

  test('最初の問い合わせが失敗しても whenReady は解決し、error に理由が入る', async () => {
    vi.spyOn(db.csvFormats, 'toArray').mockRejectedValue(new Error('読めない'));
    store = createCsvFormatsStore();
    const listener = vi.fn();
    store.onChange(listener);

    await store.whenReady();

    expect(store.error).toBe('読めない');
    expect(names()).toEqual(BUILTIN_NAMES);
    expect(listener).toHaveBeenCalled();
  });
});

describe('変化への追従', () => {
  test('追加・削除・設定の切り替えで一覧が変わる', async () => {
    store = createCsvFormatsStore();
    await store.whenReady();
    expect(names()).toEqual(BUILTIN_NAMES);

    await setSetting('customCsvFormatsEnabled', true);
    await db.csvFormats.add(customRecord());
    await waitFor(() => names().includes(CUSTOM_ID));
    expect(store.enabled).toBe(true);
    expect(store.find(CUSTOM_ID)?.origin).toBe('custom');

    await setSetting('customCsvFormatsEnabled', false);
    await waitFor(() => !names().includes(CUSTOM_ID));
    expect(store.enabled).toBe(false);

    await setSetting('customCsvFormatsEnabled', true);
    await waitFor(() => names().includes(CUSTOM_ID));
    await db.csvFormats.delete(CUSTOM_ID);
    await waitFor(() => !names().includes(CUSTOM_ID));
    expect(names()).toEqual(BUILTIN_NAMES);
  });

  test('onChange は状態を更新した後に呼ばれ、解除すると呼ばれない', async () => {
    store = createCsvFormatsStore();
    await store.whenReady();
    await setSetting('customCsvFormatsEnabled', true);
    await waitFor(() => store!.enabled);

    const seen: { names: string[]; updatedAt: number | undefined }[] = [];
    const unsubscribe = store.onChange(() =>
      seen.push({ names: names(), updatedAt: store!.find(CUSTOM_ID)?.updatedAt }),
    );
    const other = vi.fn();
    const unsubscribeOther = store.onChange(other);
    await db.csvFormats.add(customRecord(5));
    await waitFor(() => seen.some((s) => s.updatedAt === 5));
    expect(seen.find((s) => s.updatedAt === 5)!.names).toContain(CUSTOM_ID);
    expect(other).toHaveBeenCalled();

    unsubscribe();
    unsubscribeOther();
    const count = seen.length;
    const otherCount = other.mock.calls.length;
    await db.csvFormats.put(customRecord(6));
    await waitFor(() => store!.find(CUSTOM_ID)?.updatedAt === 6);
    expect(seen).toHaveLength(count);
    expect(other).toHaveBeenCalledTimes(otherCount);
  });
});
