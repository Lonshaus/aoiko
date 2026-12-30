import { beforeEach, describe, expect, test } from 'vitest';
import { db } from '../db/db';
import type { JournalEntry, JournalLine, PendingItem } from '../db/types';
import { D, type Decimal } from '../lib/decimal';
import { ACCOUNTS_2026 } from '../tax-schema/2026/accounts';
import { ITEM_WORDS, type Outcome } from '../tax-schema/2026/item-words';
import { processYear } from './consumption-tax';
import { emptyLine, type DraftLine } from './frequent-items';
import type { InvoiceSettings } from './invoice-answer';
import { buildManualEntry, saveManualEntry } from './manual-entry';
import {
  applyItem,
  canSave,
  initialState,
  isPristine,
  ownUseMinimum,
  pendingForm,
  pendingFromState,
  planEntry,
  ratioFromPercent,
  resolveSelection,
  stateFromPending,
  withSelection,
  type Movement,
  type PendingForm,
  type SimpleContext,
  type SimpleKind,
  type SimplePlan,
  type SimpleState,
} from './simple-entry';
import { stateFromDraft } from './hand-over';

const GENERAL: InvoiceSettings = {
  taxRegistration: 'taxable',
  taxFilingMethod: 'general',
  smallAmountSpecial: {},
};
const SMALL: InvoiceSettings = {
  ...GENERAL,
  smallAmountSpecial: { basePeriodSales: D(5_000_000) },
};
const EXEMPT: InvoiceSettings = {
  taxRegistration: 'tax-free',
  taxFilingMethod: undefined,
  smallAmountSpecial: {},
};
const context = (over: Partial<SimpleContext> = {}): SimpleContext => ({
  chart: ACCOUNTS_2026,
  ratios: {},
  invoiceSettings: EXEMPT,
  industries: [],
  subAccounts: [
    { id: 'bankA', accountCode: '1130', name: 'A銀行' },
    { id: 'bankB', accountCode: '1130', name: 'B銀行' },
    { id: 'card', accountCode: '2120', name: 'カード' },
  ],
  ...over,
});
const DATE = '2026-03-04';
const state = (kind: SimpleKind, over: Partial<SimpleState> = {}): SimpleState => ({
  ...initialState(DATE, kind),
  description: '内容',
  ...over,
});
const word = (id: string, ...answers: string[]) =>
  ({ type: 'word', id, answers }) as SimpleState['selection'];
const account = (code: string, rate?: number) => ({
  type: 'account' as const,
  code,
  ...(rate === undefined ? {} : { rate }),
});
// 行を「貸借 科目 金額 税率 [按分] [請求書] [メモ] [補助]」の形にそろえる
function shape(lines: readonly JournalLine[]): string[] {
  return lines.map((l) =>
    [
      l.side === 'debit' ? 'dr' : 'cr',
      l.accountCode,
      l.amount,
      String(l.taxRate),
      ...(l.homeOfficeRatio ? [`share=${l.homeOfficeRatio}`] : []),
      ...(l.invoiceCompliant ? ['invoice'] : []),
      ...(l.memo ? [l.memo] : []),
      ...(l.subAccountId ? [`sub=${l.subAccountId}`] : []),
    ].join(' '),
  );
}
function build(plan: SimplePlan, date = DATE) {
  return buildManualEntry({
    date,
    description: '内容',
    department: '',
    debits: plan.debits,
    credits: plan.credits,
    now: 1,
    ...(plan.invoiceTotal ? { invoiceTotal: plan.invoiceTotal } : {}),
  });
}
function booked(s: SimpleState, c: SimpleContext = context()): string[] {
  const plan = planEntry(s, c);
  expect(plan.missing).toEqual([]);
  expect(plan.block).toBeNull();
  return shape(build(plan, s.date).lines);
}
// 借方・貸方の入力で手で打った場合の仕訳。id と時刻を除いて突き合わせる
function byHand(debits: Partial<DraftLine>[], credits: Partial<DraftLine>[]) {
  const line = (l: Partial<DraftLine>): DraftLine => ({ ...emptyLine(), ...l });
  return comparable(
    buildManualEntry({
      date: DATE,
      description: '内容',
      department: '',
      debits: debits.map(line),
      credits: credits.map(line),
      now: 1,
    }),
  );
}
function comparable({ entry, lines }: { entry: JournalEntry; lines: JournalLine[] }) {
  const { id: _id, ...head } = entry;
  return {
    entry: head,
    lines: lines.map(({ id: _line, entryId: _entry, ...rest }) => rest),
  };
}

describe('支払方法ごとの支出', () => {
  for (const [payment, sub] of [
    ['1110', ''],
    ['1130', 'bankA'],
    ['2120', 'card'],
    ['3120', ''],
  ] as const) {
    test(`${payment} で払った支出は、手で打った仕訳と同じになる`, () => {
      const plan = planEntry(
        state('expense', {
          selection: word('stationery'),
          payment,
          creditSub: sub,
          amount: '1,100',
        }),
        context(),
      );
      expect(plan.missing).toEqual([]);
      expect(comparable(build(plan))).toEqual(
        byHand(
          [{ accountCode: '5200', amount: '1100', taxRate: 0.1 }],
          [{ accountCode: payment, amount: '1100', subAccountId: sub }],
        ),
      );
    });
  }

  test('他の科目の補助科目は行に入れない', () => {
    const lines = booked(
      state('expense', {
        selection: word('stationery'),
        payment: '1110',
        creditSub: 'bankA',
        amount: '100',
      }),
    );
    expect(lines).toEqual(['dr 5200 100 0.1', 'cr 1110 100 0']);
  });

  test('私用のものを自分のお金で払うと仕訳は要らない', () => {
    const plan = planEntry(
      state('expense', { selection: account('1610'), payment: '3120', amount: '500' }),
      context(),
    );
    expect(plan.block).toEqual({ type: 'noEntry', reason: 'privateOwnMoney' });
    expect(canSave(plan, '内容')).toBe(false);
  });

  test('私用のものを事業の口座から払うと事業主貸になる', () => {
    expect(
      booked(state('expense', { selection: account('1610'), payment: '1130', amount: '500' })),
    ).toEqual(['dr 1610 500 0', 'cr 1130 500 0']);
  });
});

