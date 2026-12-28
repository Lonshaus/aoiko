import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { db } from '../db/db';
import type { Account } from '../db/types';
import { computeFileHash } from '../domain/import';
import type { LlmCallOptions } from '../domain/llm';
import { parseCsv } from '../lib/csv';
import { definitionParser } from '../parsers/_declarative/engine';
import type { CsvParser } from '../parsers/types';
import { m } from '../paraglide/messages';
import type { FakeCsvFormatsStore } from './csv-formats.test-helper';
// 取込の下書きが CSV 形式の一覧（csvFormats）に追従すること。一覧は差し替え、科目は本物の year-accounts で引く。
const { parserA, parserB, reportMissing, hooks, adapterRef } = vi.hoisted(() => {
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
  const reportMissing = vi.fn((_text: string): string[] => []);
  const parserA: CsvParser = {
    name: 'parser-a',
    displayName: 'パーサーA',
    accountCode: '1130',
    encoding: 'utf-8',
    parse: vi.fn(parse),
    parseWithReport: vi.fn((text: string) => ({
      transactions: parserA.parse(text),
      missingColumns: reportMissing(text),
    })),
  };
  const parserB: CsvParser = { ...parserA, name: 'parser-b', displayName: 'パーサーB' };
  return {
    parserA,
    parserB,
    reportMissing,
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

vi.mock('../lib/csv', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/csv')>();
  return { ...actual, parseCsv: vi.fn(actual.parseCsv) };
});

const { importDraft, ImportDraft } = await import('./import-draft.svelte');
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
  vi.spyOn(ledger, 'selectableAccounts', 'get').mockReturnValue(LEDGER_ACCOUNTS);
  vi.spyOn(ledger, 'allAccounts', 'get').mockReturnValue(LEDGER_ACCOUNTS);
  vi.mocked(parserA.parse).mockClear();
  reportMissing.mockReset();
  reportMissing.mockReturnValue([]);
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
  ledger.selectableAccounts = [];
  ledger.allAccounts = [];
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

  test('選んでいた自作の形式が消えたら、先頭に残った自作ではなく組み込みの形式を選ぶ', () => {
    const custom = (name: string, displayName: string) =>
      formatEntry({ ...parserA, name, displayName }, 'custom', name, 4);
    csvFormats.emit({
      available: [
        custom('custom-a', 'A自作'),
        custom('custom-b', 'B自作'),
        ...builtinEntries([parserA, parserB]),
      ],
      enabled: true,
    });
    importDraft.selectedParserName = 'custom-b';

    csvFormats.emit({
      available: [custom('custom-a', 'A自作'), ...builtinEntries([parserA, parserB])],
    });

    expect(importDraft.selectedParserName).toBe('parser-a');
  });

  test('初期値は、先頭に自作の形式があっても組み込みの形式を選ぶ', () => {
    const custom = formatEntry(
      { ...parserA, name: 'custom-a', displayName: 'A自作' },
      'custom',
      'custom-a',
      4,
    );
    csvFormats.emit({ available: [custom, ...builtinEntries([parserA, parserB])], enabled: true });

    expect(new ImportDraft().selectedParserName).toBe('parser-a');
  });

  test('初期値は、組み込みの形式が無ければ先頭の形式を選ぶ', () => {
    const custom = formatEntry(
      { ...parserA, name: 'custom-a', displayName: 'A自作' },
      'custom',
      'custom-a',
      4,
    );
    csvFormats.emit({ available: [custom], enabled: true });

    expect(new ImportDraft().selectedParserName).toBe('custom-a');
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

describe('読み込みに失敗したときの input', () => {
  test('形式の読み取りで投げたら、エラーを出して input を空にする（同じファイルを選び直せる）', async () => {
    vi.mocked(parserA.parse).mockImplementationOnce(() => {
      throw new Error('この CSV は読めません');
    });

    expect(await importDraft.loadFile(csv(['2026:a']))).toBe('clear-input');

    expect(importDraft.error).toBe('この CSV は読めません');
    expect(importDraft.rows).toEqual([]);
  });

  test('読み取りで投げても、次の読み込みが始まっていれば input はそちらのものなので keep-input', async () => {
    let second: Promise<unknown> | null = null;
    hooks.duringParse = () => {
      hooks.duringParse = null;
      second = importDraft.loadFile(csv(['2026:b']));
      throw new Error('この CSV は読めません');
    };

    expect(await importDraft.loadFile(csv(['2026:a']))).toBe('keep-input');
    expect(await second).toBe('clear-input');
    expect(importDraft.error).toBe('');
    expect(importDraft.rows.map((r) => r.description)).toEqual(['b']);
  });

  test('取込済みのファイルは clear-input（選び直すと読み直せる）', async () => {
    const text = '2026:a';
    await db.importBatches.add({
      id: 'b1',
      parserName: 'parser-a',
      fileName: 'old.csv',
      fileHash: await computeFileHash(text),
      importedAt: Date.UTC(2026, 0, 2),
      rowCount: 1,
    });

    expect(await importDraft.loadFile(csv([text]))).toBe('clear-input');
    expect(importDraft.error).toContain('old.csv');
  });

  test('選んでいる形式が一覧に無ければ keep-input', async () => {
    csvFormats.emit({ available: builtinEntries([parserB]) });
    importDraft.selectedParserName = 'parser-a';

    expect(await importDraft.loadFile(csv(['2026:a']))).toBe('keep-input');
    expect(parserA.parse).not.toHaveBeenCalled();
  });
});

describe('ヘッダーに無い列の通知', () => {
  test('形式が挙げた列を持ち、reset() で消す', async () => {
    reportMissing.mockReturnValue(['詳細', '払戻']);

    await importDraft.loadFile(csv(['2026:a']));

    expect(reportMissing).toHaveBeenCalledWith('2026:a');
    expect(importDraft.missingColumns).toEqual(['詳細', '払戻']);
    importDraft.reset();
    expect(importDraft.missingColumns).toEqual([]);
  });

  test('次の読み込みで消し、その読み込みで無ければ出さない', async () => {
    reportMissing.mockReturnValueOnce(['詳細']);
    await importDraft.loadFile(csv(['2026:a']));
    expect(importDraft.missingColumns).toEqual(['詳細']);

    await importDraft.loadFile(csv(['2026:b']));

    expect(importDraft.rows.map((r) => r.description)).toEqual(['b']);
    expect(importDraft.missingColumns).toEqual([]);
  });

  test('次の読み込みが失敗しても、前の通知は残さない', async () => {
    reportMissing.mockReturnValueOnce(['詳細']);
    await importDraft.loadFile(csv(['2026:a']));
    vi.mocked(parserA.parse).mockImplementationOnce(() => {
      throw new Error('この CSV は読めません');
    });

    await importDraft.loadFile(csv(['2026:b']));

    expect(importDraft.missingColumns).toEqual([]);
  });

  test('打ち切られた読み込みは通知を出さない', async () => {
    reportMissing.mockReturnValueOnce(['詳細']);
    await importDraft.loadFile(csv(['2026:a']));
    reportMissing.mockReturnValue(['払戻']);
    hooks.duringParse = () => {
      importDraft.reset();
    };

    expect(await importDraft.loadFile(csv(['2026:b']))).toBe('clear-input');

    expect(reportMissing).toHaveBeenCalledWith('2026:b');
    expect(importDraft.rows).toEqual([]);
    expect(importDraft.missingColumns).toEqual([]);
  });
});

describe('CSV の解析回数', () => {
  test('parseWithReport のある形式は、1 ファイルにつき CSV を 1 回だけ解析する', async () => {
    const real = definitionParser('real', {
      schemaVersion: 1,
      displayName: '本物の形式',
      accountCode: '1130',
      encoding: 'utf-8',
      header: { mode: 'firstRow', requiredColumns: ['日付'] },
      emptyValues: [],
      date: '日付',
      rowFilter: 'dateNotEmpty',
      description: ['詳細', '摘要'],
      amount: { mode: 'split', outColumn: '出金', inColumn: '入金', precedence: 'exclusive' },
      memo: { parts: [], separator: ' / ' },
    });
    csvFormats.emit({ available: builtinEntries([real]) });
    importDraft.selectedParserName = 'real';
    vi.mocked(parseCsv).mockClear();

    const file = new File(['日付,摘要,出金,入金\n2026/05/01,店,100,'], 'a.csv', {
      type: 'text/csv',
    });
    await importDraft.loadFile(file);

    expect(vi.mocked(parseCsv)).toHaveBeenCalledTimes(1);
    expect(importDraft.rows).toHaveLength(1);
    expect(importDraft.missingColumns).toEqual(['詳細']);
  });

  test('parseWithReport の無い形式は parse だけを呼び、通知は出さない', async () => {
    const { parseWithReport: _omit, ...rest } = parserA;
    const plain: CsvParser = { ...rest, name: 'plain' };
    csvFormats.emit({ available: builtinEntries([plain]) });
    importDraft.selectedParserName = 'plain';
    vi.mocked(parserA.parse).mockClear();

    await importDraft.loadFile(csv(['2026:a']));

    expect(parserA.parse).toHaveBeenCalledTimes(1);
    expect(importDraft.missingColumns).toEqual([]);
  });
});
