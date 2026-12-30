// CSV の読み込みと AI 分類が失敗したときに出す文言。
import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { db } from '../db/db';
import type { Account } from '../db/types';
import { LlmError, OpenAICompatibleAdapter } from '../domain/llm';
import { setSetting } from '../lib/settings';
import { closedError, fullError } from '../lib/storage-error.test-helper';
import { m } from '../paraglide/messages';
import type { CsvParser } from '../parsers/types';

const { parser } = vi.hoisted(() => {
  const parser: CsvParser = {
    name: 'parser-a',
    displayName: 'パーサーA',
    accountCode: '1130',
    encoding: 'utf-8',
    parse: (text: string) =>
      text.split('\n').map((line, i) => ({
        date: `2026-01-${String(i + 1).padStart(2, '0')}`,
        description: line,
        amount: '1000',
        side: 'credit' as const,
        rawRow: {},
      })),
  };
  return { parser };
});

vi.mock('./csv-formats.svelte', async () => {
  const { FakeCsvFormatsStore } = await import('./csv-formats.test-helper');
  return { csvFormats: new FakeCsvFormatsStore([parser]) };
});
vi.mock('../db/year-accounts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../db/year-accounts')>()),
  findYearsMissingAccount: async () => [],
}));

const { importDraft } = await import('./import-draft.svelte');
const { analysis } = await import('./analysis.svelte');
const { ledger } = await import('./ledger.svelte');

const ACCOUNTS: Account[] = [
  { code: '5200', year: 2026, name: '消耗品費', category: 'expense', displayOrder: 1 },
];
const csv = () => new File(['alpha\nbeta'], 'a.csv');

function failGet(key: string, error: unknown): void {
  const get = db.settings.get.bind(db.settings);
  vi.spyOn(db.settings, 'get').mockImplementation(((k: string) =>
    k === key ? Promise.reject(error) : get(k as never)) as never);
}

function failDuplicateCheck(error: unknown): void {
  vi.spyOn(db.importBatches, 'where').mockReturnValue({
    equals: () => ({ first: () => Promise.reject(error) }),
  } as never);
}

async function prepare() {
  await importDraft.loadFile(csv());
  const prepared = await importDraft.prepareClassify();
  expect(prepared).not.toBeNull();
  return prepared!;
}

beforeEach(async () => {
  await db.delete();
  await db.open();
  vi.spyOn(ledger, 'selectableAccounts', 'get').mockReturnValue(ACCOUNTS);
  vi.spyOn(ledger, 'allAccounts', 'get').mockReturnValue(ACCOUNTS);
  importDraft.selectedParserName = parser.name;
  await setSetting('aiEngine', 'openai-compatible');
  await setSetting('openaiBaseUrl', 'http://127.0.0.1:41741/v1');
  await setSetting('openaiClassifyModel', 'qwen');
});

afterEach(async () => {
  importDraft.reset();
  importDraft.llmStatus = '';
  if (analysis.job !== null) {
    analysis.finish(analysis.job, 'cancelled');
  }
  analysis.unseen = {};
  analysis.notices = [];
  vi.restoreAllMocks();
  await db.delete();
});

describe('CSV の読み込みの失敗', () => {
  test.each<[string, () => Error, () => string]>([
    ['接続の切断', closedError, () => m.common_storage_closed()],
    ['アプリ自身の例外', () => new Error('アプリの例外'), () => 'アプリの例外'],
  ])('%s', async (_name, make, message) => {
    failDuplicateCheck(make());
    await importDraft.loadFile(csv());
    expect(importDraft.error).toBe(message());
  });
});

describe('分類の準備の失敗', () => {
  test.each<[string, () => Error, () => string]>([
    ['接続の切断', closedError, () => m.common_storage_closed()],
    ['容量不足', fullError, () => m.common_storage_full()],
  ])('設定の読み取りの%s', async (_name, make, message) => {
    await importDraft.loadFile(csv());
    failGet('aiEngine', make());
    expect(await importDraft.prepareClassify()).toBeNull();
    expect(importDraft.error).toBe(message());
  });
});

describe('分類の実行の失敗', () => {
  test('在庫の読み取りの Dexie の AbortError は取消しにせず、書き込み失敗にする', async () => {
    const prepared = await prepare();
    vi.spyOn(db.inventoryItems, 'count').mockRejectedValue(
      new Dexie.AbortError('Transaction aborted'),
    );
    await importDraft.runClassify(prepared);
    expect(importDraft.error).toBe(m.common_storage_write_failed());
    expect(analysis.unseen.classify).toBe('failed');
  });

  test('問い合わせの取消しは何も出さない', async () => {
    const prepared = await prepare();
    vi.spyOn(OpenAICompatibleAdapter.prototype, 'generateJson').mockRejectedValue(
      new DOMException('The operation was aborted.', 'AbortError'),
    );
    await importDraft.runClassify(prepared);
    expect(importDraft.error).toBe('');
    expect(analysis.unseen.classify).toBeUndefined();
  });

  test.each<[string, () => Error, () => string]>([
    [
      'QuotaExceededError',
      () => new DOMException('input too large', 'QuotaExceededError'),
      () => 'input too large',
    ],
    [
      '認証の失敗',
      () => new LlmError('denied', undefined, 401),
      () => m.llm_error_auth({ status: 401, detail: 'denied' }),
    ],
  ])('提供元の %s は文言を変えない', async (_name, make, message) => {
    const prepared = await prepare();
    vi.spyOn(OpenAICompatibleAdapter.prototype, 'generateJson').mockRejectedValue(make());
    await importDraft.runClassify(prepared);
    expect(importDraft.error).toBe(message());
    expect(analysis.unseen.classify).toBe('failed');
  });
});