describe('お金の移動', () => {
  const cases: [Movement, Partial<SimpleState>, Partial<DraftLine>[], Partial<DraftLine>[]][] = [
    [
      'cardSettlement',
      { debitSub: 'card', creditSub: 'bankA' },
      [{ accountCode: '2120', subAccountId: 'card' }],
      [{ accountCode: '1130', subAccountId: 'bankA' }],
    ],
    ['drawing', { payment: '1130' }, [{ accountCode: '1610' }], [{ accountCode: '1130' }]],
    ['drawing', { payment: '1110' }, [{ accountCode: '1610' }], [{ accountCode: '1110' }]],
    ['contribution', { payment: '1130' }, [{ accountCode: '1130' }], [{ accountCode: '3120' }]],
    ['contribution', { payment: '1110' }, [{ accountCode: '1110' }], [{ accountCode: '3120' }]],
    ['cashWithdrawal', {}, [{ accountCode: '1110' }], [{ accountCode: '1130' }]],
    ['cashDeposit', {}, [{ accountCode: '1130' }], [{ accountCode: '1110' }]],
    [
      'accountTransfer',
      { debitSub: 'bankB', creditSub: 'bankA' },
      [{ accountCode: '1130', subAccountId: 'bankB' }],
      [{ accountCode: '1130', subAccountId: 'bankA' }],
    ],
    ['loanReceived', {}, [{ accountCode: '1130' }], [{ accountCode: '2160' }]],
    [
      'salesRefund',
      { payment: '1130' },
      [{ accountCode: '4110', taxRate: 0.1 }],
      [{ accountCode: '1130' }],
    ],
    [
      'salesRefund',
      { payment: '1110', rate: 0.08 },
      [{ accountCode: '4110', taxRate: 0.08 }],
      [{ accountCode: '1110' }],
    ],
  ];
  for (const [movement, over, debits, credits] of cases) {
    test(`${movement} ${over.payment ?? ''} ${over.rate ?? ''}`, () => {
      const plan = planEntry(state('movement', { movement, amount: '48200', ...over }), context());
      expect(plan.missing).toEqual([]);
      expect(comparable(build(plan))).toEqual(
        byHand(
          debits.map((d) => ({ ...d, amount: '48200' })),
          credits.map((c) => ({ ...c, amount: '48200' })),
        ),
      );
    });
  }

  test('借入の返済は元本と利息の 2 行で、0 の行は書かない', () => {
    expect(
      booked(state('movement', { movement: 'loanRepaid', amount: '50000', interest: '1200' })),
    ).toEqual(['dr 2160 50000 0', 'dr 5250 1200 0', 'cr 1130 51200 0']);
    expect(
      booked(state('movement', { movement: 'loanRepaid', amount: '50000', interest: '0' })),
    ).toEqual(['dr 2160 50000 0', 'cr 1130 50000 0']);
  });

  test('口座の間の移動は違う 2 つの補助科目が要る', () => {
    const plan = planEntry(
      state('movement', {
        movement: 'accountTransfer',
        amount: '1',
        debitSub: 'bankA',
        creditSub: 'bankA',
      }),
      context(),
    );
    expect(plan.missing).toEqual(['subAccount']);
  });

  for (const movement of ['securityDeposit', 'paidForClient', 'prepaidCard'] as const) {
    test(`${movement} は借方・貸方の入力へ送る`, () => {
      const plan = planEntry(state('movement', { movement, amount: '100' }), context());
      expect(plan.block).toEqual({ type: 'detailed', reason: movement });
      expect(plan.debits[0]?.amount).toBe('100');
    });
  }
});

describe('語の結果の種類', () => {
  test('質問に答えると科目と按分が決まる', () => {
    const c = context({ ratios: { '5150': '0.6' } });
    const s = state('expense', {
      selection: word('mobilePhone', 'shared'),
      payment: '3120',
      amount: '10000',
    });
    expect(booked(s, c)).toEqual([
      'dr 5150 6000 0.1 share=0.6',
      'dr 1610 4000 0',
      'cr 3120 10000 0',
    ]);
  });

  test('共用と答えて登録した比率が無ければ割合が要る', () => {
    const s = state('expense', {
      selection: word('mobilePhone', 'shared'),
      payment: '3120',
      amount: '10000',
    });
    expect(planEntry(s, context()).missing).toEqual(['share']);
    expect(booked({ ...s, sharePercent: '30' })).toEqual([
      'dr 5150 3000 0.1 share=0.3',
      'dr 1610 7000 0',
      'cr 3120 10000 0',
    ]);
  });

  test('仕事専用と答えたら、登録した比率があっても按分しない。欄は残って直せる', () => {
    const c = context({ ratios: { '5150': '0.6' } });
    const s = state('expense', {
      selection: word('mobilePhone', 'businessOnly'),
      payment: '3120',
      amount: '10000',
    });
    const plan = planEntry(s, c);
    expect(plan.show.share).toBe(true);
    expect(plan.sharePercent).toBe('');
    expect(booked(s, c)).toEqual(['dr 5150 10000 0.1', 'cr 3120 10000 0']);
    expect(booked({ ...s, sharePercent: '60' }, c)).toEqual([
      'dr 5150 6000 0.1 share=0.6',
      'dr 1610 4000 0',
      'cr 3120 10000 0',
    ]);
    expect(
      booked(
        state('movement', {
          movement: 'purchaseRefund',
          selection: word('mobilePhone', 'businessOnly'),
          payment: '1130',
          amount: '10000',
        }),
        c,
      ),
    ).toEqual(['dr 1130 10000 0', 'cr 5150 10000 0.1']);
  });

  test('答える前は質問が残る', () => {
    const plan = planEntry(
      state('expense', { selection: word('mobilePhone'), payment: '1110', amount: '1' }),
      context(),
    );
    expect(plan.missing).toEqual(['question']);
    expect(plan.asked).toEqual([
      { question: 'split', answers: ['businessOnly', 'shared'], chosen: '' },
    ]);
  });

  test('飲食の仕方を尋ねてから税率を決める', () => {
    const rate = (eating: string) =>
      resolveSelection(word('meetingBento', 'yes', eating), DATE, context()).leaf;
    expect(rate('eatIn')).toMatchObject({ rate: 0.1 });
    expect(rate('takeaway')).toMatchObject({ rate: 0.08 });
    expect(rate('alcohol')).toMatchObject({ rate: 0.1 });
  });

  test('業種が当たらなければ売上の飲食の質問を出さない', () => {
    const plain = resolveSelection(word('sales'), DATE, context());
    expect(plain.asked).toEqual([]);
    expect(plain.leaf).toMatchObject({ code: '4110', rate: 0.1, note: 'exportSales' });
    const food = resolveSelection(word('sales'), DATE, context({ industries: ['food'] }));
    expect(food.asked.map((q) => q.question)).toEqual(['salesFood']);
  });

  test('軽油の消費税がかからない分は、税率 0 の 2 行目になる', () => {
    expect(
      booked(
        state('expense', {
          selection: word('diesel', 'businessOnly'),
          payment: '1110',
          amount: '10000',
          untaxed: '3000',
        }),
      ),
    ).toEqual(['dr 5200 7000 0.1', 'dr 5200 3000 0', 'cr 1110 10000 0']);
    const over = planEntry(
      state('expense', {
        selection: word('diesel', 'businessOnly'),
        payment: '1110',
        amount: '100',
        untaxed: '100',
      }),
      context(),
    );
    expect(over.missing).toEqual(['untaxed']);
  });

  test('元本と利息に分かれる語', () => {
    expect(
      booked(
        state('expense', {
          selection: word('rentalLoanInterest'),
          payment: '1130',
          amount: '80000',
          interest: '5000',
        }),
      ),
    ).toEqual(['dr 2160 80000 0', 'dr 5350 5000 0', 'cr 1130 85000 0']);
  });

  test('借方・貸方の入力や開業設定へ送る語は行き先と理由を返す', () => {
    const plan = (id: string, ...answers: string[]) =>
      planEntry(
        state('expense', { selection: word(id, ...answers), payment: '1110', amount: '1' }),
        context(),
      ).block;
    expect(plan('vehicleInspection')).toEqual({ type: 'detailed', reason: 'breakdown' });
    expect(plan('preOpening', 'yes')).toEqual({ type: 'openingSetup', reason: 'beforeOpening' });
    expect(plan('preOpening', 'no')).toEqual({ type: 'searchAgain', reason: 'searchAgain' });
  });

  test('語の表のすべての結果が、答えを選び切れば行か行き先になる', () => {
    function paths(outcome: Outcome): string[][] {
      return 'ask' in outcome
        ? outcome.answers.flatMap((a) => paths(a.result).map((p) => [a.answer, ...p]))
        : 'rate' in outcome && outcome.rate === 'askFood'
          ? [['eatIn']]
          : [[]];
    }
    for (const item of ITEM_WORDS) {
      for (const answers of paths(item.result)) {
        const { leaf } = resolveSelection(
          word(item.id, ...answers),
          DATE,
          context({ industries: ['food'] }),
        );
        expect(leaf, `${item.id} ${answers.join(',')}`).not.toBeNull();
        const plan = planEntry(
          state(item.kind, {
            selection: word(item.id, ...answers),
            payment: '1110',
            amount: '1000',
            interest: '1',
            cost: '1',
            price: '2',
            sharePercent: '50',
            businessOnly: 'yes',
            incomeSource: 'new',
          }),
          context({ industries: ['food'] }),
        );
        expect(plan.block === null ? plan.missing : [], item.id).toEqual([]);
        if (plan.block === null) {
          expect(() => build(plan), item.id).not.toThrow();
        }
      }
    }
  });
});

