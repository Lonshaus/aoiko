import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { db } from '../../db/db';
import { formatBytes, MAX_CSV_BYTES } from '../../lib/file-limit';
import { hasUnsavedChanges } from '../../router.svelte';
import { m } from '../../paraglide/messages';
import { BUILTIN_DEFINITIONS } from '../../parsers';
import type { ParserDefinition } from '../../parsers/_declarative/types';
import { DEFINITION_LIMITS as L } from '../../parsers/_declarative/validate';
import { ACCOUNTS_2026 } from '../../tax-schema/2026';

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

function mountForm(initial: ParserDefinition | null, custom = true): void {
  container = document.createElement('div');
  document.body.appendChild(container);
  instance = mount(CsvFormatForm, {
    target: container,
    props: {
      initial,
      editing: initial !== null,
      custom,
      builtinDisplayNames: [...BUILTIN_DEFINITIONS.values()].map((d) => d.displayName),
      onsave,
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
  onsave = vi.fn(async () => null);
  ondiscard = vi.fn();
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
    setValue('csvFormatHeaderMode', 'none');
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
    setValue('csvFormatAmountMode', 'split');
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
      m.common_file_too_large({
        size: formatBytes(MAX_CSV_BYTES + 1),
        limit: formatBytes(MAX_CSV_BYTES),
      }),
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
