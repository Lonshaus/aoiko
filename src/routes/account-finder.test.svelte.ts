// 科目の欄の横の検索は、欄で選ぶのと同じ結果になる。
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { flushSync, mount, unmount, type Component } from 'svelte';
import { db } from '../db/db';
import { setSetting } from '../lib/settings';
import { createCustomFormat } from '../domain/csv-formats';
import type { ParserDefinition } from '../parsers/_declarative/types';
import type { CsvParser } from '../parsers/types';
import { ledger } from '../stores/ledger.svelte';
import { orderDraft } from '../stores/order-draft.svelte';
import { receiptDraft } from '../stores/receipt-draft.svelte';
import { ACCOUNTS_2026 } from '../tax-schema/2026';
import { m } from '../paraglide/messages';

const { manyRows } = vi.hoisted(() => {
  const manyRows: CsvParser = {
    name: 'many-rows',
    displayName: '多行',
    accountCode: '1130',
    encoding: 'utf-8',
    parse: () =>
      Array.from({ length: 200 }, (_, i) => ({
        date: '2026-05-01',
        description: `明細${i}`,
        amount: String(1000 + i),
        side: 'credit' as const,
        rawRow: {},
      })),
  };
  return { manyRows };
});
vi.mock('../stores/csv-formats.svelte', async () => {
  const { FakeCsvFormatsStore } = await import('../stores/csv-formats.test-helper');
  return { csvFormats: new FakeCsvFormatsStore([manyRows]) };
});

const { default: Settings } = await import('./Settings.svelte');
const { default: JournalEntryForm } = await import('./JournalEntryForm.svelte');
const { default: Receipt } = await import('./Receipt.svelte');
const { default: Import } = await import('./Import.svelte');
const { default: OrderImport } = await import('./OrderImport.svelte');
const { default: CsvFormatForm } = await import('../components/csv-format/CsvFormatForm.svelte');
const { default: SaveFrequentItemDialog } =
  await import('../components/SaveFrequentItemDialog.svelte');
const { importDraft } = await import('../stores/import-draft.svelte');

const MOUNT_SENTINEL = 'ZZZ9';
// どれも、選ぶまでは仕訳入力の欄に出ない科目
const HIDDEN = '5270';
// 家事按分の既定比率を登録してある科目
const RATIOED = '5140';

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
const settle = () => new Promise((r) => setTimeout(r, 30));

const mounted: { instance: Record<string, unknown>; container: HTMLElement }[] = [];

function show<P extends Record<string, unknown>>(component: Component<P>, props: P): HTMLElement {
  const container = document.createElement('div');
  document.body.appendChild(container);
  mounted.push({ instance: mount(component, { target: container, props }), container });
  flushSync();
  return container;
}

function el<T extends HTMLElement = HTMLInputElement>(root: ParentNode, name: string): T {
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
// テスト環境は select の value を option から読み戻せないので、選ばれている option を調べる
async function selected(root: HTMLElement, name: string): Promise<string> {
  const select = el<HTMLSelectElement>(root, name);
  select.dispatchEvent(new FocusEvent('focus'));
  flushSync();
  // 差し替えた選択肢への反映は、描画のあとになる
  await settle();
  return select.value;
}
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
  select.querySelector = query;
}