describe('入金', () => {
  const sales = (over: Partial<SimpleState>) =>
    state('income', { selection: word('fees'), ...over });

  test('売上はどの取引かを尋ねる', () => {
    const plan = planEntry(sales({ payment: '1130', amount: '100' }), context());
    expect(plan.show.incomeSource).toBe(true);
    expect(plan.missing).toEqual(['incomeSource']);
  });

  for (const payment of ['1110', '1130', '1610', '1310'] as const) {
    test(`新しい売上を ${payment} で受け取る仕訳は手で打った仕訳と同じ`, () => {
      const plan = planEntry(sales({ incomeSource: 'new', payment, amount: '33000' }), context());
      expect(plan.missing).toEqual([]);
      expect(comparable(build(plan))).toEqual(
        byHand(
          [{ accountCode: payment, amount: '33000' }],
          [{ accountCode: '4110', amount: '33000', taxRate: 0.1 }],
        ),
      );
    });
  }

  test('受け取っていない売上の後、源泉徴収を引かれた入金で売掛金が 0 になる', () => {
    const sale = booked(sales({ incomeSource: 'new', payment: '1310', amount: '100000' }));
    const receipt = booked(
      sales({ incomeSource: 'booked', payment: '1130', amount: '89790', withheld: '10210' }),
    );
    expect(sale).toEqual(['dr 1310 100000 0', 'cr 4110 100000 0.1']);
    expect(receipt).toEqual(['dr 1130 89790 0', 'dr 1610 10210 0', 'cr 1310 100000 0']);
  });

  test('手数料を引かれた入金は 5910 に分かれ、請求書の有無は手数料の額で尋ねる', () => {
    const s = sales({
      incomeSource: 'booked',
      payment: '1130',
      amount: '89330',
      withheld: '10210',
      fee: '460',
    });
    expect(booked(s)).toEqual([
      'dr 1130 89330 0',
      'dr 1610 10210 0',
      'dr 5910 460 0.1',
      'cr 1310 100000 0',
    ]);
    const general = context({ invoiceSettings: GENERAL });
    expect(planEntry(s, general).missing).toEqual(['feeInvoice']);
    expect(booked({ ...s, feeInvoice: 'yes' }, general)[2]).toBe('dr 5910 460 0.1 invoice');
  });

  test('源泉徴収のある新しい売上は総額を売上にする', () => {
    expect(
      booked(sales({ incomeSource: 'new', payment: '1130', amount: '89790', withheld: '10210' })),
    ).toEqual(['dr 1130 89790 0', 'dr 1610 10210 0', 'cr 4110 100000 0.1']);
  });

  test('前金 30,000 と残金 70,000 で売上 100,000 になり、前受金は 0 になる', () => {
    const advance = booked(
      state('income', { selection: word('advanceReceived'), payment: '1130', amount: '30000' }),
    );
    const rest = booked(
      sales({ incomeSource: 'advanceRest', payment: '1130', amount: '70000', advance: '30000' }),
    );
    expect(advance).toEqual(['dr 1130 30000 0', 'cr 2150 30000 0']);
    expect(rest).toEqual(['dr 2150 30000 0', 'dr 1130 70000 0', 'cr 4110 100000 0.1']);
  });

  test('売上ではない入金は「まだ受け取っていない」を出さない', () => {
    const plan = planEntry(
      state('income', { selection: word('loanReceived'), payment: '1310', amount: '1' }),
      context(),
    );
    expect(plan.payments).toEqual(['1110', '1130', '1610']);
    expect(plan.missing).toEqual(['payment']);
  });

  test('事業主借になる入金を自分の口座で受けると仕訳は要らない', () => {
    const plan = planEntry(
      state('income', { selection: word('employmentSalary'), payment: '1610', amount: '1' }),
      context(),
    );
    expect(plan.block).toEqual({ type: 'noEntry', reason: 'ownAccountOwnMoney' });
  });

  test('仕入先からの割戻しは仕入の貸方', () => {
    expect(
      booked(
        state('income', {
          selection: word('supplierRebate', 'food'),
          payment: '1130',
          amount: '500',
        }),
      ),
    ).toEqual(['dr 1130 500 0', 'cr 5020 500 0.08']);
  });

  test('家事消費は 1610 と 4110 だけで、原価 500・売値 1,000 なら 700', () => {
    expect(ownUseMinimum('500', '1000')?.toString()).toBe('700');
    expect(ownUseMinimum('800', '1000')?.toString()).toBe('800');
    expect(ownUseMinimum('0', '1001')?.toString()).toBe('701');
    const s = state('income', { selection: word('ownUse', 'other'), cost: '500', price: '1000' });
    const plan = planEntry(s, context());
    expect(plan.amount).toBe('700');
    expect(plan.show.payment).toBe(false);
    expect(plan.show.incomeSource).toBe(false);
    expect(booked(s)).toEqual(['dr 1610 700 0', 'cr 4110 700 0.1']);
    expect(planEntry({ ...s, ownUseAmount: '699' }, context()).missing).toEqual(['ownUseMinimum']);
    expect(planEntry({ ...s, ownUseAmount: '' }, context()).missing).toEqual(['amount']);
  });
});

