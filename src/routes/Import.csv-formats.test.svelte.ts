import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import { db } from '../db/db';
import { computeFileHash } from '../domain/import';
import type { Account, CsvFormatRecord } from '../db/types';
import { setSetting } from '../lib/settings';
import { filedYearGuard } from '../lib/filed-year-guard.svelte';
import type { CsvParser } from '../parsers/types';
import type { ParserDefinition } from '../parsers/_declarative/types';
import { resolveFormats } from '../parsers/_declarative/resolve';
import { setLocale } from '../paraglide/runtime';
import { m } from '../paraglide/messages';
import type { FakeCsvFormatsStore } from '../stores/csv-formats.test-helper';
// 取込画面が CSV 形式の一覧（csvFormats）に追従し、読み込んだときの形式でしか書かないこと。
// 一覧は差し替え、科目は本物の year-accounts で引き、書き込みの直前の確認は本物の Dexie で見る。
const { parserA, parserB } = vi.hoisted(() => {
  const parse = (text: string) =>
    text.split('\n').map((line, i) => {
      const [year, description] = line.split(':');
      return {
        date: `${year}-03-${String(i + 1).padStart(2, '0')}`,
        description: description ?? '',
        amount: '1000',
        side: 'credit' as const,
        rawRow: {},
      };
    });
  const parserA: CsvParser = {
    name: 'parser-a',
    displayName: 'パーサーA',
    accountCode: '1130',
    encoding: 'utf-8',
    parse,
  };
  const parserB: CsvParser = { ...parserA, name: 'parser-b', displayName: 'パーサーB' };
  return { parserA, parserB };
});

vi.mock('../stores/csv-formats.svelte', async () => {
  const { FakeCsvFormatsStore } = await import('../stores/csv-formats.test-helper');
  return { csvFormats: new FakeCsvFormatsStore([parserA, parserB]) };
});

vi.mock('../lib/llm-adapter', () => {
  const mocked = {
    createLlmAdapter: async () => ({
      external: false,
      destinationHost: '',
      generateJson: async () => ({ classifications: [] }),
    }),
  };
  return {
    ...mocked,
    createLlmAdapterWithConfig: async () => ({
      adapter: await mocked.createLlmAdapter(),
      config: { engine: 'apple-ai' },
    }),
  };
});

const { default: Import } = await import('./Import.svelte');
const { importDraft } = await import('../stores/import-draft.svelte');
const { ledger } = await import('../stores/ledger.svelte');
const { formatEntry, builtinEntries } = await import('../stores/csv-formats.test-helper');
const csvFormats = (await import('../stores/csv-formats.svelte'))
  .csvFormats as unknown as FakeCsvFormatsStore;

const CUSTOM_ID = 'custom-00000000-0000-4000-8000-000000000001';

const CUSTOM_DEFINITION: ParserDefinition = {
  schemaVersion: 1,
  displayName: '自作の銀行',
  accountCode: '1130',
  encoding: 'utf-8',
  header: { mode: 'firstRow', requiredColumns: ['日付', '内容', '金額'] },
  emptyValues: [],
  date: '日付',
  rowFilter: 'dateNotEmpty',
  description: ['内容'],
  amount: { mode: 'signed', sources: [{ column: '金額', defaultSide: 'credit' }] },
  memo: { parts: [], separator: ' / ' },
};

const CUSTOM_CSV = [
  '日付,内容,金額',
  '2026/05/01,ルール一致店,1000',
  '2026/05/02,ルール一致店,2000',
];

const LEDGER_ACCOUNTS: Account[] = [
  { code: '5200', year: 2026, name: '消耗品費', category: 'expense', displayOrder: 1 },
];