function type(root: ParentNode, name: string, value: string): void {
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

function dialogs(): HTMLElement[] {
  return Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]'));
}
function finderButton(root: ParentNode, field: string): HTMLButtonElement {
  const label = m.account_finder_open({ field });
  const found = Array.from(root.querySelectorAll('button')).find(
    (b) => b.getAttribute('aria-label') === label,
  );
  if (!found) {
    throw new Error(`検索のボタンが無い: ${label}`);
  }
  return found;
}
async function openFinder(opener: HTMLButtonElement): Promise<HTMLElement> {
  opener.click();
  await waitFor(() => dialogs().some((d) => el(d, 'accountFinderSearch') !== null), '検索を開く');
  return dialogs().find((d) => el(d, 'accountFinderSearch') !== null)!;
}
function buttonWith(root: ParentNode, text: string): HTMLButtonElement | undefined {
  return Array.from(root.querySelectorAll('button')).find((b) => b.textContent?.trim() === text);
}
// 一覧に出ている科目の名前
async function listed(dialog: HTMLElement): Promise<string[]> {
  if (!buttonWith(dialog, m.simple_search_list_close())) {
    buttonWith(dialog, m.simple_search_list_open())!.click();
    flushSync();
  }
  return Array.from(dialog.querySelectorAll('section li button > span:last-child > span')).map(
    (span) => span.textContent!.trim(),
  );
}
const nameOf = (code: string) => ACCOUNTS_2026.find((a) => a.code === code)!.name;
async function pickInDialog(dialog: HTMLElement, code: string): Promise<void> {
  await listed(dialog);
  const item = Array.from(dialog.querySelectorAll<HTMLButtonElement>('section li button')).find(
    (b) => b.querySelector('span:last-child > span')?.textContent?.trim() === nameOf(code),
  );
  if (!item) {
    throw new Error(`一覧に無い: ${code}`);
  }
  item.click();
  flushSync();
  await closed();
}
const closed = () => waitFor(() => dialogs().length === 0, '検索を閉じる');
async function find(root: HTMLElement, field: string, code: string): Promise<void> {
  await pickInDialog(await openFinder(finderButton(root, field)), code);
}

const loaded = (root: HTMLElement) =>
  waitFor(() => (root.textContent ?? '').includes(MOUNT_SENTINEL), '設定の読込');

