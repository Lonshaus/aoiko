import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { db } from '../db/db';
import type { FrequentItem, JournalEntry, JournalLine, LineSide } from '../db/types';
import { toIndexable } from '../lib/decimal';
import { ACCOUNTS_2026 } from '../tax-schema/2026';
import {
  addFrequentItem,
  applyFrequentItem,
  emptyItemInput,
  emptyLine,
  emptyUnofferedLines,
  frequentItemProblem,
  inputFromItem,
  itemFitsMode,
  itemFromEntry,
  saveFrequentItem,
  type DraftLine,
  type FrequentItemInput,
  type ItemFormState,
} from './frequent-items';

function item(extra: Partial<FrequentItem>): FrequentItem {
  return { id: 'i', name: '項目', accountCode: '5200', createdAt: 1, updatedAt: 1, ...extra };
}

function input(extra: Partial<FrequentItemInput>): FrequentItemInput {
  return { ...emptyItemInput(), name: '家賃', accountCode: '5260', ...extra };
}

function form(extra: Partial<ItemFormState> = {}): ItemFormState {
  return { debits: [emptyLine()], credits: [emptyLine()], description: '', ...extra };
}

const CONTEXT = { chart: ACCOUNTS_2026, ratios: { '5260': '0.3' } };

const bare = (l: DraftLine) => {
  const { id: _id, ...rest } = l;
  return rest;
};

beforeEach(async () => {
  await db.delete();
  await db.open();
});

afterEach(async () => {
  await db.delete();
});

describe('項目の検証と保存', () => {
  test.each<[string, Partial<FrequentItemInput>, string | null]>([
    ['名前が空', { name: '   ' }, 'nameRequired'],
    ['名前が 61 文字', { name: 'あ'.repeat(61) }, 'nameTooLong'],
    ['名前が 60 文字', { name: 'あ'.repeat(60) }, null],
    ['名前に制御文字', { name: 'a‮b' }, 'nameUnsafe'],
    ['同じ名前', { name: ' 登録済み ' }, 'nameDuplicate'],
    ['科目なし', { accountCode: '' }, 'accountRequired'],
    ['支払科目が同じ', { paymentAccountCode: '5260' }, 'paymentSame'],
    ['金額が文字', { amount: 'abc' }, 'amountInvalid'],
    ['金額が小数', { amount: '1.5' }, 'amountInvalid'],
    ['金額が過大', { amount: '100000000000000' }, 'amountInvalid'],
    ['桁区切りの金額', { amount: '1,000' }, null],
  ])('%s', (_label, extra, expected) => {
    expect(frequentItemProblem(input(extra), [item({ id: 'x', name: '登録済み' })])).toBe(expected);
  });

  test('編集中の項目自身とは名前が重ならない', () => {
    expect(
      frequentItemProblem(input({ name: '登録済み' }), [item({ name: '登録済み' })], 'i'),
    ).toBeNull();
  });

  test('前後の空白を除き、金額は標準の形で保存し、空欄の項目は持たない', async () => {
    await saveFrequentItem(input({ name: ' 家賃 ', amount: '1,000', taxRate: 0 }));
    await saveFrequentItem(input({ name: '電話', accountCode: '5150' }));

    const rows = await db.frequentItems.orderBy('name').toArray();

    expect(rows.map((r) => Object.keys(r).sort())).toEqual([
      ['accountCode', 'amount', 'createdAt', 'id', 'name', 'taxRate', 'updatedAt'],
      ['accountCode', 'createdAt', 'id', 'name', 'updatedAt'],
    ]);
    expect(rows[0]).toMatchObject({ name: '家賃', amount: '1000', taxRate: 0 });
  });

  test('編集は同じ行を書き換え、問題があれば何も書かない', async () => {
    await saveFrequentItem(input({}));
    const [row] = await db.frequentItems.toArray();

    expect(await saveFrequentItem({ ...inputFromItem(row!), accountCode: '' }, row!.id)).toBe(
      'accountRequired',
    );
    expect(await db.frequentItems.toArray()).toEqual([row]);

    await saveFrequentItem({ ...inputFromItem(row!), name: '新しい家賃' }, row!.id);
    const after = await db.frequentItems.toArray();
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id: row!.id, createdAt: row!.createdAt, name: '新しい家賃' });
  });
});