describe('固定資産になる支出', () => {
  const car = (over: Partial<SimpleState>) =>
    state('expense', { selection: word('car'), payment: '1130', ...over });

  test('10 万円未満は経費の科目で、私用があれば按分する', () => {
    const c = context({ ratios: { '5200': '0.5' } });
    expect(planEntry(car({ amount: '70000' }), c).missing).toEqual(['businessOnly']);
    expect(booked(car({ amount: '70000', businessOnly: 'no' }), c)).toEqual([
      'dr 5200 35000 0.1 share=0.5',
      'dr 1610 35000 0',
      'cr 1130 70000 0',
    ]);
    expect(booked(car({ amount: '70000', businessOnly: 'yes' }), c)).toEqual([
      'dr 5200 70000 0.1',
      'cr 1130 70000 0',
    ]);
  });

  test('10 万円以上で事業だけなら単価を尋ね、はいは資産、いいえは経費', () => {
    const base = car({ amount: '250000', businessOnly: 'yes' });
    expect(planEntry(base, context()).missing).toEqual(['isAsset']);
    const yes = planEntry({ ...base, isAsset: 'yes' }, context());
    expect(yes.assetRegistration).toEqual({ incomeType: 'business' });
    expect(shape(build(yes).lines)).toEqual(['dr 1514 250000 0.1', 'cr 1130 250000 0']);
    expect(booked({ ...base, isAsset: 'no' })).toEqual(['dr 5200 250000 0.1', 'cr 1130 250000 0']);
  });

  test('10 万円以上で私用にも使うなら借方・貸方の入力へ送る', () => {
    const plan = planEntry(car({ amount: '100000', businessOnly: 'no' }), context());
    expect(plan.block).toEqual({ type: 'detailed', reason: 'sharedAsset' });
    expect(plan.debits[0]).toMatchObject({ accountCode: '1514', amount: '100000' });
  });

  test('建物と土地は金額によらず事業だけかを尋ね、土地は台帳に残さない', () => {
    const land = planEntry(
      state('expense', {
        selection: word('land'),
        payment: '1130',
        amount: '50000',
        businessOnly: 'yes',
      }),
      context(),
    );
    expect(land.missing).toEqual([]);
    expect(land.assetRegistration).toBeNull();
    const building = planEntry(
      state('expense', {
        selection: word('building'),
        payment: '1130',
        amount: '50000',
        businessOnly: 'yes',
      }),
      context(),
    );
    expect(building.assetRegistration).toEqual({ incomeType: 'business' });
  });

  test('賃貸物件の改良は不動産の資産、10 万円未満は修繕費（不動産）', () => {
    const rental = (amount: string) =>
      planEntry(
        state('expense', {
          selection: word('rentalRepair', 'upgrade'),
          payment: '1130',
          amount,
          businessOnly: 'yes',
          isAsset: 'yes',
        }),
        context(),
      );
    expect(rental('300000').assetRegistration).toEqual({ incomeType: 'realEstate' });
    const small = rental('90000');
    expect(small.account).toBe('5330');
    expect(small.assetRegistration).toBeNull();
  });

  for (const source of ['history', 'frequent', 'list', 'ai'] as const) {
    test(`${source} から選んだ 5200 が 250,000 円なら資産かを尋ねる`, () => {
      const base = state('expense', {
        selection: account('5200', source === 'list' ? undefined : 0.1),
        payment: '1130',
        amount: '250000',
      });
      expect(planEntry(base, context()).missing).toEqual(['businessOnly']);
      const asked = { ...base, businessOnly: 'yes' as const };
      expect(planEntry(asked, context()).missing).toEqual(['isAsset']);
      const picking = { ...asked, isAsset: 'yes' as const };
      expect(planEntry(picking, context()).missing).toEqual(['assetAccount']);
      const plan = planEntry({ ...picking, assetAccount: '1510' }, context());
      expect(plan.assetRegistration).toEqual({ incomeType: 'business' });
      expect(shape(build(plan).lines)[0]).toBe('dr 1510 250000 0.1');
      expect(booked({ ...asked, isAsset: 'no' })[0]).toBe('dr 5200 250000 0.1');
    });
  }

  test('99,999 円の 5200 は尋ねない', () => {
    const s = state('expense', { selection: account('5200'), payment: '1130', amount: '99999' });
    expect(planEntry(s, context()).show.businessOnly).toBe(false);
  });
});

