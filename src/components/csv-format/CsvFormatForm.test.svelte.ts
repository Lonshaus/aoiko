import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { db } from '../../db/db';
import { parseCsv } from '../../lib/csv';
import { formatBytesOverLimit, MAX_CSV_BYTES } from '../../lib/file-limit';
import { hasUnsavedChanges } from '../../router.svelte';
import { m } from '../../paraglide/messages';
import { BUILTIN_DEFINITIONS } from '../../parsers';
import type { ParserDefinition } from '../../parsers/_declarative/types';
import { DEFINITION_LIMITS as L } from '../../parsers/_declarative/validate';
import { ACCOUNTS_2026 } from '../../tax-schema/2026';
import { loadSkeleton, type Skeleton } from '../../lib/confusables';

vi.mock('../../lib/csv', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/csv')>();
  return { ...actual, parseCsv: vi.fn(actual.parseCsv) };
});

const { default: CsvFormatForm } = await import('./CsvFormatForm.svelte');
const { ledger } = await import('../../stores/ledger.svelte');

const SIMPLE: ParserDefinition = {
  schemaVersion: 1,
  displayName: '見本の銀行',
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

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('waitFor タイムアウト');
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}
// 偽のタイマーを使う間は setTimeout で待てないので、マイクロタスクだけを回す。
async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 20; i++) {
    await Promise.resolve();
  }
  flushSync();
}

let container: HTMLElement | undefined;
let instance: Record<string, unknown> | undefined;
let onsave: ReturnType<typeof vi.fn<(d: ParserDefinition) => Promise<string | null>>>;
let ondiscard: ReturnType<typeof vi.fn<() => void>>;
let onsaveasnew: ReturnType<typeof vi.fn<(d: ParserDefinition) => Promise<string | null>>>;

function c(): HTMLElement {
  return container as HTMLElement;
}

function field<T extends HTMLElement = HTMLInputElement>(name: string): T {
  const el = c().querySelector<T>(`[name="${name}"]`);
  if (el === null) {
    throw new Error(`欄が見つからない: ${name}`);
  }
  return el;
}

function has(name: string): boolean {
  return c().querySelector(`[name="${name}"]`) !== null;
}

function button(name: string): HTMLButtonElement {
  return field<HTMLButtonElement>(name);
}

function pick(name: string, value: string): void {
  const radio = c().querySelector<HTMLInputElement>(
    `input[type="radio"][name="${name}"][value="${value}"]`,
  );
  if (radio === null) {
    throw new Error(`選択肢が見つからない: ${name}=${value}`);
  }
  radio.click();
  flushSync();
}

function setValue(name: string, value: string): void {
  const el = field<HTMLInputElement | HTMLSelectElement>(name);
  el.value = value;
  el.dispatchEvent(
    new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }),
  );
  flushSync();
}
// AccountSelect は bind:value を使う。happy-dom は option の :checked を判定できないため、読み取りだけ差し替える。
function pickAccount(code: string): void {
  const select = field<HTMLSelectElement>('csvFormatAccountCode');
  select.dispatchEvent(new FocusEvent('focus'));
  flushSync();
  const option = Array.from(select.options).find((o) => o.value === code)!;
  option.selected = true;
  const query = select.querySelector.bind(select);
  select.querySelector = ((selector: string) =>
    selector === ':checked' ? option : query(selector)) as typeof select.querySelector;
  select.dispatchEvent(new Event('change', { bubbles: true }));
  flushSync();
}

function count(prefix: string): number {
  return c().querySelectorAll(`input[name^="${prefix}-"]`).length;
}

function mountForm(
  initial: ParserDefinition | null,
  custom = true,
  extra: { otherCustomNames?: string[]; withSaveAsNew?: boolean; skeleton?: Skeleton } = {},
): void {
  container = document.createElement('div');
  document.body.appendChild(container);
  instance = mount(CsvFormatForm, {
    target: container,
    props: {
      initial,
      editing: initial !== null,
      custom,
      builtinDisplayNames: [...BUILTIN_DEFINITIONS.values()].map((d) => d.displayName),
      otherCustomNames: extra.otherCustomNames ?? [],
      skeleton: extra.skeleton ?? null,
      onsave,
      ...(extra.withSaveAsNew ? { onsaveasnew } : {}),
      ondiscard,
    },
  });
  flushSync();
}

function dispatchFile(file: File): void {
  const input = c().querySelector<HTMLInputElement>('#csvFormatSample input[type="file"]')!;
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input.dispatchEvent(new Event('change', { bubbles: true }));
  flushSync();
}

function sampleCsv(rows: number): string {
  const lines = ['日付,内容,金額'];
  for (let i = 1; i <= rows; i++) {
    lines.push(`2026/04/${String(i).padStart(2, '0')},店${i},${i * 100}`);
  }
  return lines.join('\n');
}

beforeEach(async () => {
  await db.delete();
  await db.open();
  await db.accounts.bulkAdd(ACCOUNTS_2026);
  // ledger の liveQuery は db.delete() を挟むと止まることがあるため、科目は読み取りを差し替えて渡す。
  vi.spyOn(ledger, 'accounts', 'get').mockReturnValue(
    ACCOUNTS_2026.filter((a) => a.isActive !== false),
  );
  vi.spyOn(ledger, 'selectableAccounts', 'get').mockReturnValue(
    ACCOUNTS_2026.filter((a) => a.isActive !== false),
  );
  vi.spyOn(ledger, 'allAccounts', 'get').mockReturnValue(ACCOUNTS_2026);
  onsave = vi.fn(async () => null);
  ondiscard = vi.fn();
  onsaveasnew = vi.fn(async () => null);
});

afterEach(async () => {
  vi.useRealTimers();
  if (instance !== undefined) {
    unmount(instance);
    instance = undefined;
  }
  container?.remove();
  container = undefined;
  vi.restoreAllMocks();
  await db.delete();
});