describe('項目を入力欄へ適用する', () => {
  test.each<[string, string, 'debit' | 'credit']>([
    ['費用', '5200', 'debit'],
    ['収益', '4110', 'credit'],
    ['資産', '1510', 'debit'],
    ['負債', '2160', 'debit'],
    ['純資産', '3120', 'credit'],
  ])('%sの項目は決まった側の最初の行に入る', (_label, accountCode, side) => {
    const result = applyFrequentItem(
      form(),
      item({ accountCode, paymentAccountCode: '1130' }),
      null,
      CONTEXT,
    );
    const own = side === 'debit' ? result.debits[0]! : result.credits[0]!;
    const other = side === 'debit' ? result.credits[0]! : result.debits[0]!;
    expect([own.accountCode, other.accountCode, other.taxRate]).toEqual([accountCode, '1130', 0]);
    expect(result.description).toBe('項目');
  });

  test('税率は項目の値、無ければ科目の既定', () => {
    const own = applyFrequentItem(form(), item({ taxRate: 0.08 }), null, CONTEXT);
    const fallback = applyFrequentItem(form(), item({}), null, CONTEXT);
    expect([own.debits[0]!.taxRate, fallback.debits[0]!.taxRate]).toEqual([0.08, 0.1]);
  });

  test('家事按分の既定比率は借方の行にだけ入る', () => {
    const expense = applyFrequentItem(form(), item({ accountCode: '5260' }), null, CONTEXT);
    expect([expense.debits[0]!.homeOfficeRatio, expense.credits[0]!.homeOfficeRatio]).toEqual([
      '0.3',
      '',
    ]);
  });

  test('1 行ずつなら両側へ金額を入れ、支払科目が無くても同じ', () => {
    const result = applyFrequentItem(form(), item({ amount: '500' }), null, CONTEXT);
    expect([result.debits[0]!.amount, result.credits[0]!.amount]).toEqual(['500', '500']);
    expect(result.credits[0]!.accountCode).toBe('');
    expect(result.mirrorCreditId).toBe(result.credits[0]!.id);
  });

  test('複数行では項目の行にだけ金額を入れ、ほかの行は変えない', () => {
    const second = { ...emptyLine(), accountCode: '5150', amount: '7', taxIncluded: false };
    const result = applyFrequentItem(
      form({ debits: [emptyLine(), second], description: '手入力' }),
      item({ amount: '500', paymentAccountCode: '1130' }),
      null,
      CONTEXT,
    );
    expect(result.debits.map((l) => l.amount)).toEqual(['500', '7']);
    expect(result.credits[0]!.amount).toBe('');
    expect(result.debits[1]).toEqual(second);
    expect(result.description).toBe('手入力');
    expect(result.mirrorCreditId).toBeUndefined();
  });

  test('入力欄の値は変更しない', () => {
    const before = form();
    const copy = structuredClone(before);
    applyFrequentItem(before, item({ amount: '500' }), null, CONTEXT);
    expect(before).toEqual(copy);
  });

  const A = item({
    id: 'a',
    name: 'A',
    paymentAccountCode: '1130',
    taxRate: 0.1,
    amount: '1000',
  });
  const B = item({ id: 'b', name: 'B', accountCode: '4110' });

  test('切り替えると、直前の項目が入れた値は消える', () => {
    const first = applyFrequentItem(form(), A, null, CONTEXT);
    const second = applyFrequentItem(first, B, first.applied, CONTEXT);
    expect(second.debits[0]).toEqual({ ...emptyLine(), id: first.debits[0]!.id });
    expect([second.credits[0]!.accountCode, second.credits[0]!.amount]).toEqual(['4110', '']);
    expect(second.description).toBe('B');
  });

  test('利用者が変えた金額・税率・摘要は残る', () => {
    const first = applyFrequentItem(form(), A, null, CONTEXT);
    first.debits[0]!.amount = '1200';
    first.credits[0]!.amount = '1200';
    first.debits[0]!.taxRate = 0.08;
    first.description = '手直し';
    const second = applyFrequentItem(first, B, first.applied, CONTEXT);
    expect([second.debits[0]!.amount, second.credits[0]!.amount]).toEqual(['1200', '1200']);
    expect(second.debits[0]!.taxRate).toBe(0.08);
    expect(second.description).toBe('手直し');
  });

  test('次の項目に金額があれば、手直しした金額も置き換える', () => {
    const first = applyFrequentItem(form(), A, null, CONTEXT);
    first.debits[0]!.amount = '1200';
    const second = applyFrequentItem(first, item({ amount: '50' }), first.applied, CONTEXT);
    expect([second.debits[0]!.amount, second.credits[0]!.amount]).toEqual(['50', '50']);
  });

  test('「選択しない」は同じ消し方をする', () => {
    const first = applyFrequentItem(form(), A, null, CONTEXT);
    const cleared = applyFrequentItem(first, null, first.applied, CONTEXT);
    expect(cleared.debits.map(bare)).toEqual([bare(emptyLine())]);
    expect(cleared.credits.map(bare)).toEqual([bare(emptyLine())]);
    expect(cleared.description).toBe('');
    expect(cleared.applied).toBeNull();
  });

  test('空になる行は属性を引き継がず、手直しした金額だけが残る', () => {
    const first = applyFrequentItem(form(), A, null, CONTEXT);
    Object.assign(first.debits[0]!, {
      homeOfficeRatio: '0.5',
      taxCategory: 'badDebt',
      itemId: 'x',
      quantity: '2',
      subAccountId: 's',
      amount: '1234',
    });
    const second = applyFrequentItem(first, B, first.applied, CONTEXT);
    expect(second.debits[0]).toEqual({
      ...emptyLine(),
      id: first.debits[0]!.id,
      amount: '1234',
    });
  });

  test('同じ科目でも、項目を適用する行は税込に戻し属性を消す', () => {
    const line = { ...emptyLine(), accountCode: '5200', taxIncluded: false, subAccountId: 's' };
    const result = applyFrequentItem(form({ debits: [line] }), item({}), null, CONTEXT);
    expect([result.debits[0]!.taxIncluded, result.debits[0]!.subAccountId]).toEqual([true, '']);
  });
});