describe('初期値の税率と按分', () => {
  const rateOf = (s: SimpleState) => planEntry(s, context()).rate;
  test('語は表の率、科目の一覧は科目の既定、履歴とよく使う項目はその率', () => {
    expect(rateOf(state('expense', { selection: word('nationalPension') }))).toBe(0);
    expect(rateOf(state('expense', { selection: account('5150') }))).toBe(0.1);
    expect(rateOf(state('expense', { selection: account('5110') }))).toBe(0);
    expect(rateOf(state('expense', { selection: account('5150', 0.08) }))).toBe(0.08);
    expect(rateOf(state('expense', { selection: account('5150'), rate: 0 }))).toBe(0);
  });

  test('科目の一覧から選んだ経費には按分の欄が常にある', () => {
    const plan = planEntry(state('expense', { selection: account('5200') }), context());
    expect(plan.show.share).toBe(true);
    expect(plan.sharePercent).toBe('');
    const registered = planEntry(
      state('expense', { selection: account('5200') }),
      context({ ratios: { '5200': '0.30' } }),
    );
    expect(registered.sharePercent).toBe('30');
  });

  test('割合は比率の文字列にし、登録した比率のままなら同じ文字列にする', () => {
    expect(ratioFromPercent('30', '0.30')).toBe('0.30');
    expect(ratioFromPercent('35')).toBe('0.35');
    expect(ratioFromPercent('100')).toBe('');
    expect(ratioFromPercent('')).toBe('');
    expect(ratioFromPercent('0')).toBeUndefined();
    expect(ratioFromPercent('101')).toBeUndefined();
    expect(ratioFromPercent('abc')).toBeUndefined();
  });

  test('金額の欄の端数と大きすぎる値は保存できない', () => {
    const s = state('expense', { selection: word('stationery'), payment: '1110' });
    expect(planEntry({ ...s, amount: '1.5' }, context()).missing).toEqual(['amount']);
    expect(planEntry({ ...s, amount: '100000000000000' }, context()).missing).toContain('amount');
  });
});

describe('請求書の有無', () => {
  const general = context({ invoiceSettings: GENERAL });
  test('本則課税では答えが要り、初期値は無い', () => {
    const s = state('expense', { selection: word('stationery'), payment: '1110', amount: '1000' });
    expect(planEntry(s, general).missing).toEqual(['invoice']);
    expect(booked({ ...s, invoice: 'yes' }, general)[0]).toBe('dr 5200 1000 0.1 invoice');
    expect(booked({ ...s, invoice: 'no' }, general)[0]).toBe('dr 5200 1000 0.1');
  });

  test('電車の語は理由を先に選び、上限を超えると選び直しになる', () => {
    const s = state('expense', { selection: word('train'), payment: '1110', amount: '20000' });
    expect(booked(s, general)[0]).toContain('請求書不要（3万円未満の公共交通機関）');
    const over = planEntry({ ...s, amount: '30000' }, general);
    expect(over.missing).toEqual(['invoice']);
    expect(over.invoiceChoices).toEqual(['yes', 'post', 'no']);
  });

  test('少額特例の期間の 1 万円未満は尋ねない', () => {
    const plan = planEntry(
      state('expense', { selection: word('stationery'), payment: '1110', amount: '9999' }),
      context({ invoiceSettings: SMALL }),
    );
    expect(plan.show.invoice).toBe(false);
  });
});

describe('購入の返金', () => {
  beforeEach(async () => {
    await db.delete();
    await db.open();
    await db.accounts.bulkPut(ACCOUNTS_2026.map((a) => ({ ...a })));
  });

  async function net(
    purchase: SimpleState,
    refund: SimpleState,
    c: SimpleContext,
  ): Promise<{ expense: Decimal; inputTax: Decimal }> {
    for (const s of [purchase, refund]) {
      const plan = planEntry(s, c);
      expect(plan.missing).toEqual([]);
      expect(plan.block).toBeNull();
      await saveManualEntry({ ...build(plan, s.date), allowedFiledYears: [] });
    }
    const lines = await db.journalLines.toArray();
    const expense = lines
      .filter((l) => l.accountCode.startsWith('5'))
      .reduce((sum, l) => (l.side === 'debit' ? sum.plus(l.amount) : sum.minus(l.amount)), D(0));
    const processed = await processYear(2026, undefined, {
      smallAmountSpecial: c.invoiceSettings.smallAmountSpecial,
    });
    return { expense, inputTax: processed.input10.plus(processed.input8) };
  }
  const refundOf = (over: Partial<SimpleState>) =>
    state('movement', { movement: 'purchaseRefund', payment: '1130', ...over });

  const cases: {
    name: string;
    settings: InvoiceSettings;
    wordId: string;
    answers: string[];
    amount: string;
    purchaseInvoice: SimpleState['invoice'];
    refundInvoice: SimpleState['invoice'];
    share?: string;
  }[] = [
    {
      name: '請求書のある買い物',
      settings: GENERAL,
      wordId: 'stationery',
      answers: [],
      amount: '11000',
      purchaseInvoice: 'yes',
      refundInvoice: 'yes',
    },
    {
      name: '少額特例の 1 万円未満',
      settings: SMALL,
      wordId: 'stationery',
      answers: [],
      amount: '8800',
      purchaseInvoice: '',
      refundInvoice: 'smallAmount',
    },
    {
      name: '請求書の無い買い物',
      settings: GENERAL,
      wordId: 'stationery',
      answers: [],
      amount: '22000',
      purchaseInvoice: 'no',
      refundInvoice: 'no',
    },
    {
      name: '30% の共用',
      settings: GENERAL,
      wordId: 'mobilePhone',
      answers: ['shared'],
      amount: '9999',
      purchaseInvoice: 'yes',
      refundInvoice: 'yes',
      share: '30',
    },
    {
      name: '2 万円の電車の切符',
      settings: GENERAL,
      wordId: 'train',
      answers: [],
      amount: '20000',
      purchaseInvoice: 'transport',
      refundInvoice: 'transport',
    },
    {
      name: '売上の設定が無いときの、請求書の無い 8,000 円',
      settings: GENERAL,
      wordId: 'stationery',
      answers: [],
      amount: '8000',
      purchaseInvoice: 'no',
      refundInvoice: 'no',
    },
  ];
  for (const c of cases) {
    test(`全額の返金で経費と仕入税額が 0 に戻る：${c.name}`, async () => {
      const shared = c.share === undefined ? {} : { sharePercent: c.share };
      const common = {
        selection: word(c.wordId, ...c.answers),
        amount: c.amount,
        ...shared,
      };
      const result = await net(
        state('expense', { ...common, payment: '1130', invoice: c.purchaseInvoice }),
        refundOf({
          ...common,
          invoice: c.refundInvoice,
          ...(c.wordId === 'stationery' ? { bookedAsAsset: 'no' as const } : {}),
        }),
        context({ invoiceSettings: c.settings }),
      );
      expect(result.expense.toString()).toBe('0');
      expect(result.inputTax.toString()).toBe('0');
    });
  }

  test('少額特例の答えは、特例の期間の 1 万円未満の購入だけに出る', () => {
    const offered = (settings: InvoiceSettings, purchaseAmount: string) =>
      planEntry(
        refundOf({ selection: word('stationery'), amount: '1000', purchaseAmount }),
        context({ invoiceSettings: settings }),
      ).invoiceChoices.includes('smallAmount');
    expect(offered(SMALL, '')).toBe(true);
    expect(offered(SMALL, '10000')).toBe(false);
    expect(offered(GENERAL, '')).toBe(false);
  });

  test('元本と利息に分かれる内容は返金にできず、科目の無い行を保存しない', () => {
    const plan = planEntry(
      refundOf({ selection: word('rentalLoanInterest'), amount: '100' }),
      context(),
    );
    expect(plan.block).toEqual({ type: 'searchAgain', reason: 'pickExpense' });
    expect(canSave(plan, '内容')).toBe(false);
  });

  test('画面に出さない欄の読めない値は保存を妨げない', () => {
    const plan = planEntry(
      state('expense', {
        selection: word('stationery'),
        payment: '1110',
        amount: '100',
        fee: 'abc',
        cost: 'x',
      }),
      context(),
    );
    expect(plan.missing).toEqual([]);
  });

  test('理由の上限は購入のときの金額で見る', () => {
    const plan = planEntry(
      refundOf({ selection: word('train'), amount: '1000', purchaseAmount: '40000' }),
      context({ invoiceSettings: GENERAL }),
    );
    expect(plan.invoiceChoices).toEqual(['yes', 'post', 'no']);
    expect(plan.missing).toEqual(['invoice']);
  });

  test('事業主貸との分け方は支出と同じ端数処理', () => {
    expect(
      booked(
        refundOf({ selection: word('mobilePhone', 'shared'), amount: '9999', sharePercent: '35' }),
      ),
    ).toEqual(['dr 1130 9999 0', 'cr 5150 3500 0.1 share=0.35', 'cr 1610 6499 0']);
  });

  for (const [name, selection] of [
    ['history', account('5200', 0.1)],
    ['frequent', account('5200', 0.1)],
    ['list', account('5200')],
    ['ai', account('5200')],
    ['word', word('computer')],
  ] as const) {
    test(`資産にした買い物の 40,000 円の返金は 5200 に貸方を作らない：${name}`, () => {
      const base = refundOf({ selection, amount: '40000' });
      expect(planEntry(base, context()).missing).toEqual(['bookedAsAsset']);
      const plan = planEntry({ ...base, bookedAsAsset: 'yes' }, context());
      expect(plan.block).toEqual({ type: 'detailed', reason: 'assetRefund' });
      expect(canSave(plan, '内容')).toBe(false);
    });
  }

  test('資産にしていない 70,000 円の返金は 5200 と仕入税額を 0 に戻す', async () => {
    const c = context({ invoiceSettings: GENERAL });
    const result = await net(
      state('expense', {
        selection: word('computer'),
        payment: '1130',
        amount: '70000',
        businessOnly: 'yes',
        invoice: 'yes',
      }),
      refundOf({
        selection: word('computer'),
        amount: '70000',
        bookedAsAsset: 'no',
        invoice: 'yes',
      }),
      c,
    );
    expect(result.expense.toString()).toBe('0');
    expect(result.inputTax.toString()).toBe('0');
  });
});