describe('行を増減する欄', () => {
  const groups = [
    { label: '必須の列名', prefix: 'csvFormatRequiredColumn', min: 1, max: L.requiredColumnsMax },
    { label: '空として扱う値', prefix: 'csvFormatEmptyValue', min: 0, max: L.emptyValuesMax },
    { label: '摘要の列', prefix: 'csvFormatDescription', min: 1, max: L.descriptionMax },
  ];
  for (const g of groups) {
    test(`${g.label}：上限で追加、下限で削除が押せない`, () => {
      mountForm(null);
      while (!button(`${g.prefix}Add`).disabled) {
        button(`${g.prefix}Add`).click();
        flushSync();
      }
      expect(count(g.prefix)).toBe(g.max);
      while (count(g.prefix) > g.min) {
        const removes = c().querySelectorAll<HTMLButtonElement>(`button[name="${g.prefix}Remove"]`);
        expect(removes[0]!.disabled).toBe(false);
        removes[0]!.click();
        flushSync();
      }
      expect(count(g.prefix)).toBe(g.min);
      for (const remove of c().querySelectorAll<HTMLButtonElement>(
        `button[name="${g.prefix}Remove"]`,
      )) {
        expect(remove.disabled).toBe(true);
      }
      expect(button(`${g.prefix}Add`).disabled).toBe(false);
    });
  }

  test('列の名前（ヘッダーなし）：1〜200 件', () => {
    mountForm(null);
    pick('csvFormatHeaderMode', 'none');
    expect(count('csvFormatColumnName')).toBe(1);
    expect(
      c().querySelector<HTMLButtonElement>('button[name="csvFormatColumnNameRemove"]')!.disabled,
    ).toBe(true);
    while (!button('csvFormatColumnNameAdd').disabled) {
      button('csvFormatColumnNameAdd').click();
      flushSync();
    }
    expect(count('csvFormatColumnName')).toBe(L.columnsMax);
  });

  test('金額の列：1〜3 件', () => {
    mountForm(null);
    const sources = () =>
      c().querySelectorAll('input[name^="csvFormatAmountSource-"][name$="-column"]').length;
    expect(button('csvFormatAmountSourceRemove').disabled).toBe(true);
    while (!button('csvFormatAmountSourceAdd').disabled) {
      button('csvFormatAmountSourceAdd').click();
      flushSync();
    }
    expect(sources()).toBe(L.sourcesMax);
    for (let i = 0; i < L.sourcesMax - 1; i++) {
      button('csvFormatAmountSourceRemove').click();
      flushSync();
    }
    expect(sources()).toBe(1);
    expect(button('csvFormatAmountSourceRemove').disabled).toBe(true);
  });

  test('入金を読む語：1〜20 件', () => {
    mountForm(null);
    pick('csvFormatAmountMode', 'split');
    field('csvFormatInOnlyWhenEnabled').click();
    flushSync();
    expect(count('csvFormatInOnlyWhenKeyword')).toBe(1);
    expect(button('csvFormatInOnlyWhenKeywordRemove').disabled).toBe(true);
    while (!button('csvFormatInOnlyWhenKeywordAdd').disabled) {
      button('csvFormatInOnlyWhenKeywordAdd').click();
      flushSync();
    }
    expect(count('csvFormatInOnlyWhenKeyword')).toBe(L.containsAnyMax);
  });

  test('メモ：0〜10 件、各メモの除外値は 0〜50 件', () => {
    mountForm(null);
    expect(has('csvFormatMemoPartRemove')).toBe(false);
    while (!button('csvFormatMemoPartAdd').disabled) {
      button('csvFormatMemoPartAdd').click();
      flushSync();
    }
    expect(c().querySelectorAll('input[name$="-column"][name^="csvFormatMemo-"]')).toHaveLength(
      L.memoPartsMax,
    );
    expect(button('csvFormatMemo-0-excludeAdd').disabled).toBe(false);
    while (!button('csvFormatMemo-0-excludeAdd').disabled) {
      button('csvFormatMemo-0-excludeAdd').click();
      flushSync();
    }
    expect(count('csvFormatMemo-0-exclude')).toBe(L.excludeMax);
    while (has('csvFormatMemoPartRemove')) {
      button('csvFormatMemoPartRemove').click();
      flushSync();
    }
    expect(has('csvFormatMemo-0-column')).toBe(false);
  });
});

