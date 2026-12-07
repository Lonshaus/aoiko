import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { db } from '../db/db';
import type { Account } from '../db/types';
import type { LlmCallOptions } from '../domain/llm';
import type { CsvParser } from '../parsers/types';
import { m } from '../paraglide/messages';
import type { FakeCsvFormatsStore } from './csv-formats.test-helper';
// 取込の下書きが CSV 形式の一覧（csvFormats）に追従すること。一覧は差し替え、科目は本物の year-accounts で引く。
const { parserA, parserB, hooks, adapterRef } = vi.hoisted(() => {
  const hooks = { duringParse: null as null | (() => void) };
  const parse = (text: string) => {
    hooks.duringParse?.();
    return text.split('\n').map((line, i) => {
      const [year, description] = line.split(':');
      return {
        date: `${year}-01-${String(i + 1).padStart(2, '0')}`,
        description: description ?? '',
        amount: '1000',
        side: 'credit' as const,
        rawRow: {},
      };
    });
  };
  const parserA: CsvParser = {
    name: 'parser-a',
    displayName: 'パーサーA',
    accountCode: '1130',
    encoding: 'utf-8',
    parse: vi.fn(parse),
  };
  const parserB: CsvParser = { ...parserA, name: 'parser-b', displayName: 'パーサーB' };
  return {
    parserA,
    parserB,
    hooks,
    adapterRef: {
      generateJson: null as unknown as (
        prompt: string,
        image?: unknown,
        options?: LlmCallOptions,
      ) => Promise<unknown>,
    },
  };
});

vi.mock('./csv-formats.svelte', async () => {
  const { FakeCsvFormatsStore } = await import('./csv-formats.test-helper');
  return { csvFormats: new FakeCsvFormatsStore([parserA, parserB]) };
});

vi.mock('../lib/llm-adapter', () => {
  const adapter = () => ({
    external: false,
    destinationHost: '',
    generateJson: (prompt: string, image?: unknown, options?: LlmCallOptions) =>
      adapterRef.generateJson(prompt, image, options),
  });
  return {
    createLlmAdapter: async () => adapter(),
    createLlmAdapterWithConfig: async () => ({
      adapter: adapter(),
      config: {
        engine: 'openai-compatible',
        model: 'm',
        apiKey: '',
        baseUrl: 'http://localhost:1',
      },
    }),
  };
});

const { importDraft } = await import('./import-draft.svelte');
const { analysis } = await import('./analysis.svelte');
const { ledger } = await import('./ledger.svelte');
const { formatEntry, builtinEntries } = await import('./csv-formats.test-helper');
const csvFormats = (await import('./csv-formats.svelte'))
  .csvFormats as unknown as FakeCsvFormatsStore;

const LEDGER_ACCOUNTS: Account[] = [
  { code: '5200', year: 2026, name: '消耗品費', category: 'expense', displayOrder: 1 },
];

function account(code: string, year: number): Account {
  return { code, year, name: code, category: 'asset', displayOrder: 1 };
}