describe('よく使う項目', () => {
  test('科目・支払・税率・金額・摘要を入れ、決まった 4 つ以外の支払も選べる', () => {
    const next = applyItem(
      state('income', { description: '', movement: 'drawing' }),
      {
        id: 'i',
        name: '家賃',
        accountCode: '5260',
        paymentAccountCode: '2160',
        taxRate: 0,
        amount: '80000',
        createdAt: 1,
        updatedAt: 1,
      },
      ACCOUNTS_2026,
    );
    expect(next).toMatchObject({
      kind: 'expense',
      payment: '2160',
      amount: '80000',
      description: '家賃',
    });
    const plan = planEntry(next, context());
    expect(plan.payments).toEqual(['1110', '1130', '2120', '3120', '2160']);
    expect(shape(build(plan).lines)).toEqual(['dr 5260 80000 0', 'cr 2160 80000 0']);
  });
});

describe('表示を切った科目', () => {
  test('使う科目が切られていれば知らせ、隠れているだけの科目はそのまま使う', () => {
    const chart = ACCOUNTS_2026.map((a) =>
      a.code === '5200' ? { ...a, isActive: false } : { ...a },
    );
    const plan = planEntry(
      state('expense', { selection: word('stationery'), payment: '1110', amount: '1' }),
      context({ chart }),
    );
    expect(plan.inactive).toEqual(['5200']);
    expect(canSave(plan, '内容')).toBe(false);
  });
});

describe('借方・貸方の入力との受け渡し', () => {
  const draft = (debits: Partial<DraftLine>[], credits: Partial<DraftLine>[]) => ({
    date: DATE,
    description: '内容',
    debits: debits.map((l) => ({ ...emptyLine(), ...l })),
    credits: credits.map((l) => ({ ...emptyLine(), ...l })),
  });

  for (const [name, s] of [
    ['支出', state('expense', { selection: account('5150', 0.1), payment: '1110', amount: '100' })],
    [
      '按分のある支出',
      state('expense', {
        selection: account('5150'),
        payment: '3120',
        amount: '1000',
        sharePercent: '30',
      }),
    ],
    [
      '入金',
      state('income', {
        selection: account('4110'),
        payment: '1130',
        amount: '100',
        incomeSource: 'new',
      }),
    ],
    ['カードの引き落とし', state('movement', { movement: 'cardSettlement', amount: '100' })],
    ['生活費', state('movement', { movement: 'drawing', payment: '1110', amount: '100' })],
    ['借入', state('movement', { movement: 'loanReceived', amount: '100' })],
  ] as const) {
    test(`簡易入力の ${name} は行を経て同じ内容に戻る`, () => {
      const plan = planEntry(s, context());
      const back = stateFromDraft(
        { date: DATE, description: '内容', debits: plan.debits, credits: plan.credits },
        context(),
      )!;
      const again = planEntry({ ...back, incomeSource: s.incomeSource }, context());
      expect(shape(build(again).lines)).toEqual(shape(build(plan).lines));
    });
  }

  test('表せない形は null', () => {
    const lines = [{ accountCode: '5200', amount: '1' }];
    const credit = [{ accountCode: '1110', amount: '1' }];
    expect(stateFromDraft(draft([...lines, ...lines], credit), context())).toBeNull();
    expect(
      stateFromDraft(draft([{ ...lines[0], taxCategory: 'exempt' }], credit), context()),
    ).toBeNull();
    expect(
      stateFromDraft(draft([{ ...lines[0], taxIncluded: false }], credit), context()),
    ).toBeNull();
    expect(
      stateFromDraft(draft(lines, [{ accountCode: '1110', amount: '2' }]), context()),
    ).toBeNull();
    expect(
      stateFromDraft(draft([{ accountCode: '1420', amount: '1' }], credit), context()),
    ).toBeNull();
    expect(
      stateFromDraft(draft([{ accountCode: '1510', amount: '1' }], credit), context()),
    ).toBeNull();
  });

  test('日付と金額だけの入力は科目の未定な支出になる', () => {
    expect(
      stateFromDraft(draft([{ amount: '300' }], [{ amount: '300' }]), context()),
    ).toMatchObject({ kind: 'expense', selection: null, amount: '300', rate: null });
  });
});

