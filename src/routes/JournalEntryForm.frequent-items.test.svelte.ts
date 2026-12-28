import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { db } from '../db/db';
import type { FrequentItem, JournalLine, LineSide } from '../db/types';
import { itemFromEntry, saveFrequentItem } from '../domain/frequent-items';
import { toIndexable } from '../lib/decimal';
import { setSetting } from '../lib/settings';
import { m } from '../paraglide/messages';
import { hasUnsavedChanges } from '../router.svelte';
import { ledger } from '../stores/ledger.svelte';
import { ACCOUNTS_2026 } from '../tax-schema/2026';

const { default: JournalEntryForm } = await import('./JournalEntryForm.svelte');
const { buildPL, buildBS } = await import('../domain/reports');

let container: HTMLElement | undefined;
let instance: Record<string, unknown> | undefined;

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

const q = <T extends HTMLElement>(selector: string): T => container!.querySelector<T>(selector)!;
const select = (name: string) => q<HTMLSelectElement>(`select[name="${name}"]`);
const value = (name: string) => q<HTMLInputElement>(`[name="${name}"]`).value;

function type(name: string, text: string): void {
  const el = q<HTMLInputElement>(`[name="${name}"]`);
  el.value = text;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
}
// テスト環境は option の :checked を解決せず先頭の選択肢を返すため、選んだ option を返させる
function choose(name: string, option: string): void {
  const el = select(name);
  const picked = Array.from(el.options).find((o) => o.value === option);
  if (picked === undefined) {
    throw new Error(`選択肢が無い：${name} ${option}`);
  }
  picked.selected = true;
  const query = el.querySelector.bind(el);
  el.querySelector = ((s: string) =>
    s === ':checked' ? picked : query(s)) as typeof el.querySelector;
  el.dispatchEvent(new Event('change', { bubbles: true }));
  flushSync();
}

function button(label: string): HTMLButtonElement {
  return Array.from(container!.querySelectorAll('button')).find(
    (b) => b.textContent?.trim() === label,
  )!;
}

const submitButton = () => button(m.journal_form_submit());

function itemOptions(): string[] {
  const el = container!.querySelector<HTMLSelectElement>('select[name="frequentItem"]');
  return el
    ? Array.from(el.options)
        .slice(1)
        .map((o) => o.textContent!.trim())
    : [];
}

function accountOptions(name: string): string[] {
  return Array.from(select(name).options)
    .map((o) => o.value)
    .filter((v) => v !== '');
}

async function addItem(extra: Partial<FrequentItem> & { id: string }): Promise<void> {
  await db.frequentItems.add({
    name: extra.id,
    accountCode: '5200',
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  });
  await waitFor(() => itemOptions().includes(extra.name ?? extra.id), extra.id);
}
// 選んだ後に比率を読むため、項目の反映は非同期
async function apply(id: string, description?: string): Promise<void> {
  choose('frequentItem', id);
  await new Promise((r) => setTimeout(r, 60));
  flushSync();
  if (description !== undefined) {
    expect(value('entryDescription')).toBe(description);
  }
}

