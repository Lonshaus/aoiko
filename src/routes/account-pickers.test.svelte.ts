// 登録用の 6 つの欄は、非表示の科目も選べて、手動で切った科目は出さない。
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { flushSync, mount, unmount, type Component } from 'svelte';
import { db } from '../db/db';
import { createCustomFormat } from '../domain/csv-formats';
import type { ParserDefinition } from '../parsers/_declarative/types';
import { ledger } from '../stores/ledger.svelte';
import { ACCOUNTS_2026 } from '../tax-schema/2026';

const { default: Settings } = await import('./Settings.svelte');
const { default: JournalEntryForm } = await import('./JournalEntryForm.svelte');
const { default: CsvFormatForm } = await import('../components/csv-format/CsvFormatForm.svelte');

const MOUNT_SENTINEL = 'ZZZ9';

const DEFINITION: ParserDefinition = {
  schemaVersion: 1,
  displayName: '見本の銀行',
  accountCode: '',
  encoding: 'utf-8',
  header: { mode: 'firstRow', requiredColumns: ['日付', '内容', '金額'] },
  emptyValues: [],
  date: '日付',
  rowFilter: 'dateNotEmpty',
  description: ['内容'],
  amount: { mode: 'signed', sources: [{ column: '金額', defaultSide: 'credit' }] },
  memo: { parts: [], separator: ' / ' },
};

async function waitFor(predicate: () => boolean, label: string, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`waitFor タイムアウト（${label}）`);
    }
    await new Promise((r) => setTimeout(r, 10));
  }
  flushSync();
}

const mounted: { instance: Record<string, unknown>; container: HTMLElement }[] = [];

function show<P extends Record<string, unknown>>(component: Component<P>, props: P): HTMLElement {
  const container = document.createElement('div');
  document.body.appendChild(container);
  mounted.push({ instance: mount(component, { target: container, props }), container });
  flushSync();
  return container;
}

function el<T extends HTMLElement = HTMLInputElement>(root: HTMLElement, name: string): T {
  return root.querySelector<T>(`[name="${name}"]`)!;
}
// AccountSelect の選択肢は、欄に入るまで作られない。
function offered(root: HTMLElement, name: string): string[] {
  const select = el<HTMLSelectElement>(root, name);
  select.dispatchEvent(new FocusEvent('focus'));
  flushSync();
  return Array.from(select.options)
    .map((o) => o.value)
    .filter((v) => v !== '');
}
// テスト環境は option の :checked を解決せず先頭の選択肢を返すため、選んだ option を返させる。
function choose(root: HTMLElement, name: string, value: string): void {
  expect(offered(root, name)).toContain(value);
  const select = el<HTMLSelectElement>(root, name);
  const option = Array.from(select.options).find((o) => o.value === value)!;
  option.selected = true;
  const query = select.querySelector.bind(select);
  select.querySelector = ((s: string) =>
    s === ':checked' ? option : query(s)) as typeof select.querySelector;
  select.dispatchEvent(new Event('change', { bubbles: true }));
  flushSync();
}

function type(root: HTMLElement, name: string, value: string): void {
  const input = el(root, name);
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
}

function submit(root: HTMLElement, name: string): void {
  el(root, name)
    .closest('form')!
    .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

async function settings(): Promise<HTMLElement> {
  const root = show(Settings, {});
  await waitFor(() => (root.textContent ?? '').includes(MOUNT_SENTINEL), '設定の読込');
  return root;
}

function csvForm(): HTMLElement {
  return show(CsvFormatForm, {
    initial: DEFINITION,
    editing: false,
    custom: true,
    builtinDisplayNames: [],
    otherCustomNames: [],
    skeleton: null,
    onsave: async (definition: ParserDefinition) => {
      await createCustomFormat(definition);
      return null;
    },
    ondiscard: () => {},
  });
}

interface Picker {
  label: string;
  code: string;
  name: string;
  open: () => HTMLElement | Promise<HTMLElement>;
  register: (root: HTMLElement, code: string) => void;
}

const PICKERS: Picker[] = [
  {
    label: '補助科目',
    code: '1120',
    name: 'subAccountParent',
    open: settings,
    register: (root, code) => {
      choose(root, 'subAccountParent', code);
      type(root, 'subAccountTitle', '本店');
      submit(root, 'subAccountTitle');
    },
  },
  {
    label: '取引先の相手科目',
    code: '5270',
    name: 'vendorDefaultAccount',
    open: settings,
    register: (root, code) => {
      type(root, 'vendorTorihikisaki', '取引先A');
      choose(root, 'vendorDefaultAccount', code);
      submit(root, 'vendorTorihikisaki');
    },
  },
  {
    label: '自動分類ルール',
    code: '5270',
    name: 'ruleAccount',
    open: settings,
    register: (root, code) => {
      type(root, 'rulePattern', 'Amazon');
      choose(root, 'ruleAccount', code);
      submit(root, 'rulePattern');
    },
  },
  {
    label: '家事按分の既定比率',
    code: '5270',
    name: 'homeOfficeAccount',
    open: settings,
    register: (root, code) => {
      choose(root, 'homeOfficeAccount', code);
      type(root, 'homeOfficeRatio', '0.30');
      submit(root, 'homeOfficeRatio');
    },
  },
  {
    label: 'よく使う項目の科目',
    code: '5270',
    name: 'frequentItemAccount',
    open: settings,
    register: (root, code) => {
      type(root, 'frequentItemName', '項目');
      choose(root, 'frequentItemAccount', code);
      submit(root, 'frequentItemName');
    },
  },
  {
    label: 'CSV 形式の科目',
    code: '1120',
    name: 'csvFormatAccountCode',
    open: csvForm,
    register: (root, code) => {
      choose(root, 'csvFormatAccountCode', code);
      el<HTMLButtonElement>(root, 'csvFormatSave').click();
    },
  },
];

beforeEach(async () => {
  // db.delete() を挟むと liveQuery が止まることがあるため、表を空にして使い回す
  await Promise.all(db.tables.map((t) => t.clear()));
  await db.accounts.bulkAdd(ACCOUNTS_2026);
  await db.settings.put({
    key: 'homeOfficeAccountRatios',
    value: { [MOUNT_SENTINEL]: '0.30' },
    updatedAt: Date.now(),
  });
  ledger.switchYear(2026);
  await waitFor(
    () =>
      ledger.allAccounts.length === ACCOUNTS_2026.length &&
      ledger.selectableAccounts.length === ACCOUNTS_2026.length &&
      !ledger.accounts.some((a) => a.code === '5270' || a.code === '1120') &&
      ledger.accountProfile === undefined,
    '初期化',
  );
});

afterEach(() => {
  for (const { instance, container } of mounted.splice(0)) {
    unmount(instance);
    container.remove();
  }
});

describe.each(PICKERS)('$label の欄', ({ code, name, open, register }) => {
  test('非表示の科目を選んで登録すると、以後は仕訳入力にも出る', async () => {
    const entryForm = show(JournalEntryForm, {});
    expect(offered(entryForm, 'debit-account-0')).not.toContain(code);
    const root = await open();

    register(root, code);

    await waitFor(() => ledger.accounts.some((a) => a.code === code), '表示');
    expect(offered(entryForm, 'debit-account-0')).toContain(code);
  });

  test('手動で切った科目は出さない', async () => {
    await db.accounts.update([code, 2026], { isActive: false });
    await waitFor(() => !ledger.selectableAccounts.some((a) => a.code === code), '手動で切る');
    const root = await open();

    const codes = offered(root, name);
    expect(codes.length).toBeGreaterThan(0);
    expect(codes).not.toContain(code);
  });
});