async function settings(): Promise<HTMLElement> {
  const root = show(Settings, {});
  await loaded(root);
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

beforeEach(async () => {
  // db.delete() を挟むと liveQuery が止まることがあるため、表を空にして使い回す
  await Promise.all(db.tables.map((t) => t.clear()));
  await db.accounts.bulkAdd(ACCOUNTS_2026);
  await db.settings.put({
    key: 'homeOfficeAccountRatios',
    value: { [MOUNT_SENTINEL]: '0.30', [RATIOED]: '0.40' },
    updatedAt: Date.now(),
  });
  ledger.switchYear(2026);
  await waitFor(
    () =>
      ledger.allAccounts.length === ACCOUNTS_2026.length &&
      ledger.selectableAccounts.length === ACCOUNTS_2026.length &&
      ledger.homeOfficeRatios[RATIOED] === '0.40' &&
      !ledger.accounts.some((a) => a.code === HIDDEN || a.code === '1120'),
    '初期化',
  );
});

afterEach(async () => {
  for (const { instance, container } of mounted.splice(0)) {
    unmount(instance);
    container.remove();
  }
  await settle();
  receiptDraft.reset();
  orderDraft.reset();
  importDraft.reset();
});

interface Registration {
  label: string;
  name: string;
  field: () => string;
  code: string;
  open: () => HTMLElement | Promise<HTMLElement>;
  register: (root: HTMLElement) => void;
  stored: () => Promise<string | undefined>;
}

const REGISTRATIONS: Registration[] = [
  {
    label: '補助科目',
    name: 'subAccountParent',
    field: () => m.settings_subaccount_parent_select(),
    code: '1120',
    open: settings,
    register: (root) => {
      type(root, 'subAccountTitle', '本店');
      submit(root, 'subAccountTitle');
    },
    stored: async () => (await db.subAccounts.toArray())[0]?.accountCode,
  },
  {
    label: '取引先の相手科目',
    name: 'vendorDefaultAccount',
    field: () => m.settings_vendor_default_account(),
    code: HIDDEN,
    open: settings,
    register: (root) => {
      type(root, 'vendorTorihikisaki', '取引先A');
      submit(root, 'vendorTorihikisaki');
    },
    stored: async () => (await db.vendors.toArray())[0]?.defaultAccountCode,
  },
  {
    label: '自動分類ルール',
    name: 'ruleAccount',
    field: () => m.settings_rule_account_select(),
    code: HIDDEN,
    open: settings,
    register: (root) => {
      type(root, 'rulePattern', 'Amazon');
      submit(root, 'rulePattern');
    },
    stored: async () => (await db.parserRules.toArray())[0]?.accountCode,
  },
  {
    label: '家事按分の既定比率',
    name: 'homeOfficeAccount',
    field: () => m.settings_home_office_title(),
    code: '5250',
    open: settings,
    register: (root) => {
      type(root, 'homeOfficeRatio', '0.30');
      submit(root, 'homeOfficeRatio');
    },
    stored: async () => {
      const value = (await db.settings.get('homeOfficeAccountRatios'))?.value as object;
      return Object.keys(value).includes('5250') ? '5250' : undefined;
    },
  },
  {
    label: 'よく使う項目の科目',
    name: 'frequentItemAccount',
    field: () => m.frequent_items_account(),
    code: HIDDEN,
    open: settings,
    register: (root) => {
      type(root, 'frequentItemName', '項目');
      submit(root, 'frequentItemName');
    },
    stored: async () => (await db.frequentItems.toArray())[0]?.accountCode,
  },
  {
    label: 'CSV 形式の科目',
    name: 'csvFormatAccountCode',
    field: () => m.csv_format_field_account(),
    code: '1120',
    open: csvForm,
    register: (root) => el<HTMLButtonElement>(root, 'csvFormatSave').click(),
    stored: async () => {
      const formats = await db.csvFormats.toArray();
      return JSON.stringify(formats).includes('"accountCode":"1120"') ? '1120' : undefined;
    },
  },
];

describe.each(REGISTRATIONS)('$label の欄', ({ name, field, code, open, register, stored }) => {
  test('検索で選んだ科目が欄に入り、そのまま登録できる', async () => {
    const root = await open();

    await find(root, field(), code);

    expect(await selected(root, name)).toBe(code);
    await waitFor(() => dialogs().length === 0, '閉じる');
    register(root);
    const start = Date.now();
    while ((await stored()) !== code && Date.now() - start < 3000) {
      await settle();
    }
    expect(await stored()).toBe(code);
  });

  test('手動で切った科目は検索にも出さない', async () => {
    await db.accounts.update([code, 2026], { isActive: false });
    await waitFor(() => !ledger.selectableAccounts.some((a) => a.code === code), '手動で切る');
    const root = await open();

    const names = await listed(await openFinder(finderButton(root, field())));

    expect(names.length).toBeGreaterThan(0);
    expect(names).not.toContain(nameOf(code));
  });
});

const INCOME_TYPE_FREE = REGISTRATIONS.filter((r) =>
  ['subAccountParent', 'vendorDefaultAccount', 'ruleAccount', 'csvFormatAccountCode'].includes(
    r.name,
  ),
);

describe.each(INCOME_TYPE_FREE)('$label の欄と不動産所得', ({ name, field, open }) => {
  test.each([false, true])('不動産所得を使う設定が %s なら、不動産の科目も同じ扱い', async (on) => {
    await setSetting('realEstateIncomeEnabled', on);
    await waitFor(() => ledger.realEstateIncomeEnabled === on, '不動産所得の設定');
    const root = await open();

    expect(offered(root, name).includes('4210')).toBe(on);
    const names = await listed(await openFinder(finderButton(root, field())));
    expect(names.includes(nameOf('4210'))).toBe(on);
  });
});

test('設定の画面では、欄がいくつあっても検索のダイアログは 1 つ', async () => {
  const root = await settings();
  await openFinder(finderButton(root, m.settings_rule_account_select()));
  expect(dialogs()).toHaveLength(1);
});

test('家事按分の欄の検索は、経費の科目だけを出す', async () => {
  const root = await settings();
  const dialog = await openFinder(finderButton(root, m.settings_home_office_title()));
  const names = await listed(dialog);
  expect(names).toContain(nameOf('5140'));
  expect(names).not.toContain(nameOf('1110'));
  expect(names).not.toContain(nameOf('4110'));
  // 収入の語は、経費の欄では出さない
  type(dialog, 'accountFinderSearch', '売上');
  expect(dialog.querySelector('ul[aria-label]')?.textContent).not.toContain(nameOf('4110'));
});

test('開いたあとに読み込まれた科目も、開き直さずに候補に出る', async () => {
  await db.accounts.update([HIDDEN, 2026], { isActive: false });
  await waitFor(() => !ledger.selectableAccounts.some((a) => a.code === HIDDEN), '手動で切る');
  const root = show(JournalEntryForm, {});
  const dialog = await openFinder(finderButton(root, m.journal_side_debit()));
  expect(await listed(dialog)).not.toContain(nameOf(HIDDEN));
  const shown = () =>
    Array.from(dialog.querySelectorAll('section li button > span:last-child > span')).some(
      (span) => span.textContent!.trim() === nameOf(HIDDEN),
    );

  await db.accounts.update([HIDDEN, 2026], { isActive: true });

  await waitFor(shown, '候補に出る');
});

test('閉じたら、開いたボタンにフォーカスが戻る', async () => {
  const root = await settings();
  const opener = finderButton(root, m.settings_rule_account_select());
  opener.focus();
  const dialog = await openFinder(opener);
  buttonWith(dialog, m.account_finder_close())!.click();
  await waitFor(() => document.activeElement === opener && dialogs().length === 0, 'フォーカス');
});

describe('借方・貸方の入力', () => {
  const ratio = (root: HTMLElement) => el<HTMLInputElement>(root, 'debit-home-office-ratio-0');
  const snapshot = async (root: HTMLElement, side: 'debit' | 'credit') => ({
    account: await selected(root, `${side}-account-0`),
    fields: Array.from(root.querySelectorAll<HTMLInputElement>(`[name^="${side}-"]`)).map(
      (f) => `${f.name}=${f.value}`,
    ),
  });

  test.each(['debit', 'credit'] as const)('%s は select で選ぶのと同じになる', async (side) => {
    const field = side === 'debit' ? m.journal_side_debit() : m.journal_side_credit();
    const bySelect = show(JournalEntryForm, {});
    // 非表示の科目は、検索で選んだあとの欄と比べるために先に登録しておく
    await db.accounts.update([HIDDEN, 2026], { isActive: true });
    await waitFor(() => ledger.accounts.some((a) => a.code === HIDDEN), '表示');
    choose(bySelect, `${side}-account-0`, HIDDEN);
    await settle();
    const expected = await snapshot(bySelect, side);
    await db.accounts
      .where('[code+year]')
      .equals([HIDDEN, 2026])
      .modify((account) => {
        delete account.isActive;
      });
    await waitFor(() => !ledger.accounts.some((a) => a.code === HIDDEN), '非表示');

    const byFinder = show(JournalEntryForm, {});
    expect(offered(byFinder, `${side}-account-0`)).not.toContain(HIDDEN);
    await find(byFinder, field, HIDDEN);
    await settle();

    expect(await snapshot(byFinder, side)).toEqual(expected);
  });

  test('登録した按分の比率は、select で選んだときと同じく入る', async () => {
    const root = show(JournalEntryForm, {});

    await find(root, m.journal_side_debit(), RATIOED);

    await waitFor(() => ratio(root)?.value === '0.40', '比率');
    expect(await selected(root, 'debit-account-0')).toBe(RATIOED);
  });

  test('不動産所得の科目は、所得区分が事業なら出さない', async () => {
    const root = show(JournalEntryForm, {});
    const names = await listed(await openFinder(finderButton(root, m.journal_side_debit())));
    expect(names).not.toContain(nameOf('4210'));
    expect(names).toContain(nameOf(HIDDEN));
  });

  test('語を選ぶと、科目が変わる質問だけを尋ねる', async () => {
    const root = show(JournalEntryForm, {});
    let dialog = await openFinder(finderButton(root, m.journal_side_debit()));
    type(dialog, 'accountFinderSearch', '固定電話');
    // 仕事専用でも共用でも科目は同じなので、尋ねずに選ぶ
    dialog.querySelector<HTMLButtonElement>('ul[aria-label] li button')!.click();
    flushSync();
    await closed();
    expect(await selected(root, 'debit-account-0')).toBe('5150');

    dialog = await openFinder(finderButton(root, m.journal_side_debit()));
    type(dialog, 'accountFinderSearch', 'パソコン');
    dialog.querySelector<HTMLButtonElement>('ul[aria-label] li button')!.click();
    flushSync();
    expect(dialog.textContent).toContain(nameOf('5200'));
    expect(buttonWith(dialog, m.account_finder_choose({ account: nameOf('5200') }))).toBeDefined();
  });

  test('行を分ける語は、入力方法を案内せずに行の科目を示し、欄は変えない', async () => {
    const root = show(JournalEntryForm, {});
    const dialog = await openFinder(finderButton(root, m.journal_side_debit()));
    type(dialog, 'accountFinderSearch', '車検');
    dialog.querySelector<HTMLButtonElement>('ul[aria-label] li button')!.click();
    flushSync();
    expect(dialog.textContent).toContain(
      m.account_finder_breakdown({
        repair: nameOf('5190'),
        tax: nameOf('5110'),
        insurance: nameOf('5180'),
      }),
    );
    expect(dialog.textContent).not.toContain(m.simple_reason_breakdown());
    for (const code of ['5190', '5110', '5180']) {
      expect(
        buttonWith(dialog, m.account_finder_choose({ account: nameOf(code) })),
        code,
      ).toBeDefined();
    }
    expect(await selected(root, 'debit-account-0')).toBe('');
    buttonWith(dialog, m.simple_search_again())!.click();
    flushSync();
    expect(el(dialog, 'accountFinderSearch')).not.toBeNull();
  });
});

describe('源泉徴収のある語', () => {
  test.each([
    ['外注', '5240'],
    ['税理士', '5910'],
  ])('%s は尋ねずに %s を欄へ入れる', async (query, code) => {
    const root = show(JournalEntryForm, {});
    const dialog = await openFinder(finderButton(root, m.journal_side_debit()));
    type(dialog, 'accountFinderSearch', query);
    dialog.querySelector<HTMLButtonElement>('ul[aria-label] li button')!.click();
    flushSync();
    await closed();
    expect(await selected(root, 'debit-account-0')).toBe(code);
  });
});

describe('レシート', () => {
  test.each([
    ['receiptCounterpartAccount', () => m.receipt_label_counterpart()],
    ['receiptKnownAccount', () => m.receipt_label_known_account()],
  ])('%s に検索で選んだ科目が入る', async (name, field) => {
    receiptDraft.extracted = {
      date: '2026-05-01',
      vendorName: 'テスト商店',
      totalAmount: '980',
      items: [],
    };
    const root = show(Receipt, {});
    await waitFor(() => el(root, name) !== null, '確認欄');

    await find(root, field(), HIDDEN);

    expect(await selected(root, name)).toBe(HIDDEN);
    expect(
      name === 'receiptKnownAccount' ? receiptDraft.knownAccount : receiptDraft.counterpartAccount,
    ).toBe(HIDDEN);
    expect(dialogs()).toHaveLength(0);
  });
});

describe('注文の取込', () => {
  beforeEach(() => {
    orderDraft.extracted = { date: '2026-05-01', vendor: '店', totalAmount: '500', items: [] };
    orderDraft.reviewItems = [
      { description: '商品', amount: '500', accountCode: '5200', taxRate: 0.1, rateTouched: false },
    ];
  });

  test('明細の科目と支払元に、検索で選んだ科目が入る', async () => {
    const root = show(OrderImport, {});
    await waitFor(() => el(root, 'order-item-0-account') !== null, '確認欄');

    await find(root, m.order_th_account(), HIDDEN);
    expect(orderDraft.reviewItems[0]?.accountCode).toBe(HIDDEN);
    expect(await selected(root, 'order-item-0-account')).toBe(HIDDEN);

    await find(root, m.order_label_payment_account(), '1120');
    expect(orderDraft.paymentAccount).toBe('1120');
    expect(await selected(root, 'orderPaymentAccount')).toBe('1120');
  });
});

describe('CSV 取込', () => {
  async function loadRows(): Promise<HTMLElement> {
    importDraft.selectedParserName = manyRows.name;
    const root = show(Import, {});
    const input = root.querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(input, 'files', {
      value: [new File(['dummy'], 'a.csv', { type: 'text/csv' })],
      configurable: true,
    });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await waitFor(() => el(root, 'import-0-counterpart') !== null, '行の表示', 10000);
    return root;
  }
  const rowState = (index: number) => {
    const row = importDraft.rows[index]!;
    return {
      account: row.counterpartAccountCode,
      rate: row.taxRate,
      sub: row.counterpartSubAccountId,
      rule: row.matchedRuleId,
      llm: row.llmConfidence,
    };
  };

  test('行の科目は select で選ぶのと同じになり、ダイアログは 1 つだけ', async () => {
    await db.accounts.update([HIDDEN, 2026], { isActive: true });
    await waitFor(() => ledger.accounts.some((a) => a.code === HIDDEN), '表示');
    const root = await loadRows();
    expect(importDraft.rows).toHaveLength(200);
    choose(root, 'import-0-counterpart', HIDDEN);
    const expected = rowState(0);
    await db.accounts
      .where('[code+year]')
      .equals([HIDDEN, 2026])
      .modify((account) => {
        delete account.isActive;
      });
    await waitFor(() => !ledger.accounts.some((a) => a.code === HIDDEN), '非表示');

    const openers = Array.from(root.querySelectorAll('button')).filter(
      (b) =>
        b.getAttribute('aria-label') ===
        m.account_finder_open({ field: m.import_th_counterpart() }),
    );
    expect(openers.length).toBeGreaterThan(1);
    expect(dialogs()).toHaveLength(0);

    const dialog = await openFinder(openers[1]!);
    expect(dialogs()).toHaveLength(1);
    await pickInDialog(dialog, HIDDEN);

    expect(rowState(1)).toEqual(expected);
    expect(await selected(root, 'import-1-counterpart')).toBe(HIDDEN);
  }, 30000);
});

test('よく使う項目の登録ダイアログの上でも検索でき、閉じると登録ダイアログに戻る', async () => {
  const onclose = vi.fn();
  show(SaveFrequentItemDialog, {
    source: {
      input: {
        name: '項目',
        accountCode: '5200',
        paymentAccountCode: '',
        taxRate: '' as const,
        amount: '',
      },
      offeredAmount: '',
      hasUnsavedExtras: false,
    },
    onclose,
    onsaved: () => {},
  });
  await waitFor(() => el(document.body, 'frequentItemAccount') !== null, '登録ダイアログ');

  await find(document.body, m.frequent_items_account(), HIDDEN);

  expect(await selected(document.body, 'frequentItemAccount')).toBe(HIDDEN);
  expect(onclose).not.toHaveBeenCalled();
});

test('科目の検索には、自分の項目も追加のボタンも出さない', async () => {
  await db.frequentItems.add({
    id: 'own',
    name: '推し活グッズ',
    accountCode: '5200',
    createdAt: 1,
    updatedAt: 1,
  });
  await waitFor(() => ledger.frequentItems.length === 1, '項目の読込');
  const root = show(JournalEntryForm, {});
  const dialog = await openFinder(finderButton(root, m.journal_side_debit()));

  const names = await listed(dialog);

  expect(names).toContain(nameOf('5200'));
  expect(dialog.textContent).not.toContain('推し活グッズ');
  expect(dialog.textContent).not.toContain(m.frequent_items_title());
  expect(buttonWith(dialog, m.simple_item_add())).toBeUndefined();
});

test.each(['足す', '消す'])(
  '既定比率を%sと、設定の読み直しを待たずに記帳欄の比率も変わる',
  async (how) => {
    const root = await settings();
    const get = db.settings.get.bind(db.settings);
    const spy = vi
      .spyOn(db.settings, 'get')
      .mockImplementation(((key: 'currentYear') =>
        (key as string) === 'homeOfficeAccountRatios'
          ? new Promise(() => {})
          : get(key)) as unknown as typeof db.settings.get);
    try {
      if (how === '足す') {
        choose(root, 'homeOfficeAccount', '5250');
        type(root, 'homeOfficeRatio', '0.25');
        submit(root, 'homeOfficeRatio');
        await waitFor(() => ledger.homeOfficeRatios['5250'] === '0.25', '比率');
      } else {
        const row = Array.from(root.querySelectorAll('li')).find(
          (l) => l.textContent!.includes(RATIOED) && l.textContent!.includes('0.40'),
        )!;
        row.querySelector('button')!.click();
        await waitFor(() => ledger.homeOfficeRatios[RATIOED] === undefined, '比率');
      }
    } finally {
      spy.mockRestore();
    }
  },
);
