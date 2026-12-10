import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { mount, unmount } from 'svelte';
import { db } from '../db/db';
import type { CsvParser } from '../parsers/types';
import { setLocale } from '../paraglide/runtime';
import { m } from '../paraglide/messages';
import type { FakeCsvFormatsStore } from '../stores/csv-formats.test-helper';

const DELETED_ID = 'custom-00000000-0000-4000-8000-000000000002';
const CUSTOM_ID = 'custom-00000000-0000-4000-8000-000000000001';

const { parserOf } = vi.hoisted(() => ({
  parserOf: (name: string, displayName: string): CsvParser => ({
    name,
    displayName,
    accountCode: '1130',
    encoding: 'utf-8',
    parse: () => [],
  }),
}));

vi.mock('../stores/csv-formats.svelte', async () => {
  const { FakeCsvFormatsStore } = await import('../stores/csv-formats.test-helper');
  return { csvFormats: new FakeCsvFormatsStore([parserOf('smbc', '三井住友銀行')]) };
});

const { default: ImportHistory } = await import('./ImportHistory.svelte');
const { formatEntry } = await import('../stores/csv-formats.test-helper');
const csvFormats = (await import('../stores/csv-formats.svelte'))
  .csvFormats as unknown as FakeCsvFormatsStore;

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('waitFor タイムアウト');
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

let container: HTMLElement | undefined;
let instance: Record<string, unknown> | undefined;

beforeEach(async () => {
  setLocale('ja', { reload: false });
  await db.delete();
  await db.open();
});

afterEach(async () => {
  if (instance !== undefined) {
    unmount(instance);
    instance = undefined;
  }
  container?.remove();
  container = undefined;
  csvFormats.reset();
  await db.delete();
});

function parserCells(c: HTMLElement): string[] {
  return Array.from(c.querySelectorAll('tbody tr td:nth-child(3)')).map(
    (td) => td.textContent?.trim() ?? '',
  );
}

describe('取込元の表示名', () => {
  test('編集した組み込み・自作・削除した自作・一覧に無い名前を見分けて表示する', async () => {
    csvFormats.emit({
      enabled: true,
      available: [
        formatEntry(parserOf('smbc', '三井住友銀行')),
        formatEntry(parserOf('paypay', '編集した PayPay'), 'edited', 'builtin:paypay', 5),
        formatEntry(parserOf(CUSTOM_ID, '自作の形式'), 'custom', CUSTOM_ID, 6),
        formatEntry(parserOf('old-bank', '旧銀行（編集）'), 'custom', 'builtin:old-bank', 7),
      ],
    });
    const names = ['smbc', 'paypay', CUSTOM_ID, DELETED_ID, 'old-bank', 'sbi-hybrid'];
    await db.importBatches.bulkAdd(
      names.map((parserName, i) => ({
        id: `b${i}`,
        parserName,
        fileName: `${i}.csv`,
        fileHash: `h${i}`,
        importedAt: 1000 - i,
        rowCount: 1,
      })),
    );
    container = document.createElement('div');
    document.body.appendChild(container);
    instance = mount(ImportHistory, { target: container, props: {} });

    await waitFor(() => parserCells(container!).length === names.length);

    expect(parserCells(container)).toEqual([
      '三井住友銀行',
      '編集した PayPay（編集済み）',
      '自作の形式（自作）',
      m.import_history_deleted_format(),
      '旧銀行（編集）（自作）',
      m.import_history_deleted_format(),
    ]);
    expect(m.import_history_deleted_format()).toBe('削除された CSV 形式');
  });
});

describe('一覧に無い組み込みの名前', () => {
  test.each([true, false])(
    '設定が %s のとき、組み込みから無くなった名前の取込は「削除された CSV 形式」と出す',
    async (enabled) => {
      csvFormats.emit({
        enabled,
        available: [formatEntry(parserOf('smbc', '三井住友銀行'))],
      });
      await db.importBatches.bulkAdd([
        {
          id: 'b0',
          parserName: 'smbc',
          fileName: '0.csv',
          fileHash: 'h0',
          importedAt: 1000,
          rowCount: 1,
        },
        {
          id: 'b1',
          parserName: 'old-bank',
          fileName: '1.csv',
          fileHash: 'h1',
          importedAt: 999,
          rowCount: 1,
        },
      ]);
      container = document.createElement('div');
      document.body.appendChild(container);
      instance = mount(ImportHistory, { target: container, props: {} });
      await waitFor(() => parserCells(container!).length === 2);
      expect(parserCells(container)).toEqual(['三井住友銀行', m.import_history_deleted_format()]);
    },
  );
});