describe('後で決める', () => {
  const row = (input: ReturnType<typeof pendingFromState>): PendingItem => ({
    ...input,
    id: 'p',
    type: 'undecided',
    createdAt: 1,
    updatedAt: 1,
  });
  function reopen(s: SimpleState, c = context()): SimpleState {
    const stored = stateFromPending(row(pendingFromState(s, planEntry(s, c))), c);
    expect(stored.unreadable).toBe(false);
    return stored.state;
  }

  test('科目の無いまま置いた項目は、入れた値がすべて戻る', () => {
    const s = state('expense', {
      payment: '1130',
      creditSub: 'bankA',
      amount: '1200',
      date: '2026-02-01',
    });
    const back = reopen(s);
    expect(back).toMatchObject({
      kind: 'expense',
      selection: null,
      payment: '1130',
      creditSub: 'bankA',
      amount: '1200',
      date: '2026-02-01',
      description: '内容',
    });
  });

  test('軽油の非課税分は、置いてから記帳しても同じ仕訳になる', () => {
    const c = context({ invoiceSettings: GENERAL });
    const s = state('expense', {
      selection: word('diesel', 'shared'),
      payment: '1130',
      amount: '10000',
      untaxed: '3000',
      sharePercent: '40',
      invoice: 'yes',
    });
    expect(booked(reopen(s, c), c)).toEqual(booked(s, c));
  });

  test('源泉徴収のある新しい売上は、置いてから記帳しても同じ仕訳になる', () => {
    const s = state('income', {
      selection: word('fees'),
      incomeSource: 'new',
      payment: '1130',
      amount: '89790',
      withheld: '10210',
    });
    expect(booked(reopen(s))).toEqual(booked(s));
  });

  test('元利の返済は、置いてから記帳しても利息が残る', () => {
    const s = state('expense', {
      selection: word('rentalLoanInterest'),
      payment: '1130',
      amount: '90000',
      interest: '10000',
    });
    const back = reopen(s);
    expect(back.interest).toBe('10000');
    expect(booked(back)).toEqual(['dr 2160 90000 0', 'dr 5350 10000 0', 'cr 1130 100000 0']);
  });

  test('画面に無い欄の書きかけは捨てて、出ている欄の書きかけは残す', () => {
    const hidden = state('expense', { selection: word('taxAccountant', 'no'), interest: 'x' });
    expect(pendingFromState(hidden, planEntry(hidden, context())).form.interest).toBe('');
    const shown = state('expense', { selection: word('rentalLoanInterest'), interest: 'x' });
    expect(pendingFromState(shown, planEntry(shown, context())).form.interest).toBe('x');
  });

  const stored = (values: object = {}, row: Partial<PendingItem> = {}): PendingItem => ({
    id: 'p',
    type: 'undecided',
    kind: 'expense',
    description: '内容',
    date: DATE,
    amount: '1200',
    createdAt: 1,
    updatedAt: 1,
    ...row,
    form: {
      ...pendingForm(initialState('')),
      selection: word('taxAccountant', 'no'),
      payment: '1130',
      ...values,
    } as PendingForm,
  });

  test.each([
    ['rate', 0.5],
    ['movement', 'gift'],
    ['interest', 'x'],
    ['untaxed', 5],
    ['withheld', '-1'],
    ['ownUseAmount', '1e3'],
    ['invoice', 'maybe'],
    ['feeInvoice', 1],
    ['sharePercent', 30],
    ['businessOnly', 'perhaps'],
    ['isAsset', null],
    ['assetAccount', '5200'],
    ['bookedAsAsset', true],
    ['incomeSource', 'other'],
    ['incomeType', 'salary'],
    ['note', 5],
    ['selection', { type: 'word', id: 'no-such-word', answers: [] }],
    ['selection', { type: 'account', code: '0000' }],
    ['selection', { type: 'future', code: '5200' }],
    ['selection', 'taxAccountant'],
    ['selection', { type: 'account', code: '5200', rate: 0.05 }],
    ['creditSub', 'card'],
    ['debitSub', 'card'],
    ['payment', 5],
  ])('読めない欄 %s = %j は推測せず、選び直してもらう', (key, value) => {
    const { state: back, unreadable } = stateFromPending(stored({ [key]: value }), context());
    expect(unreadable).toBe(true);
    expect(back.selection).toBeNull();
    expect(back).toMatchObject({ description: '内容', date: DATE, amount: '1200' });
    expect(canSave(planEntry(back, context()), back.description)).toBe(false);
  });

  test.each([
    [{ date: 'x' }, 'date'],
    [{ amount: '1e3' }, 'amount'],
    [{ description: 5 as unknown as string }, 'description'],
  ])('行の欄が読めないとき %j は空欄にする', (row, key) => {
    const { state: back, unreadable } = stateFromPending(stored({}, row), context());
    expect(unreadable).toBe(true);
    expect(back[key as 'date' | 'amount' | 'description']).toBe('');
    expect(back.selection).toBeNull();
  });

  test('form の無い行は、行の欄だけを戻して選び直してもらう', () => {
    const row = stored();
    delete row.form;
    const { state: back, unreadable } = stateFromPending(row, context());
    expect(unreadable).toBe(true);
    expect(back).toMatchObject({ selection: null, payment: '', amount: '1200' });
  });

  test.each([
    ['表に無い支払元', { payment: '9999' }],
    ['消した内訳', { creditSub: 'gone' }],
  ])('%s は支払方法を尋ね直す', (_name, values) => {
    const { state: back, unreadable } = stateFromPending(stored(values), context());
    expect(unreadable).toBe(false);
    expect(back).toMatchObject({ payment: '', creditSub: '' });
    expect(planEntry(back, context()).missing).toEqual(['payment']);
  });

  test('知らない答えは、その質問を尋ね直す', () => {
    const { state: back } = stateFromPending(
      stored({ selection: word('salary', 'no', 'later') }),
      context(),
    );
    const plan = planEntry(back, context());
    expect(plan.asked.map((q) => [q.question, q.chosen])).toEqual([
      ['family', 'no'],
      ['withhold', ''],
    ]);
    expect(canSave(plan, back.description)).toBe(false);
  });

  test('資産かを答える前の科目は残さない', () => {
    const s = state('expense', {
      selection: word('car'),
      payment: '1130',
      amount: '250000',
      businessOnly: 'yes',
    });
    expect(pendingFromState(s, planEntry(s, context())).accountCode).toBeUndefined();
  });

  test('出せるのは支出と新しい売上だけ', () => {
    const postpone = (s: SimpleState) => planEntry(s, context()).postpone;
    expect(postpone(state('expense'))).toBe(true);
    expect(postpone(state('income'))).toBe(true);
    expect(postpone(state('income', { selection: word('fees'), incomeSource: 'new' }))).toBe(true);
    expect(postpone(state('income', { selection: word('fees'), incomeSource: 'booked' }))).toBe(
      false,
    );
    expect(postpone(state('income', { selection: word('ownUse', 'other') }))).toBe(false);
    expect(postpone(state('income', { selection: word('advanceReceived') }))).toBe(false);
    expect(postpone(state('movement', { movement: 'drawing' }))).toBe(false);
  });
});