function csv(lines: string[]): File {
  return new File([lines.join('\n')], 'a.csv', { type: 'text/csv' });
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function editedA(updatedAt = 5, accountCode = '1130') {
  return formatEntry(
    { ...parserA, displayName: '編集したA', accountCode },
    'edited',
    'builtin:parser-a',
    updatedAt,
  );
}

async function expectNothingWritten(): Promise<void> {
  expect(await db.journalEntries.count()).toBe(0);
  expect(await db.journalLines.count()).toBe(0);
  expect(await db.importBatches.count()).toBe(0);
}

function expectDiscarded(): void {
  expect(importDraft.rows).toEqual([]);
  expect(importDraft.fileHash).toBe('');
  expect(importDraft.loadedFormat).toBeNull();
  expect(importDraft.parserChangedNotice).toBe(m.import_format_changed_notice());
}

beforeEach(async () => {
  await db.delete();
  await db.open();
  vi.spyOn(ledger, 'accounts', 'get').mockReturnValue(LEDGER_ACCOUNTS);
  vi.mocked(parserA.parse).mockClear();
  adapterRef.generateJson = async () => ({
    classifications: [
      { ref: '0', accountCode: '5200', confidence: 'high', reason: '' },
      { ref: '1', accountCode: '5200', confidence: 'high', reason: '' },
    ],
  });
  await db.accounts.bulkAdd([account('1130', 2026), account('5200', 2026)]);
});

afterEach(async () => {
  hooks.duringParse = null;
  importDraft.reset();
  csvFormats.reset();
  importDraft.selectedParserName = 'parser-a';
  importDraft.success = '';
  importDraft.llmStatus = '';
  if (analysis.job !== null) {
    analysis.finish(analysis.job, 'cancelled');
  }
  analysis.viewing = null;
  analysis.unseen = {};
  analysis.notices = [];
  ledger.accounts = [];
  vi.restoreAllMocks();
  await db.delete();
});

describe('形式の一覧を読めないとき', () => {
  test('loadFile は何も読まず、新しいエラーを出す', async () => {
    csvFormats.emit({ error: 'DB を開けません' });

    expect(await importDraft.loadFile(csv(['2026:a']))).toBe('keep-input');

    expect(parserA.parse).not.toHaveBeenCalled();
    expect(importDraft.rows).toEqual([]);
    expect(importDraft.error).toBe(m.import_formats_load_error({ message: 'DB を開けません' }));
    expect(importDraft.error).toBe('CSV 形式の一覧を読み込めませんでした：DB を開けません');
  });

  test('prepareClassify も何もせず、同じエラーを出す', async () => {
    await importDraft.loadFile(csv(['2026:a']));
    csvFormats.emit({ error: '読めない' });
    expect(await importDraft.prepareClassify()).toBeNull();
    expect(importDraft.error).toBe(m.import_formats_load_error({ message: '読めない' }));
  });
});

describe('選択の追従', () => {
  test('選んでいた形式が一覧から消えたら先頭の形式に戻す', () => {
    importDraft.selectedParserName = 'parser-b';
    csvFormats.emit({ available: builtinEntries([parserA]) });
    expect(importDraft.selectedParserName).toBe('parser-a');
  });

  test('選んでいた形式が残っていれば変えない', () => {
    importDraft.selectedParserName = 'parser-b';
    csvFormats.emit({ available: [editedA(), formatEntry(parserB)], enabled: true });
    expect(importDraft.selectedParserName).toBe('parser-b');
  });
});

describe('科目の確認', () => {
  test('科目の無い年度でも、近い年度に科目コードがあれば今までどおり分類する', async () => {
    await db.parserRules.add({
      id: 'r1',
      matchType: 'description-includes',
      pattern: 'ルール',
      accountCode: '5200',
      priority: 1,
      hitCount: 0,
    });

    await importDraft.loadFile(csv(['2027:ルール一致', '2027:未分類']));

    expect(importDraft.missingAccount).toBeNull();
    expect(importDraft.missingAccountMessage).toBe('');
    expect(importDraft.rows.map((r) => r.counterpartAccountCode)).toEqual(['5200', '']);
    const prepared = await importDraft.prepareClassify();
    expect(prepared).not.toBeNull();
    await importDraft.runClassify(prepared!);
    expect(importDraft.rows[1]!.counterpartAccountCode).toBe('5200');
  });

  test('年度にも近い年度にも科目コードが無ければ、行は見せたまま分類しない', async () => {
    await db.accounts.bulkAdd([account('5200', 2025)]);
    await db.accounts.delete(['1130', 2026]);
    await db.parserRules.add({
      id: 'r1',
      matchType: 'description-includes',
      pattern: 'ルール',
      accountCode: '5200',
      priority: 1,
      hitCount: 0,
    });
    await db.vendors.add({ id: 'v1', name: '取引先', defaultAccountCode: '5200' });
    const generateJson = vi.fn(adapterRef.generateJson);
    adapterRef.generateJson = generateJson;

    await importDraft.loadFile(csv(['2026:ルール一致', '2025:取引先']));

    expect(importDraft.rows).toHaveLength(2);
    expect(importDraft.missingAccount).toEqual({ code: '1130', years: [2025, 2026] });
    expect(importDraft.missingAccountMessage).toBe(
      m.import_account_missing({ code: '1130', years: '2025, 2026' }),
    );
    expect(importDraft.rows.map((r) => r.counterpartAccountCode)).toEqual(['', '']);
    expect(importDraft.rows.every((r) => r.matchedRuleId === '' && !r.vendorMatched)).toBe(true);
    expect(await importDraft.prepareClassify()).toBeNull();
    expect(generateJson).not.toHaveBeenCalled();
    await expectNothingWritten();
  });
});

describe('形式が変わったら読み込んだ行を捨てる', () => {
  test('(a) 科目コードを編集した', async () => {
    csvFormats.emit({ available: [editedA(5), formatEntry(parserB)], enabled: true });
    await importDraft.loadFile(csv(['2026:a']));
    expect(importDraft.rows).toHaveLength(1);
    expect(importDraft.isLoadedFormatCurrent()).toBe(true);

    csvFormats.emit({ available: [editedA(6, '1140'), formatEntry(parserB)] });

    expectDiscarded();
    expect(await importDraft.prepareClassify()).toBeNull();
    await expectNothingWritten();
  });

  test('(b) 編集した組み込みを組み込みに戻した', async () => {
    csvFormats.emit({ available: [editedA(), formatEntry(parserB)], enabled: true });
    await importDraft.loadFile(csv(['2026:a']));

    csvFormats.emit({ available: builtinEntries([parserA, parserB]) });

    expectDiscarded();
    expect(importDraft.selectedParserName).toBe('parser-a');
    await expectNothingWritten();
  });

  test('(c) 編集した組み込みを選んだまま設定を off にした', async () => {
    csvFormats.emit({ available: [editedA(), formatEntry(parserB)], enabled: true });
    await importDraft.loadFile(csv(['2026:a']));

    csvFormats.emit({ available: builtinEntries([parserA, parserB]), enabled: false });

    expectDiscarded();
    await expectNothingWritten();
  });

  test('組み込みのまま設定だけを on にした', async () => {
    await importDraft.loadFile(csv(['2026:a']));
    csvFormats.emit({ enabled: true });
    expectDiscarded();
  });

  test('ほかの形式だけが変わったときは捨てない', async () => {
    await importDraft.loadFile(csv(['2026:a']));
    csvFormats.emit({
      available: [formatEntry(parserA), formatEntry({ ...parserB, displayName: '別名' })],
    });
    expect(importDraft.rows).toHaveLength(1);
    expect(importDraft.parserChangedNotice).toBe('');
  });

  test('(d) 分類の途中で編集した：遅れて届いた結果は書かない', async () => {
    csvFormats.emit({ available: [editedA(5), formatEntry(parserB)], enabled: true });
    await importDraft.loadFile(csv(['2026:a', '2026:b']));
    const gate = deferred<unknown>();
    adapterRef.generateJson = () => gate.promise;
    const prepared = await importDraft.prepareClassify();
    expect(prepared).not.toBeNull();
    const running = importDraft.runClassify(prepared!);
    await vi.waitFor(() => expect(analysis.isRunning('classify')).toBe(true));

    csvFormats.emit({ available: [editedA(6), formatEntry(parserB)] });
    expectDiscarded();

    gate.resolve({
      classifications: [
        { ref: '0', accountCode: '5200', confidence: 'high', reason: '' },
        { ref: '1', accountCode: '5200', confidence: 'high', reason: '' },
      ],
    });
    await running;
    expect(importDraft.rows).toEqual([]);
    expect(importDraft.llmStatus).toBe('');
    expect(analysis.isRunning('classify')).toBe(false);
    await expectNothingWritten();
  });

  test('読み込みの途中で形式が変わったら、古い形式で読んだ行は出さない', async () => {
    hooks.duringParse = () => {
      csvFormats.emit({ available: [editedA(9), formatEntry(parserB)], enabled: true });
    };
    expect(await importDraft.loadFile(csv(['2026:a']))).toBe('clear-input');
    expectDiscarded();
  });
});