describe('入力の検証と保存', () => {
  test('空の形式は欄ごとに問題を出し、保存できない。直すと保存でき、勘定科目は選んだ値になる', async () => {
    mountForm(null);
    expect(button('csvFormatSave').disabled).toBe(true);
    expect(c().textContent).toContain(
      m.csv_format_problem_length({ min: 1, max: L.displayNameMax }),
    );
    expect(c().textContent).toContain(m.csv_format_problem_account());
    setValue('csvFormatDisplayName', '自作の銀行');
    setValue('csvFormatRequiredColumn-0', '日付');
    button('csvFormatRequiredColumnAdd').click();
    flushSync();
    setValue('csvFormatRequiredColumn-1', '金額');
    setValue('csvFormatDate', '日付');
    setValue('csvFormatDescription-0', '摘要');
    setValue('csvFormatAmountSource-0-column', '金額');
    expect(button('csvFormatSave').disabled).toBe(true);
    pickAccount('1130');
    expect(button('csvFormatSave').disabled).toBe(false);

    setValue('csvFormatDate', 'どこにも無い列');
    expect(c().textContent).toContain(m.csv_format_problem_date_not_required());
    expect(button('csvFormatSave').disabled).toBe(true);
    setValue('csvFormatDate', '日付');

    button('csvFormatSave').click();
    await waitFor(() => onsave.mock.calls.length === 1);
    const saved = onsave.mock.calls[0]![0];
    expect(saved.accountCode).toBe('1130');
    expect(saved).toEqual({
      schemaVersion: 1,
      displayName: '自作の銀行',
      accountCode: '1130',
      encoding: 'utf-8',
      header: { mode: 'firstRow', requiredColumns: ['日付', '金額'] },
      emptyValues: [],
      date: '日付',
      rowFilter: 'dateNotEmpty',
      description: ['摘要'],
      amount: { mode: 'signed', sources: [{ column: '金額', defaultSide: 'credit' }] },
      memo: { parts: [], separator: ' / ' },
    });
  });

  test('書式に {value} が無いと問題を出す', () => {
    mountForm(SIMPLE);
    button('csvFormatMemoPartAdd').click();
    flushSync();
    setValue('csvFormatMemo-0-column', '内容');
    setValue('csvFormatMemo-0-template', '値なし');
    expect(c().textContent).toContain(m.csv_format_problem_template({ placeholder: '{value}' }));
    expect(button('csvFormatSave').disabled).toBe(true);
    setValue('csvFormatMemo-0-template', '[{value}]');
    expect(button('csvFormatSave').disabled).toBe(false);
  });

  test('組み込みと同じ名前（NFKC で同じ）の自作には注意を出し、それでも保存できる', async () => {
    mountForm(SIMPLE);
    expect(c().textContent).not.toContain(m.csv_format_collision_warning());
    setValue('csvFormatDisplayName', 'PayPay(クレジット決済)');
    expect(c().textContent).toContain(m.csv_format_collision_warning());
    expect(button('csvFormatSave').disabled).toBe(false);
    button('csvFormatSave').click();
    await waitFor(() => onsave.mock.calls.length === 1);
    expect(onsave.mock.calls[0]![0].displayName).toBe('PayPay(クレジット決済)');
  });

  test('組み込みの編集では同じ名前でも注意を出さない', () => {
    mountForm(BUILTIN_DEFINITIONS.get('paypay')!, false);
    expect(c().textContent).not.toContain(m.csv_format_collision_warning());
  });

  test('すでにある自作の形式と同じ名前（NFKC で同じ）には、組み込みとは別の文で注意を出す', () => {
    mountForm(SIMPLE, true, { otherCustomNames: ['ＭＹ　銀行', '別の形式'] });
    expect(c().textContent).not.toContain(m.csv_format_collision_custom_warning());
    setValue('csvFormatDisplayName', 'my銀行');
    expect(c().textContent).toContain(m.csv_format_collision_custom_warning());
    expect(c().textContent).not.toContain(m.csv_format_collision_warning());
    expect(button('csvFormatSave').disabled).toBe(false);
    setValue('csvFormatDisplayName', 'PayPay(クレジット決済)');
    expect(c().textContent).toContain(m.csv_format_collision_warning());
    expect(c().textContent).not.toContain(m.csv_format_collision_custom_warning());
  });

  test('似た形の別の文字で組み込みと同じに見える名前にも注意を出す', async () => {
    mountForm(SIMPLE, true, { skeleton: await loadSkeleton() });
    for (const name of ['JCB\u529bード', '\u0420ayPayカード', 'SBl新生銀行']) {
      setValue('csvFormatDisplayName', name);
      expect(c().textContent).toContain(m.csv_format_collision_warning());
    }
    setValue('csvFormatDisplayName', 'JCBカード（個人用）');
    expect(c().textContent).not.toContain(m.csv_format_collision_warning());
  });

  test('似た形の別の文字で、ほかの自作と同じに見える名前にも注意を出す', async () => {
    mountForm(SIMPLE, true, { otherCustomNames: ['自作のカード'], skeleton: await loadSkeleton() });
    setValue('csvFormatDisplayName', '自作の\u529bード');
    expect(c().textContent).toContain(m.csv_format_collision_custom_warning());
    expect(c().textContent).not.toContain(m.csv_format_collision_warning());
  });

  test('自分自身の名前は、ほかの自作の名前に含まれないので注意を出さない', () => {
    mountForm(SIMPLE, true, { otherCustomNames: ['別の形式'] });
    setValue('csvFormatDisplayName', SIMPLE.displayName);
    expect(c().textContent).not.toContain(m.csv_format_collision_custom_warning());
  });

  test('「新しい形式として保存」は onsaveasnew があるときだけ出て、いま入力している内容を渡す', async () => {
    mountForm(SIMPLE);
    expect(has('csvFormatSaveAsNew')).toBe(false);
    unmount(instance!);
    container!.remove();
    mountForm(SIMPLE, true, { withSaveAsNew: true });
    setValue('csvFormatDisplayName', '直した名前');
    button('csvFormatSaveAsNew').click();
    await waitFor(() => onsaveasnew.mock.calls.length === 1);
    expect(onsaveasnew.mock.calls[0]![0].displayName).toBe('直した名前');
    expect(onsave).not.toHaveBeenCalled();
  });

  test('「新しい形式として保存」は、入力に問題があるあいだ押せず、保存中も押せない（二重押しでも 1 回）', async () => {
    let finish: (v: string | null) => void = () => {};
    onsaveasnew.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    mountForm(SIMPLE, true, { withSaveAsNew: true });
    setValue('csvFormatDate', '');
    expect(button('csvFormatSaveAsNew').disabled).toBe(true);
    button('csvFormatSaveAsNew').click();
    expect(onsaveasnew).not.toHaveBeenCalled();
    setValue('csvFormatDate', '日付');
    expect(button('csvFormatSaveAsNew').disabled).toBe(false);
    button('csvFormatSaveAsNew').click();
    button('csvFormatSaveAsNew').click();
    flushSync();
    expect(onsaveasnew).toHaveBeenCalledTimes(1);
    expect(button('csvFormatSaveAsNew').disabled).toBe(true);
    finish('保存できません');
    await waitFor(() => c().textContent!.includes('保存できません'));
    expect(button('csvFormatSaveAsNew').disabled).toBe(false);
  });

  test('未保存の印は編集で付き、保存したことを親が受けて閉じると外れる', async () => {
    mountForm(SIMPLE);
    expect(hasUnsavedChanges()).toBe(false);
    setValue('csvFormatDisplayName', '変更後');
    expect(hasUnsavedChanges()).toBe(true);
    setValue('csvFormatDisplayName', SIMPLE.displayName);
    expect(hasUnsavedChanges()).toBe(false);
    setValue('csvFormatDisplayName', '変更後');
    button('csvFormatDiscard').click();
    expect(ondiscard).toHaveBeenCalled();
    unmount(instance!);
    instance = undefined;
    expect(hasUnsavedChanges()).toBe(false);
  });
});

describe('見本の CSV', () => {
  test(`${MAX_CSV_BYTES} バイトを超える見本は読まずに断る`, async () => {
    mountForm(SIMPLE);
    const file = new File(['x'], 'big.csv', { type: 'text/csv' });
    Object.defineProperty(file, 'size', { value: MAX_CSV_BYTES + 1 });
    const read = vi.spyOn(file, 'arrayBuffer');
    dispatchFile(file);
    await flushMicrotasks();
    expect(read).not.toHaveBeenCalled();
    expect(c().textContent).toContain(
      m.common_file_too_large(formatBytesOverLimit(MAX_CSV_BYTES + 1, MAX_CSV_BYTES)),
    );
    expect(c().querySelector('[data-testid="csv-format-sample"]')).toBeNull();
  });

  test('選んだ文字コードで読めない見本は読み込みの失敗を出す', async () => {
    mountForm(SIMPLE);
    dispatchFile(new File([new Uint8Array([0x93, 0xfa, 0x95, 0x74])], 'sjis.csv'));
    await waitFor(() =>
      (c().textContent ?? '').includes(m.csv_format_sample_decode_error({ encoding: 'UTF-8' })),
    );
    setValue('csvFormatEncoding', 'shift_jis');
    expect(c().textContent).not.toContain(m.csv_format_sample_decode_error({ encoding: 'UTF-8' }));
    expect(c().querySelector('[data-testid="csv-format-sample"]')?.textContent).toContain('日付');
  });

  test('先頭 10 行を出し、読み取り結果は 300ms 後に 20 件まで出す', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    mountForm(SIMPLE);
    dispatchFile(new File([sampleCsv(25)], 'sample.csv', { type: 'text/csv' }));
    await flushMicrotasks();
    const sample = c().querySelector('[data-testid="csv-format-sample"]')!;
    expect(sample.querySelectorAll('tbody tr')).toHaveLength(10);
    expect(sample.textContent).toContain('店9');
    expect(sample.textContent).not.toContain('店10');
    vi.advanceTimersByTime(299);
    flushSync();
    expect(c().querySelector('[data-testid="csv-format-preview"]')).toBeNull();
    vi.advanceTimersByTime(1);
    flushSync();
    const preview = c().querySelector('[data-testid="csv-format-preview"]')!;
    expect(preview.querySelectorAll('tbody tr')).toHaveLength(20);
    expect(preview.textContent).toContain('2026-04-20');
    expect(preview.textContent).not.toContain('2026-04-21');
  });

  test('入力を変えると、落ち着いてから読み取り結果を作り直す', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    mountForm({
      ...SIMPLE,
      memo: {
        parts: [
          { column: '内容', exclude: [] },
          { column: '金額', exclude: [] },
        ],
        separator: ' / ',
      },
    });
    dispatchFile(new File([sampleCsv(2)], 'sample.csv', { type: 'text/csv' }));
    await flushMicrotasks();
    vi.advanceTimersByTime(300);
    flushSync();
    const memo = () =>
      Array.from(c().querySelectorAll('[data-column="memo"]')).map((td) => td.textContent?.trim());
    expect(memo()).toEqual(['店1 / 100', '店2 / 200']);
    setValue('csvFormatMemoSeparator', ' | ');
    vi.advanceTimersByTime(299);
    flushSync();
    expect(memo()).toEqual(['店1 / 100', '店2 / 200']);
    vi.advanceTimersByTime(1);
    flushSync();
    expect(memo()).toEqual(['店1 | 100', '店2 | 200']);
  });

  test('読み取りに失敗したら engine の文言を出す', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    mountForm(SIMPLE);
    dispatchFile(new File(['年月日,内容,金額\n2026/04/01,店,100'], 'other.csv'));
    await flushMicrotasks();
    vi.advanceTimersByTime(300);
    flushSync();
    expect(c().querySelector('[data-testid="csv-format-preview-error"]')?.textContent).toContain(
      m.error_csv_header_mismatch({ name: SIMPLE.displayName, columns: '日付' }),
    );
  });
});

