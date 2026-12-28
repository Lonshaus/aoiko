import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import Dexie from 'dexie';
import { flushSync, mount, unmount } from 'svelte';
import { db } from '../db/db';
import type { CsvFormatRecord } from '../db/types';
import { formatBytesOverLimit } from '../lib/file-limit';
import { setSetting } from '../lib/settings';
import { hasUnsavedChanges } from '../router.svelte';
import { m } from '../paraglide/messages';
import { setLocale } from '../paraglide/runtime';
import { BUILTIN_DEFINITIONS, PARSERS } from '../parsers';
import { MAX_CSV_FORMATS } from '../parsers/_declarative/record';
import type { ParserDefinition } from '../parsers/_declarative/types';
import { withCopySuffix } from '../domain/csv-formats';
import { CSV_FORMATS_FILE_MAX_BYTES } from '../domain/csv-formats-file';
import { ACCOUNTS_2026 } from '../tax-schema/2026';
import type { CsvFormatsStore } from '../stores/csv-formats.svelte';
// 一覧は本物の csvFormats ストアを毎回作り直して差し込み、Dexie への書き込みから画面が変わることを見る。
const { holder, saveTextFile } = vi.hoisted(() => ({
  holder: { store: null as CsvFormatsStore | null },
  saveTextFile: vi.fn(async (_text: string, _name: string, _mime: string) => 'unknown' as const),
}));

vi.mock('../stores/csv-formats.svelte', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../stores/csv-formats.svelte')>();
  actual.csvFormats.dispose();
  return {
    ...actual,
    get csvFormats() {
      return holder.store;
    },
  };
});

vi.mock('../lib/save-file', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/save-file')>()),
  saveTextFile,
}));

const { default: CsvFormats } = await import('./CsvFormats.svelte');
const { createCsvFormatsStore } = await import('../stores/csv-formats.svelte');
const { ledger } = await import('../stores/ledger.svelte');
const { updateCard } = await import('../stores/update-card.svelte');
const { analysisToastStack } = await import('../stores/analysis-toast.svelte');

const CUSTOM_ID = 'custom-00000000-0000-4000-8000-000000000001';
const ORPHAN_ID = 'builtin:old-bank';
const XSS = '<img src=x onerror=alert(1)>';
// 右から左への上書き文字。リテラルで書くと Svelte が警告するため文字コードから作る
const RLO = String.fromCharCode(0x202e);

const SIMPLE: ParserDefinition = {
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
  memo: { parts: [{ column: '内容', exclude: [] }], separator: ' / ' },
};

function paypay(): ParserDefinition {
  return structuredClone(BUILTIN_DEFINITIONS.get('paypay')!);
}