function account(code: string, year: number): Account {
  return { code, year, name: code, category: 'asset', displayOrder: 1 };
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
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

let container: HTMLElement | undefined;
let instance: Record<string, unknown> | undefined;

function c(): HTMLElement {
  return container as HTMLElement;
}

function parserSelect(): HTMLSelectElement {
  return c().querySelector('select[name="importParser"]') as HTMLSelectElement;
}

function options(): { value: string; label: string }[] {
  return Array.from(parserSelect().options).map((o) => ({
    value: o.value,
    label: o.textContent?.trim() ?? '',
  }));
}

function rowDates(): string[] {
  return Array.from(c().querySelectorAll('tbody tr td:first-child')).map(
    (td) => td.textContent?.trim() ?? '',
  );
}

function button(label: string): HTMLButtonElement {
  const found = Array.from(c().querySelectorAll('button')).find((b) =>
    (b.textContent ?? '').includes(label),
  );
  if (found === undefined) {
    throw new Error(`ボタンが見つからない: ${label}`);
  }
  return found;
}

function changeParser(name: string): void {
  parserSelect().value = name;
  parserSelect().dispatchEvent(new Event('change', { bubbles: true }));
  flushSync();
}

async function loadFile(lines: string[]): Promise<void> {
  const input = c().querySelector('input[type="file"]') as HTMLInputElement;
  const file = new File([lines.join('\n')], 'a.csv', { type: 'text/csv' });
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await waitFor(() => rowDates().length > 0 || importDraft.error !== '');
  expect(importDraft.error).toBe('');
}

async function expectNothingWritten(): Promise<void> {
  expect(await db.journalEntries.count()).toBe(0);
  expect(await db.journalLines.count()).toBe(0);
  expect(await db.importBatches.count()).toBe(0);
}

function customRecord(definition: ParserDefinition = CUSTOM_DEFINITION): CsvFormatRecord {
  return { id: CUSTOM_ID, definition, createdAt: 1, updatedAt: 10 };
}
// 本物の Dexie に自作の形式と設定を置き、それと同じ一覧を差し替えの一覧に流す。
async function useCustomFormat(definition: ParserDefinition = CUSTOM_DEFINITION): Promise<void> {
  await db.csvFormats.add(customRecord(definition));
  await setSetting('customCsvFormatsEnabled', true);
  csvFormats.emit({
    enabled: true,
    available: [
      ...builtinEntries([parserA, parserB]),
      ...resolveFormats(new Map(), [customRecord(definition)], true),
    ],
  });
  flushSync();
  changeParser(CUSTOM_ID);
  expect(importDraft.selectedParserName).toBe(CUSTOM_ID);
}
// happy-dom は file input の value 代入を常に '' に固定し呼び出し自体を記録しないため、プロトタイプの setter に委譲するインスタンス直下の accessor で呼び出しを記録する。
function spyOnValueSetter(input: HTMLInputElement): string[] {
  const proto = Object.getPrototypeOf(input) as object;
  const desc = Object.getOwnPropertyDescriptor(proto, 'value');
  if (!desc?.get || !desc.set) {
    throw new Error('value のプロパティ記述子が取得できない');
  }
  const calls: string[] = [];
  Object.defineProperty(input, 'value', {
    configurable: true,
    get: () => desc.get!.call(input),
    set: (v: string) => {
      calls.push(v);
      desc.set!.call(input, v);
    },
  });
  return calls;
}

async function seedRule(): Promise<void> {
  await db.parserRules.add({
    id: 'rule-1',
    matchType: 'description-includes',
    pattern: 'ルール一致店',
    accountCode: '5200',
    priority: 1,
    hitCount: 0,
  });
}

beforeEach(async () => {
  setLocale('ja', { reload: false });
  await db.delete();
  await db.open();
  vi.spyOn(ledger, 'accounts', 'get').mockReturnValue(LEDGER_ACCOUNTS);
  await db.accounts.bulkAdd([account('1130', 2026), account('5200', 2026)]);
  container = document.createElement('div');
  document.body.appendChild(container);
  instance = mount(Import, { target: container, props: {} });
});

afterEach(async () => {
  if (instance !== undefined) {
    unmount(instance);
    instance = undefined;
  }
  container?.remove();
  container = undefined;
  importDraft.reset();
  csvFormats.reset();
  importDraft.selectedParserName = 'parser-a';
  importDraft.success = '';
  importDraft.llmStatus = '';
  importDraft.importing = false;
  vi.restoreAllMocks();
  await db.delete();
});

describe('取込元の一覧', () => {
  test('一覧の変化に追従し、編集済み・自作の印を付ける', () => {
    expect(options()).toEqual([
      { value: 'parser-a', label: 'パーサーA' },
      { value: 'parser-b', label: 'パーサーB' },
    ]);

    csvFormats.emit({
      enabled: true,
      available: [
        formatEntry({ ...parserA, displayName: '編集したA' }, 'edited', 'builtin:parser-a', 3),
        formatEntry(parserB),
        formatEntry({ ...parserA, name: CUSTOM_ID, displayName: '自作' }, 'custom', CUSTOM_ID, 4),
      ],
    });
    flushSync();

    expect(options()).toEqual([
      { value: 'parser-a', label: `編集したA${m.import_format_suffix_edited()}` },
      { value: 'parser-b', label: 'パーサーB' },
      { value: CUSTOM_ID, label: `自作${m.import_format_suffix_custom()}` },
    ]);
    expect(m.import_format_suffix_edited()).toBe('（編集済み）');
    expect(m.import_format_suffix_custom()).toBe('（自作）');
  });

  test('自作の形式は「自作の形式」のまとまりに入れ、組み込みと編集済みはその外に並べる', () => {
    expect(parserSelect().querySelector('optgroup')).toBeNull();

    csvFormats.emit({
      enabled: true,
      available: [
        formatEntry(
          { ...parserA, name: CUSTOM_ID, displayName: 'パーサーA' },
          'custom',
          CUSTOM_ID,
          4,
        ),
        formatEntry({ ...parserA, displayName: '編集したA' }, 'edited', 'builtin:parser-a', 3),
        formatEntry(parserB),
      ],
    });
    flushSync();

    const groups = parserSelect().querySelectorAll('optgroup');
    expect(groups).toHaveLength(1);
    expect(groups[0]!.label).toBe(m.csv_formats_custom_heading());
    expect(m.csv_formats_custom_heading()).toBe('自作の形式');
    expect(Array.from(groups[0]!.querySelectorAll('option')).map((o) => o.value)).toEqual([
      CUSTOM_ID,
    ]);
    const outside = Array.from(parserSelect().children).filter((el) => el.tagName === 'OPTION');
    expect(outside.map((o) => (o as HTMLOptionElement).value)).toEqual(['parser-a', 'parser-b']);

    changeParser(CUSTOM_ID);
    expect(importDraft.selectedParserName).toBe(CUSTOM_ID);
    expect(parserSelect().value).toBe(CUSTOM_ID);
  });

  test('選んでいた形式が消えたら先頭の形式を選び直す', () => {
    changeParser('parser-b');
    expect(parserSelect().value).toBe('parser-b');

    csvFormats.emit({ available: builtinEntries([parserA]) });
    flushSync();

    expect(importDraft.selectedParserName).toBe('parser-a');
    expect(parserSelect().value).toBe('parser-a');
    expect(options().map((o) => o.value)).toEqual(['parser-a']);
  });
});

describe('選んでいた自作の形式が消えたとき', () => {
  test('先頭に残った自作ではなく、組み込みの形式を選び直す', () => {
    const custom = (name: string, displayName: string) =>
      formatEntry({ ...parserA, name, displayName }, 'custom', name, 4);
    csvFormats.emit({
      enabled: true,
      available: [
        custom('custom-a', 'A自作'),
        custom('custom-b', 'B自作'),
        ...builtinEntries([parserA, parserB]),
      ],
    });
    flushSync();
    changeParser('custom-b');
    expect(parserSelect().value).toBe('custom-b');

    csvFormats.emit({
      available: [custom('custom-a', 'A自作'), ...builtinEntries([parserA, parserB])],
    });
    flushSync();

    expect(importDraft.selectedParserName).toBe('parser-a');
    expect(parserSelect().value).toBe('parser-a');
  });
});

describe('科目の確認', () => {
  test('科目の無い年度でも近い年度に科目コードがあれば、今までどおり分類して書く', async () => {
    await seedRule();
    await loadFile(['2027:ルール一致店', '2027:ルール一致店']);

    expect(c().querySelector('[role="alert"]')).toBeNull();
    expect(c().querySelectorAll(`[title="${m.import_badge_rule_title()}"]`)).toHaveLength(2);

    button(m.import_submit({ count: 2 })).click();
    await waitFor(() => (c().textContent ?? '').includes(m.import_success({ count: 2 })));

    const batches = await db.importBatches.toArray();
    expect(batches.map((b) => b.parserName)).toEqual(['parser-a']);
    const lines = await db.journalLines.toArray();
    expect(lines.filter((l) => l.side === 'credit').map((l) => l.accountCode)).toEqual([
      '1130',
      '1130',
    ]);
    expect(await db.accounts.where({ year: 2027 }).count()).toBe(0);
  });

  test('年度にも近い年度にも科目コードが無ければ、エラーを出し、分類も取込もしない', async () => {
    await db.accounts.delete(['1130', 2026]);
    await seedRule();
    await loadFile(['2026:ルール一致店']);

    const alert = c().querySelector('[role="alert"]');
    expect(alert?.textContent?.trim()).toBe(
      m.import_account_missing({ code: '1130', years: '2026' }),
    );
    expect(c().querySelectorAll(`[title="${m.import_badge_rule_title()}"]`)).toHaveLength(0);
    expect(button(m.import_llm_button()).disabled).toBe(true);
    const submit = button(m.import_submit({ count: 0 }));
    expect(submit.disabled).toBe(true);
    submit.click();
    await new Promise((r) => setTimeout(r, 50));
    await expectNothingWritten();
  });
});

describe('読み込んだときの形式でしか書かない', () => {
  test('形式が変わらなければ、自作の形式の名前でバッチを書く', async () => {
    await seedRule();
    await useCustomFormat();
    await loadFile(CUSTOM_CSV);

    button(m.import_submit({ count: 2 })).click();
    await waitFor(() => (c().textContent ?? '').includes(m.import_success({ count: 2 })));

    expect((await db.importBatches.toArray()).map((b) => b.parserName)).toEqual([CUSTOM_ID]);
  });

  async function submitWithPendingConfirmation(change: () => Promise<void> | void): Promise<void> {
    await seedRule();
    await useCustomFormat();
    await loadFile(CUSTOM_CSV);
    const consent = deferred<readonly number[] | null>();
    const confirm = vi.spyOn(filedYearGuard, 'confirm').mockReturnValue(consent.promise);

    button(m.import_submit({ count: 2 })).click();
    await waitFor(() => confirm.mock.calls.length === 1);
    await change();
    consent.resolve([]);

    await waitFor(() => !importDraft.importing);
    await waitFor(() => (c().textContent ?? '').includes(m.import_format_changed_notice()));
    expect(rowDates()).toEqual([]);
    expect(importDraft.rows).toEqual([]);
    await expectNothingWritten();
  }

  test('(e) 確認ダイアログの間に Dexie で科目コードが変わったら書かずに捨てる', async () => {
    await submitWithPendingConfirmation(async () => {
      await db.csvFormats.put({
        ...customRecord(),
        definition: { ...CUSTOM_DEFINITION, accountCode: '1140' },
      });
    });
  });

  test('確認ダイアログの間に Dexie で設定が off になったら書かずに捨てる', async () => {
    await submitWithPendingConfirmation(() => setSetting('customCsvFormatsEnabled', false));
  });

  test('確認ダイアログの間に一覧の側で形式が変わったら書かずに捨てる', async () => {
    await submitWithPendingConfirmation(() => {
      csvFormats.emit({
        available: [
          ...builtinEntries([parserA, parserB]),
          ...resolveFormats(new Map(), [{ ...customRecord(), updatedAt: 11 }], true),
        ],
      });
    });
  });
});

describe('読み込みに失敗したとき', () => {
  test('形式と合わない CSV はエラーを読み上げ対象で出し、input を空にして同じファイルを選び直せる', async () => {
    await useCustomFormat();
    const input = c().querySelector('input[type="file"]') as HTMLInputElement;
    const calls = spyOnValueSetter(input);
    const file = new File(['年月日,内容,金額\n2026/05/01,店,100'], 'a.csv', { type: 'text/csv' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await waitFor(() => importDraft.error !== '');
    flushSync();

    const message = m.error_csv_header_mismatch({ name: '自作の銀行', columns: '日付' });
    expect(importDraft.error).toBe(message);
    const alert = c().querySelector('[role="alert"]');
    expect(alert?.textContent?.trim()).toBe(message);
    expect(calls).toEqual(['']);
  });
});

describe('取込済みのファイル', () => {
  test('重複のエラーを出したあとは input を空にして、同じファイルを選び直せる', async () => {
    await useCustomFormat();
    const text = CUSTOM_CSV.join('\n');
    await db.importBatches.add({
      id: 'b1',
      parserName: CUSTOM_ID,
      fileName: 'old.csv',
      fileHash: await computeFileHash(text),
      importedAt: Date.UTC(2026, 0, 2),
      rowCount: 2,
    });
    const input = c().querySelector('input[type="file"]') as HTMLInputElement;
    const calls = spyOnValueSetter(input);
    const file = new File([text], 'a.csv', { type: 'text/csv' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await waitFor(() => importDraft.error !== '');

    expect(importDraft.error).toContain('old.csv');
    expect(calls).toEqual(['']);
  });
});

describe('ヘッダーに無い列', () => {
  const definition: ParserDefinition = {
    ...CUSTOM_DEFINITION,
    description: ['摘要', '内容'],
    amount: {
      mode: 'signed',
      sources: [
        { column: '金額', defaultSide: 'credit' },
        { column: '払戻', defaultSide: 'debit' },
      ],
    },
    balance: '残高',
    memo: { parts: [{ column: 'メモ', exclude: [] }], separator: ' / ' },
  };

  test('摘要・金額の列で CSV に無いものを通知し、メモと残高は挙げない。破棄すると消える', async () => {
    await useCustomFormat(definition);
    await loadFile(CUSTOM_CSV);

    const notice = c().querySelector('[data-testid="import-missing-columns"]');
    expect(notice?.textContent?.trim()).toBe(
      `⚠ ${m.import_missing_columns_notice({ columns: '摘要, 払戻' })}`,
    );
    expect(m.import_missing_columns_notice({ columns: '摘要, 払戻' })).toBe(
      'この CSV には次の列がないため、その値は読み込まれていません：摘要, 払戻',
    );
    expect(rowDates()).toEqual(['2026-05-01', '2026-05-02']);

    importDraft.reset();
    flushSync();
    expect(c().querySelector('[data-testid="import-missing-columns"]')).toBeNull();
  });

  test('ヘッダーだけの CSV は取引 0 件で、使う列が足りなければ通知する', async () => {
    const headerOnly: ParserDefinition = {
      ...definition,
      header: { mode: 'firstRow', requiredColumns: ['日付'] },
      description: ['摘要'],
      amount: { mode: 'signed', sources: [{ column: '金額', defaultSide: 'credit' }] },
    };
    await useCustomFormat(headerOnly);
    const input = c().querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['日付,その他'], 'a.csv', { type: 'text/csv' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await waitFor(() => importDraft.missingColumns.length > 0);
    flushSync();

    expect(importDraft.rows).toHaveLength(0);
    const notice = c().querySelector('[data-testid="import-missing-columns"]');
    expect(notice?.textContent?.trim()).toBe(
      `⚠ ${m.import_missing_columns_notice({ columns: '摘要, 金額' })}`,
    );
  });

  test('列名は文字として出し、長い名前は先頭 40 文字に縮める', async () => {
    const long = `<b>${'長'.repeat(50)}`;
    await useCustomFormat({ ...definition, description: [long, '内容'] });
    await loadFile(['日付,内容,金額,払戻', '2026/05/01,店,1000,']);

    const notice = c().querySelector('[data-testid="import-missing-columns"]')!;
    expect(notice.querySelector('b')).toBeNull();
    expect(notice.textContent).toContain(`<b>${'長'.repeat(37)}…`);
    expect(notice.textContent).not.toContain('長'.repeat(38));
  });

  test('すべての列があれば通知しない', async () => {
    await useCustomFormat(definition);
    await loadFile(['日付,内容,金額,摘要,払戻', '2026/05/01,店,1000,a,']);
    expect(c().querySelector('[data-testid="import-missing-columns"]')).toBeNull();
  });
});