const FULL: ParserDefinition = {
  ...SIMPLE,
  emptyValues: ['-'],
  balance: '残高',
  memo: { parts: [{ column: '内容', exclude: ['なし'], template: '{value}' }], separator: ' / ' },
};

const SPLIT: ParserDefinition = {
  ...SIMPLE,
  amount: {
    mode: 'split',
    outColumn: '金額',
    inColumn: '入金',
    precedence: 'outFirst',
    inOnlyWhen: { column: '内容', containsAny: ['返金'] },
  },
};

const POSITIONAL: ParserDefinition = {
  ...SIMPLE,
  header: {
    mode: 'none',
    columnNames: ['日付', '内容', '金額'],
    minColumns: 3,
    firstRowMustNotBeDate: false,
  },
  date: 0,
  description: [1],
  amount: { mode: 'signed', sources: [{ column: 2, defaultSide: 'credit' }] },
};

function describedTexts(el: Element): string[] {
  const ids = (el.getAttribute('aria-describedby') ?? '').split(' ').filter((id) => id !== '');
  return ids.map((id) => {
    const target = c().querySelector(`#${id}`);
    if (target === null) {
      throw new Error(`aria-describedby の先が無い: ${id}`);
    }
    return target.textContent?.trim() ?? '';
  });
}

function expectUniqueIds(): void {
  const ids = Array.from(c().querySelectorAll('[id]')).map((el) => el.id);
  expect(ids.length).toBe(new Set(ids).size);
}

function expectNoInvalidGroups(): void {
  expect(c().querySelectorAll('[role="group"][aria-invalid], fieldset[aria-invalid]')).toHaveLength(
    0,
  );
}

describe('問題の文と欄の結び付け', () => {
  interface Case {
    path: string;
    initial: ParserDefinition;
    control: () => Element;
    group?: true;
    message: string;
    breakIt: () => void;
    fixIt: () => void;
  }
  const length = m.csv_format_problem_length({ min: 1, max: L.textMax });
  const text = (name: string, broken: string, fixed: string) => ({
    control: () => field(name),
    breakIt: () => setValue(name, broken),
    fixIt: () => setValue(name, fixed),
  });
  const cases: Case[] = [
    {
      path: 'displayName',
      initial: SIMPLE,
      message: m.csv_format_problem_length({ min: 1, max: L.displayNameMax }),
      ...text('csvFormatDisplayName', '', '見本の銀行'),
    },
    {
      path: 'accountCode',
      initial: { ...SIMPLE, accountCode: '' },
      message: m.csv_format_problem_account(),
      control: () => field('csvFormatAccountCode'),
      breakIt: () => {},
      fixIt: () => pickAccount('1130'),
    },
    {
      path: 'header.requiredColumns[1]',
      initial: SIMPLE,
      message: length,
      ...text('csvFormatRequiredColumn-1', '', '内容'),
    },
    {
      path: 'header.columnNames[1]',
      initial: POSITIONAL,
      message: length,
      ...text('csvFormatColumnName-1', '', '内容'),
    },
    {
      path: 'header.columnNames',
      initial: POSITIONAL,
      group: true,
      message: m.csv_format_problem_count({ min: 4, max: L.columnsMax }),
      control: () => field('csvFormatColumnName-0').closest('[role="group"]')!,
      breakIt: () => setValue('csvFormatMinColumns', '4'),
      fixIt: () => setValue('csvFormatMinColumns', '3'),
    },
    {
      path: 'header.minColumns',
      initial: POSITIONAL,
      message: m.common_integer_invalid({ min: 1, max: L.columnsMax }),
      ...text('csvFormatMinColumns', 'x', '3'),
    },
    {
      path: 'emptyValues[0]',
      initial: FULL,
      message: length,
      ...text('csvFormatEmptyValue-0', '', '-'),
    },
    {
      path: 'date',
      initial: SIMPLE,
      message: m.csv_format_problem_date_not_required(),
      ...text('csvFormatDate', 'どこにも無い列', '日付'),
    },
    {
      path: 'description[0]',
      initial: SIMPLE,
      message: length,
      ...text('csvFormatDescription-0', '', '内容'),
    },
    {
      path: 'amount.sources[0].column',
      initial: SIMPLE,
      message: length,
      ...text('csvFormatAmountSource-0-column', '', '金額'),
    },
    {
      path: 'amount.outColumn',
      initial: SPLIT,
      message: length,
      ...text('csvFormatAmountOut', '', '金額'),
    },
    {
      path: 'amount.inColumn',
      initial: SPLIT,
      message: length,
      ...text('csvFormatAmountIn', '', '入金'),
    },
    {
      path: 'amount.inOnlyWhen.column',
      initial: SPLIT,
      message: length,
      ...text('csvFormatInOnlyWhenColumn', '', '内容'),
    },
    {
      path: 'amount.inOnlyWhen.containsAny[0]',
      initial: SPLIT,
      message: length,
      ...text('csvFormatInOnlyWhenKeyword-0', '', '返金'),
    },
    {
      path: 'balance',
      initial: FULL,
      message: m.csv_format_problem_invisible(),
      ...text('csvFormatBalance', '残\u200b高', '残高'),
    },
    {
      path: 'memo.parts[0].column',
      initial: FULL,
      message: length,
      ...text('csvFormatMemo-0-column', '', '内容'),
    },
    {
      path: 'memo.parts[0].exclude[0]',
      initial: FULL,
      message: length,
      ...text('csvFormatMemo-0-exclude-0', '', 'なし'),
    },
    {
      path: 'memo.parts[0].template',
      initial: FULL,
      message: m.csv_format_problem_template({ placeholder: '{value}' }),
      ...text('csvFormatMemo-0-template', '値なし', '[{value}]'),
    },
    {
      path: 'memo.separator',
      initial: FULL,
      message: m.csv_format_problem_length_max({ max: L.separatorMax }),
      ...text('csvFormatMemoSeparator', 'x'.repeat(L.separatorMax + 1), ' / '),
    },
  ];

  test.each(cases.map((k) => [k.path, k] as const))('%s', (_, k) => {
    mountForm(k.initial);
    expect(button('csvFormatSave').disabled).toBe(k.path === 'accountCode');
    k.breakIt();
    expect(button('csvFormatSave').disabled).toBe(true);
    const el = k.control();
    expect(describedTexts(el)).toEqual([k.message]);
    for (const id of (el.getAttribute('aria-describedby') ?? '').split(' ')) {
      expect(id.startsWith('csvFormatProblem-')).toBe(true);
    }
    if (k.group) {
      expect(el.hasAttribute('aria-invalid')).toBe(false);
    } else {
      expect(el.getAttribute('aria-invalid')).toBe('true');
    }
    expectNoInvalidGroups();
    expectUniqueIds();
    k.fixIt();
    expect(button('csvFormatSave').disabled).toBe(false);
    expect(el.hasAttribute('aria-invalid')).toBe(false);
    expect(el.hasAttribute('aria-describedby')).toBe(false);
    expect(c().querySelectorAll('[aria-invalid], [aria-describedby]')).toHaveLength(0);
  });

  test('空の形式では問題のある欄すべてが自分の文を指し、id は重ならない', () => {
    mountForm(null);
    const invalid = Array.from(c().querySelectorAll('[aria-invalid="true"]'));
    expect(invalid.map((el) => el.getAttribute('name')).sort()).toEqual(
      [
        'csvFormatAccountCode',
        'csvFormatAmountSource-0-column',
        'csvFormatDate',
        'csvFormatDescription-0',
        'csvFormatDisplayName',
        'csvFormatRequiredColumn-0',
      ].sort(),
    );
    for (const el of invalid) {
      expect(describedTexts(el).length).toBeGreaterThan(0);
    }
    const shown = Array.from(c().querySelectorAll('p.text-destructive')).filter((p) => p.id !== '');
    const referenced = new Set(invalid.flatMap((el) => describedTexts(el)));
    expect(shown.map((p) => p.textContent?.trim()).every((s) => referenced.has(s ?? ''))).toBe(
      true,
    );
    expectNoInvalidGroups();
    expectUniqueIds();
  });
});

