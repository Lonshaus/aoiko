import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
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
    expect(q<HTMLInputElement>('[name="csvFormatDisplayName"]')!.value).toBe(paypay().displayName);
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

  test('欄の問題は従来どおりその場所を出す', async () => {
    await mountRoute();
    dispatchFile('#csvFormatImport', jsonFile([{ definition: { ...SIMPLE, displayName: '' } }]));
    await waitFor(() => q('[role="alert"]') !== null);
    expect(q('[role="alert"]')!.textContent).toBe(
      m.csv_formats_import_invalid_entry({ index: 1, path: 'displayName' }),
    );
    expect(m.csv_formats_import_invalid_entry_shape({ index: 3 })).toBe(
      '3 件目は CSV 形式の定義ではないため、何も読み込みませんでした。',
    );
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
