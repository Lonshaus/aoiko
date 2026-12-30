// 取込の確定が失敗したときに出す文言。
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { db } from '../db/db';
import { closedError } from '../lib/storage-error.test-helper';
import { m } from '../paraglide/messages';
import type { CsvParser } from '../parsers/types';

const { parser } = vi.hoisted(() => {
  const parser: CsvParser = {
    name: 'parser-a',
    displayName: 'パーサーA',
    accountCode: '1130',
    encoding: 'utf-8',
    parse: () => [
      { date: '2026-01-10', description: 'A由来', amount: '1000', side: 'debit', rawRow: {} },
    ],
  };
  return { parser };
});

vi.mock('../stores/csv-formats.svelte', async () => {
  const { FakeCsvFormatsStore } = await import('../stores/csv-formats.test-helper');
  return { csvFormats: new FakeCsvFormatsStore([parser]) };
});
vi.mock('../db/year-accounts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../db/year-accounts')>()),
  findYearsMissingAccount: async () => [],
}));

const { default: Import } = await import('./Import.svelte');
const { importDraft } = await import('../stores/import-draft.svelte');

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });
let container: HTMLElement;
let instance: Record<string, unknown>;

beforeEach(async () => {
  await db.delete();
  await db.open();
  importDraft.selectedParserName = parser.name;
  container = document.createElement('div');
  document.body.appendChild(container);
  instance = mount(Import, { target: container, props: {} });
  flushSync();
});

afterEach(async () => {
  unmount(instance);
  container.remove();
  importDraft.reset();
  vi.restoreAllMocks();
  await db.delete();
});

test.each<[string, () => Error, () => string]>([
  ['接続の切断', closedError, () => m.common_storage_closed()],
  ['アプリ自身の例外', () => new Error('アプリの例外'), () => 'アプリの例外'],
])('取込の書き込みの%s', async (_name, make, message) => {
  await importDraft.loadFile(new File(['dummy'], 'a.csv'));
  importDraft.rows[0]!.counterpartAccountCode = '5200';
  flushSync();
  vi.spyOn(db, 'transaction').mockRejectedValue(make());
  const submit = Array.from(container.querySelectorAll('button')).find(
    (b) => b.textContent?.trim() === m.import_submit({ count: 1 }),
  )!;
  submit.click();
  await vi.waitFor(() => expect(importDraft.error).toBe(message()), { timeout: 20_000 });
  flushSync();
  expect(container.querySelector('[role="alert"]')?.textContent?.trim()).toBe(message());
});