describe('選択肢の欄（ラジオボタン）', () => {
  function group(name: string): { legend: string; values: string[]; checked: string } {
    const radios = Array.from(
      c().querySelectorAll<HTMLInputElement>(`input[type="radio"][name="${name}"]`),
    );
    const fieldsets = new Set(radios.map((r) => r.closest('fieldset')));
    expect(fieldsets.size).toBe(1);
    const fieldset = [...fieldsets][0]!;
    return {
      legend: fieldset.querySelector(':scope > legend')?.textContent?.trim() ?? '',
      values: radios.map((r) => r.value),
      checked: radios.find((r) => r.checked)?.value ?? '',
    };
  }

  test('見出し（legend）の下に同じ name のラジオボタンが並び、既存の文言を使う', () => {
    mountForm(SPLIT);
    expect(group('csvFormatHeaderMode')).toEqual({
      legend: m.csv_format_field_header_mode(),
      values: ['firstRow', 'search', 'none'],
      checked: 'firstRow',
    });
    expect(group('csvFormatRowFilter')).toEqual({
      legend: m.csv_format_field_row_filter(),
      values: ['dateNotEmpty', 'dateLike'],
      checked: 'dateNotEmpty',
    });
    expect(group('csvFormatAmountMode')).toEqual({
      legend: m.csv_format_field_amount_mode(),
      values: ['signed', 'split'],
      checked: 'split',
    });
    expect(group('csvFormatAmountPrecedence')).toEqual({
      legend: m.csv_format_field_precedence(),
      values: ['exclusive', 'outFirst'],
      checked: 'outFirst',
    });
    const label = (name: string, value: string) =>
      c()
        .querySelector(`input[type="radio"][name="${name}"][value="${value}"]`)!
        .closest('label')!
        .textContent?.trim();
    expect(label('csvFormatHeaderMode', 'search')).toBe(m.csv_format_header_search());
    expect(label('csvFormatRowFilter', 'dateLike')).toBe(m.csv_format_row_filter_date_like());
    expect(label('csvFormatAmountMode', 'signed')).toBe(m.csv_format_amount_signed());
    expect(label('csvFormatAmountPrecedence', 'exclusive')).toBe(
      m.csv_format_precedence_exclusive(),
    );
    expect(c().querySelectorAll('select[name="csvFormatHeaderMode"]')).toHaveLength(0);
  });

  async function saved(): Promise<ParserDefinition> {
    button('csvFormatSave').click();
    await waitFor(() => onsave.mock.calls.length === 1);
    return onsave.mock.calls[0]![0];
  }

  test('読み込む行：日付らしい値の行', async () => {
    mountForm(SIMPLE);
    pick('csvFormatRowFilter', 'dateLike');
    expect(group('csvFormatRowFilter').checked).toBe('dateLike');
    expect(await saved()).toEqual({
      schemaVersion: 1,
      displayName: '見本の銀行',
      accountCode: '1130',
      encoding: 'utf-8',
      header: { mode: 'firstRow', requiredColumns: ['日付', '内容', '金額'] },
      emptyValues: [],
      date: '日付',
      rowFilter: 'dateLike',
      description: ['内容'],
      amount: { mode: 'signed', sources: [{ column: '金額', defaultSide: 'credit' }] },
      memo: { parts: [], separator: ' / ' },
    });
  });

  test('読み込む行：日付が空でない行に戻す', async () => {
    mountForm({ ...SIMPLE, rowFilter: 'dateLike' });
    pick('csvFormatRowFilter', 'dateNotEmpty');
    expect((await saved()).rowFilter).toBe('dateNotEmpty');
  });

  test('ヘッダー行：先頭 30 行から探す', async () => {
    mountForm(SIMPLE);
    pick('csvFormatHeaderMode', 'search');
    expect(await saved()).toEqual({
      schemaVersion: 1,
      displayName: '見本の銀行',
      accountCode: '1130',
      encoding: 'utf-8',
      header: { mode: 'search', requiredColumns: ['日付', '内容', '金額'] },
      emptyValues: [],
      date: '日付',
      rowFilter: 'dateNotEmpty',
      description: ['内容'],
      amount: { mode: 'signed', sources: [{ column: '金額', defaultSide: 'credit' }] },
      memo: { parts: [], separator: ' / ' },
    });
  });

  test('ヘッダー行：1 行目に戻す', async () => {
    mountForm({ ...SIMPLE, header: { mode: 'search', requiredColumns: ['日付', '内容', '金額'] } });
    pick('csvFormatHeaderMode', 'firstRow');
    expect((await saved()).header).toEqual({
      mode: 'firstRow',
      requiredColumns: ['日付', '内容', '金額'],
    });
  });

  test('ヘッダー行：なし（列番号に読み替える）', async () => {
    mountForm(SIMPLE);
    pick('csvFormatHeaderMode', 'none');
    expect(await saved()).toEqual({
      schemaVersion: 1,
      displayName: '見本の銀行',
      accountCode: '1130',
      encoding: 'utf-8',
      header: {
        mode: 'none',
        columnNames: ['日付', '内容', '金額'],
        minColumns: 3,
        firstRowMustNotBeDate: false,
      },
      emptyValues: [],
      date: 0,
      rowFilter: 'dateNotEmpty',
      description: [1],
      amount: { mode: 'signed', sources: [{ column: 2, defaultSide: 'credit' }] },
      memo: { parts: [], separator: ' / ' },
    });
  });

  test('金額の列：出金と入金が別の列、両方に値があるときは片方だけの行', async () => {
    mountForm(SIMPLE);
    pick('csvFormatAmountMode', 'split');
    setValue('csvFormatAmountOut', '金額');
    setValue('csvFormatAmountIn', '入金');
    expect(group('csvFormatAmountPrecedence').checked).toBe('exclusive');
    expect(await saved()).toEqual({
      schemaVersion: 1,
      displayName: '見本の銀行',
      accountCode: '1130',
      encoding: 'utf-8',
      header: { mode: 'firstRow', requiredColumns: ['日付', '内容', '金額'] },
      emptyValues: [],
      date: '日付',
      rowFilter: 'dateNotEmpty',
      description: ['内容'],
      amount: { mode: 'split', outColumn: '金額', inColumn: '入金', precedence: 'exclusive' },
      memo: { parts: [], separator: ' / ' },
    });
  });

  test('両方に値があるとき：出金を優先する', async () => {
    mountForm({
      ...SIMPLE,
      amount: { mode: 'split', outColumn: '金額', inColumn: '入金', precedence: 'exclusive' },
    });
    pick('csvFormatAmountPrecedence', 'outFirst');
    expect((await saved()).amount).toEqual({
      mode: 'split',
      outColumn: '金額',
      inColumn: '入金',
      precedence: 'outFirst',
    });
  });

  test('金額の列：1 つの列に戻す', async () => {
    mountForm(SPLIT);
    pick('csvFormatAmountMode', 'signed');
    setValue('csvFormatAmountSource-0-column', '金額');
    expect((await saved()).amount).toEqual({
      mode: 'signed',
      sources: [{ column: '金額', defaultSide: 'credit' }],
    });
  });

  test('すべての参照が列名の形式は、ヘッダーなしで列番号になり、戻すと元の列名になる', async () => {
    const names = ['日付', '摘要', '詳細', '出金', '入金', '内容', '残高', 'メモ'];
    mountForm({
      ...SIMPLE,
      header: { mode: 'firstRow', requiredColumns: names },
      description: ['詳細', '摘要'],
      amount: {
        mode: 'split',
        outColumn: '出金',
        inColumn: '入金',
        precedence: 'outFirst',
        inOnlyWhen: { column: '内容', containsAny: ['返金'] },
      },
      balance: '残高',
      memo: { parts: [{ column: 'メモ', exclude: [] }], separator: ' / ' },
    });
    const refs = () => [
      field('csvFormatDate').value,
      field('csvFormatDescription-0').value,
      field('csvFormatDescription-1').value,
      field('csvFormatAmountOut').value,
      field('csvFormatAmountIn').value,
      field('csvFormatInOnlyWhenColumn').value,
      field('csvFormatBalance').value,
      field('csvFormatMemo-0-column').value,
    ];
    pick('csvFormatHeaderMode', 'none');
    expect(refs()).toEqual(['0', '2', '1', '3', '4', '5', '6', '7']);
    expect(await saved()).toEqual({
      schemaVersion: 1,
      displayName: '見本の銀行',
      accountCode: '1130',
      encoding: 'utf-8',
      header: { mode: 'none', columnNames: names, minColumns: 8, firstRowMustNotBeDate: false },
      emptyValues: [],
      date: 0,
      rowFilter: 'dateNotEmpty',
      description: [2, 1],
      amount: {
        mode: 'split',
        outColumn: 3,
        inColumn: 4,
        precedence: 'outFirst',
        inOnlyWhen: { column: 5, containsAny: ['返金'] },
      },
      balance: 6,
      memo: { parts: [{ column: 7, exclude: [] }], separator: ' / ' },
    });
    pick('csvFormatHeaderMode', 'firstRow');
    expect(refs()).toEqual(['日付', '詳細', '摘要', '出金', '入金', '内容', '残高', 'メモ']);
  });

  test('符号付きの金額の列も、ヘッダーなしで列番号になり、戻すと元の列名になる', () => {
    mountForm({
      ...SIMPLE,
      header: { mode: 'search', requiredColumns: ['日付', '内容', '金額', '払戻'] },
      amount: {
        mode: 'signed',
        sources: [
          { column: '金額', defaultSide: 'credit' },
          { column: '払戻', defaultSide: 'debit' },
        ],
      },
    });
    const sources = () => [
      field('csvFormatAmountSource-0-column').value,
      field('csvFormatAmountSource-1-column').value,
    ];
    pick('csvFormatHeaderMode', 'none');
    expect(sources()).toEqual(['2', '3']);
    pick('csvFormatHeaderMode', 'search');
    expect(sources()).toEqual(['金額', '払戻']);
    expect(group('csvFormatHeaderMode').checked).toBe('search');
  });

  test('ヘッダーなしへ切り替えて戻しても、列名の指定は元のまま保存できる（paypay）', async () => {
    const paypay = BUILTIN_DEFINITIONS.get('paypay')!;
    mountForm(paypay);
    pick('csvFormatHeaderMode', 'none');
    expect(field('csvFormatAmountIn').value).toBe('');
    pick('csvFormatHeaderMode', 'firstRow');
    expect(field('csvFormatAmountIn').value).toBe('入金金額（円）');
    expect(button('csvFormatSave').disabled).toBe(false);
    expect(await saved()).toEqual(paypay);
  });

  test('ヘッダーなしの間に先頭のメモを消しても、残ったメモは自分の列と設定で戻る', async () => {
    mountForm({
      ...SIMPLE,
      memo: {
        parts: [
          { column: 'メモ1', exclude: ['x'], template: 'A{value}' },
          { column: 'メモ2', exclude: ['y'], template: 'B{value}' },
        ],
        separator: ' / ',
      },
    });
    pick('csvFormatHeaderMode', 'none');
    button('csvFormatMemoPartRemove').click();
    flushSync();
    pick('csvFormatHeaderMode', 'firstRow');
    expect(field('csvFormatMemo-0-column').value).toBe('メモ2');
    expect(field('csvFormatMemo-0-template').value).toBe('B{value}');
    expect(has('csvFormatMemo-1-column')).toBe(false);
  });
});