function record(id: string, definition: unknown, updatedAt = 10): CsvFormatRecord {
  const r = { id, definition, createdAt: 1, updatedAt } as CsvFormatRecord;
  if (id.startsWith('builtin:')) {
    r.builtinName = id.slice('builtin:'.length);
  }
  return r;
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('waitFor タイムアウト');
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function waitForDb(predicate: () => Promise<boolean>, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!(await predicate())) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('waitForDb タイムアウト');
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

let container: HTMLElement | undefined;
let instance: Record<string, unknown> | undefined;

function c(): HTMLElement {
  return container as HTMLElement;
}

function q<T extends Element = HTMLButtonElement>(selector: string): T | null {
  return c().querySelector<T>(selector);
}

function btn(name: string, value?: string): HTMLButtonElement {
  const selector = value === undefined ? `[name="${name}"]` : `[name="${name}"][value="${value}"]`;
  const el = q<HTMLButtonElement>(selector);
  if (el === null) {
    throw new Error(`ボタンが見つからない: ${selector}`);
  }
  return el;
}

function bodyBtn(name: string): HTMLButtonElement {
  const el = document.body.querySelector<HTMLButtonElement>(`button[name="${name}"]`);
  if (el === null) {
    throw new Error(`ダイアログのボタンが見つからない: ${name}`);
  }
  return el;
}

function dialog(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('[role="alertdialog"]');
}

function setValue(name: string, value: string): void {
  const el = q<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`)!;
  el.value = value;
  el.dispatchEvent(
    new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }),
  );
  flushSync();
}

function row(name: string): HTMLElement | null {
  return document.getElementById(`csvFormatRow-${name}`);
}

function builtinRows(): HTMLElement[] {
  return Array.from(c().querySelectorAll<HTMLElement>('#csvFormatBuiltinList > li'));
}

function rowButtons(name: string): string[] {
  return Array.from(row(name)!.querySelectorAll('button')).map((b) => b.name);
}

function dispatchFile(selector: string, file: File): void {
  const input = q<HTMLInputElement>(`${selector} input[type="file"]`)!;
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input.dispatchEvent(new Event('change', { bubbles: true }));
  flushSync();
}

function jsonFile(formats: unknown[]): File {
  return new File(
    [JSON.stringify({ format: 'aoiko-csv-formats', version: 1, formats })],
    'formats.json',
    { type: 'application/json' },
  );
}

async function mountRoute(): Promise<void> {
  container = document.createElement('div');
  document.body.appendChild(container);
  instance = mount(CsvFormats, { target: container, props: {} });
  await waitFor(() => q('#csvFormatBuiltinList') !== null || q('#csvFormatsDisabled') !== null);
}

function unmountRoute(): void {
  if (instance !== undefined) {
    unmount(instance);
    instance = undefined;
  }
  container?.remove();
  container = undefined;
}

async function openEditor(name: string): Promise<void> {
  btn('csvFormatEdit', name).click();
  await waitFor(() => q('[name="csvFormatSave"]') !== null);
}

async function save(): Promise<void> {
  btn('csvFormatSave').click();
  await waitFor(() => q('#csvFormatBuiltinList') !== null);
}

beforeEach(async () => {
  await db.delete();
  await db.open();
  await db.accounts.bulkAdd(ACCOUNTS_2026);
  await setSetting('customCsvFormatsEnabled', true);
  // ledger の liveQuery は db.delete() を挟むと止まることがあるため、科目は読み取りを差し替えて渡す。
  vi.spyOn(ledger, 'accounts', 'get').mockReturnValue(
    ACCOUNTS_2026.filter((a) => a.isActive !== false),
  );
  vi.spyOn(ledger, 'selectableAccounts', 'get').mockReturnValue(
    ACCOUNTS_2026.filter((a) => a.isActive !== false),
  );
  holder.store = createCsvFormatsStore();
  await holder.store.whenReady();
  saveTextFile.mockClear();
});

afterEach(async () => {
  unmountRoute();
  holder.store?.dispose();
  holder.store = null;
  vi.restoreAllMocks();
  await db.delete();
});

describe('画面の入口', () => {
  test('設定がオフなら案内と設定への道だけを出し、一覧は出さない', async () => {
    await setSetting('customCsvFormatsEnabled', false);
    await waitFor(() => holder.store!.enabled === false);
    await mountRoute();
    expect(c().textContent).toContain(m.csv_formats_disabled_notice());
    expect(q('#csvFormatsDisabled a[href="/settings"]')).not.toBeNull();
    expect(q('#csvFormatBuiltinList')).toBeNull();
    expect(q('[name="csvFormatNew"]')).toBeNull();
  });

  test('画面の登録はあるが、ナビゲーションには載せない', () => {
    const app = readFileSync('src/App.svelte', 'utf-8');
    const nav = app.slice(
      app.indexOf('const NAV_ITEMS'),
      app.indexOf('];', app.indexOf('const NAV_ITEMS')),
    );
    expect(nav).not.toContain('/csv-formats');
    const routes = app.slice(
      app.indexOf('const ROUTE_COMPONENT'),
      app.indexOf('};', app.indexOf('const ROUTE_COMPONENT')),
    );
    expect(routes).toContain("'/csv-formats'");
  });
});

describe('一覧', () => {
  test('組み込み 13 件、編集済みの印と操作、自作と組み込みに無い builtin: 行の操作', async () => {
    await db.csvFormats.bulkAdd([
      record('builtin:paypay', { ...paypay(), displayName: '編集した PayPay' }),
      record(CUSTOM_ID, SIMPLE),
      record(ORPHAN_ID, { ...SIMPLE, displayName: '旧銀行' }),
    ]);
    await waitFor(() => holder.store!.find(CUSTOM_ID) !== undefined);
    await mountRoute();
    expect(builtinRows()).toHaveLength(PARSERS.length);
    expect(PARSERS).toHaveLength(13);
    const edited = row('paypay')!;
    expect(edited.querySelector('[data-badge="edited"]')?.textContent).toContain(
      m.csv_formats_badge_edited(),
    );
    expect(edited.textContent).toContain('編集した PayPay');
    expect(rowButtons('paypay')).toEqual(['csvFormatEdit', 'csvFormatExport', 'csvFormatRestore']);
    expect(row('mufg')!.querySelector('[data-badge="edited"]')).toBeNull();
    expect(rowButtons('mufg')).toEqual(['csvFormatEdit']);
    for (const name of [CUSTOM_ID, 'old-bank']) {
      expect(rowButtons(name)).toEqual([
        'csvFormatEdit',
        'csvFormatDuplicate',
        'csvFormatExport',
        'csvFormatDelete',
      ]);
    }
  });
});

describe('作成・編集・戻す・複製・削除', () => {
  test('空の形式から作って保存すると一覧に出る', async () => {
    await mountRoute();
    btn('csvFormatNew').click();
    await waitFor(() => q('[name="csvFormatSave"]') !== null);
    expect(q<HTMLInputElement>('[name="csvFormatDisplayName"]')!.value).toBe('');
    setValue('csvFormatDisplayName', '新しい銀行');
    setValue('csvFormatRequiredColumn-0', '日付');
    setValue('csvFormatDate', '日付');
    setValue('csvFormatDescription-0', '内容');
    setValue('csvFormatAmountSource-0-column', '金額');
    const account = q<HTMLSelectElement>('[name="csvFormatAccountCode"]')!;
    account.dispatchEvent(new FocusEvent('focus'));
    flushSync();
    const option = Array.from(account.options).find((o) => o.value === '1130')!;
    option.selected = true;
    const query = account.querySelector.bind(account);
    account.querySelector = ((s: string) =>
      s === ':checked' ? option : query(s)) as typeof account.querySelector;
    account.dispatchEvent(new Event('change', { bubbles: true }));
    flushSync();
    await save();
    const rows = await db.csvFormats.toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.definition.displayName).toBe('新しい銀行');
    expect(rows[0]!.definition.accountCode).toBe('1130');
    await waitFor(() => row(rows[0]!.id) !== null);
    expect(row(rows[0]!.id)!.textContent).toContain('新しい銀行');
    expect(c().textContent).toContain(m.csv_formats_saved());
  });

  test('組み込みを元に作るとその定義が入った状態で開く', async () => {
    await mountRoute();
    setValue('csvFormatNewBase', 'paypay');
    btn('csvFormatNew').click();
    await waitFor(() => q('[name="csvFormatSave"]') !== null);
    expect(q<HTMLInputElement>('[name="csvFormatDisplayName"]')!.value).toBe(
      withCopySuffix(paypay().displayName, m.csv_formats_copy_suffix()),
    );
    expect(q<HTMLInputElement>('[name="csvFormatRequiredColumn-1"]')!.value).toBe('出金金額（円）');
    expect(q<HTMLInputElement>('[name="csvFormatAmountMode"]:checked')!.value).toBe('split');
    setValue('csvFormatDisplayName', 'PayPay の写し');
    await save();
    const rows = await db.csvFormats.toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id.startsWith('custom-')).toBe(true);
    expect(rows[0]!.definition).toEqual({ ...paypay(), displayName: 'PayPay の写し' });
  });

  test('組み込みを編集して保存し、もう一度編集して保存すると同じ行を書き換える', async () => {
    await mountRoute();
    await openEditor('paypay');
    setValue('csvFormatDisplayName', 'PayPay 1 回目');
    await save();
    await waitFor(() => row('paypay')?.querySelector('[data-badge="edited"]') != null);
    const first = (await db.csvFormats.get('builtin:paypay'))!;
    expect(first.definition.displayName).toBe('PayPay 1 回目');
    expect(first.builtinName).toBe('paypay');

    await openEditor('paypay');
    expect(q<HTMLInputElement>('[name="csvFormatDisplayName"]')!.value).toBe('PayPay 1 回目');
    setValue('csvFormatDisplayName', 'PayPay 2 回目');
    await save();
    await waitFor(() => (row('paypay')?.textContent ?? '').includes('PayPay 2 回目'));
    const second = (await db.csvFormats.get('builtin:paypay'))!;
    expect(await db.csvFormats.count()).toBe(1);
    expect(second.createdAt).toBe(first.createdAt);
    expect(second.updatedAt).toBeGreaterThan(first.updatedAt);
  });

  test('自作を編集すると一覧とフォームに保存した定義が出る', async () => {
    await db.csvFormats.add(record(CUSTOM_ID, SIMPLE));
    await waitFor(() => holder.store!.find(CUSTOM_ID) !== undefined);
    await mountRoute();
    await openEditor(CUSTOM_ID);
    setValue('csvFormatDisplayName', '名前を変えた銀行');
    setValue('csvFormatMemoSeparator', ' | ');
    await save();
    await waitFor(() => (row(CUSTOM_ID)?.textContent ?? '').includes('名前を変えた銀行'));
    expect((await db.csvFormats.get(CUSTOM_ID))!.definition).toEqual({
      ...SIMPLE,
      displayName: '名前を変えた銀行',
      memo: { ...SIMPLE.memo, separator: ' | ' },
    });
    await openEditor(CUSTOM_ID);
    expect(q<HTMLInputElement>('[name="csvFormatMemoSeparator"]')!.value).toBe(' | ');
  });

  test('組み込みに戻すと確認のうえ行を消し、印が消える', async () => {
    await db.csvFormats.add(record('builtin:paypay', { ...paypay(), displayName: '編集済み' }));
    await waitFor(() => holder.store!.find('paypay')?.origin === 'edited');
    await mountRoute();
    btn('csvFormatRestore', 'paypay').click();
    flushSync();
    await waitFor(() => dialog() !== null);
    expect(dialog()!.textContent).toContain(m.csv_formats_restore_desc({ name: '編集済み' }));
    bodyBtn('csvFormatDialogConfirm').click();
    await waitForDb(async () => (await db.csvFormats.count()) === 0);
    await waitFor(() => row('paypay')?.querySelector('[data-badge="edited"]') === null);
    expect(row('paypay')!.textContent).toContain(paypay().displayName);
  });

  test('複製すると表示名に（コピー）を付けた新しい自作ができる', async () => {
    await db.csvFormats.add(record(CUSTOM_ID, SIMPLE));
    await waitFor(() => holder.store!.find(CUSTOM_ID) !== undefined);
    await mountRoute();
    btn('csvFormatDuplicate', CUSTOM_ID).click();
    await waitForDb(async () => (await db.csvFormats.count()) === 2);
    const copy = (await db.csvFormats.toArray()).find((r) => r.id !== CUSTOM_ID)!;
    expect(copy.definition).toEqual({
      ...SIMPLE,
      displayName: `${SIMPLE.displayName}${m.csv_formats_copy_suffix()}`,
    });
    await waitFor(() => row(copy.id) !== null);
  });

  test('削除は確認のうえ行を消す。取り消せば消さない', async () => {
    await db.csvFormats.add(record(CUSTOM_ID, SIMPLE));
    await waitFor(() => holder.store!.find(CUSTOM_ID) !== undefined);
    await mountRoute();
    btn('csvFormatDelete', CUSTOM_ID).click();
    flushSync();
    await waitFor(() => dialog() !== null);
    bodyBtn('csvFormatDialogCancel').click();
    flushSync();
    await waitFor(() => dialog() === null);
    expect(await db.csvFormats.count()).toBe(1);
    btn('csvFormatDelete', CUSTOM_ID).click();
    flushSync();
    await waitFor(() => dialog() !== null);
    bodyBtn('csvFormatDialogConfirm').click();
    await waitForDb(async () => (await db.csvFormats.count()) === 0);
    await waitFor(() => row(CUSTOM_ID) === null);
  });
});

describe('JSON の読み込み', () => {
  test(`${CSV_FORMATS_FILE_MAX_BYTES} バイトを超えるファイルは中身を読まずに断る`, async () => {
    await mountRoute();
    const file = jsonFile([{ definition: SIMPLE }]);
    Object.defineProperty(file, 'size', { value: CSV_FORMATS_FILE_MAX_BYTES + 1 });
    const text = vi.spyOn(file, 'text');
    dispatchFile('#csvFormatImport', file);
    await waitFor(() => q('[role="alert"]') !== null);
    expect(text).not.toHaveBeenCalled();
    expect(dialog()).toBeNull();
    expect(await db.csvFormats.count()).toBe(0);
    const sizes = formatBytesOverLimit(CSV_FORMATS_FILE_MAX_BYTES + 1, CSV_FORMATS_FILE_MAX_BYTES);
    expect(sizes.size).not.toBe(sizes.limit);
    expect(q('[role="alert"]')!.textContent).toBe(m.csv_formats_import_too_large(sizes));
  });

  test.each([
    ['定義の形をしていない項目', [42]],
    ['項目に未知のキーがある', [{ definition: SIMPLE, [`note${RLO}`]: 1 }]],
    ['定義の最上位に未知のキーがある', [{ definition: { ...SIMPLE, [`evil${RLO}KEY`]: 1 } }]],
    [
      '定義の中の header に未知のキーがある',
      [{ definition: { ...SIMPLE, header: { ...SIMPLE.header, [`evil${RLO}KEY`]: 1 } } }],
    ],
    ['2 件目の定義が配列', [{ definition: SIMPLE }, { definition: [] }]],
  ])('%s：ファイルの文字を出さず、空の括弧も付けずに断る', async (_, formats) => {
    await mountRoute();
    dispatchFile('#csvFormatImport', jsonFile(formats));
    await waitFor(() => q('[role="alert"]') !== null);
    const index = formats.length;
    const message = q('[role="alert"]')!.textContent ?? '';
    expect(message).toBe(m.csv_formats_import_invalid_entry_shape({ index }));
    expect(message).not.toContain('evil');
    expect(message).not.toContain('note');
    expect(message).not.toContain(RLO);
    expect(message).not.toContain('（）');
    expect(dialog()).toBeNull();
    expect(await db.csvFormats.count()).toBe(0);
  });

  test('欄の問題は、フォームの見出しと理由で示し、内部のキーは出さない', async () => {
    await mountRoute();
    dispatchFile('#csvFormatImport', jsonFile([{ definition: { ...SIMPLE, displayName: '' } }]));
    await waitFor(() => q('[role="alert"]') !== null);
    const message = q('[role="alert"]')!.textContent;
    expect(message).toBe(
      m.csv_formats_import_invalid_entry({
        index: 1,
        field: m.csv_format_field_display_name(),
        reason: m.csv_format_problem_length({ min: 1, max: 40 }),
      }),
    );
    expect(message).toBe(
      '1 件目の形式の「表示名」に問題があるため、何も読み込みませんでした（1〜40 文字で入力してください）。',
    );
    expect(message).not.toContain('displayName');
    expect(m.csv_formats_import_invalid_entry_shape({ index: 3 })).toBe(
      '3 件目は CSV 形式の定義ではないため、何も読み込みませんでした。',
    );
  });

  test('メモの書式の問題は、補足の無い短い名前で示す', async () => {
    await mountRoute();
    const memo = { parts: [{ column: '内容', exclude: [], template: 'なし' }], separator: ' / ' };
    dispatchFile('#csvFormatImport', jsonFile([{ definition: { ...SIMPLE, memo } }]));
    await waitFor(() => q('[role="alert"]') !== null);
    expect(q('[role="alert"]')!.textContent).toBe(
      '1 件目の形式の「メモ 1 / 書式」に問題があるため、何も読み込みませんでした（{value} をちょうど 1 回入れてください）。',
    );
  });

  test.each([
    ['新しい schemaVersion', { ...SIMPLE, schemaVersion: 2 }],
    ['新しい schemaVersion と未知のキー', { ...SIMPLE, schemaVersion: 2, futureKey: 1 }],
  ])('%s の項目は、新しいバージョンのものだと伝えて何も読み込まない', async (_, definition) => {
    await mountRoute();
    dispatchFile('#csvFormatImport', jsonFile([{ definition: SIMPLE }, { definition }]));
    await waitFor(() => q('[role="alert"]') !== null);
    expect(q('[role="alert"]')!.textContent).toBe(m.csv_formats_import_newer_entry({ index: 2 }));
    expect(q('[role="alert"]')!.textContent).toBe(
      '2 件目の形式はより新しいバージョンの aoiko で書き出されたものです。このバージョンでは読み込めないため、何も読み込みませんでした。',
    );
    expect(dialog()).toBeNull();
    expect(await db.csvFormats.count()).toBe(0);
  });

  test('確認に表示名・勘定科目（無ければその旨）・文字コードを出し、取り消せば足さず、確定で足す', async () => {
    await mountRoute();
    const missing = {
      ...SIMPLE,
      displayName: '科目の無い形式',
      accountCode: '9999',
      encoding: 'shift_jis' as const,
    };
    dispatchFile('#csvFormatImport', jsonFile([{ definition: SIMPLE }, { definition: missing }]));
    await waitFor(() => dialog() !== null);
    const items = Array.from(
      document.body.querySelectorAll('[data-testid="csv-format-import-entries"] li'),
    );
    expect(items).toHaveLength(2);
    expect(items[0]!.textContent).toContain('自作の銀行');
    expect(items[0]!.textContent).toContain('1130');
    expect(items[0]!.textContent).toContain('普通預金');
    expect(items[0]!.textContent).toContain('UTF-8');
    expect(items[1]!.textContent).toContain('科目の無い形式');
    expect(items[1]!.textContent).toContain('9999');
    expect(items[1]!.textContent).toContain(m.csv_format_account_not_in_chart());
    expect(items[1]!.textContent).toContain('Shift_JIS');
    bodyBtn('csvFormatImportCancel').click();
    flushSync();
    await waitFor(() => dialog() === null);
    expect(await db.csvFormats.count()).toBe(0);

    dispatchFile('#csvFormatImport', jsonFile([{ definition: SIMPLE }, { definition: missing }]));
    await waitFor(() => dialog() !== null);
    bodyBtn('csvFormatImportConfirm').click();
    await waitForDb(async () => (await db.csvFormats.count()) === 2);
    const defs = (await db.csvFormats.toArray()).map((r) => r.definition.displayName).sort();
    expect(defs).toEqual(['自作の銀行', '科目の無い形式'].sort());
    await waitFor(() => (c().textContent ?? '').includes(m.csv_formats_imported({ count: 2 })));
  });

  test('上限を超えるなら 1 件も足さず、理由を出す', async () => {
    const rows: CsvFormatRecord[] = [];
    for (let i = 0; i < MAX_CSV_FORMATS - 1; i++) {
      const hex = i.toString(16).padStart(12, '0');
      rows.push(
        record(`custom-00000000-0000-4000-8000-${hex}`, { ...SIMPLE, displayName: `F${i}` }),
      );
    }
    await db.csvFormats.bulkAdd(rows);
    await mountRoute();
    dispatchFile('#csvFormatImport', jsonFile([{ definition: SIMPLE }, { definition: SIMPLE }]));
    await waitFor(() => dialog() !== null);
    bodyBtn('csvFormatImportConfirm').click();
    await waitFor(() =>
      (c().textContent ?? '').includes(m.csv_formats_limit_error({ max: MAX_CSV_FORMATS })),
    );
    expect(await db.csvFormats.count()).toBe(MAX_CSV_FORMATS - 1);
  });
});

describe('JSON の書き出し', () => {
  test('すべてと 1 件。中身は検証を通した定義だけ', async () => {
    await db.csvFormats.bulkAdd([
      record('builtin:paypay', { ...paypay(), displayName: '編集した PayPay' }),
      record(CUSTOM_ID, SIMPLE),
      record('custom-00000000-0000-4000-8000-000000000009', { ...SIMPLE, extra: 'x' }),
    ]);
    await waitFor(() => holder.store!.find(CUSTOM_ID) !== undefined);
    await mountRoute();
    btn('csvFormatExportAll').click();
    await waitFor(() => saveTextFile.mock.calls.length === 1);
    const [text, name, mime] = saveTextFile.mock.calls[0]!;
    expect(name).toMatch(/^aoiko-csv-formats-\d{4}-\d{2}-\d{2}\.json$/);
    expect(mime).toBe('application/json');
    expect(JSON.parse(text)).toEqual({
      format: 'aoiko-csv-formats',
      version: 1,
      formats: [
        { builtinName: 'paypay', definition: { ...paypay(), displayName: '編集した PayPay' } },
        { definition: SIMPLE },
      ],
    });

    btn('csvFormatExport', CUSTOM_ID).click();
    await waitFor(() => saveTextFile.mock.calls.length === 2);
    expect(JSON.parse(saveTextFile.mock.calls[1]![0])).toEqual({
      format: 'aoiko-csv-formats',
      version: 1,
      formats: [{ definition: SIMPLE }],
    });
  });
});

describe('未保存の印', () => {
  test('編集で付き、保存と破棄で外れる', async () => {
    await db.csvFormats.add(record(CUSTOM_ID, SIMPLE));
    await waitFor(() => holder.store!.find(CUSTOM_ID) !== undefined);
    await mountRoute();
    await openEditor(CUSTOM_ID);
    expect(hasUnsavedChanges()).toBe(false);
    setValue('csvFormatDisplayName', '変更');
    expect(hasUnsavedChanges()).toBe(true);
    await save();
    expect(hasUnsavedChanges()).toBe(false);

    await openEditor(CUSTOM_ID);
    setValue('csvFormatDisplayName', 'もう一度変更');
    expect(hasUnsavedChanges()).toBe(true);
    btn('csvFormatDiscard').click();
    flushSync();
    await waitFor(() => dialog() !== null);
    bodyBtn('csvFormatDialogConfirm').click();
    await waitFor(() => q('#csvFormatBuiltinList') !== null);
    expect(hasUnsavedChanges()).toBe(false);
    expect((await db.csvFormats.get(CUSTOM_ID))!.definition.displayName).toBe('変更');
  });
});

describe('安全のための確認', () => {
  test('表示名の HTML は文字として出し、一覧・削除・組み込みへの戻し・読み込みの確認で要素を作らない', async () => {
    await db.csvFormats.bulkAdd([
      record(CUSTOM_ID, { ...SIMPLE, displayName: XSS }),
      record('builtin:paypay', { ...paypay(), displayName: XSS }),
    ]);
    await waitFor(() => holder.store!.find(CUSTOM_ID) !== undefined);
    await mountRoute();
    expect(row(CUSTOM_ID)!.textContent).toContain(XSS);
    expect(row('paypay')!.textContent).toContain(XSS);
    expect(document.body.querySelector('img')).toBeNull();

    btn('csvFormatDelete', CUSTOM_ID).click();
    flushSync();
    await waitFor(() => dialog() !== null);
    expect(dialog()!.textContent).toContain(XSS);
    expect(document.body.querySelector('img')).toBeNull();
    expect(dialog()!.querySelector('input[type="checkbox"]')).toBeNull();
    bodyBtn('csvFormatDialogCancel').click();
    flushSync();
    await waitFor(() => dialog() === null);

    btn('csvFormatRestore', 'paypay').click();
    flushSync();
    await waitFor(() => dialog() !== null);
    expect(dialog()!.textContent).toContain(XSS);
    expect(document.body.querySelector('img')).toBeNull();
    expect(dialog()!.querySelector('input[type="checkbox"]')).toBeNull();
    bodyBtn('csvFormatDialogCancel').click();
    flushSync();
    await waitFor(() => dialog() === null);

    dispatchFile('#csvFormatImport', jsonFile([{ definition: { ...SIMPLE, displayName: XSS } }]));
    await waitFor(() => dialog() !== null);
    expect(dialog()!.textContent).toContain(XSS);
    expect(document.body.querySelector('img')).toBeNull();
    bodyBtn('csvFormatImportCancel').click();
    flushSync();
    await waitFor(() => dialog() === null);
  });

  test('読み込みの確認で、組み込みと（NFKC で）同じ名前にだけ印を付ける', async () => {
    await mountRoute();
    dispatchFile(
      '#csvFormatImport',
      jsonFile([
        { definition: { ...SIMPLE, displayName: 'PayPay(クレジット決済)' } },
        { definition: { ...SIMPLE, displayName: '別の名前' } },
      ]),
    );
    await waitFor(() => dialog() !== null);
    const items = Array.from(
      document.body.querySelectorAll<HTMLElement>('[data-testid="csv-format-import-entries"] li'),
    );
    expect(items[0]!.textContent).toContain(m.csv_formats_import_collision());
    expect(items[0]!.dataset.collision).toBe('true');
    expect(items[1]!.textContent).not.toContain(m.csv_formats_import_collision());
    expect(items[1]!.dataset.collision).toBe('false');
    bodyBtn('csvFormatImportCancel').click();
    flushSync();
    await waitFor(() => dialog() === null);
  });

  test('見本の値は保存にも書き出しにも入らず、画面を離れて開き直すと見本は残っていない', async () => {
    const secret = '見本だけの秘密の店';
    await db.csvFormats.add(record(CUSTOM_ID, SIMPLE));
    await waitFor(() => holder.store!.find(CUSTOM_ID) !== undefined);
    await mountRoute();
    await openEditor(CUSTOM_ID);
    dispatchFile(
      '#csvFormatSample',
      new File([`日付,内容,金額\n2026/04/01,${secret},98765`], 's.csv', { type: 'text/csv' }),
    );
    await waitFor(() => q('[data-testid="csv-format-sample"]') !== null);
    expect(q('[data-testid="csv-format-sample"]')!.textContent).toContain(secret);
    setValue('csvFormatDisplayName', '見本を読んだ後に保存');
    await save();
    const stored = JSON.stringify(await db.csvFormats.toArray());
    expect(stored).not.toContain(secret);
    expect(stored).not.toContain('98765');
    btn('csvFormatExportAll').click();
    await waitFor(() => saveTextFile.mock.calls.length === 1);
    expect(saveTextFile.mock.calls[0]![0]).not.toContain(secret);
    expect(saveTextFile.mock.calls[0]![0]).not.toContain('98765');

    unmountRoute();
    await mountRoute();
    await openEditor(CUSTOM_ID);
    expect(q('[data-testid="csv-format-sample"]')).toBeNull();
    expect(c().textContent).not.toContain(secret);
  });
});

describe('機能がオフになった・行が消えた場合の編集', () => {
  test('未保存の編集があるとき別の場所でオフになっても、フォームと値と未保存の印を残す', async () => {
    await db.csvFormats.add(record(CUSTOM_ID, SIMPLE));
    await waitFor(() => holder.store!.find(CUSTOM_ID) !== undefined);
    await mountRoute();
    await openEditor(CUSTOM_ID);
    setValue('csvFormatDisplayName', '編集中の名前');
    expect(hasUnsavedChanges()).toBe(true);

    await setSetting('customCsvFormatsEnabled', false);
    await waitFor(() => q('#csvFormatsKeptWhileOff') !== null);
    expect(q('#csvFormatsDisabled')).toBeNull();
    expect(q('#csvFormatsKeptWhileOff')!.textContent).toContain(m.csv_formats_kept_while_off());
    expect(q<HTMLInputElement>('[name="csvFormatDisplayName"]')!.value).toBe('編集中の名前');
    expect(hasUnsavedChanges()).toBe(true);

    btn('csvFormatDiscard').click();
    flushSync();
    await waitFor(() => dialog() !== null);
    bodyBtn('csvFormatDialogConfirm').click();
    await waitFor(() => q('#csvFormatsDisabled') !== null);
    expect(q('[name="csvFormatSave"]')).toBeNull();
    expect(q('#csvFormatsKeptWhileOff')).toBeNull();
    expect(hasUnsavedChanges()).toBe(false);
  });

  test('未保存の編集が無いときは、オフになった時点で案内に切り替わる', async () => {
    await db.csvFormats.add(record(CUSTOM_ID, SIMPLE));
    await waitFor(() => holder.store!.find(CUSTOM_ID) !== undefined);
    await mountRoute();
    await openEditor(CUSTOM_ID);
    expect(hasUnsavedChanges()).toBe(false);

    await setSetting('customCsvFormatsEnabled', false);
    await waitFor(() => q('#csvFormatsDisabled') !== null);
    expect(q('[name="csvFormatSave"]')).toBeNull();
    expect(q('#csvFormatsKeptWhileOff')).toBeNull();
  });

  test('編集した組み込みの行が別の場所で消えていても、保存すると組み込みの行を作り直して知らせる', async () => {
    await db.csvFormats.add(record('builtin:paypay', { ...paypay(), displayName: '編集済み' }));
    await waitFor(() => holder.store!.find('paypay')?.origin === 'edited');
    await mountRoute();
    await openEditor('paypay');
    setValue('csvFormatDisplayName', '作り直して保存');
    await db.csvFormats.delete('builtin:paypay');
    await save();
    const stored = (await db.csvFormats.get('builtin:paypay'))!;
    expect(stored.definition.displayName).toBe('作り直して保存');
    expect(stored.builtinName).toBe('paypay');
    expect(await db.csvFormats.count()).toBe(1);
    expect(c().textContent).toContain(m.csv_formats_restored_elsewhere_saved());
    expect(c().textContent).not.toContain(m.csv_formats_not_found_error());
  });

  test('自作の行が別の場所で消えていたら、フォームを残して新しい形式としての保存を案内する（二重押しでも 1 件）', async () => {
    await db.csvFormats.add(record(CUSTOM_ID, SIMPLE));
    await waitFor(() => holder.store!.find(CUSTOM_ID) !== undefined);
    await mountRoute();
    await openEditor(CUSTOM_ID);
    setValue('csvFormatDisplayName', '消えた形式の続き');
    await db.csvFormats.delete(CUSTOM_ID);
    btn('csvFormatSave').click();
    await waitFor(() => q('[name="csvFormatSaveAsNew"]') !== null);
    expect(q('#csvFormatOrphaned')!.textContent).toContain(m.csv_formats_deleted_elsewhere());
    expect(q('[role="alert"]')).toBeNull();
    expect(q<HTMLInputElement>('[name="csvFormatDisplayName"]')!.value).toBe('消えた形式の続き');
    expect(hasUnsavedChanges()).toBe(true);
    expect(await db.csvFormats.count()).toBe(0);

    const button = btn('csvFormatSaveAsNew');
    button.click();
    button.click();
    await waitFor(() => q('#csvFormatBuiltinList') !== null);
    const rows = await db.csvFormats.toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id.startsWith('custom-')).toBe(true);
    expect(rows[0]!.id).not.toBe(CUSTOM_ID);
    expect(rows[0]!.definition).toEqual({ ...SIMPLE, displayName: '消えた形式の続き' });
    expect(c().textContent).toContain(m.csv_formats_saved());
    expect(hasUnsavedChanges()).toBe(false);
  });
});

describe('編集画面のスクロール位置', () => {
  async function openAt(y: number, open: () => void): Promise<void> {
    window.scrollTo(0, y);
    expect(window.scrollY).toBe(y);
    open();
    await waitFor(() => q('[name="csvFormatSave"]') !== null && window.scrollY === 0);
  }

  async function expectListAt(y: number): Promise<void> {
    await waitFor(() => q('#csvFormatBuiltinList') !== null && window.scrollY === y);
  }

  async function mountWithCustom(): Promise<void> {
    await db.csvFormats.add(record(CUSTOM_ID, SIMPLE));
    await waitFor(() => holder.store!.find(CUSTOM_ID) !== undefined);
    await mountRoute();
  }

  afterEach(() => {
    window.scrollTo(0, 0);
  });

  test.each([
    ['組み込み', 'paypay'],
    ['保存済み', CUSTOM_ID],
  ])('%sの形式は先頭で開き、変更せずに破棄すると元の位置へ戻る', async (_, name) => {
    await mountWithCustom();
    await openAt(640, () => btn('csvFormatEdit', name).click());
    window.scrollTo(0, 900);
    btn('csvFormatDiscard').click();
    await expectListAt(640);
  });

  test('新規作成は先頭で開き、保存すると元の位置へ戻る', async () => {
    await mountRoute();
    setValue('csvFormatNewBase', 'paypay');
    await openAt(120, () => btn('csvFormatNew').click());
    setValue('csvFormatDisplayName', 'PayPay の写し');
    window.scrollTo(0, 900);
    btn('csvFormatSave').click();
    await expectListAt(120);
  });

  test('別の場所で行が消えた後に新しい形式として保存しても、元の位置へ戻る', async () => {
    await mountWithCustom();
    await openAt(480, () => btn('csvFormatEdit', CUSTOM_ID).click());
    setValue('csvFormatDisplayName', '消えた形式の続き');
    await db.csvFormats.delete(CUSTOM_ID);
    btn('csvFormatSave').click();
    await waitFor(() => q('[name="csvFormatSaveAsNew"]') !== null);
    window.scrollTo(0, 900);
    btn('csvFormatSaveAsNew').click();
    await expectListAt(480);
  });

  test('破棄の確認を取り消すと位置は動かず、確定すると元の位置へ戻る', async () => {
    await mountWithCustom();
    await openAt(640, () => btn('csvFormatEdit', CUSTOM_ID).click());
    setValue('csvFormatDisplayName', '変更');
    window.scrollTo(0, 900);
    btn('csvFormatDiscard').click();
    flushSync();
    await waitFor(() => dialog() !== null);
    bodyBtn('csvFormatDialogCancel').click();
    flushSync();
    await waitFor(() => dialog() === null);
    expect(window.scrollY).toBe(900);
    btn('csvFormatDiscard').click();
    flushSync();
    await waitFor(() => dialog() !== null);
    bodyBtn('csvFormatDialogConfirm').click();
    await expectListAt(640);
  });

  test('読み込みが重なって二度開いても、一覧の位置を保つ', async () => {
    await mountWithCustom();
    await openAt(640, () => {
      btn('csvFormatEdit', CUSTOM_ID).click();
      btn('csvFormatEdit', CUSTOM_ID).click();
    });
    // 二度目の読み込みが終わるのを待つ
    await new Promise((r) => setTimeout(r, 100));
    btn('csvFormatDiscard').click();
    await expectListAt(640);
  });
});

describe('画面を離れた後', () => {
  async function mountWithCustom(): Promise<void> {
    await db.csvFormats.add(record(CUSTOM_ID, SIMPLE));
    await waitFor(() => holder.store!.find(CUSTOM_ID) !== undefined);
    await mountRoute();
  }

  test('保存済みの形式の読み込みが後から終わっても、移った先をスクロールしない', async () => {
    await mountWithCustom();
    const scrollTo = vi.spyOn(window, 'scrollTo');
    const get = vi.spyOn(db.csvFormats, 'get');
    btn('csvFormatEdit', CUSTOM_ID).click();
    unmountRoute();
    await waitFor(() => get.mock.results.length === 1);
    await new Promise((r) => setTimeout(r, 100));
    expect(scrollTo).not.toHaveBeenCalled();
  });

  test('保存が後から終わっても、移った先をスクロールしない', async () => {
    await mountWithCustom();
    await openEditor(CUSTOM_ID);
    setValue('csvFormatDisplayName', '離れる直前に保存');
    const scrollTo = vi.spyOn(window, 'scrollTo');
    btn('csvFormatSave').click();
    unmountRoute();
    await waitForDb(
      async () =>
        (await db.csvFormats.get(CUSTOM_ID))?.definition.displayName === '離れる直前に保存',
    );
    await new Promise((r) => setTimeout(r, 100));
    expect(scrollTo).not.toHaveBeenCalled();
  });
});

describe('保存後の一覧の反映', () => {
  function holdRefresh(): { open: () => void; calls: () => number } {
    let open = (): void => {};
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const original = holder.store!.refresh.bind(holder.store);
    const spy = vi.spyOn(holder.store!, 'refresh').mockImplementation(async () => {
      await gate;
      await original();
    });
    return { open, calls: () => spy.mock.calls.length };
  }

  async function editCustom(): Promise<void> {
    await db.csvFormats.add(record(CUSTOM_ID, SIMPLE));
    await waitFor(() => holder.store!.find(CUSTOM_ID) !== undefined);
    await mountRoute();
    await openEditor(CUSTOM_ID);
    setValue('csvFormatDisplayName', '反映を待つ銀行');
  }

  test('反映が終わるまで閉じず、二度押しても 1 件だけ保存し、閉じた時点で一覧に出ている', async () => {
    await mountRoute();
    setValue('csvFormatNewBase', 'paypay');
    btn('csvFormatNew').click();
    await waitFor(() => q('[name="csvFormatSave"]') !== null);
    const refresh = holdRefresh();
    btn('csvFormatSave').click();
    await waitFor(() => refresh.calls() === 1);
    expect(btn('csvFormatSave').disabled).toBe(true);
    btn('csvFormatSave').click();
    expect(q('#csvFormatBuiltinList')).toBeNull();
    refresh.open();
    await waitFor(() => q('#csvFormatBuiltinList') !== null);
    expect(c().querySelectorAll('#csvFormatCustomList > li')).toHaveLength(1);
    expect(await db.csvFormats.count()).toBe(1);
    expect(refresh.calls()).toBe(1);
  });

  test('反映の読み取りに失敗しても、保存できたものとして閉じる', async () => {
    await editCustom();
    vi.spyOn(db.settings, 'get').mockRejectedValue(new Error('読めない'));
    await save();
    expect(c().textContent).toContain(m.csv_formats_saved());
    expect(q('[role="alert"]')).toBeNull();
    expect((await db.csvFormats.get(CUSTOM_ID))!.definition.displayName).toBe('反映を待つ銀行');
  });

  test('反映を待つ間に画面を離れても、スクロールしない', async () => {
    await editCustom();
    const refresh = holdRefresh();
    const scrollTo = vi.spyOn(window, 'scrollTo');
    btn('csvFormatSave').click();
    await waitFor(() => refresh.calls() === 1);
    unmountRoute();
    refresh.open();
    await new Promise((r) => setTimeout(r, 100));
    expect(scrollTo).not.toHaveBeenCalled();
  });
});

describe('保存や読み込みが遅いとき', () => {
  // csvFormats への書き込みを握ったままにして、保存を終わらせない。before は握る側で先に行う
  function holdWrites(before: () => Promise<unknown> = async () => {}): () => Promise<void> {
    let open = (): void => {};
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const held = db.transaction('rw', db.csvFormats, async () => {
      await before();
      await Dexie.waitFor(gate);
    });
    return async () => {
      open();
      await held;
    };
  }

  async function settle(): Promise<void> {
    await new Promise((r) => setTimeout(r, 200));
    flushSync();
  }

  async function editCustom(): Promise<void> {
    await db.csvFormats.add(record(CUSTOM_ID, SIMPLE));
    await waitFor(() => holder.store!.find(CUSTOM_ID) !== undefined);
    await mountRoute();
    await openEditor(CUSTOM_ID);
    setValue('csvFormatDisplayName', '遅い保存');
  }

  async function discardChanges(): Promise<void> {
    btn('csvFormatDiscard').click();
    flushSync();
    await waitFor(() => dialog() !== null);
    bodyBtn('csvFormatDialogConfirm').click();
    await waitFor(() => q('#csvFormatBuiltinList') !== null);
  }
  // 行の読み込みは握った書き込みの後ろに並ぶため、読み込まずに開ける新規作成を使う
  async function openNewFromMufg(): Promise<void> {
    setValue('csvFormatNewBase', 'mufg');
    btn('csvFormatNew').click();
    await waitFor(() => q('[name="csvFormatSave"]') !== null);
  }

  async function openOtherAndType(): Promise<void> {
    await openNewFromMufg();
    setValue('csvFormatDisplayName', '二つ目の入力');
  }

  async function expectOneMore(expected: Record<string, string>, name: string): Promise<void> {
    const rows = await names();
    const added = Object.keys(rows).filter((id) => !(id in expected));
    expect(added).toHaveLength(1);
    expect(rows).toEqual({ ...expected, [added[0]!]: name });
  }

  function expectOtherUntouched(): void {
    expect(q<HTMLInputElement>('[name="csvFormatDisplayName"]')?.value).toBe('二つ目の入力');
    expect(hasUnsavedChanges()).toBe(true);
    expect(q('#csvFormatOrphaned')).toBeNull();
  }

  async function savedName(): Promise<string | undefined> {
    return (await db.csvFormats.get(CUSTOM_ID))?.definition.displayName;
  }

  afterEach(() => {
    window.scrollTo(0, 0);
  });

  const SAVED_IDS = [1, 2, 3].map((n) => `custom-00000000-0000-4000-8000-00000000000${n}`);

  async function mountThree(): Promise<void> {
    await db.csvFormats.bulkAdd(
      SAVED_IDS.map((id, i) => record(id, { ...SIMPLE, displayName: `自作${i + 1}` }, 10 + i)),
    );
    await waitFor(() => holder.store!.find(SAVED_IDS[2]!) !== undefined);
    await mountRoute();
  }

  async function names(): Promise<Record<string, string>> {
    const rows = await db.csvFormats.toArray();
    return Object.fromEntries(rows.map((r) => [r.id, r.definition.displayName]));
  }

  const THREE = Object.fromEntries(SAVED_IDS.map((id, i) => [id, `自作${i + 1}`]));

  function nameValue(): string | undefined {
    return q<HTMLInputElement>('[name="csvFormatDisplayName"]')?.value;
  }

  async function saveAndDiscard(): Promise<() => Promise<void>> {
    await openEditor('paypay');
    setValue('csvFormatDisplayName', '一つ目');
    const release = holdWrites();
    btn('csvFormatSave').click();
    await discardChanges();
    return release;
  }

  test('保存の後で押した行の読み込みは、後から開いた新規作成を置き換えない', async () => {
    await mountThree();
    const release = await saveAndDiscard();
    btn('csvFormatEdit', SAVED_IDS[0]!).click();
    await openNewFromMufg();
    setValue('csvFormatDisplayName', '別物');
    await release();
    await settle();
    expect(nameValue()).toBe('別物');
    await save();
    await expectOneMore({ ...THREE, 'builtin:paypay': '一つ目' }, '別物');
  });

  test('読み込み中に開いた新規作成を保存しても、保存済みの形式は変わらない', async () => {
    await mountThree();
    const release = holdWrites();
    btn('csvFormatEdit', SAVED_IDS[0]!).click();
    await openNewFromMufg();
    setValue('csvFormatDisplayName', '別物');
    await release();
    await settle();
    expect(nameValue()).toBe('別物');
    await save();
    await expectOneMore(THREE, '別物');
  });

  test('読み込み中に組み込みを押すと、後に押した組み込みだけが開く', async () => {
    await mountThree();
    const release = holdWrites();
    btn('csvFormatEdit', SAVED_IDS[0]!).click();
    btn('csvFormatEdit', 'mufg').click();
    await release();
    await waitFor(() => q('[name="csvFormatSave"]') !== null);
    await settle();
    expect(nameValue()).toBe(BUILTIN_DEFINITIONS.get('mufg')!.displayName);
    await save();
    expect(await names()).toEqual({
      ...THREE,
      'builtin:mufg': BUILTIN_DEFINITIONS.get('mufg')!.displayName,
    });
  });

  test('続けて二つの行を押すと後の行が開き、そのまま保存しても中身は入れ替わらない', async () => {
    await mountThree();
    const release = await saveAndDiscard();
    btn('csvFormatEdit', SAVED_IDS[0]!).click();
    btn('csvFormatEdit', SAVED_IDS[1]!).click();
    await release();
    await waitFor(() => q('[name="csvFormatSave"]') !== null);
    await settle();
    expect(nameValue()).toBe('自作2');
    await save();
    expect(await names()).toEqual({ ...THREE, 'builtin:paypay': '一つ目' });
  });

  test('同じ行を二度押しても一度だけ開き、一覧の位置を保つ', async () => {
    await mountThree();
    window.scrollTo(0, 640);
    const scrollTo = vi.spyOn(window, 'scrollTo');
    const release = holdWrites();
    btn('csvFormatEdit', SAVED_IDS[0]!).click();
    btn('csvFormatEdit', SAVED_IDS[0]!).click();
    await release();
    await waitFor(() => q('[name="csvFormatSave"]') !== null);
    await settle();
    expect(scrollTo.mock.calls).toEqual([[0, 0]]);
    btn('csvFormatDiscard').click();
    await waitFor(() => window.scrollY === 640);
  });
  // 次の 1 回の行の読み込みだけを、開くまで止める
  function holdNextLoad(): { open: () => void; finished: () => Promise<void> } {
    let open = (): void => {};
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const original = db.csvFormats.get.bind(db.csvFormats);
    const get = vi.spyOn(db.csvFormats, 'get').mockImplementationOnce((async (id: string) => {
      await gate;
      return original(id);
    }) as never);
    return {
      open,
      finished: async () => {
        await waitFor(() => get.mock.results[0]?.type === 'return');
        await get.mock.results[0]!.value;
        await settle();
      },
    };
  }

  test('別の形式を開いた後で行が無いと分かっても、失敗の文を出さない', async () => {
    await mountThree();
    const load = holdNextLoad();
    btn('csvFormatEdit', SAVED_IDS[0]!).click();
    await openEditor('mufg');
    setValue('csvFormatDisplayName', '二つ目の入力');
    await db.csvFormats.delete(SAVED_IDS[0]!);
    load.open();
    await load.finished();
    expectOtherUntouched();
    await discardChanges();
    expect(q('[role="alert"]')).toBeNull();
  });

  test('読み込み中に設定がオフになったら、戻しても編集画面は開かない', async () => {
    await mountThree();
    const load = holdNextLoad();
    btn('csvFormatEdit', SAVED_IDS[0]!).click();
    await setSetting('customCsvFormatsEnabled', false);
    await waitFor(() => q('#csvFormatsDisabled') !== null);
    load.open();
    await load.finished();
    await setSetting('customCsvFormatsEnabled', true);
    await waitFor(() => q('#csvFormatBuiltinList') !== null);
    expect(q('[name="csvFormatSave"]')).toBeNull();
  });

  function alertText(): string | null | undefined {
    return q('[role="alert"]')?.textContent;
  }

  function failNext(method: 'put' | 'add'): void {
    vi.spyOn(db.csvFormats, method).mockRejectedValueOnce(new Error('書けない'));
  }

  const WRITE_FAILED = () => m.csv_formats_action_error({ message: '書けない' });

  test.each([
    ['自作', async () => editCustom()],
    [
      '組み込み',
      async () => {
        await mountRoute();
        await openEditor('paypay');
        setValue('csvFormatDisplayName', '遅い保存');
      },
    ],
  ])('%sの保存が破棄の後で失敗したら、一覧に失敗を出し、スクロールしない', async (_, open) => {
    await open();
    failNext('put');
    const release = holdWrites();
    btn('csvFormatSave').click();
    await discardChanges();
    window.scrollTo(0, 100);
    const scrollTo = vi.spyOn(window, 'scrollTo');
    await release();
    await settle();
    expect(alertText()).toBe(WRITE_FAILED());
    expect(c().textContent).not.toContain(m.csv_formats_saved());
    expect(scrollTo).not.toHaveBeenCalled();
    expect(window.scrollY).toBe(100);
  });

  test('新しい形式としての保存が破棄の後で失敗したら、一覧に失敗を出す', async () => {
    await editCustom();
    await db.csvFormats.delete(CUSTOM_ID);
    btn('csvFormatSave').click();
    await waitFor(() => q('[name="csvFormatSaveAsNew"]') !== null);
    failNext('add');
    const release = holdWrites();
    btn('csvFormatSaveAsNew').click();
    await discardChanges();
    await release();
    await settle();
    expect(alertText()).toBe(WRITE_FAILED());
  });

  test('破棄の後で行が消えていたと分かったら、一覧に失敗を出す', async () => {
    await editCustom();
    const release = holdWrites(() => db.csvFormats.delete(CUSTOM_ID));
    btn('csvFormatSave').click();
    await discardChanges();
    await release();
    await settle();
    expect(alertText()).toBe(m.csv_formats_not_found_error());
  });

  test('別の編集画面を開いていれば、前の保存の失敗は出さない', async () => {
    await editCustom();
    failNext('put');
    const release = holdWrites();
    btn('csvFormatSave').click();
    await discardChanges();
    await openOtherAndType();
    await release();
    await settle();
    expectOtherUntouched();
    expect(alertText()).toBeUndefined();
    await discardChanges();
    expect(alertText()).toBeUndefined();
  });

  test('画面を離れた後の失敗は、何もしない', async () => {
    await editCustom();
    failNext('put');
    const release = holdWrites();
    const scrollTo = vi.spyOn(window, 'scrollTo');
    btn('csvFormatSave').click();
    unmountRoute();
    await release();
    await settle();
    expect(scrollTo).not.toHaveBeenCalled();
  });

  async function seedForDialogs(): Promise<void> {
    await db.csvFormats.add(
      record('builtin:paypay', { ...paypay(), displayName: '編集した PayPay' }),
    );
    await db.csvFormats.add(record('custom-broken', { ...SIMPLE, extra: 'x' }));
    await mountThree();
  }

  test.each([
    ['組み込みに戻す確認', () => btn('csvFormatRestore', 'paypay').click()],
    ['削除の確認', () => btn('csvFormatDelete', SAVED_IDS[1]!).click()],
    ['使えない行の削除の確認', () => btn('csvFormatUnusableDelete', 'custom-broken').click()],
    ['読み込みの確認', () => dispatchFile('#csvFormatImport', jsonFile([{ definition: SIMPLE }]))],
  ])('%sを出すと、読み込み中の行は後ろで開かない。取り消せば一覧のまま', async (_, ask) => {
    await seedForDialogs();
    const load = holdNextLoad();
    btn('csvFormatEdit', SAVED_IDS[0]!).click();
    ask();
    flushSync();
    await waitFor(() => dialog() !== null);
    load.open();
    await load.finished();
    expect(q('[name="csvFormatSave"]')).toBeNull();
    dialog()!.querySelector<HTMLButtonElement>('[name$="Cancel"]')!.click();
    flushSync();
    await waitFor(() => dialog() === null);
    await settle();
    expect(q('#csvFormatBuiltinList')).not.toBeNull();
    expect(q('[name="csvFormatSave"]')).toBeNull();
    expect(alertText()).toBeUndefined();
    expect(await db.csvFormats.count()).toBe(5);
  });

  test('読み込むファイルを読んでいる間に終わった行の読み込みも、開かない', async () => {
    await mountThree();
    const load = holdNextLoad();
    btn('csvFormatEdit', SAVED_IDS[0]!).click();
    let read = (_: string): void => {};
    const file = jsonFile([{ definition: SIMPLE }]);
    const text = await file.text();
    vi.spyOn(file, 'text').mockReturnValue(
      new Promise<string>((resolve) => {
        read = resolve;
      }),
    );
    dispatchFile('#csvFormatImport', file);
    load.open();
    await load.finished();
    expect(q('[name="csvFormatSave"]')).toBeNull();
    read(text);
    await waitFor(() => dialog() !== null);
    bodyBtn('csvFormatImportCancel').click();
    await waitFor(() => dialog() === null);
  });

  test('一覧に戻った後で終わると、スクロールせずに保存の通知を出す', async () => {
    await editCustom();
    const release = holdWrites();
    btn('csvFormatSave').click();
    await discardChanges();
    window.scrollTo(0, 100);
    const scrollTo = vi.spyOn(window, 'scrollTo');
    await release();
    await waitFor(() => (c().textContent ?? '').includes(m.csv_formats_saved()));
    await settle();
    expect(scrollTo).not.toHaveBeenCalled();
    expect(window.scrollY).toBe(100);
    expect(await savedName()).toBe('遅い保存');
  });

  test('別の編集画面を開いていれば、入力も未保存の印も残し、通知を出さない', async () => {
    await editCustom();
    const release = holdWrites();
    btn('csvFormatSave').click();
    await discardChanges();
    await openOtherAndType();
    await release();
    await waitForDb(async () => (await savedName()) === '遅い保存');
    await settle();
    expectOtherUntouched();
    await discardChanges();
    expect(c().textContent).not.toContain(m.csv_formats_saved());
  });

  test('新しい形式としての保存が後から終わっても、別の編集画面は変わらない', async () => {
    await editCustom();
    await db.csvFormats.delete(CUSTOM_ID);
    btn('csvFormatSave').click();
    await waitFor(() => q('[name="csvFormatSaveAsNew"]') !== null);
    const release = holdWrites();
    btn('csvFormatSaveAsNew').click();
    await discardChanges();
    await openOtherAndType();
    await release();
    await waitForDb(async () => (await db.csvFormats.count()) === 1);
    await settle();
    expectOtherUntouched();
  });

  test('行が消えていたと後で分かっても、別の編集画面にはその案内を出さない', async () => {
    await editCustom();
    const release = holdWrites(() => db.csvFormats.delete(CUSTOM_ID));
    btn('csvFormatSave').click();
    await discardChanges();
    await openOtherAndType();
    await release();
    await settle();
    expectOtherUntouched();
    expect(q('[name="csvFormatSaveAsNew"]')).toBeNull();
  });

  test('破棄の確認中に保存が終わったら、確認も閉じて元の位置の一覧を操作できる', async () => {
    await db.csvFormats.add(record(CUSTOM_ID, SIMPLE));
    await waitFor(() => holder.store!.find(CUSTOM_ID) !== undefined);
    await mountRoute();
    window.scrollTo(0, 640);
    await openEditor(CUSTOM_ID);
    setValue('csvFormatDisplayName', '遅い保存');
    const release = holdWrites();
    btn('csvFormatSave').click();
    btn('csvFormatDiscard').click();
    flushSync();
    await waitFor(() => dialog() !== null);
    await release();
    await waitFor(() => q('#csvFormatBuiltinList') !== null && dialog() === null);
    await settle();
    expect(window.scrollY).toBe(640);
    expect(document.body.style.overflow).not.toBe('hidden');
    expect(document.body.style.pointerEvents).not.toBe('none');
    expect(c().textContent).toContain(m.csv_formats_saved());
    await openEditor(CUSTOM_ID);
  });

  test('破棄の後に出した削除の確認は、前の保存が終わっても閉じない', async () => {
    await editCustom();
    const release = holdWrites();
    btn('csvFormatSave').click();
    await discardChanges();
    btn('csvFormatDelete', CUSTOM_ID).click();
    flushSync();
    await waitFor(() => dialog() !== null);
    await release();
    await waitFor(() => (c().textContent ?? '').includes(m.csv_formats_saved()));
    await settle();
    expect(dialog()!.textContent).toContain(m.csv_formats_delete_title());
    bodyBtn('csvFormatDialogCancel').click();
    await waitFor(() => dialog() === null);
  });
  // ファイルの中身が届くのを止める
  function slowFile(file: File): { arrive: () => Promise<void>; fail: () => Promise<void> } {
    let resolve = (_: string): void => {};
    let reject = (_: Error): void => {};
    const text = new Promise<string>((ok, ng) => {
      resolve = ok;
      reject = ng;
    });
    const body = file.text();
    vi.spyOn(file, 'text').mockReturnValue(text);
    return {
      arrive: async () => {
        resolve(await body);
        await settle();
      },
      fail: async () => {
        reject(new Error('読めない'));
        await settle();
      },
    };
  }

  const VALID = () => jsonFile([{ definition: SIMPLE }]);

  test.each([
    ['行を開いた', async () => openEditor('mufg')],
    ['新規作成した', async () => openNewFromMufg()],
    [
      '削除の確認を出した',
      async () => {
        btn('csvFormatDelete', SAVED_IDS[0]!).click();
        await waitFor(() => dialog() !== null);
        bodyBtn('csvFormatDialogCancel').click();
        await waitFor(() => dialog() === null);
      },
    ],
  ])('ファイルの読み込み中に%sら、結果も失敗も出さない', async (_, act) => {
    for (const outcome of ['arrive', 'fail'] as const) {
      await mountThree();
      const file = VALID();
      const pending = slowFile(file);
      dispatchFile('#csvFormatImport', file);
      await act();
      await pending[outcome]();
      expect(dialog()).toBeNull();
      expect(alertText()).toBeUndefined();
      unmountRoute();
      await db.csvFormats.clear();
    }
  });

  test('ファイルを続けて選んだら、後のファイルだけを扱う', async () => {
    await mountRoute();
    const first = jsonFile([{ definition: { ...SIMPLE, displayName: '先のファイル' } }]);
    const slow = slowFile(first);
    dispatchFile('#csvFormatImport', first);
    dispatchFile(
      '#csvFormatImport',
      jsonFile([{ definition: { ...SIMPLE, displayName: '後のファイル' } }]),
    );
    await waitFor(() => dialog() !== null);
    await slow.arrive();
    expect(dialog()!.textContent).toContain('後のファイル');
    expect(dialog()!.textContent).not.toContain('先のファイル');
    bodyBtn('csvFormatImportCancel').click();
    await waitFor(() => dialog() === null);
  });

  test('ファイルの読み込み中に設定がオフになったら、戻しても何も出さない', async () => {
    await mountRoute();
    const file = VALID();
    const slow = slowFile(file);
    dispatchFile('#csvFormatImport', file);
    await setSetting('customCsvFormatsEnabled', false);
    await waitFor(() => q('#csvFormatsDisabled') !== null);
    await slow.arrive();
    await setSetting('customCsvFormatsEnabled', true);
    await waitFor(() => q('#csvFormatBuiltinList') !== null);
    expect(dialog()).toBeNull();
    expect(alertText()).toBeUndefined();
  });

  test('ファイルの読み込み中に画面を離れたら、何も出さない', async () => {
    await mountRoute();
    const file = VALID();
    const slow = slowFile(file);
    dispatchFile('#csvFormatImport', file);
    unmountRoute();
    await slow.arrive();
    expect(dialog()).toBeNull();
  });

  const READ_FAILED = () => m.csv_formats_action_error({ message: '読めない' });

  test.each([
    ['保存済みの形式', SAVED_IDS[0]!],
    ['組み込みの形式', 'paypay'],
  ])('%sの行が読めなければ、失敗を一覧に出して何も開かない', async (_, name) => {
    await mountThree();
    vi.spyOn(db.csvFormats, 'get').mockRejectedValueOnce(new Error('読めない'));
    btn('csvFormatEdit', name).click();
    await waitFor(() => q('[role="alert"]') !== null);
    expect(alertText()).toBe(READ_FAILED());
    expect(q('[name="csvFormatSave"]')).toBeNull();
  });

  test('後で別の画面を開いていれば、前の行の読み込みの失敗は出さない', async () => {
    await mountThree();
    let fail = (): void => {};
    const gate = new Promise<never>((_, reject) => {
      fail = () => reject(new Error('読めない'));
    });
    vi.spyOn(db.csvFormats, 'get').mockReturnValueOnce(gate as never);
    btn('csvFormatEdit', SAVED_IDS[0]!).click();
    await openNewFromMufg();
    fail();
    await settle();
    btn('csvFormatDiscard').click();
    await waitFor(() => q('#csvFormatBuiltinList') !== null);
    expect(alertText()).toBeUndefined();
  });
});

describe('組み込みの形式を開くときの行の読み込み', () => {
  const PAYPAY_ROW = 'builtin:paypay';
  // before を済ませて書き込みを握ってから返る
  async function holdWrites(
    before: () => Promise<unknown> = async () => {},
  ): Promise<() => Promise<void>> {
    let started = (): void => {};
    const begun = new Promise<void>((resolve) => {
      started = resolve;
    });
    let open = (): void => {};
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const held = db.transaction('rw', db.csvFormats, async () => {
      await before();
      started();
      await Dexie.waitFor(gate);
    });
    await begun;
    return async () => {
      open();
      await held;
    };
  }

  function nameValue(): string | undefined {
    return q<HTMLInputElement>('[name="csvFormatDisplayName"]')?.value;
  }

  async function savedName(): Promise<string | undefined> {
    return (await db.csvFormats.get(PAYPAY_ROW))?.definition.displayName;
  }

  async function openPaypayAfter(release: () => Promise<void>): Promise<void> {
    btn('csvFormatEdit', 'paypay').click();
    await new Promise((r) => setTimeout(r, 50));
    await release();
    await waitFor(() => q('[name="csvFormatSave"]') !== null);
  }

  test('最初の保存の途中で開き直すと保存した内容が出て、もう一度保存しても戻らない', async () => {
    await mountRoute();
    await openEditor('paypay');
    setValue('csvFormatDisplayName', '一回目の保存');
    const release = await holdWrites();
    btn('csvFormatSave').click();
    btn('csvFormatDiscard').click();
    flushSync();
    await waitFor(() => dialog() !== null);
    bodyBtn('csvFormatDialogConfirm').click();
    await waitFor(() => q('#csvFormatBuiltinList') !== null);
    await openPaypayAfter(release);
    expect(nameValue()).toBe('一回目の保存');
    await save();
    expect(await savedName()).toBe('一回目の保存');
  });

  test('一覧にまだ出ていない別のタブの行も、開くと読み込む', async () => {
    await mountRoute();
    const release = await holdWrites(() =>
      db.csvFormats.add(record(PAYPAY_ROW, { ...paypay(), displayName: '別のタブの保存' })),
    );
    await openPaypayAfter(release);
    expect(nameValue()).toBe('別のタブの保存');
    await save();
    expect(await savedName()).toBe('別のタブの保存');
  });

  test('読めない行は、組み込みの定義を開いて保存で置き換える', async () => {
    await db.csvFormats.add(record(PAYPAY_ROW, { ...paypay(), extra: 'x' }));
    await mountRoute();
    await openEditor('paypay');
    expect(nameValue()).toBe(paypay().displayName);
    expect(q('[role="alert"]')).toBeNull();
    await save();
    expect((await db.csvFormats.get(PAYPAY_ROW))!.definition).toEqual(paypay());
  });

  test('行が別の場所で消えた直後に開くと、組み込みの定義を開く', async () => {
    await db.csvFormats.add(record(PAYPAY_ROW, { ...paypay(), displayName: '編集済み' }));
    await waitFor(() => holder.store!.find('paypay')?.origin === 'edited');
    await mountRoute();
    const release = await holdWrites(() => db.csvFormats.delete(PAYPAY_ROW));
    await openPaypayAfter(release);
    expect(nameValue()).toBe(paypay().displayName);
    expect(q('[role="alert"]')).toBeNull();
  });
});

describe('一覧の結果の文', () => {
  afterEach(() => {
    updateCard.height = 0;
    updateCard.isShown = null;
    analysisToastStack.height = 0;
    analysisToastStack.isShown = null;
  });

  async function duplicated(): Promise<HTMLElement> {
    await db.csvFormats.add(record(CUSTOM_ID, SIMPLE));
    await waitFor(() => holder.store!.find(CUSTOM_ID) !== undefined);
    await mountRoute();
    btn('csvFormatDuplicate', CUSTOM_ID).click();
    await waitFor(() => q('#csvFormatMessages') !== null);
    return q<HTMLElement>('#csvFormatMessages')!;
  }

  function showCard(height: number): void {
    updateCard.height = height;
    updateCard.isShown = () => true;
    flushSync();
  }

  function showToast(height: number): void {
    analysisToastStack.height = height;
    analysisToastStack.isShown = () => true;
    flushSync();
  }

  function bottomOf(box: HTMLElement): string {
    return (box.parentElement!.getAttribute('style') ?? '').replace(/;$/, '');
  }

  test('通知もカードも無ければ下端の余白と safe area だけ空ける', async () => {
    const box = await duplicated();
    expect(bottomOf(box)).toBe('bottom: calc(1rem + env(safe-area-inset-bottom) + 0px)');
  });

  test('更新案内カードだけならカードの高さと間隔のぶん上げる', async () => {
    const box = await duplicated();
    showCard(50);
    expect(bottomOf(box)).toBe('bottom: calc(1rem + env(safe-area-inset-bottom) + 58px)');
  });

  test('解析の通知があれば通知の上に置き、消えれば戻す', async () => {
    const box = await duplicated();
    showToast(70);
    expect(bottomOf(box)).toBe('bottom: 78px');
    analysisToastStack.isShown = () => false;
    flushSync();
    expect(bottomOf(box)).toBe('bottom: calc(1rem + env(safe-area-inset-bottom) + 0px)');
  });

  test('両方あるときは、カードのぶんを含む通知の高さだけを使う', async () => {
    const box = await duplicated();
    showCard(50);
    showToast(128);
    expect(bottomOf(box)).toBe('bottom: 136px');
  });

  test('結果が無ければ何も置かず、通知と失敗の両方があれば一つの入れ物に縦に並べる', async () => {
    await db.csvFormats.add(record(CUSTOM_ID, SIMPLE));
    await waitFor(() => holder.store!.find(CUSTOM_ID) !== undefined);
    await mountRoute();
    expect(q('#csvFormatMessages')).toBeNull();
    expect(q('[role="status"]')).toBeNull();
    saveTextFile.mockRejectedValueOnce(new Error('書き出し失敗'));
    btn('csvFormatDuplicate', CUSTOM_ID).click();
    btn('csvFormatExportAll').click();
    await waitFor(() => q('[role="status"]') !== null && q('[role="alert"]') !== null);
    const box = q<HTMLElement>('#csvFormatMessages')!;
    expect(Array.from(box.children).map((el) => el.getAttribute('role'))).toEqual([
      'status',
      'alert',
    ]);
  });
});

describe('元にする形式の見出し', () => {
  test.each(['ja', 'en', 'zh-TW'] as const)(
    '%s: 見出しが選択欄に結び付き、aria-label は付けない',
    async (locale) => {
      setLocale(locale, { reload: false });
      try {
        await mountRoute();
        const select = q<HTMLSelectElement>('select[name="csvFormatNewBase"]')!;
        const label = Array.from(c().querySelectorAll('label')).find(
          (l) => l.textContent?.trim() === m.csv_formats_new_base(),
        );
        expect(label).toBeDefined();
        expect(select.id).not.toBe('');
        expect(label!.htmlFor).toBe(select.id);
        expect(select.hasAttribute('aria-label')).toBe(false);
      } finally {
        setLocale('ja', { reload: false });
      }
    },
  );
});

function nameInput(): HTMLInputElement {
  return q<HTMLInputElement>('[name="csvFormatDisplayName"]')!;
}

function customIdOf(n: number): string {
  return `custom-00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

async function discardAndConfirm(): Promise<void> {
  btn('csvFormatDiscard').click();
  flushSync();
  await waitFor(() => dialog() !== null);
  bodyBtn('csvFormatDialogConfirm').click();
}

describe('破棄の確認', () => {
  test('未保存の変更があれば確認を出し、取り消せば編集を残し、確定で一覧に戻る', async () => {
    await db.csvFormats.add(record(CUSTOM_ID, SIMPLE));
    await waitFor(() => holder.store!.find(CUSTOM_ID) !== undefined);
    await mountRoute();
    await openEditor(CUSTOM_ID);
    setValue('csvFormatDisplayName', '書きかけ');
    btn('csvFormatDiscard').click();
    flushSync();
    await waitFor(() => dialog() !== null);
    expect(dialog()!.textContent).toContain(m.csv_format_discard_title());
    expect(dialog()!.textContent).toContain(m.csv_format_discard_desc());
    expect(bodyBtn('csvFormatDialogConfirm').textContent).toContain(m.csv_format_discard_confirm());
    bodyBtn('csvFormatDialogCancel').click();
    flushSync();
    await waitFor(() => dialog() === null);
    expect(nameInput().value).toBe('書きかけ');
    expect(hasUnsavedChanges()).toBe(true);
    await discardAndConfirm();
    await waitFor(() => q('#csvFormatBuiltinList') !== null);
    expect(hasUnsavedChanges()).toBe(false);
    expect((await db.csvFormats.get(CUSTOM_ID))!.definition.displayName).toBe(SIMPLE.displayName);
  });

  test('変更が無ければ確認を出さずにすぐ一覧に戻る', async () => {
    await db.csvFormats.add(record(CUSTOM_ID, SIMPLE));
    await waitFor(() => holder.store!.find(CUSTOM_ID) !== undefined);
    await mountRoute();
    await openEditor(CUSTOM_ID);
    btn('csvFormatDiscard').click();
    flushSync();
    expect(dialog()).toBeNull();
    await waitFor(() => q('#csvFormatBuiltinList') !== null);
  });

  test('設定がオフになって編集を残している間も、変更があれば確認を出す', async () => {
    await db.csvFormats.add(record(CUSTOM_ID, SIMPLE));
    await waitFor(() => holder.store!.find(CUSTOM_ID) !== undefined);
    await mountRoute();
    await openEditor(CUSTOM_ID);
    setValue('csvFormatDisplayName', '編集中');
    await setSetting('customCsvFormatsEnabled', false);
    await waitFor(() => q('#csvFormatsKeptWhileOff') !== null);
    btn('csvFormatDiscard').click();
    flushSync();
    await waitFor(() => dialog() !== null);
    expect(q('#csvFormatsKeptWhileOff')).not.toBeNull();
    await discardAndConfirm();
    await waitFor(() => q('#csvFormatsDisabled') !== null);
  });

  test('行が別の場所で消えた状態でも、変更があれば確認を出し、変更が無ければすぐ戻る', async () => {
    await db.csvFormats.add(record(CUSTOM_ID, SIMPLE));
    await waitFor(() => holder.store!.find(CUSTOM_ID) !== undefined);
    await mountRoute();
    await openEditor(CUSTOM_ID);
    setValue('csvFormatDisplayName', '消えた形式の続き');
    await db.csvFormats.delete(CUSTOM_ID);
    btn('csvFormatSave').click();
    await waitFor(() => q('[name="csvFormatSaveAsNew"]') !== null);
    btn('csvFormatDiscard').click();
    flushSync();
    await waitFor(() => dialog() !== null);
    bodyBtn('csvFormatDialogCancel').click();
    flushSync();
    await waitFor(() => dialog() === null);
    setValue('csvFormatDisplayName', SIMPLE.displayName);
    expect(hasUnsavedChanges()).toBe(false);
    btn('csvFormatDiscard').click();
    flushSync();
    expect(dialog()).toBeNull();
    await waitFor(() => q('#csvFormatBuiltinList') !== null);
  });
});

describe('新しい形式として保存', () => {
  test('行が消えたあとに名前を直して押すと、直した名前で保存する', async () => {
    await db.csvFormats.add(record(CUSTOM_ID, SIMPLE));
    await waitFor(() => holder.store!.find(CUSTOM_ID) !== undefined);
    await mountRoute();
    await openEditor(CUSTOM_ID);
    setValue('csvFormatDisplayName', '保存に失敗した時の名前');
    await db.csvFormats.delete(CUSTOM_ID);
    btn('csvFormatSave').click();
    await waitFor(() => q('[name="csvFormatSaveAsNew"]') !== null);
    setValue('csvFormatDisplayName', '直したあとの名前');
    btn('csvFormatSaveAsNew').click();
    await waitFor(() => q('#csvFormatBuiltinList') !== null);
    const rows = await db.csvFormats.toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.definition.displayName).toBe('直したあとの名前');
  });

  test('入力に問題があるあいだは押せず、直すと押せる', async () => {
    await db.csvFormats.add(record(CUSTOM_ID, SIMPLE));
    await waitFor(() => holder.store!.find(CUSTOM_ID) !== undefined);
    await mountRoute();
    await openEditor(CUSTOM_ID);
    await db.csvFormats.delete(CUSTOM_ID);
    btn('csvFormatSave').click();
    await waitFor(() => q('[name="csvFormatSaveAsNew"]') !== null);
    setValue('csvFormatDate', '');
    expect(btn('csvFormatSaveAsNew').disabled).toBe(true);
    btn('csvFormatSaveAsNew').click();
    flushSync();
    expect(await db.csvFormats.count()).toBe(0);
    setValue('csvFormatDate', '日付');
    expect(btn('csvFormatSaveAsNew').disabled).toBe(false);
  });

  test('上限で保存できないときは、フォームの中に理由を出して編集を残す', async () => {
    await db.csvFormats.add(record(CUSTOM_ID, SIMPLE));
    await waitFor(() => holder.store!.find(CUSTOM_ID) !== undefined);
    await mountRoute();
    await openEditor(CUSTOM_ID);
    await db.csvFormats.delete(CUSTOM_ID);
    await db.csvFormats.bulkAdd(
      Array.from({ length: MAX_CSV_FORMATS }, (_, i) =>
        record(customIdOf(i + 10), { ...SIMPLE, displayName: `枠${i}` }),
      ),
    );
    btn('csvFormatSave').click();
    await waitFor(() => q('[name="csvFormatSaveAsNew"]') !== null);
    btn('csvFormatSaveAsNew').click();
    await waitFor(() =>
      (c().textContent ?? '').includes(m.csv_formats_limit_error({ max: MAX_CSV_FORMATS })),
    );
    expect(q('[name="csvFormatSave"]')).not.toBeNull();
    expect(await db.csvFormats.count()).toBe(MAX_CSV_FORMATS);
  });
});

describe('名前の重なりの注意', () => {
  test('ほかの自作と同じ名前を入れると、組み込みとは別の注意を出す。自分の名前では出さない', async () => {
    await db.csvFormats.bulkAdd([
      record(CUSTOM_ID, SIMPLE),
      record(customIdOf(2), { ...SIMPLE, displayName: 'もう 1 つの銀行' }),
    ]);
    await waitFor(() => holder.store!.stored.filter((f) => f.origin === 'custom').length === 2);
    await mountRoute();
    await openEditor(CUSTOM_ID);
    expect(c().textContent).not.toContain(m.csv_format_collision_custom_warning());
    setValue('csvFormatDisplayName', 'もう１つの銀行');
    expect(c().textContent).toContain(m.csv_format_collision_custom_warning());
    expect(c().textContent).not.toContain(m.csv_format_collision_warning());
    setValue('csvFormatDisplayName', SIMPLE.displayName);
    expect(c().textContent).not.toContain(m.csv_format_collision_custom_warning());
  });

  test('新規作成で既存の自作と同じ名前を入れると注意を出す', async () => {
    await db.csvFormats.add(record(CUSTOM_ID, SIMPLE));
    await waitFor(() => holder.store!.find(CUSTOM_ID) !== undefined);
    await mountRoute();
    btn('csvFormatNew').click();
    await waitFor(() => q('[name="csvFormatSave"]') !== null);
    setValue('csvFormatDisplayName', SIMPLE.displayName);
    expect(c().textContent).toContain(m.csv_format_collision_custom_warning());
  });

  test('同じ形式を 2 回複製すると、できた 2 件のどちらを開いても注意を出す', async () => {
    await db.csvFormats.add(record(CUSTOM_ID, SIMPLE));
    await waitFor(() => holder.store!.find(CUSTOM_ID) !== undefined);
    await mountRoute();
    btn('csvFormatDuplicate', CUSTOM_ID).click();
    await waitFor(() => holder.store!.stored.filter((f) => f.origin === 'custom').length === 2);
    btn('csvFormatDuplicate', CUSTOM_ID).click();
    await waitFor(() => holder.store!.stored.filter((f) => f.origin === 'custom').length === 3);
    const copies = holder.store!.stored.filter(
      (f) => f.origin === 'custom' && f.recordId !== CUSTOM_ID,
    );
    expect(copies).toHaveLength(2);
    expect(copies[0]!.parser.displayName).toBe(copies[1]!.parser.displayName);
    await openEditor(copies[0]!.parser.name);
    expect(c().textContent).toContain(m.csv_format_collision_custom_warning());
  });

  test('読み込みの確認で、すでにある自作と同じ名前・ファイル内で同じ名前の項目に印を付ける', async () => {
    await db.csvFormats.add(record(CUSTOM_ID, SIMPLE));
    await waitFor(() => holder.store!.find(CUSTOM_ID) !== undefined);
    await mountRoute();
    dispatchFile(
      '#csvFormatImport',
      jsonFile([
        { definition: { ...SIMPLE, displayName: SIMPLE.displayName } },
        { definition: { ...SIMPLE, displayName: '新しい名前' } },
        { definition: { ...SIMPLE, displayName: '新しい　名前' } },
        { definition: { ...SIMPLE, displayName: '別の名前' } },
      ]),
    );
    await waitFor(() => dialog() !== null);
    const items = Array.from(
      document.body.querySelectorAll<HTMLElement>('[data-testid="csv-format-import-entries"] li'),
    );
    expect(items.map((li) => li.dataset.duplicate)).toEqual(['true', 'true', 'true', 'false']);
    expect(items[0]!.textContent).toContain(m.csv_formats_import_duplicate());
    expect(items[3]!.textContent).not.toContain(m.csv_formats_import_duplicate());
    expect(items.map((li) => li.dataset.collision)).toEqual(['false', 'false', 'false', 'false']);
    bodyBtn('csvFormatImportCancel').click();
    flushSync();
    await waitFor(() => dialog() === null);
  });

  test('設定が別の場所でオフになって編集を残している間も、編集済みの組み込みの名前との重なりを出す', async () => {
    await db.csvFormats.bulkAdd([
      record('builtin:paypay', { ...paypay(), displayName: '編集後の名前' }),
      record(CUSTOM_ID, SIMPLE),
    ]);
    await waitFor(() => holder.store!.find(CUSTOM_ID) !== undefined);
    await mountRoute();
    await openEditor(CUSTOM_ID);
    setValue('csvFormatDisplayName', '編集後の名前');
    expect(c().textContent).toContain(m.csv_format_collision_warning());
    await setSetting('customCsvFormatsEnabled', false);
    await waitFor(() => q('#csvFormatsKeptWhileOff') !== null);
    expect(c().textContent).toContain(m.csv_format_collision_warning());
  });

  test('似た形の別の文字で、ほかの自作と同じに見える名前に注意を出す', async () => {
    await db.csvFormats.bulkAdd([
      record(CUSTOM_ID, { ...SIMPLE, displayName: '自作のカード' }),
      record(customIdOf(2), { ...SIMPLE, displayName: '自作の\u529bード' }),
    ]);
    await waitFor(() => holder.store!.stored.filter((f) => f.origin === 'custom').length === 2);
    await mountRoute();
    await openEditor(customIdOf(2));
    expect(c().textContent).toContain(m.csv_format_collision_custom_warning());
    expect(c().textContent).not.toContain(m.csv_format_collision_warning());
  });

  test('編集した組み込みの名前と似た形の名前にも、組み込みとの重なりの注意を出す', async () => {
    await db.csvFormats.add(record('builtin:paypay', { ...paypay(), displayName: '自分のPayPay' }));
    await waitFor(() => holder.store!.find('paypay')?.origin === 'edited');
    await mountRoute();
    btn('csvFormatNew').click();
    await waitFor(() => q('[name="csvFormatSave"]') !== null);
    setValue('csvFormatDisplayName', '自分のP\u0430yPay');
    expect(c().textContent).toContain(m.csv_format_collision_warning());
    setValue('csvFormatDisplayName', '自分の楽天');
    expect(c().textContent).not.toContain(m.csv_format_collision_warning());
  });

  test('読み込みの確認で、似た形の文字で組み込みや他の項目と同じに見える項目に印を付ける', async () => {
    await mountRoute();
    dispatchFile(
      '#csvFormatImport',
      jsonFile([
        { definition: { ...SIMPLE, displayName: 'JCB\u529bード' } },
        { definition: { ...SIMPLE, displayName: '\u0420ay銀行' } },
        { definition: { ...SIMPLE, displayName: 'Pay銀行' } },
        { definition: { ...SIMPLE, displayName: '別の名前' } },
      ]),
    );
    await waitFor(() => dialog() !== null);
    const items = Array.from(
      document.body.querySelectorAll<HTMLElement>('[data-testid="csv-format-import-entries"] li'),
    );
    expect(items.map((li) => li.dataset.collision)).toEqual(['true', 'false', 'false', 'false']);
    expect(items[0]!.textContent).toContain(m.csv_formats_import_collision());
    expect(items.map((li) => li.dataset.duplicate)).toEqual(['false', 'true', 'true', 'false']);
    expect(items[1]!.textContent).toContain(m.csv_formats_import_duplicate());
    expect(items[3]!.textContent).not.toContain(m.csv_formats_import_collision());
    expect(items[3]!.textContent).not.toContain(m.csv_formats_import_duplicate());
    bodyBtn('csvFormatImportCancel').click();
    flushSync();
    await waitFor(() => dialog() === null);
  });

  test('組み込みを元に新規作成すると、名前に（コピー）が付き、重なりの注意は出ない', async () => {
    await mountRoute();
    setValue('csvFormatNewBase', 'paypay');
    btn('csvFormatNew').click();
    await waitFor(() => q('[name="csvFormatSave"]') !== null);
    expect(nameInput().value.endsWith(m.csv_formats_copy_suffix())).toBe(true);
    expect(c().textContent).not.toContain(m.csv_format_collision_warning());
    expect(c().textContent).not.toContain(m.csv_format_collision_custom_warning());
    expect(hasUnsavedChanges()).toBe(false);
  });
});

describe('設定がオフの間の保存の通知', () => {
  test('オフのまま保存すると保存の通知を出し、あとでオンにしたときは古い通知を残さない', async () => {
    await db.csvFormats.add(record(CUSTOM_ID, SIMPLE));
    await waitFor(() => holder.store!.find(CUSTOM_ID) !== undefined);
    await mountRoute();
    await openEditor(CUSTOM_ID);
    setValue('csvFormatDisplayName', 'オフの間に保存');
    await setSetting('customCsvFormatsEnabled', false);
    await waitFor(() => q('#csvFormatsKeptWhileOff') !== null);
    btn('csvFormatSave').click();
    await waitFor(() => q('#csvFormatsDisabled') !== null);
    expect(c().textContent).toContain(m.csv_formats_saved());
    expect((await db.csvFormats.get(CUSTOM_ID))!.definition.displayName).toBe('オフの間に保存');
    await setSetting('customCsvFormatsEnabled', true);
    await waitFor(() => q('#csvFormatBuiltinList') !== null);
    expect(c().textContent).not.toContain(m.csv_formats_saved());
  });

  test('設定が切り替わったら、一覧に出ていた通知も消える', async () => {
    await db.csvFormats.add(record(CUSTOM_ID, SIMPLE));
    await waitFor(() => holder.store!.find(CUSTOM_ID) !== undefined);
    await mountRoute();
    btn('csvFormatDuplicate', CUSTOM_ID).click();
    await waitFor(() => (c().textContent ?? '').includes(m.csv_formats_duplicated()));
    await setSetting('customCsvFormatsEnabled', false);
    await waitFor(() => q('#csvFormatsDisabled') !== null);
    await setSetting('customCsvFormatsEnabled', true);
    await waitFor(() => q('#csvFormatBuiltinList') !== null);
    expect(c().textContent).not.toContain(m.csv_formats_duplicated());
  });
});

describe('使えない保存済みの形式', () => {
  async function seedWithInvalid(valid: number, invalid: number): Promise<void> {
    const rows: CsvFormatRecord[] = [];
    for (let i = 0; i < valid + invalid; i++) {
      const bad = i < invalid;
      rows.push(
        record(customIdOf(i), {
          ...SIMPLE,
          displayName: bad ? ` 壊れた${i}` : `使える${i}`,
        }),
      );
    }
    await db.csvFormats.bulkAdd(rows);
  }

  test('一覧に出ない行の件数と名前と削除を出し、削除すると枠が空いて複製できる', async () => {
    await seedWithInvalid(MAX_CSV_FORMATS - 3, 3);
    await waitFor(() => holder.store!.unusable.length === 3);
    await mountRoute();
    expect(c().querySelectorAll('#csvFormatCustomList > li')).toHaveLength(MAX_CSV_FORMATS - 3);
    expect(c().querySelectorAll('#csvFormatUnusableList > li')).toHaveLength(3);
    expect(q('#csvFormatUnusable')!.textContent).toContain(
      m.csv_formats_unusable_notice({ count: 3, max: MAX_CSV_FORMATS }),
    );
    expect(q('#csvFormatUnusableList')!.textContent).toContain('壊れた0');

    btn('csvFormatDuplicate', customIdOf(10)).click();
    await waitFor(() => q('[role="alert"]') !== null);
    expect(q('[role="alert"]')!.textContent).toContain(
      m.csv_formats_limit_error({ max: MAX_CSV_FORMATS }),
    );

    btn('csvFormatUnusableDelete', customIdOf(0)).click();
    flushSync();
    await waitFor(() => dialog() !== null);
    expect(dialog()!.textContent).toContain(m.csv_formats_delete_desc({ name: ' 壊れた0' }));
    bodyBtn('csvFormatDialogConfirm').click();
    await waitForDb(async () => (await db.csvFormats.count()) === MAX_CSV_FORMATS - 1);
    await waitFor(() => c().querySelectorAll('#csvFormatUnusableList > li').length === 2);

    btn('csvFormatDuplicate', customIdOf(10)).click();
    await waitForDb(async () => (await db.csvFormats.count()) === MAX_CSV_FORMATS);
  });

  test('id が数値の行も一覧に出て、その行を削除できる', async () => {
    await db
      .table('csvFormats')
      .bulkAdd([
        { id: 42, definition: { ...SIMPLE, displayName: '数値の id' }, createdAt: 1, updatedAt: 1 },
        record(CUSTOM_ID, SIMPLE),
      ]);
    await waitFor(() => holder.store!.unusable.length === 1);
    await mountRoute();
    expect(q('#csvFormatUnusableList')!.textContent).toContain('数値の id');
    expect(c().querySelectorAll('#csvFormatUnusableList > li')).toHaveLength(1);

    btn('csvFormatUnusableDelete', '42').click();
    flushSync();
    await waitFor(() => dialog() !== null);
    expect(dialog()!.textContent).toContain(m.csv_formats_delete_desc({ name: '数値の id' }));
    bodyBtn('csvFormatDialogConfirm').click();
    await waitForDb(async () => (await db.csvFormats.count()) === 1);
    await waitFor(() => q('#csvFormatUnusable') === null);
    expect(await db.csvFormats.get(CUSTOM_ID)).toBeDefined();
  });

  test('行そのものに __proto__ がある行は、自作の一覧ではなく使えない行に出る', async () => {
    const withProto = JSON.parse(
      JSON.stringify(record(CUSTOM_ID, { ...SIMPLE, displayName: '手で足した行' })).replace(
        '{',
        '{"__proto__":{"x":1},',
      ),
    ) as CsvFormatRecord;
    await db.csvFormats.add(withProto);
    await waitFor(() => holder.store!.unusable.length === 1);
    await mountRoute();
    expect(row(CUSTOM_ID)).toBeNull();
    expect(q('#csvFormatCustomList')).toBeNull();
    expect(q('#csvFormatUnusableList')!.textContent).toContain('手で足した行');
    btn('csvFormatUnusableDelete', CUSTOM_ID).click();
    flushSync();
    await waitFor(() => dialog() !== null);
    bodyBtn('csvFormatDialogConfirm').click();
    await waitForDb(async () => (await db.csvFormats.count()) === 0);
  });

  test('使えない行が無ければ、この欄は出さない', async () => {
    await db.csvFormats.add(record(CUSTOM_ID, SIMPLE));
    await waitFor(() => holder.store!.find(CUSTOM_ID) !== undefined);
    await mountRoute();
    expect(q('#csvFormatUnusable')).toBeNull();
  });

  test('定義の名前が読めない行も、IDで削除できる。名前の制御文字は置き換えて出す', async () => {
    await db.csvFormats.bulkAdd([
      record(customIdOf(1), { ...SIMPLE, displayName: `a${RLO}b`, schemaVersion: 2 }),
      record(customIdOf(2), 'broken'),
    ]);
    await waitFor(() => holder.store!.unusable.length === 2);
    await mountRoute();
    const text = q('#csvFormatUnusableList')!.textContent ?? '';
    expect(text).toContain('a\ufffdb');
    expect(text).not.toContain(RLO);
    expect(text).toContain(m.csv_formats_unusable_unnamed());
    btn('csvFormatUnusableDelete', customIdOf(2)).click();
    flushSync();
    await waitFor(() => dialog() !== null);
    bodyBtn('csvFormatDialogConfirm').click();
    await waitForDb(async () => (await db.csvFormats.count()) === 1);
  });
});