test('何も入れていない状態は未入力とみなす', () => {
  expect(isPristine(initialState(DATE, 'income'), DATE)).toBe(true);
  expect(isPristine({ ...initialState(DATE), amount: '1' }, DATE)).toBe(false);
  expect(isPristine(withSelection(initialState(DATE), account('5200')), DATE)).toBe(false);
});

describe('受け取っていないという答え', () => {
  test.each([
    ['割戻し', word('supplierRebate', 'other')],
    ['事業主借になる入金', word('employmentSalary')],
  ])('先に選んでも、%s を選ぶと未選択に戻る', (_name, selection) => {
    const s = state('income', { payment: '1310', selection, amount: '1000' });
    const plan = planEntry(s, context());
    expect(plan.payments).not.toContain('1310');
    expect(plan.missing).toContain('payment');
    expect(plan.debits[0]!.accountCode).toBe('');
  });
});

describe('源泉徴収と資産の科目', () => {
  test.each(['bonus', 'salary'])('%s は家族でなければ源泉徴収を尋ねる', (id) => {
    const plan = (...answers: string[]) =>
      planEntry(
        state('expense', { selection: word(id, ...answers), payment: '1130', amount: '1000' }),
        context(),
      );
    expect(plan().asked.map((q) => q.question)).toEqual(['family']);
    expect(plan('no').asked.map((q) => q.question)).toEqual(['family', 'withhold']);
    expect(plan('no', 'yes').block).toEqual({ type: 'detailed', reason: 'withholding' });
    expect(plan('no', 'no').account).toBe('5230');
    expect(plan('yes', 'yes').account).toBe('5820');
  });

  test.each(['designOrder', 'outsourcing'])('%s は源泉徴収を先に尋ねる', (id) => {
    const s = (...answers: string[]) =>
      state('expense', { selection: word(id, ...answers), payment: '1130', amount: '1000' });
    expect(planEntry(s(), context()).asked.map((q) => q.question)).toEqual(['withhold']);
    expect(planEntry(s('yes'), context()).block).toEqual({
      type: 'detailed',
      reason: 'withholding',
    });
    expect(booked(s('no'))).toEqual(['cr 1130 1000 0', 'dr 5240 1000 0.1'].sort().reverse());
  });

  test('自転車は 10 万円以上なら車両運搬具、未満は消耗品費', () => {
    const s = (amount: string, over: Partial<SimpleState> = {}) =>
      state('expense', {
        selection: word('bicycle'),
        payment: '1130',
        amount,
        businessOnly: 'yes',
        ...over,
      });
    expect(planEntry(s('99999'), context()).account).toBe('5200');
    const large = planEntry(s('100000', { isAsset: 'yes' }), context());
    expect(large.account).toBe('1514');
    expect(large.assetRegistration).toEqual({ incomeType: 'business' });
  });
});

describe('退職金', () => {
  const s = (...answers: string[]) =>
    state('expense', {
      selection: word('severancePay', ...answers),
      payment: '1130',
      amount: '1000',
    });

  test('家族への支払は専従者給与にせず、事業主貸にする', () => {
    expect(planEntry(s('yes'), context()).account).toBe('1610');
    expect(booked(s('yes'))).toEqual(['dr 1610 1000 0', 'cr 1130 1000 0']);
  });

  test('家族でなければ源泉徴収を尋ね、無ければ給料賃金', () => {
    expect(planEntry(s('no'), context()).asked.map((q) => q.question)).toEqual([
      'family',
      'withhold',
    ]);
    expect(planEntry(s('no', 'yes'), context()).block).toEqual({
      type: 'detailed',
      reason: 'withholding',
    });
    expect(booked(s('no', 'no'))).toEqual(['dr 5230 1000 0', 'cr 1130 1000 0']);
  });
});

describe('置くときに残さない値', () => {
  test('履歴の表に無い税率は残さず、開いても読めない値にしない', () => {
    const s = state('expense', { selection: account('5200', 0.05), payment: '1130', amount: '10' });
    expect(pendingFromState(s, planEntry(s, context())).form.selection).toEqual(account('5200'));
  });

  test('よく使う項目で支払方法が変わると、前の内訳は残らない', () => {
    const item = {
      id: 'f',
      name: '項目',
      accountCode: '5200',
      paymentAccountCode: '1110',
      createdAt: 1,
      updatedAt: 1,
    };
    const s = state('expense', { payment: '1130', creditSub: 'bankA' });
    expect(applyItem(s, item, ACCOUNTS_2026)).toMatchObject({ payment: '1110', creditSub: '' });
  });
});