describe('摘要の行を足し引きしたあとにヘッダーを戻す', () => {
  const withDescription = (columns: string[], required: string[]): ParserDefinition => ({
    ...SIMPLE,
    header: { mode: 'firstRow', requiredColumns: required },
    description: columns,
  });
  const descriptions = (): string[] =>
    Array.from(c().querySelectorAll<HTMLInputElement>('input[name^="csvFormatDescription-"]')).map(
      (el) => el.value,
    );

  test('2 行目を消して行を足してから戻しても、消した行の列名は戻らない', () => {
    mountForm(withDescription(['A', 'B'], ['日付', 'A', '金額']));
    pick('csvFormatHeaderMode', 'none');
    expect(descriptions()).toEqual(['1', '']);
    c()
      .querySelectorAll<HTMLButtonElement>('button[name="csvFormatDescriptionRemove"]')[1]!
      .click();
    flushSync();
    button('csvFormatDescriptionAdd').click();
    flushSync();
    pick('csvFormatHeaderMode', 'firstRow');
    expect(descriptions()).toEqual(['A', '']);
  });

  test('空になった行を消して行を足してから戻しても、列名の残った行はそのまま戻る', () => {
    mountForm(withDescription(['B', 'C'], ['日付', 'C', '金額']));
    pick('csvFormatHeaderMode', 'none');
    expect(descriptions()).toEqual(['', '1']);
    c()
      .querySelectorAll<HTMLButtonElement>('button[name="csvFormatDescriptionRemove"]')[0]!
      .click();
    flushSync();
    button('csvFormatDescriptionAdd').click();
    flushSync();
    pick('csvFormatHeaderMode', 'firstRow');
    expect(descriptions()).toEqual(['C', '']);
  });

  test('2 行とも空になっていて先頭を消して行を足すと、残った行は自分の列名が戻り、消した行の列名は戻らない', () => {
    mountForm(withDescription(['B', 'C'], ['日付', '金額']));
    pick('csvFormatHeaderMode', 'none');
    expect(descriptions()).toEqual(['', '']);
    c()
      .querySelectorAll<HTMLButtonElement>('button[name="csvFormatDescriptionRemove"]')[0]!
      .click();
    flushSync();
    button('csvFormatDescriptionAdd').click();
    flushSync();
    pick('csvFormatHeaderMode', 'firstRow');
    expect(descriptions()).toEqual(['C', '']);
  });

  test('2 行とも空になっていて 2 行目を消して行を足すと、残った行は自分の列名が戻り、消した行の列名は戻らない', () => {
    mountForm(withDescription(['B', 'C'], ['日付', '金額']));
    pick('csvFormatHeaderMode', 'none');
    c()
      .querySelectorAll<HTMLButtonElement>('button[name="csvFormatDescriptionRemove"]')[1]!
      .click();
    flushSync();
    button('csvFormatDescriptionAdd').click();
    flushSync();
    pick('csvFormatHeaderMode', 'firstRow');
    expect(descriptions()).toEqual(['B', '']);
  });
});