describe('所得区分', () => {
  test.each<[string, boolean, boolean]>([
    ['5200', true, false],
    ['4110', true, false],
    ['4210', false, true],
    ['5330', false, true],
    ['1130', true, true],
    ['3120', true, true],
    ['9999', false, false],
  ])('%s の項目', (accountCode, business, realEstate) => {
    expect(itemFitsMode(item({ accountCode }), ACCOUNTS_2026, 'business')).toBe(business);
    expect(itemFitsMode(item({ accountCode }), ACCOUNTS_2026, 'realEstate')).toBe(realEstate);
  });

  test('切り替えは選べない科目の行だけを空にする', () => {
    const cash = { ...emptyLine(), accountCode: '1130', subAccountId: 's', amount: '5' };
    const expense = {
      ...emptyLine(),
      accountCode: '5200',
      subAccountId: 's',
      amount: '5',
      taxRate: 0.1,
      taxIncluded: false,
      homeOfficeRatio: '0.3',
      itemId: 'x',
    };
    const result = emptyUnofferedLines([cash, expense], ACCOUNTS_2026, 'realEstate');
    expect(result[0]).toEqual(cash);
    expect(result[1]).toEqual({ ...emptyLine(), id: expense.id, amount: '5', taxRate: 0.1 });
  });
});