async function submit(): Promise<JournalLine[]> {
  const before = new Set((await db.journalEntries.toArray()).map((e) => e.id));
  expect(submitButton().disabled).toBe(false);
  q<HTMLFormElement>('form').dispatchEvent(new Event('submit', { cancelable: true }));
  const start = Date.now();
  for (;;) {
    const added = (await db.journalEntries.toArray()).find((e) => !before.has(e.id));
    if (added) {
      await new Promise((r) => setTimeout(r, 20));
      flushSync();
      return db.journalLines.where('entryId').equals(added.id).toArray();
    }
    if (Date.now() - start > 4000) {
      throw new Error(`保存されない：${container!.textContent}`);
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

const summary = (lines: JournalLine[]) =>
  lines.map((l) => `${l.side} ${l.accountCode} ${l.amount} ${l.taxRate}`).sort();

function mountForm(): void {
  container = document.createElement('div');
  document.body.appendChild(container);
  instance = mount(JournalEntryForm, { target: container, props: {} });
  flushSync();
}

beforeEach(async () => {
  // db.delete() を挟むと liveQuery が止まることがあるため、表を空にして使い回す
  await Promise.all(db.tables.map((t) => t.clear()));
  await db.accounts.bulkAdd(ACCOUNTS_2026);
  ledger.switchYear(2026);
  await waitFor(
    () =>
      ledger.allAccounts.length === ACCOUNTS_2026.length &&
      ledger.accounts.some((a) => a.code === '5200') &&
      ledger.frequentItems.length === 0 &&
      !ledger.realEstateIncomeEnabled,
    '初期化',
  );
  mountForm();
});

afterEach(() => {
  if (instance !== undefined) {
    unmount(instance);
    instance = undefined;
  }
  container?.remove();
  container = undefined;
});

const A: FrequentItem = {
  id: 'A',
  name: 'A',
  accountCode: '5200',
  paymentAccountCode: '1130',
  taxRate: 0.1,
  amount: '1000',
  createdAt: 1,
  updatedAt: 1,
};
const B = { id: 'B', name: 'B', accountCode: '4110' };

describe('よく使う項目を入力欄へ呼び出す', () => {
  test('項目が無ければ選択欄を出さない', () => {
    expect(container!.querySelector('select[name="frequentItem"]')).toBeNull();
  });

  test('選ぶと科目・金額・摘要が入り、未保存の警告の対象になる', async () => {
    await addItem(A);
    expect(hasUnsavedChanges()).toBe(false);

    await apply('A', 'A');

    expect([value('debit-account-0'), value('credit-account-0')]).toEqual(['5200', '1130']);
    expect([value('debit-amount-0'), value('credit-amount-0')]).toEqual(['1000', '1000']);
    expect(hasUnsavedChanges()).toBe(true);
    expect(await db.journalEntries.count()).toBe(0);
    expect(summary(await submit())).toEqual(['credit 1130 1000 0', 'debit 5200 1000 0.1']);
  });

  test('切り替えると前の項目の値が消え、保存できない', async () => {
    await addItem(A);
    await addItem(B);
    await apply('A');

    await apply('B', 'B');

    expect([value('debit-account-0'), value('credit-account-0')]).toEqual(['', '4110']);
    expect([value('debit-amount-0'), value('credit-amount-0')]).toEqual(['', '']);
    expect(submitButton().disabled).toBe(true);
  });

  test('手直しした金額は切り替えても残る', async () => {
    await addItem(A);
    await addItem(B);
    await apply('A');
    type('debit-amount-0', '1200');

    await apply('B');

    expect([value('debit-amount-0'), value('credit-amount-0')]).toEqual(['1200', '1200']);
  });

  test('「選択しない」で空の入力欄に戻る', async () => {
    await addItem(A);
    await apply('A');

    await apply('', '');

    expect([value('debit-account-0'), value('credit-account-0')]).toEqual(['', '']);
    expect([value('debit-amount-0'), value('credit-amount-0')]).toEqual(['', '']);
    expect(hasUnsavedChanges()).toBe(false);
  });

  test('クリアの後は、前の項目が入れた値を覚えていない', async () => {
    await addItem(A);
    await addItem(B);
    await apply('A');
    button(m.journal_form_clear()).click();
    flushSync();
    expect(value('frequentItem')).toBe('');
    type('debit-amount-0', '1000');

    await apply('B');

    expect(value('debit-amount-0')).toBe('1000');
  });

  test('続けて 2 件選ぶと、後の 1 件だけが反映される', async () => {
    await addItem(A);
    await addItem(B);

    choose('frequentItem', 'A');
    choose('frequentItem', 'B');
    await new Promise((r) => setTimeout(r, 100));
    flushSync();

    expect([value('debit-account-0'), value('credit-account-0')]).toEqual(['', '4110']);
    expect(value('entryDescription')).toBe('B');
  });

  test('手で選んだ按分ありの科目は、項目を適用すると按分が残らない', async () => {
    await setSetting('homeOfficeAccountRatios', { '5260': '0.3' });
    await addItem({
      ...B,
      id: 'sale',
      name: 'sale',
      paymentAccountCode: '1130',
      amount: '10000',
    });
    choose('debit-account-0', '5260');
    await waitFor(() => value('debit-home-office-ratio-0') === '0.3', '既定比率');

    await apply('sale');
    const lines = await submit();

    expect(summary(lines)).toEqual(['credit 4110 10000 0.1', 'debit 1130 10000 0']);
    expect(lines.filter((l) => l.homeOfficeRatio !== undefined)).toEqual([]);
  });

  test('内税を外していても、項目を適用した行は内税になる', async () => {
    await addItem(A);
    choose('debit-account-0', '5200');
    q<HTMLInputElement>('input[type="checkbox"]').click();
    flushSync();
    expect(q<HTMLInputElement>('input[type="checkbox"]').checked).toBe(false);

    await apply('A');
    const lines = await submit();

    expect(lines.find((l) => l.accountCode === '5200')!.taxIncluded).toBe(true);
  });

  test('空になる行は、編集した按分・税区分・商品を引き継がない', async () => {
    await db.inventoryItems.add({ id: 'inv', name: '商品' });
    await addItem({ ...A, accountCode: '4110' });
    await addItem({ id: 'B2', name: 'B2', accountCode: '5200' });
    await apply('A');
    await waitFor(() => container!.querySelector('select[name="credit-item-0"]') !== null, '商品');
    type('debit-home-office-ratio-0', '0.5');
    choose('debit-tax-category-0', 'exempt');
    type('credit-home-office-ratio-0', '0.5');
    choose('credit-item-0', 'inv');
    type('debit-amount-0', '1234');

    await apply('B2');
    // B2 は支払科目を持たないため、A の支払側（借方）には B2 が入り、収益の行（貸方）が空になる
    expect([value('debit-account-0'), value('credit-account-0')]).toEqual(['5200', '']);
    choose('credit-account-0', '4110');
    expect(select('credit-item-0').value).toBe('');
    expect(value('credit-home-office-ratio-0')).toBe('');
    expect(value('debit-home-office-ratio-0')).toBe('');
    expect(value('debit-amount-0')).toBe('1234');
  });

  test('複数行のフォームでは項目の行にだけ金額を入れる', async () => {
    await addItem(A);
    button(m.journal_form_add_debit()).click();
    flushSync();
    choose('debit-account-1', '5150');
    type('debit-amount-1', '7');

    await apply('A');

    expect([value('debit-amount-0'), value('debit-amount-1')]).toEqual(['1000', '7']);
    expect(value('credit-amount-0')).toBe('');
    expect(value('debit-account-1')).toBe('5150');
  });

  test.each([
    ['資産', '1510', 'debit'],
    ['負債', '2160', 'debit'],
    ['純資産', '3120', 'credit'],
  ])('%sの項目も呼び出せる', async (_label, accountCode, side) => {
    await addItem({ id: 'bs', name: 'bs', accountCode });

    await apply('bs');

    expect(value(`${side}-account-0`)).toBe(accountCode);
  });

  test('非表示の科目の項目を選んでも、欄には科目が表示される', async () => {
    await addItem({
      id: 'hidden',
      name: 'hidden',
      accountCode: '5270',
      paymentAccountCode: '1130',
    });
    await db.accounts.update(['5270', 2026], { isActive: false });
    await waitFor(() => !ledger.accounts.some((a) => a.code === '5270'), '非表示');

    await apply('hidden');

    for (const name of ['debit-account-0', 'credit-account-0']) {
      expect(select(name).selectedOptions[0]?.textContent?.trim()).toBe(
        name === 'debit-account-0' ? '5270 貸倒金' : '1130 普通預金',
      );
    }
  });

  test.each(['debit', 'credit'])(
    '%s の欄の科目が後から非表示になっても、名前が出る',
    async (side) => {
      choose(`${side}-account-0`, '5200');

      await db.accounts.update(['5200', 2026], { isActive: false });
      await waitFor(() => !ledger.accounts.some((a) => a.code === '5200'), '非表示');

      expect(select(`${side}-account-0`).selectedOptions[0]?.textContent?.trim()).toBe(
        '5200 消耗品費',
      );
    },
  );

  test('科目が見つからないときの案内は設定の勘定科目へつながる', () => {
    const anchor = Array.from(container!.querySelectorAll('a')).find(
      (a) => a.textContent?.trim() === m.journal_form_missing_account_link(),
    )!;
    expect(anchor.getAttribute('href')).toBe('/settings');
    sessionStorage.clear();
    anchor.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    expect(sessionStorage.getItem('aoiko:settings-target')).toBe('accounts');
    window.history.pushState(null, '', '/');
  });
});

describe('不動産のモード', () => {
  async function realEstate(): Promise<void> {
    await setSetting('realEstateIncomeEnabled', true);
    await waitFor(() => ledger.realEstateIncomeEnabled, '不動産');
  }

  function mode(label: string): void {
    button(label).click();
    flushSync();
  }

  test('両側で資産・負債・純資産と不動産の収益・費用を選べる', async () => {
    await realEstate();
    const business = accountOptions('debit-account-0');
    mode(m.journal_form_income_type_real_estate());

    for (const name of ['debit-account-0', 'credit-account-0']) {
      const offered = accountOptions(name);
      expect(offered).toEqual(
        expect.arrayContaining(['1110', '1130', '2160', '3120', '4210', '5330']),
      );
      expect(offered).not.toContain('4110');
      expect(offered).not.toContain('5200');
    }
    expect(business).toEqual(
      ledger.accounts.filter((a) => a.incomeType !== 'realEstate').map((a) => a.code),
    );
  });

  test('家賃の受け取りと修繕費を記帳でき、不動産の損益と貸借対照表に反映される', async () => {
    await realEstate();
    mode(m.journal_form_income_type_real_estate());
    type('entryDescription', '家賃');
    choose('debit-account-0', '1130');
    choose('credit-account-0', '4210');
    type('debit-amount-0', '80000');
    const rent = await submit();
    type('entryDescription', '修繕');
    choose('debit-account-0', '5330');
    choose('credit-account-0', '1130');
    type('debit-amount-0', '3000');
    const repair = await submit();

    expect(summary(rent)).toEqual(['credit 4210 80000 0', 'debit 1130 80000 0']);
    expect(summary(repair)).toEqual(['credit 1130 3000 0', 'debit 5330 3000 0']);
    const realEstatePL = await buildPL(2026, undefined, 'realEstate');
    const businessPL = await buildPL(2026, undefined, 'business');
    expect([realEstatePL.totalRevenue, realEstatePL.totalExpense]).toEqual(['80000', '3000']);
    expect([businessPL.totalRevenue, businessPL.totalExpense]).toEqual(['0', '0']);
    const bs = await buildBS(2026);
    expect(bs.assets.map((r) => [r.accountCode, r.balance])).toEqual([['1130', '77000']]);
    expect(bs.totalAssets).toBe(bs.totalLiabilitiesAndEquity);
  });

  test('切り替えは資産の科目を残し、事業の費用の欄を属性ごと空にする', async () => {
    await realEstate();
    choose('debit-account-0', '5200');
    q<HTMLInputElement>('input[type="checkbox"]').click();
    type('debit-home-office-ratio-0', '0.5');
    choose('credit-account-0', '1130');

    mode(m.journal_form_income_type_real_estate());

    expect([value('debit-account-0'), value('credit-account-0')]).toEqual(['', '1130']);
    choose('debit-account-0', '5330');
    expect(q<HTMLInputElement>('input[type="checkbox"]').checked).toBe(true);
    expect(value('debit-home-office-ratio-0')).toBe('');
  });

  test('項目は所得区分に合うものだけを並べ、資産の項目はどちらにも出る', async () => {
    await realEstate();
    await addItem({ id: 'biz', name: 'biz', accountCode: '5200' });
    await addItem({ id: 'cash', name: 'cash', accountCode: '1110' });
    await db.frequentItems.add({
      ...A,
      id: 'rent',
      name: 'rent',
      accountCode: '4210',
      amount: '80000',
    });
    await waitFor(() => ledger.frequentItems.length === 3, '項目');
    expect(itemOptions().sort()).toEqual(['biz', 'cash']);

    mode(m.journal_form_income_type_real_estate());

    expect(itemOptions().sort()).toEqual(['cash', 'rent']);
    await apply('rent');
    expect(select('debit-account-0').selectedOptions[0]?.textContent?.trim()).toBe('1130 普通預金');
    expect(select('credit-account-0').selectedOptions[0]?.textContent?.trim()).toBe(
      '4210 賃貸料（不動産）',
    );
    expect(summary(await submit())).toEqual(['credit 4210 80000 0.1', 'debit 1130 80000 0']);
  });
});

describe('仕訳から作った項目で記帳し直す', () => {
  type Spec = [LineSide, string, string, number, string?];

  const CASES: [string, Spec[], Record<string, string>, boolean][] = [
    [
      '費用',
      [
        ['debit', '5200', '1100', 0.1],
        ['credit', '1130', '1100', 0],
      ],
      {},
      false,
    ],
    [
      '軽減税率の費用を未払で',
      [
        ['debit', '5170', '540', 0.08],
        ['credit', '2120', '540', 0],
      ],
      {},
      false,
    ],
    [
      '売上',
      [
        ['debit', '1310', '5000', 0],
        ['credit', '4110', '5000', 0.1],
      ],
      {},
      false,
    ],
    [
      '家事按分 0.3',
      [
        ['debit', '5260', '3000', 0.1, '0.3'],
        ['debit', '1610', '7000', 0],
        ['credit', '1130', '10000', 0],
      ],
      { '5260': '0.3' },
      false,
    ],
    [
      '不動産の収入',
      [
        ['debit', '1130', '80000', 0],
        ['credit', '4210', '80000', 0],
      ],
      {},
      true,
    ],
  ];

  describe.each(CASES)('%s', (_label, specs, ratios, isRealEstate) => {
    test.each([true, false])('金額を登録する：%s', async (withAmount) => {
      if (Object.keys(ratios).length > 0) {
        await setSetting('homeOfficeAccountRatios', ratios);
      }
      if (isRealEstate) {
        await setSetting('realEstateIncomeEnabled', true);
        await waitFor(() => ledger.realEstateIncomeEnabled, '不動産');
        button(m.journal_form_income_type_real_estate()).click();
        flushSync();
      }
      const original: JournalLine[] = specs.map(
        ([side, accountCode, amount, taxRate, ratio], i) => ({
          id: `o${i}`,
          entryId: 'original',
          side,
          accountCode,
          amount,
          amountIndexed: toIndexable(amount),
          taxRate,
          taxIncluded: true,
          invoiceCompliant: false,
          ...(ratio ? { homeOfficeRatio: ratio } : {}),
        }),
      );
      const source = itemFromEntry(
        { status: 'confirmed', description: '元の仕訳' },
        original,
        ledger.allAccounts,
        ratios,
      )!;
      expect(source).not.toBeNull();
      await saveFrequentItem({
        ...source.input,
        amount: withAmount ? source.offeredAmount : '',
      });
      await waitFor(() => itemOptions().includes('元の仕訳'), '項目');

      await apply(ledger.frequentItems[0]!.id);
      if (!withAmount) {
        const side =
          specs.at(-1)![1] === '4210' || specs.at(-1)![1] === '4110' ? 'credit' : 'debit';
        type(`${side}-amount-0`, source.offeredAmount);
        if (side === 'credit') {
          type('debit-amount-0', source.offeredAmount);
        }
      }
      const booked = await submit();

      expect(summary(booked)).toEqual(summary(original));
    });
  });
});