describe('行を増減する欄の見出し', () => {
  test('見出しは 1 行を占め、空の欄でも追加ボタンは見出しと別の行に出る', () => {
    mountForm(null);
    const group = c().querySelector(
      `[role="group"][aria-label="${m.csv_format_field_empty_values()}"]`,
    )!;
    const label = group.firstElementChild as HTMLElement;
    expect(label.textContent).toBe(m.csv_format_field_empty_values());
    expect(label.classList.contains('block')).toBe(true);
    expect(group.querySelector('button[name="csvFormatEmptyValueAdd"]')).not.toBeNull();
  });
});

describe('見本に無い列の通知', () => {
  const definition: ParserDefinition = {
    ...SIMPLE,
    description: ['摘要', '内容'],
    balance: '残高',
    memo: { parts: [{ column: 'メモ', exclude: [] }], separator: ' / ' },
  };

  async function preview(text: string): Promise<void> {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    mountForm(definition);
    dispatchFile(new File([text], 'sample.csv', { type: 'text/csv' }));
    await flushMicrotasks();
    vi.advanceTimersByTime(300);
    flushSync();
  }

  const notice = () =>
    c().querySelector('[data-testid="csv-format-preview-missing"]')?.textContent?.trim();

  test('読み取れた行があるとき、摘要の列で見本に無いものを挙げる（メモと残高は挙げない）', async () => {
    await preview(sampleCsv(2));
    expect(c().querySelector('[data-testid="csv-format-preview"]')).not.toBeNull();
    expect(notice()).toBe(m.import_missing_columns_notice({ columns: '摘要' }));
  });

  test('読み取れた行が 0 件でも出す', async () => {
    await preview('日付,内容,金額\n,店,100');
    expect(c().textContent).toContain(m.csv_format_preview_empty());
    expect(notice()).toBe(m.import_missing_columns_notice({ columns: '摘要' }));
  });

  test('ヘッダーだけの見本でも、足りない列を挙げる', async () => {
    await preview('日付,内容,金額');
    expect(c().textContent).toContain(m.csv_format_preview_empty());
    expect(notice()).toBe(m.import_missing_columns_notice({ columns: '摘要' }));
  });

  test('見本の読み取り結果を作るとき、CSV を解析するのは 1 回だけ', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    mountForm(definition);
    dispatchFile(new File([sampleCsv(2)], 'sample.csv', { type: 'text/csv' }));
    await flushMicrotasks();
    vi.mocked(parseCsv).mockClear();

    vi.advanceTimersByTime(300);
    flushSync();

    expect(notice()).toBe(m.import_missing_columns_notice({ columns: '摘要' }));
    expect(vi.mocked(parseCsv)).toHaveBeenCalledTimes(1);
  });

  test('すべての列があれば出さない', async () => {
    await preview('日付,内容,金額,摘要\n2026/04/01,店,100,a');
    expect(c().querySelector('[data-testid="csv-format-preview"]')).not.toBeNull();
    expect(notice()).toBeUndefined();
  });
});

describe('狭い画面での勘定科目の全文', () => {
  const caption = () => c().querySelector('[data-testid="csv-format-account-full"]');

  test('選んだ科目のコードと名前を、読み上げから外し 640px 以上では隠す形で出す', () => {
    mountForm({ ...SIMPLE, accountCode: '5810' });
    expect(caption()?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      '5810 貸倒引当金繰入額（一括評価）',
    );
    expect(caption()?.getAttribute('aria-hidden')).toBe('true');
    expect(caption()?.classList.contains('sm:hidden')).toBe(true);
    pickAccount('1130');
    expect(caption()?.textContent?.replace(/\s+/g, ' ').trim()).toBe('1130 普通預金');
  });

  test('科目を選んでいなければ出さない', () => {
    mountForm(null);
    expect(caption()).toBeNull();
  });

  test('科目表に無いコードなら出さない', () => {
    mountForm({ ...SIMPLE, accountCode: '9999' });
    expect(caption()).toBeNull();
  });
});