describe('仕訳から項目を作る', () => {
  const entry: Pick<JournalEntry, 'status' | 'originalEntryId' | 'description'> = {
    status: 'confirmed',
    description: '家賃',
  };

  function line(
    side: LineSide,
    accountCode: string,
    amount: string,
    extra: Partial<JournalLine> = {},
  ): JournalLine {
    return {
      id: `${side}-${accountCode}-${amount}`,
      entryId: 'e',
      side,
      accountCode,
      amount,
      amountIndexed: toIndexable(amount),
      taxRate: 0,
      taxIncluded: true,
      invoiceCompliant: false,
      ...extra,
    };
  }

  const simple = (extra: Partial<JournalLine> = {}, pay: Partial<JournalLine> = {}) => [
    line('debit', '5200', '1000', { taxRate: 0.1, ...extra }),
    line('credit', '1130', '1000', pay),
  ];
  const split = (ratio = '0.3') => [
    line('debit', '5260', '3000', { taxRate: 0.1, homeOfficeRatio: ratio }),
    line('debit', '1610', '7000'),
    line('credit', '1130', '10000'),
  ];
  const RATIOS = { '5260': '0.30' };
  const from = (lines: JournalLine[], ratios: Record<string, string> = RATIOS, e = entry) =>
    itemFromEntry(e, lines, ACCOUNTS_2026, ratios);

  test('費用の仕訳は科目・支払科目・税率と金額の候補になる', () => {
    expect(from(simple())).toEqual({
      input: {
        name: '家賃',
        accountCode: '5200',
        paymentAccountCode: '1130',
        taxRate: 0.1,
        amount: '',
      },
      offeredAmount: '1000',
      hasUnsavedExtras: false,
    });
  });

  test('売上の仕訳も作れる', () => {
    const result = from([
      line('debit', '1310', '500'),
      line('credit', '4110', '500', { taxRate: 0.08 }),
    ]);
    expect(result?.input).toMatchObject({ accountCode: '4110', paymentAccountCode: '1310' });
  });

  test('家事按分の仕訳は分割前の金額を候補にする', () => {
    expect(from(split())?.offeredAmount).toBe('10000');
  });

  test('分割を作り直せない金額は候補にしない', () => {
    const lines = split();
    lines[0] = line('debit', '5260', '4000', { taxRate: 0.1, homeOfficeRatio: '0.3' });
    lines[1] = line('debit', '1610', '6000');
    expect(from(lines)?.offeredAmount).toBe('');
  });

  test('支払額をそのまま経費にした仕訳は、同じ比率で分割されるので作れない', () => {
    const lines = [
      line('debit', '5260', '10000', { homeOfficeRatio: '0.30' }),
      line('credit', '1130', '10000'),
    ];
    expect(from(lines)).toBeNull();
  });

  test('同じ比率でも分割が起きない金額は作れる', () => {
    const lines = [
      line('debit', '5260', '50', { homeOfficeRatio: '0.99' }),
      line('credit', '1130', '50'),
    ];
    expect(from(lines, { '5260': '0.99' })?.offeredAmount).toBe('50');
  });

  test('登録しない内容があれば知らせる', () => {
    expect(from(simple({ subAccountId: 's' }))?.hasUnsavedExtras).toBe(true);
    expect(from(simple({ itemId: 'x', quantity: '1' }))?.hasUnsavedExtras).toBe(true);
    expect(from(simple({ invoiceCompliant: true }))?.hasUnsavedExtras).toBe(true);
  });

  test.each<[string, JournalLine[], Record<string, string>?]>([
    ['経費の返金', [line('debit', '1130', '10'), line('credit', '5200', '10')]],
    ['売上の返品', [line('debit', '4110', '10'), line('credit', '1130', '10')]],
    ['exportExempt', simple({ taxRate: 0, taxCategory: 'exportExempt' })],
    ['importTax10', simple({ taxRate: 0, taxCategory: 'importTax10' })],
    ['reverseCharge', simple({ taxRate: 0, taxCategory: 'reverseCharge' })],
    ['用途区分が common', simple({ inputUsageCategory: 'common' })],
    ['税抜の行', simple({ taxIncluded: false })],
    [
      '譲渡対価のある行',
      [
        line('debit', '1110', '1000'),
        line('credit', '4910', '1000', { taxRate: 0.1, taxableTransferConsideration: '1000' }),
      ],
    ],
    ['扱えない税率', simple({ taxRate: 0.05 })],
    ['支払側に税率', simple({}, { taxRate: 0.1 })],
    ['支払側に税区分', simple({}, { taxCategory: 'exempt' })],
    ['既定と違う比率', split('0.5')],
    ['既定が無いのに比率がある', split(), {}],
    ['既定があるのに比率が無い', simple(), { '5200': '0.5' }],
    [
      '支払側に比率',
      [
        line('debit', '1130', '5000', { homeOfficeRatio: '0.5' }),
        line('debit', '1610', '5000'),
        line('credit', '4110', '10000'),
      ],
    ],
    ['複合仕訳', [...simple(), line('debit', '5150', '5'), line('credit', '1110', '5')]],
    ['費用と収益の両方', [line('debit', '5200', '10'), line('credit', '4110', '10')]],
    ['資産どうし', [line('debit', '1130', '10'), line('credit', '1110', '10')]],
    ['勘定科目に無いコード', [line('debit', '9999', '10'), line('credit', '1130', '10')]],
  ])('%s では作れない', (_label, lines, ratios) => {
    expect(from(lines, ratios ?? RATIOS)).toBeNull();
  });

  test.each<[string, Partial<JournalEntry>]>([
    ['訂正仕訳', { originalEntryId: 'x' }],
    ['訂正済み', { status: 'reversed' }],
  ])('%sでは作れない', (_label, extra) => {
    expect(from(simple(), RATIOS, { ...entry, ...extra })).toBeNull();
  });
});

describe('項目の追加', () => {
  test('保存した行を返し、指定の無い支払・税率・金額は持たない', async () => {
    const result = await addFrequentItem(input({ name: ' 推し活グッズ ', accountCode: '5200' }));

    const rows = await db.frequentItems.toArray();
    expect(rows).toHaveLength(1);
    expect(result).toEqual({ item: rows[0] });
    expect(Object.keys(rows[0]!).sort()).toEqual([
      'accountCode',
      'createdAt',
      'id',
      'name',
      'updatedAt',
    ]);
    expect(rows[0]).toMatchObject({ name: '推し活グッズ', accountCode: '5200' });
  });

  test.each<[Partial<FrequentItemInput>, string]>([
    [{ name: '  ' }, 'nameRequired'],
    [{ name: 'あ'.repeat(61) }, 'nameTooLong'],
    [{ name: `家${String.fromCharCode(0x202e)}賃` }, 'nameUnsafe'],
    [{ name: '登録済み' }, 'nameDuplicate'],
    [{ accountCode: '' }, 'accountRequired'],
    [{ paymentAccountCode: '5260' }, 'paymentSame'],
    [{ amount: 'abc' }, 'amountInvalid'],
  ])('%o は %s を返して何も書かない', async (extra, problem) => {
    await db.frequentItems.put(item({ id: 'x', name: '登録済み' }));
    const before = await db.frequentItems.toArray();

    expect(await addFrequentItem(input(extra))).toEqual({ problem });
    expect(await db.frequentItems.toArray()).toEqual(before);
  });
});