describe('大きすぎる見本の文', () => {
  test('上限を 1 バイト超えたとき、サイズと上限は同じ表示にならない', async () => {
    mountForm(SIMPLE);
    const file = new File(['x'], 'big.csv', { type: 'text/csv' });
    Object.defineProperty(file, 'size', { value: MAX_CSV_BYTES + 1 });
    dispatchFile(file);
    await flushMicrotasks();
    const sizes = formatBytesOverLimit(MAX_CSV_BYTES + 1, MAX_CSV_BYTES);
    expect(sizes).toEqual({ size: '52,428,801 B', limit: '52,428,800 B' });
    expect(c().textContent).toContain(m.common_file_too_large(sizes));
  });
});

describe('保存中の入力', () => {
  function pendingSave(): (result: string | null) => void {
    let finish = (_: string | null): void => {};
    onsave.mockImplementation(
      () =>
        new Promise<string | null>((resolve) => {
          finish = resolve;
        }),
    );
    return (result) => finish(result);
  }

  function nameInput(): HTMLInputElement {
    return field('csvFormatDisplayName');
  }

  function submitForm(): void {
    c().querySelector('form')!.requestSubmit();
    flushSync();
  }

  test('保存中は欄を受け付けず、破棄は使える。失敗したら入力と元のフォーカスを戻す', async () => {
    mountForm(SIMPLE);
    const finish = pendingSave();
    nameInput().focus();
    setValue('csvFormatDisplayName', '入力した名前');
    submitForm();
    expect(nameInput().closest('[inert]')).not.toBeNull();
    expect(document.activeElement).not.toBe(nameInput());
    expect(button('csvFormatDiscard').closest('[inert]')).toBeNull();
    expect(button('csvFormatDiscard').disabled).toBe(false);
    finish('保存に失敗しました');
    await waitFor(() => document.activeElement === nameInput());
    expect(nameInput().closest('[inert]')).toBeNull();
    expect(nameInput().value).toBe('入力した名前');
  });

  test('失敗の文が無くても編集が続くなら、入力できる状態とフォーカスを戻す', async () => {
    mountForm(SIMPLE);
    const finish = pendingSave();
    nameInput().focus();
    submitForm();
    finish(null);
    await waitFor(() => document.activeElement === nameInput());
    expect(nameInput().closest('[inert]')).toBeNull();
  });

  test('保存中に別の場所へ移したフォーカスは奪わない', async () => {
    mountForm(SIMPLE);
    const finish = pendingSave();
    nameInput().focus();
    submitForm();
    button('csvFormatDiscard').focus();
    finish('保存に失敗しました');
    await waitFor(() => nameInput().closest('[inert]') === null);
    await new Promise((r) => setTimeout(r, 20));
    expect(document.activeElement).toBe(button('csvFormatDiscard'));
  });
});

describe('見本の読み込みの失敗', () => {
  test('ファイルが読めなければ、その旨を出す', async () => {
    mountForm(SIMPLE);
    const file = new File(['x'], 's.csv', { type: 'text/csv' });
    vi.spyOn(file, 'arrayBuffer').mockRejectedValue(new Error('読めない'));
    dispatchFile(file);
    await waitFor(() => (c().textContent ?? '').includes(m.csv_formats_import_unreadable()));
  });
});

describe('続けて選んだ見本ファイル', () => {
  // ファイルの中身が届くのを止める
  function slowSample(text: string): { file: File; arrive: () => void; fail: () => void } {
    const file = new File([text], 'slow.csv', { type: 'text/csv' });
    let resolve = (_: ArrayBuffer): void => {};
    let reject = (_: Error): void => {};
    vi.spyOn(file, 'arrayBuffer').mockReturnValue(
      new Promise<ArrayBuffer>((ok, ng) => {
        resolve = ok;
        reject = ng;
      }),
    );
    return {
      file,
      arrive: () => resolve(new TextEncoder().encode(text).buffer),
      fail: () => reject(new Error('読めない')),
    };
  }

  function csvFile(text: string): File {
    return new File([text], 'sample.csv', { type: 'text/csv' });
  }

  const FIRST = '日付,内容,金額\n2026/04/01,先のファイル,100';
  const LAST = '日付,内容,金額\n2026/04/02,後のファイル,200';

  function sampleText(): string {
    return c().querySelector('[data-testid="csv-format-sample"]')?.textContent ?? '';
  }

  async function settle(): Promise<void> {
    await new Promise((r) => setTimeout(r, 400));
    flushSync();
  }

  test.each(['arrive', 'fail'] as const)(
    '先のファイルが後から終わっても、後のファイルだけを扱う（%s）',
    async (outcome) => {
      mountForm(SIMPLE);
      const first = slowSample(FIRST);
      dispatchFile(first.file);
      dispatchFile(csvFile(LAST));
      await waitFor(() => sampleText().includes('後のファイル'));
      first[outcome]();
      await settle();
      expect(sampleText()).toContain('後のファイル');
      expect(sampleText()).not.toContain('先のファイル');
      expect(c().textContent).not.toContain(m.csv_formats_import_unreadable());
    },
  );

  test('後のファイルが大きすぎるときは、その失敗だけを出す', async () => {
    mountForm(SIMPLE);
    const first = slowSample(FIRST);
    dispatchFile(first.file);
    const large = csvFile(LAST);
    Object.defineProperty(large, 'size', { value: MAX_CSV_BYTES + 1 });
    dispatchFile(large);
    const message = m.common_file_too_large(formatBytesOverLimit(MAX_CSV_BYTES + 1, MAX_CSV_BYTES));
    first.arrive();
    await settle();
    expect(c().textContent).toContain(message);
    expect(c().querySelector('[data-testid="csv-format-sample"]')).toBeNull();
    expect(c().querySelector('[data-testid="csv-format-preview"]')).toBeNull();
  });

  test('後のファイルが読めないときは、先のファイルが後から届いても失敗の文のまま', async () => {
    mountForm(SIMPLE);
    const first = slowSample(FIRST);
    const second = slowSample(LAST);
    dispatchFile(first.file);
    dispatchFile(second.file);
    second.fail();
    await settle();
    first.arrive();
    await settle();
    expect(c().textContent).toContain(m.csv_formats_import_unreadable());
    expect(c().querySelector('[data-testid="csv-format-sample"]')).toBeNull();
    expect(c().querySelector('[data-testid="csv-format-preview"]')).toBeNull();
  });

  test('画面を閉じた後に届いたファイルは、読み取りの予約もしない', async () => {
    mountForm(SIMPLE);
    const first = slowSample(FIRST);
    dispatchFile(first.file);
    unmount(instance!);
    instance = undefined;
    const timer = vi.spyOn(globalThis, 'setTimeout');
    first.arrive();
    await settle();
    expect(timer.mock.calls.filter(([, delay]) => delay === 300)).toEqual([]);
  });
});
