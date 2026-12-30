// 簡易入力と借方・貸方の入力の受け渡し。状態は仕上がったものと仕上がっていないものに分けて、
// どれも飛ばさない。一覧は、この test に書いた別の仕上げ方で確かめる
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { db } from '../db/db';
import { buildPayload } from '../backup';
import { BACKUP_PART_IDS } from '../backup/parts';
import type { FrequentItem, JournalEntry, JournalLine, LineSide } from '../db/types';
import { amountInputError, parseAmountInput } from '../lib/amount-input';
import { isValidIsoDate } from '../lib/date';
import { D } from '../lib/decimal';
import { m } from '../paraglide/messages';
import { ACCOUNTS_2026 } from '../tax-schema/2026/accounts';
import { ITEM_WORDS, type ItemWord } from '../tax-schema/2026/item-words';
import {
  applyFrequentItem,
  emptyLine,
  emptyUnofferedLines,
  type AppliedItem,
  type DraftLine,
} from './frequent-items';
import { inclusiveTotal, lineInvoice, type InvoiceSettings } from './invoice-answer';
import {
  differsFromHanded,
  draftFromPlan,
  openOutcomes,
  pickAccount,
  stateFromDraft,
  summarize,
  type DraftInput,
  type HandedContent,
  type OpenField,
  type Summary,
  type SummaryLine,
} from './hand-over';
import { buildManualEntry } from './manual-entry';
import { registrableCosts, savePendingItem } from './pending-items';
import { parseBackupJson, restoreFromJson } from './restore';
import {
  ASSET_CHOICES,
  initialState,
  keepOwnSubAccounts,
  MOVEMENTS,
  pendingFromState,
  planEntry,
  resolveSelection,
  stateFromPending,
  withSelection,
  applyItem,
  type Selection,
  type SimpleAnswer,
  type SimpleContext,
  type SimplePlan,
  type SimpleState,
} from './simple-entry';

const DATE = '2026-03-04';
const SUBS = [
  { id: 'bankA', accountCode: '1130', name: 'A銀行' },
  { id: 'bankB', accountCode: '1130', name: 'B銀行' },
  { id: 'card', accountCode: '2120', name: 'Aカード' },
];
const SWITCHED_OFF = ACCOUNTS_2026.map((a) =>
  a.code === '5130' || a.code === '1514' ? { ...a, isActive: false } : a,
);
const taxable = (taxFilingMethod: 'general' | 'simplified', sales?: string): InvoiceSettings => ({
  taxRegistration: 'taxable',
  taxFilingMethod,
  smallAmountSpecial: sales === undefined ? {} : { basePeriodSales: D(sales) },
});
const SETTINGS: InvoiceSettings[] = [
  taxable('general'),
  taxable('general', '5000000'),
  taxable('simplified'),
  { taxRegistration: 'tax-free', taxFilingMethod: undefined, smallAmountSpecial: {} },
  { taxRegistration: undefined, taxFilingMethod: undefined, smallAmountSpecial: {} },
];
const RATIOS: Record<string, string>[] = [
  {},
  { '5130': '0.5', '5150': '0.4', '5250': '0.5', '5910': '0.2' },
];
const INDUSTRIES = [[], ['retail'], ['food'], ['construction']];
const CONTEXT: SimpleContext = {
  chart: ACCOUNTS_2026,
  ratios: {},
  invoiceSettings: SETTINGS[0]!,
  industries: ['retail'],
  subAccounts: SUBS,
};
// 固定した乱数。失敗を同じ順で再現できる
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  }
  return h >>> 0;
}
const pick = <T>(r: () => number, list: readonly T[]): T => list[Math.floor(r() * list.length)]!;
function contextOf(r: () => number): SimpleContext {
  return {
    chart: r() < 0.15 ? SWITCHED_OFF : ACCOUNTS_2026,
    ratios: pick(r, RATIOS),
    invoiceSettings: pick(r, SETTINGS),
    industries: pick(r, INDUSTRIES),
    subAccounts: SUBS,
  };
}
// 答えの途中までの全部。何も答えていない状態も含む
function prefixes(item: ItemWord, answers: SimpleAnswer[] = []): Selection[] {
  const selection: Selection = { type: 'word', id: item.id, answers };
  const next = resolveSelection(selection, DATE, CONTEXT).asked[answers.length];
  return [selection, ...(next?.answers.flatMap((a) => prefixes(item, [...answers, a])) ?? [])];
}
const WORDS = ITEM_WORDS.flatMap((w) => prefixes(w).map((selection) => ({ word: w, selection })));
const ACCOUNTS: Selection[] = ACCOUNTS_2026.map((a) => ({ type: 'account', code: a.code }));
// 種類と品目の組み合わせの全部
const SHAPES: Partial<SimpleState>[] = [
  ...WORDS.flatMap(({ word, selection }): Partial<SimpleState>[] =>
    word.kind === 'income'
      ? [{ kind: 'income', selection }]
      : [
          { kind: 'expense', selection },
          { kind: 'movement', movement: 'purchaseRefund', selection },
        ],
  ),
  ...ACCOUNTS.flatMap((selection): Partial<SimpleState>[] => [
    { kind: 'expense', selection },
    { kind: 'income', selection },
    { kind: 'movement', movement: 'purchaseRefund', selection },
  ]),
  ...MOVEMENTS.map((movement): Partial<SimpleState> => ({ kind: 'movement', movement })),
  { kind: 'expense' },
  { kind: 'income' },
  { kind: 'movement' },
];
type Axes = { [K in keyof SimpleState]?: readonly SimpleState[K][] };
const AXES: Axes = {
  date: ['', '2030-01-05'],
  amount: ['', '0', '1.5', '2000', '5000', '250000', '1万'],
  payment: ['', '1130', '3120', '1610', '1310', '1110', '2120'],
  debitSub: ['bankA', 'card'],
  creditSub: ['bankA', 'bankB', 'card'],
  sharePercent: ['30', '100', '', 'abc', '33.3'],
  rate: [0, 0.08, 0.1],
  invoice: ['yes', 'no', 'transport'],
  feeInvoice: ['yes', 'transport'],
  businessOnly: ['yes', 'no'],
  isAsset: ['yes', 'no'],
  assetAccount: ['1514', '1515'],
  bookedAsAsset: ['yes', 'no'],
  incomeSource: ['new', 'booked', 'advanceRest'],
  interest: ['0', '100', 'x'],
  untaxed: ['60', '3000', '1万'],
  withheld: ['1000', '1万'],
  fee: ['880', '1万'],
  advance: ['700', 'x'],
  purchaseAmount: ['40000', '1万'],
  cost: ['300', 'x'],
  price: ['130', '500', 'x'],
  ownUseAmount: ['', '800', '10', '1万'],
  incomeType: ['realEstate'],
};
const AXIS_KEYS = Object.keys(AXES) as (keyof SimpleState)[];
const ASSET_ANSWERS: Partial<SimpleState>[] = [
  { businessOnly: 'yes', isAsset: 'yes' },
  { businessOnly: 'yes', isAsset: 'no' },
  { businessOnly: 'yes', isAsset: 'yes', assetAccount: '1514' },
];
const state = (over: Partial<SimpleState>): SimpleState => ({
  ...initialState(DATE, over.kind ?? 'expense'),
  description: '内容',
  ...over,
});
const FILLED: Partial<SimpleState> = { amount: '5000', payment: '1130' };
// 少額特例の答えは返金でしか選べないので、返金の状態にだけ入れる
function reachable(s: SimpleState, r: () => number): SimpleState {
  return s.movement === 'purchaseRefund' && s.invoice !== '' && r() < 0.3
    ? { ...s, invoice: 'smallAmount' }
    : s;
}
interface Case {
  state: SimpleState;
  context: SimpleContext;
}
// 欄を 1 つずつ変えたものと、いくつもの欄を組み合わせたもの
function* cases(seed: number, sweeps: number, mixes: number): Generator<Case> {
  const r = random(seed);
  for (const shape of SHAPES) {
    for (let i = 0; i < sweeps; i++) {
      for (const key of AXIS_KEYS) {
        for (const value of AXES[key]!) {
          const s = state({ ...FILLED, ...shape, [key]: value });
          yield { state: reachable(s, r), context: contextOf(r) };
        }
      }
      for (const answers of ASSET_ANSWERS) {
        for (const amount of ['', '250000']) {
          yield { state: state({ ...shape, ...answers, amount }), context: contextOf(r) };
        }
      }
    }
    for (let i = 0; i < mixes; i++) {
      const s = state(shape);
      const rate = pick(r, [0.15, 0.3, 0.6]);
      for (const key of AXIS_KEYS) {
        if (r() < (key === 'amount' || key === 'payment' ? 0.7 : rate)) {
          Object.assign(s, { [key]: pick(r, AXES[key]! as readonly unknown[]) });
        }
      }
      yield { state: reachable(s, r), context: contextOf(r) };
    }
  }
}

function missingOf(s: SimpleState, plan: SimplePlan): OpenField[] {
  return isValidIsoDate(s.date) ? plan.missing : ['date', ...plan.missing];
}
function finishedState(s: SimpleState, plan: SimplePlan): boolean {
  return plan.block === null && missingOf(s, plan).length === 0;
}
function complete(s: SimpleState, plan: SimplePlan): boolean {
  return finishedState(s, plan) && plan.inactive.length === 0;
}
// 借方・貸方の入力が保存する仕訳。画面と同じ判定で、保存できないときは null
function saved(content: HandedContent, c: SimpleContext) {
  const lines = [...content.debits, ...content.credits];
  if (
    !isValidIsoDate(content.date) ||
    content.description.trim() === '' ||
    lines.some(
      (l) =>
        l.accountCode === '' ||
        parseAmountInput(l.amount) === undefined ||
        amountInputError(l.amount) !== '',
    )
  ) {
    return null;
  }
  const total = content.invoiceTotal ?? inclusiveTotal(content.debits);
  const settings = { ...c.invoiceSettings, chart: c.chart, date: content.date, total };
  const answered = (side: LineSide) => (l: DraftLine) => ({
    ...l,
    invoice: lineInvoice(l, side, settings)?.answer ?? ('' as const),
  });
  try {
    return buildManualEntry({
      date: content.date,
      description: content.description,
      department: content.department,
      debits: content.debits.map(answered('debit')),
      credits: content.credits.map(answered('credit')),
      now: 1,
      invoiceTotal: total,
    });
  } catch {
    return null;
  }
}
function fromSimple(s: SimpleState, plan: SimplePlan) {
  return buildManualEntry({
    date: s.date,
    description: s.description,
    department: '',
    debits: plan.debits,
    credits: plan.credits,
    now: 1,
    ...(plan.invoiceTotal ? { invoiceTotal: plan.invoiceTotal } : {}),
  });
}
// 比率は数として比べ、1 は按分なしと同じにする
function comparable({ entry, lines }: { entry: JournalEntry; lines: JournalLine[] }): string {
  const { id: _id, ...head } = entry;
  return JSON.stringify([
    head,
    lines.map(({ id: _line, entryId: _entry, homeOfficeRatio, ...line }) => [
      line,
      homeOfficeRatio === undefined || Number(homeOfficeRatio) === 1 ? '' : Number(homeOfficeRatio),
    ]),
  ]);
}
// 保存のときに書かれる登録待ちの行
function rows(lines: JournalLine[], registration: { incomeType: string } | null | undefined) {
  const costs = registration ? [...registrableCosts(lines)] : [];
  return JSON.stringify(costs.length > 0 ? [costs, registration!.incomeType] : []);
}
const stripped = (lines: readonly DraftLine[]) => lines.map(({ id: _id, ...l }) => l);

function handOverProblem(s: SimpleState, c: SimpleContext): string | null {
  const plan = planEntry(s, c);
  const draft = draftFromPlan(s, plan, c);
  const handed = saved(draft, c);
  if (complete(s, plan)) {
    const simple = fromSimple(s, plan);
    if (handed === null) {
      return '仕上がっているのに保存できない';
    }
    if (comparable(handed) !== comparable(simple)) {
      return '仕訳が違う';
    }
    return rows(handed.lines, draft.assetRegistration) ===
      rows(simple.lines, plan.assetRegistration)
      ? null
      : '登録待ちが違う';
  }
  if (handed !== null) {
    return `仕上がっていないのに保存できる（${plan.missing.join()} ${plan.block?.reason ?? ''}）`;
  }
  if (draft.debits.length !== 1 || draft.credits.length !== 1) {
    return '仕上がっていないのに行が 1 つずつでない';
  }
  const detailed = plan.block?.type === 'detailed' && plan.block.reason !== 'badDebt';
  const paid = detailed && plan.show.payment ? s.payment : '';
  const side = s.kind === 'expense' ? 'credit' : 'debit';
  for (const [name, [line]] of [
    ['debit', draft.debits],
    ['credit', draft.credits],
  ] as const) {
    const expected = name === side && plan.payments.includes(paid) ? paid : '';
    if (line!.accountCode !== (plan.inactive.includes(expected) ? '' : expected)) {
      return `科目が違う（${name}）`;
    }
    if (line!.taxRate !== 0 || line!.homeOfficeRatio !== '' || line!.invoice !== '') {
      return '税率や割合を置いている';
    }
    const amount = parseAmountInput(plan.amount);
    if (line!.amount !== (amount === undefined ? '' : amount.toFixed())) {
      return '金額が違う';
    }
  }
  return null;
}
const report = (reason: string, s: SimpleState) => `${reason}: ${JSON.stringify(s)}`;

describe('引き継ぐ内容', () => {
  test('仕上がっていれば同じ仕訳と登録待ちになり、そうでなければ保存できない', () => {
    const found: string[] = [];
    let done = 0;
    let open = 0;
    for (const { state: s, context } of cases(1, 1, 30)) {
      const reason = handOverProblem(s, context);
      if (complete(s, planEntry(s, context))) {
        done++;
      } else {
        open++;
      }
      if (reason !== null) {
        found.push(report(reason, s));
        if (found.length === 8) {
          break;
        }
      }
    }
    expect(found).toEqual([]);
    expect(done).toBeGreaterThan(3000);
    expect(open).toBeGreaterThan(3000);
  }, 600_000);

  test('不動産の品目は、所得区分も不動産で渡す', () => {
    const s = state({ selection: { type: 'word', id: 'rentalRepair', answers: [] } });
    expect(draftFromPlan(s, planEntry(s, CONTEXT), CONTEXT).incomeType).toBe('realEstate');
    const other = state({ selection: { type: 'word', id: 'stationery', answers: [] } });
    expect(draftFromPlan(other, planEntry(other, CONTEXT), CONTEXT).incomeType).toBe('business');
  });
});
// 一覧を確かめる仕上げ方。画面で利用者が答えるつもりで、足りない欄を 1 つずつ埋める
function answerFor(
  field: OpenField,
  s: SimpleState,
  plan: SimplePlan,
  context: SimpleContext,
  r: () => number,
): Partial<SimpleState> | null {
  const amount = () => {
    const p = r();
    const n = r();
    return p < 0.06
      ? '0'
      : p < 0.1
        ? String(1 + Math.floor(n * 3))
        : p < 0.2
          ? String(1 + Math.floor(n * 5000))
          : p < 0.6
            ? String(1 + Math.floor(n * 40000))
            : String(1 + Math.floor(n * 1000000));
  };
  switch (field) {
    case 'date':
      return {
        date: pick(r, [
          '2024-02-29',
          '2026-03-04',
          '2026-12-31',
          '2029-09-30',
          '2029-10-01',
          '2031-05-05',
        ]),
      };
    case 'question': {
      const { asked } = resolveSelection(s.selection, s.date, context);
      const next = asked.findIndex((q) => q.chosen === '');
      if (s.selection?.type !== 'word' || next < 0) {
        return null;
      }
      const before = asked.slice(0, next).map((q) => q.chosen as SimpleAnswer);
      return {
        selection: { ...s.selection, answers: [...before, pick(r, asked[next]!.answers)] },
      };
    }
    case 'payment':
      return { payment: pick(r, plan.payments) };
    case 'incomeSource':
      return { incomeSource: pick(r, ['new', 'booked', 'advanceRest'] as const) };
    case 'businessOnly':
    case 'isAsset':
    case 'bookedAsAsset':
      return { [field]: r() < 0.5 ? 'yes' : 'no' };
    case 'assetAccount':
      return { assetAccount: pick(r, ASSET_CHOICES) };
    case 'invoice':
    case 'feeInvoice':
      return { [field]: pick(r, plan.invoiceChoices) };
    case 'share':
      return { sharePercent: String(1 + Math.floor(r() * 100)) };
    case 'amount':
      return plan.show.ownUse ? { ownUseAmount: amount() } : { amount: amount() };
    case 'ownUseMinimum':
      return { ownUseAmount: amount() };
    case 'interest':
    case 'advance':
    case 'cost':
    case 'price':
      return { [field]: amount() };
    case 'untaxed':
    case 'withheld':
    case 'fee':
    case 'purchaseAmount':
      return { [field]: r() < 0.3 ? '' : amount() };
    default:
      return null;
  }
}
// 足りないと言われた欄に値が入っている。受け付けられず、直すことになる値
function holdsValue(s: SimpleState, plan: SimplePlan, field: OpenField): boolean {
  const amount: keyof SimpleState = plan.show.ownUse ? 'ownUseAmount' : 'amount';
  const keys: Partial<Record<OpenField, keyof SimpleState>> = {
    amount,
    ownUseMinimum: 'ownUseAmount',
    share: 'sharePercent',
    interest: 'interest',
    advance: 'advance',
    cost: 'cost',
    price: 'price',
    untaxed: 'untaxed',
    withheld: 'withheld',
    fee: 'fee',
    purchaseAmount: 'purchaseAmount',
  };
  const key = keys[field];
  return key !== undefined && String(s[key] ?? '').trim() !== '';
}
// 利用者はどの欄から埋めてもよいので、順は種ごとに変える。記帳しない案内が出ていても、日付と
// 受け付けられない値は直す
function finish(s: SimpleState, context: SimpleContext, seed: number) {
  const fields: OpenField[] = [];
  const tries: Record<string, number> = {};
  // 順の番号は欄ごとに振る。欄が 1 つ違うだけの状態でも、ほかの欄の順は変わらない
  const rank = (f: OpenField) => hash(`${seed}:order:${f}`);
  const refused = new Set<OpenField>();
  let current = s;
  for (let i = 0; i < 200; i++) {
    const plan = planEntry(current, context);
    const missing = missingOf(current, plan);
    const left =
      plan.block === null
        ? missing
        : missing.filter((f) => f === 'date' || holdsValue(current, plan, f));
    if (left.length === 0) {
      return { state: current, plan, fields };
    }
    // どの欄も受け付けられなければ、別の値でもう一度試す
    if (left.every((f) => refused.has(f))) {
      refused.clear();
    }
    const field = left.filter((f) => !refused.has(f)).sort((a, b) => rank(a) - rank(b))[0]!;
    fields.push(field);
    tries[field] = (tries[field] ?? 0) + 1;
    const r = random(hash(`${seed}:${field}:${tries[field]}`));
    const value = answerFor(field, current, plan, context, r);
    if (value === null) {
      return { state: current, plan, fields };
    }
    const next = { ...current, ...value };
    // 受け付けられない入力は置かない。ほかの欄を埋めた後でもう一度選ぶ
    if (field === 'question' || !missingOf(next, planEntry(next, context)).includes(field)) {
      current = next;
      refused.clear();
    } else {
      refused.add(field);
    }
  }
  return { state: current, plan: planEntry(current, context), fields };
}
const result = (plan: SimplePlan) =>
  JSON.stringify([
    plan.block,
    plan.missing,
    stripped(plan.debits),
    stripped(plan.credits),
    plan.assetRegistration,
    plan.invoiceTotal?.toString(),
  ]);
// 側と科目と、同じ科目の中の順で行を並べる
function keyed<T>(lines: readonly (readonly [LineSide, string, T])[]): Map<string, T> {
  const counts = new Map<string, number>();
  return new Map(
    lines.map(([side, code, line]) => {
      const base = `${side} ${code}`;
      counts.set(base, (counts.get(base) ?? 0) + 1);
      return [`${base} ${counts.get(base)}`, line];
    }),
  );
}
const percent = (ratio: string) => (ratio === '' ? '100' : D(ratio).times(100).toString());
const zero = (raw: string) => Number(raw || '0') === 0;
const KEPT_FIELDS: ReadonlySet<string> = new Set([
  'kind',
  'movement',
  'selection',
  'date',
  'description',
  'amount',
  'note',
]);
const BLANK = initialState(DATE);
interface Tally {
  finished: number;
  blocked: number;
  unfinished: number;
  e1: number;
  e2: number;
}
function checkSummary(
  s: SimpleState,
  context: SimpleContext,
  summary: Summary,
  seeds: readonly number[],
  tally: Tally,
): string[] {
  const bad: string[] = [];
  const plan = planEntry(s, context);
  const open = new Set(summary.open);
  const searching = s.kind !== 'movement' || s.movement === 'purchaseRefund';
  const hasItem = searching
    ? s.selection !== null && plan.leaf?.type !== 'repayment'
    : s.movement === 'salesRefund';
  const side: LineSide = s.kind === 'expense' || s.movement === 'salesRefund' ? 'debit' : 'credit';
  const item = summary.item;
  if (hasItem !== (item !== null)) {
    bad.push(report('(b) 品目の行の有無', s));
    return bad;
  }
  const others = keyed(
    summary.lines.filter((l) => l !== item).map((l) => [l.side, l.accountCode ?? '?', l] as const),
  );
  const reasons = new Set([
    ...summary.blockedBy,
    ...(summary.heading?.type === 'block' ? [summary.heading.reason] : []),
  ]);
  for (const seed of seeds) {
    const end = finish(s, context, seed);
    for (const field of end.fields) {
      if (!open.has(field === 'ownUseMinimum' ? 'amount' : field)) {
        bad.push(report(`(f) ${field}`, s));
      }
    }
    if (end.plan.block) {
      tally.blocked++;
      if (item && item.accountCode !== null) {
        bad.push(report('(c) 科目', s));
      }
      if (!reasons.has(end.plan.block.reason)) {
        bad.push(report(`(c) 理由 ${end.plan.block.reason}`, s));
      }
      continue;
    }
    if (!finishedState(end.state, end.plan)) {
      tally.unfinished++;
      continue;
    }
    tally.finished++;
    const all = [
      ...end.plan.debits.map((l) => ['debit', l] as const),
      ...end.plan.credits.map((l) => ['credit', l] as const),
    ];
    const roleAt = all.findIndex(([name]) => name === side);
    const role = hasItem ? all[roleAt]![1] : undefined;
    const rest = keyed(
      all.filter((_, i) => !hasItem || i !== roleAt).map(([n, l]) => [n, l.accountCode, l]),
    );
    // 返金の事業分が 0 円に丸まると、事業主貸の行だけになる
    const roundedAway =
      s.movement === 'purchaseRefund' &&
      end.plan.credits.every((l) => l.accountCode === '1610') &&
      end.plan.account !== '1610';
    const check = (name: string, shown: unknown, actual: unknown) => {
      if (shown !== null && shown !== undefined && shown !== actual) {
        bad.push(report(`(a) ${name} ${String(shown)} ${String(actual)}`, end.state));
      }
    };
    for (const [key, line] of others) {
      const actual = rest.get(key);
      if (actual === undefined) {
        const zeroed = (['interest', 'amount'] as const).some(
          (f) => open.has(f) && zero(end.state[f]),
        );
        if (line.amount === null && zeroed) {
          tally.e1++;
        } else if (roundedAway && key.startsWith('credit')) {
          tally.e2++;
        } else {
          bad.push(report(`(a) 行が無い ${key}`, end.state));
        }
        continue;
      }
      check(`${key} sub`, line.subAccountId, actual.subAccountId);
      check(`${key} amount`, line.amount, actual.amount);
      check(`${key} rate`, line.taxRate, actual.taxRate);
      check(`${key} share`, line.share, percent(actual.homeOfficeRatio));
      check(`${key} invoice`, line.invoice, actual.invoice);
    }
    if (item && role) {
      if (roundedAway) {
        tally.e2++;
      } else {
        check('item account', item.accountCode, role.accountCode);
        check('item sub', item.subAccountId, role.subAccountId);
        check('item amount', item.amount, role.amount);
        check('item rate', item.taxRate, role.taxRate);
        check('item invoice', item.invoice, role.invoice);
        if (item.share !== null && item.share !== undefined) {
          if (s.movement === 'purchaseRefund') {
            const sum = (lines: DraftLine[]) => lines.reduce((t, l) => t.plus(l.amount), D(0));
            const total = sum(end.plan.credits);
            const business =
              end.plan.account === '1610'
                ? total
                : sum(end.plan.credits.filter((l) => l.accountCode !== '1610'));
            const gap = total.times(item.share).dividedBy(100).minus(business).abs();
            if (gap.greaterThan(D(end.plan.credits.length).dividedBy(2))) {
              bad.push(report(`(a) 返金の割合 ${item.share}`, end.state));
            }
          } else {
            check('item share', item.share, percent(role.homeOfficeRatio));
          }
        }
        const expense =
          context.chart.find((a) => a.code === role.accountCode)?.category === 'expense';
        if (expense && item.share === undefined) {
          bad.push(report('(b) 割合が無い', end.state));
        }
        if (role.invoice !== '' && item.invoice === undefined) {
          bad.push(report('(b) 請求書が無い', end.state));
        }
      }
    }
    // (d) 仕上げた仕訳の行は、一覧の行か、出している内容と未定の項目から分かる
    const source: Record<string, keyof SimpleState> = {
      'debit 5910': 'fee',
      'debit 1610': 'withheld',
      'debit 2150': 'advance',
      'debit 5250': 'interest',
      'debit 5350': 'interest',
      'debit 2160': 'amount',
    };
    for (const [key, line] of rest) {
      if (others.has(key)) {
        continue;
      }
      const [name, code] = key.split(' ') as [LineSide, string];
      const told = (field: keyof SimpleState) =>
        summary.entered.includes(field) || open.has(field as OpenField);
      if (code === end.state.payment && told('payment')) {
        continue;
      }
      const from =
        hasItem && name === side && code === role!.accountCode
          ? 'untaxed'
          : source[`${name} ${code}`];
      if (from !== undefined && told(from)) {
        continue;
      }
      if (name === 'credit' && code === '1610' && summary.splitRefund) {
        continue;
      }
      bad.push(report(`(d) ${key}`, end.state));
    }
    // (e) 出していない値を外しても、仕上げた仕訳は変わらない
    for (const key of Object.keys(BLANK) as (keyof SimpleState)[]) {
      const at =
        key === 'sharePercent' ? 'share' : key === 'ownUseAmount' ? 'amount' : (key as OpenField);
      if (
        KEPT_FIELDS.has(key) ||
        summary.entered.includes(key) ||
        open.has(at) ||
        JSON.stringify(s[key]) === JSON.stringify(BLANK[key])
      ) {
        continue;
      }
      if (
        (key === 'rate' && item?.taxRate === s.rate) ||
        (key === 'invoice' && item?.invoice === s.invoice) ||
        (key === 'sharePercent' && item?.share === (s.sharePercent || '100')) ||
        (key === 'feeInvoice' && summary.lines.some((l) => l.invoice === s.feeInvoice))
      ) {
        continue;
      }
      const other = finish({ ...s, [key]: BLANK[key] }, context, seed);
      const changed = finishedState(other.state, other.plan)
        ? result(other.plan) !== result(end.plan)
        : other.plan.block !== null;
      if (changed) {
        bad.push(report(`(e) ${key}`, s));
      }
    }
  }
  // (g) 出した値は、仕上げ方のどれかの結果を変える。行と違う値は出さない
  for (const key of summary.entered) {
    if (KEPT_FIELDS.has(key)) {
      continue;
    }
    const rejected =
      (plan.missing as string[]).includes(key) ||
      (key === 'sharePercent' && plan.missing.includes('share')) ||
      (key === 'ownUseAmount' &&
        (plan.missing.includes('amount') || plan.missing.includes('ownUseMinimum')));
    if (!rejected) {
      let changes = false;
      for (const way of openOutcomes({ ...s, [key]: BLANK[key] }, context)) {
        const back = planEntry({ ...way!.state, [key]: s[key] }, context);
        if (result(back) !== result(way!.plan)) {
          changes = true;
          break;
        }
      }
      if (!changes) {
        bad.push(report(`(g) ${key}`, s));
      }
    }
    const shown =
      key === 'rate'
        ? item?.taxRate
        : key === 'invoice'
          ? item?.invoice
          : key === 'sharePercent' && !rejected
            ? item?.share
            : undefined;
    const value = key === 'sharePercent' ? s.sharePercent || '100' : s[key];
    if (shown !== null && shown !== undefined && shown !== '' && shown !== value) {
      bad.push(report(`(g) 2 つの値 ${key}`, s));
    }
  }
  return bad;
}
// 仕上がりに近い状態も混ぜる
function* openCases(seed: number, count: number): Generator<Case> {
  const r = random(seed);
  for (let i = 0; i < count; i++) {
    let s = state(pick(r, SHAPES));
    const rate = pick(r, [0.05, 0.2, 0.5]);
    for (const key of AXIS_KEYS) {
      if (r() < (key === 'amount' || key === 'payment' ? 0.6 : rate)) {
        Object.assign(s, { [key]: pick(r, AXES[key]! as readonly unknown[]) });
      }
    }
    s = reachable(s, r);
    const context = contextOf(r);
    if (r() < 0.4) {
      const end = finish(s, context, i).state;
      for (const key of AXIS_KEYS) {
        if (r() < 0.06) {
          Object.assign(end, { [key]: BLANK[key] });
        }
      }
      yield { state: end, context };
    } else {
      yield { state: s, context };
    }
  }
}

describe('仕上がっていない内容の一覧', () => {
  test('どの仕上げ方とも食い違わない', () => {
    const found: string[] = [];
    const tally: Tally = { finished: 0, blocked: 0, unfinished: 0, e1: 0, e2: 0 };
    let listed = 0;
    for (const { state: s, context } of openCases(7, 9000)) {
      const summary = summarize(s, context);
      if (summary === null || summary.heading === null) {
        expect(complete(s, planEntry(s, context))).toBe(true);
        continue;
      }
      listed++;
      found.push(...checkSummary(s, context, summary, [listed, listed + 100_000], tally));
      if (found.length >= 8) {
        break;
      }
    }
    expect(found.slice(0, 8)).toEqual([]);
    expect(listed).toBeGreaterThan(5000);
    expect(tally.finished).toBeGreaterThan(5000);
    expect(tally.blocked).toBeGreaterThan(1000);
  }, 900_000);

  const summaryOf = (s: SimpleState, c: SimpleContext = CONTEXT) => summarize(s, c)!;
  const account = (summary: Summary, code: string) =>
    summary.lines.find((l) => l.accountCode === code);

  test('E1: 利息を 0 にした仕上げには支払利息の行が無いので、金額は未定', () => {
    const s = state({
      selection: { type: 'word', id: 'rentalLoanInterest', answers: [] },
      amount: '50000',
    });
    expect(account(summaryOf(s), '5350')).toMatchObject({ amount: null });
    const finished = planEntry({ ...s, payment: '1130', interest: '0' }, CONTEXT);
    expect(finished.missing).toEqual([]);
    expect(finished.debits.map((l) => l.accountCode)).toEqual(['2160']);
    expect(account(summaryOf(s), '2160')).toMatchObject({ amount: '50000' });
  });

  test('E2: 事業分が 0 円に丸まる返金は、事業主貸の行だけになる', () => {
    const s = state({
      kind: 'movement',
      movement: 'purchaseRefund',
      selection: { type: 'word', id: 'mobilePhone', answers: ['shared'] },
      amount: '1',
    });
    const summary = summaryOf(s);
    expect(summary.item).toMatchObject({ accountCode: null, share: null, amount: '1' });
    const finished = planEntry(
      { ...s, payment: '1130', sharePercent: '30', invoice: 'yes' },
      CONTEXT,
    );
    expect(finished.missing).toEqual([]);
    expect(finished.credits.map((l) => l.accountCode)).toEqual(['1610']);
  });

  test('事業で使う割合のある返金は、金額が無くても割合と 2 行に分ける案内を出す', () => {
    const s = state({
      kind: 'movement',
      movement: 'purchaseRefund',
      selection: { type: 'word', id: 'mobilePhone', answers: ['shared'] },
      payment: '1130',
      sharePercent: '30',
    });
    const summary = summaryOf(s);
    expect(summary.item).toMatchObject({ accountCode: '5150', share: '30', taxRate: 0.1 });
    expect(summary.splitRefund).toBe(true);
    expect(summary.open).toEqual(['amount', 'invoice']);
    expect(account(summary, '1130')).toMatchObject({ side: 'debit', amount: null });
    expect(account(summary, '1610')).toMatchObject({ side: 'credit', amount: null });
    expect(m.simple_summary_split_refund()).toContain('金額が 0 円になる行は不要です');
  });

  test('少額特例の対象者の電車代は、金額が無ければ理由を上限と一緒に出す', () => {
    const c = { ...CONTEXT, invoiceSettings: SETTINGS[1]! };
    const train: Selection = { type: 'word', id: 'train', answers: [] };
    const summary = summaryOf(state({ selection: train, payment: '3120' }), c);
    expect(summary.item).toMatchObject({ invoice: null, taxRate: 0.1 });
    expect(summary.freeReason).toBe('transport');
    // 2.5 万円で選んだ理由は、5 万円では選んだことにならない
    const chosen = summaryOf(
      state({ selection: train, payment: '3120', amount: '50000', invoice: 'transport' }),
      c,
    );
    expect(chosen.open).toEqual(['invoice']);
    expect(chosen.freeReason).toBeNull();
    expect(chosen.entered).not.toContain('invoice');
  });

  test('受け付けられない金額が残る間の答えで、ほかの順の仕上げ方を落とさない', () => {
    const s = state({
      selection: { type: 'word', id: 'computer', answers: [] },
      payment: '1130',
      amount: '150000.5',
    });
    const summary = summaryOf(s);
    expect(summary.open).toContain('share');
    expect(summary.item).toMatchObject({ accountCode: null, share: null });
    // 先に金額を直せば、私用にも使う 30% で記帳できる
    const shared = { ...s, amount: '50000', businessOnly: 'no' as const, sharePercent: '30' };
    expect(planEntry({ ...shared, invoice: 'yes' }, CONTEXT).missing).toEqual([]);
    // 記帳しない理由が先に出ていても、金額を直せば割合を尋ねる
    const blocked = summaryOf({ ...s, businessOnly: 'no' });
    expect(blocked.heading).toEqual({ type: 'block', reason: 'sharedAsset' });
    expect(blocked.open).toContain('share');
    // 受け付けられる金額のままなら、記帳できるのは事業だけで使う 100% だけ
    const valid = summaryOf({ ...s, amount: '150000' });
    expect(valid.open).not.toContain('share');
    expect(valid.item).toMatchObject({ share: '100', amount: '150000' });
    // 語の質問に先に答えると、金額を直す前に消費税のかからない部分を尋ねる
    const diesel = { type: 'word' as const, id: 'diesel', answers: [] };
    const early = summaryOf(state({ selection: diesel, amount: '0', untaxed: '0' }));
    expect(early.open).toContain('untaxed');
    // 順を変えて仕上げた結果と突き合わせても食い違わない
    const seeds = Array.from({ length: 200 }, (_, i) => i);
    for (const start of [s, { ...s, businessOnly: 'no' as const }]) {
      const tally: Tally = { finished: 0, blocked: 0, unfinished: 0, e1: 0, e2: 0 };
      expect(checkSummary(start, CONTEXT, summaryOf(start), seeds, tally).slice(0, 3)).toEqual([]);
      expect(tally.finished).toBeGreaterThan(20);
      expect(tally.blocked).toBeGreaterThan(5);
    }
  });

  test('記帳しない内容でも、受け付けた金額は未定にしない', () => {
    const shared = state({
      selection: { type: 'account', code: '5200' },
      payment: '1130',
      amount: '250000',
      businessOnly: 'no',
    });
    expect(summaryOf(shared).item).toMatchObject({ accountCode: null, amount: '250000' });
    // 消費税のかからない分は別に出るので、明細の額から除く
    const split = summaryOf({ ...shared, untaxed: '1000' });
    expect(split.item).toMatchObject({ amount: '249000' });
    expect(split.entered).toContain('untaxed');
    const refund = state({
      kind: 'movement',
      movement: 'purchaseRefund',
      selection: { type: 'word', id: 'computer', answers: [] },
      payment: '1130',
      amount: '40000',
      bookedAsAsset: 'yes',
    });
    expect(summaryOf(refund).item).toMatchObject({ accountCode: null, amount: '40000' });
    // 事業で使う割合を入れても、出すのは返金の全額
    const divided = { ...refund, selection: { type: 'account' as const, code: '5200' } };
    expect(summaryOf({ ...divided, sharePercent: '30' }).item).toMatchObject({ amount: '40000' });
    for (const amount of ['', '1万', '40000.5']) {
      expect(summaryOf({ ...refund, amount }).item).toMatchObject({ amount: null });
    }
  });

  test('返金の個人使用分が 0 円になりうる割合では、金額が決まるまで事業主貸の行を出さない', () => {
    const refund = state({
      kind: 'movement',
      movement: 'purchaseRefund',
      selection: { type: 'word', id: 'mobilePhone', answers: ['shared'] },
      payment: '1130',
    });
    for (const sharePercent of ['50', '80']) {
      const summary = summaryOf({ ...refund, sharePercent });
      expect(account(summary, '1610')).toBeUndefined();
      expect(summary.item).toMatchObject({ accountCode: '5150', share: sharePercent });
      expect(summary.splitRefund).toBe(true);
      // 1 円の返金には個人使用分が無い
      const one = planEntry({ ...refund, sharePercent, amount: '1', invoice: 'yes' }, CONTEXT);
      expect(one.missing).toEqual([]);
      expect(one.credits.map((l) => l.accountCode)).toEqual(['5150']);
    }
    // 金額が決まっていれば、行のあるなしも額も仕訳のとおり
    const fixed = { ...refund, sharePercent: '80', date: '' };
    expect(account(summaryOf({ ...fixed, amount: '3000' }), '1610')).toMatchObject({
      amount: '600',
    });
    expect(account(summaryOf({ ...fixed, amount: '1' }), '1610')).toBeUndefined();
  });

  test('深さの上限を超えたら、全部を未定にして入れた値を並べる', () => {
    const s = state({
      selection: { type: 'word', id: 'computer', answers: [] },
      sharePercent: '30',
      invoice: 'yes',
    });
    const summary = summarize(s, CONTEXT, 1)!;
    expect(summary.item).toMatchObject({ accountCode: null, amount: null, taxRate: 0.1 });
    expect(summary.lines).toHaveLength(1);
    expect(summary.entered).toEqual(expect.arrayContaining(['sharePercent', 'invoice']));
  });

  test.each([
    ['price', '2000000', { cost: '300' }],
    ['price', '800000', { cost: '300' }],
    ['cost', '2000000', { price: '300' }],
    ['price', '1000', { cost: '300' }],
  ] as const)(
    '%s が未入力で家事消費の金額が %s 円でも、金額は未定と出す',
    (field, ownUseAmount, typed) => {
      const s = state({
        kind: 'income',
        selection: { type: 'word', id: 'ownUse', answers: ['other'] },
        ownUseAmount,
        ...typed,
      });
      expect(summaryOf(s).open).toEqual([field, 'amount']);
      expect(planEntry({ ...s, [field]: '9000000' }, CONTEXT).missing).toEqual(['ownUseMinimum']);
    },
  );

  test('家事消費は仕上がっていても、仕入れた値段と売値を出す', () => {
    const s = state({
      kind: 'income',
      selection: { type: 'word', id: 'ownUse', answers: ['other'] },
      cost: '300',
      price: '500',
    });
    expect(planEntry(s, CONTEXT).missing).toEqual([]);
    expect(summaryOf(s)).toMatchObject({ heading: null, entered: ['cost', 'price'] });
  });
});

const handed = (s: SimpleState, c: SimpleContext) => draftFromPlan(s, planEntry(s, c), c);
type Draft = ReturnType<typeof handed>;
const retype = (draft: Draft, debit: string, credit: string): Draft => ({
  ...draft,
  debits: draft.debits.map((l, i) => (i === 0 ? { ...l, amount: debit } : l)),
  credits: draft.credits.map((l, i) => (i === 0 ? { ...l, amount: credit } : l)),
});
// 戻った状態の簡易入力の行が、直した内容と同じか
function sameLines(back: SimpleState, draft: DraftInput, c: SimpleContext): boolean {
  const plan = planEntry(back, c);
  const read = (lines: readonly DraftLine[]) =>
    lines.map((l) => [
      l.accountCode,
      l.subAccountId,
      parseAmountInput(l.amount)?.toString() ?? l.amount,
      l.taxRate,
      percent(l.homeOfficeRatio),
    ]);
  return (
    JSON.stringify([read(plan.debits), read(plan.credits), back.date, back.description]) ===
    JSON.stringify([read(draft.debits), read(draft.credits), draft.date, draft.description])
  );
}
function returnEditedProblem(s: SimpleState, c: SimpleContext): string | null {
  const plan = planEntry(s, c);
  const draft = handed(s, c);
  const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  if (!equal(stateFromDraft(draft, c), s)) {
    return '変えずに戻ると元の状態でない';
  }
  const header = { ...draft, date: '2026-07-01', description: '直した摘要' };
  const edited = { ...s, date: '2026-07-01', description: '直した摘要' };
  if (!equal(stateFromDraft(header, c), edited)) {
    return '日付と摘要を変えて戻ると違う';
  }
  const amountKey = plan.show.ownUse ? 'ownUseAmount' : 'amount';
  if (!complete(s, plan)) {
    for (const [debit, credit, expected] of [
      ['4321', '4321', '4321'],
      ['4321', '', '4321'],
      ['', '4321', '4321'],
    ] as const) {
      const back = stateFromDraft(retype(header, debit, credit), c);
      const changed = draft.debits[0]!.amount !== debit || draft.credits[0]!.amount !== credit;
      if (changed && !equal(back, { ...edited, [amountKey]: expected })) {
        return `金額を打って戻ると違う（${debit}/${credit}）`;
      }
    }
    if (stateFromDraft(retype(header, '100', '200'), c) !== null) {
      return '借方と貸方の金額が違うのに戻れる';
    }
    const [debit] = draft.debits;
    const [credit] = draft.credits;
    // 請求書の答えは、尋ねない行では保存されないので、科目の無い行で確かめる
    const blank =
      debit!.accountCode === ''
        ? { ...draft, debits: [{ ...debit!, invoice: 'yes' as const }] }
        : { ...draft, credits: [{ ...credit!, invoice: 'yes' as const }] };
    for (const other of [
      { ...draft, debits: [{ ...debit!, accountCode: '5200' }] },
      { ...draft, debits: [{ ...debit!, taxRate: 0.1 }] },
      { ...draft, debits: [{ ...debit!, homeOfficeRatio: '0.5' }] },
      blank,
      { ...draft, debits: [{ ...debit!, taxIncluded: false }] },
      { ...draft, debits: [...draft.debits, emptyLine()] },
      { ...draft, department: '営業' },
    ]) {
      if (stateFromDraft(other, c) !== null) {
        return '金額のほかを変えたのに戻れる';
      }
    }
    return null;
  }
  for (const amount of ['4321', '250000', '']) {
    const changed = retype(header, amount, amount);
    const back = stateFromDraft(changed, c);
    if (back === null || equal(back, { ...edited, [amountKey]: amount })) {
      continue;
    }
    const again = planEntry(back, c);
    const written = complete(back, again) ? saved(changed, c) : null;
    if (
      written !== null
        ? comparable(written) !== comparable(fromSimple(back, again))
        : !sameLines(back, changed, c)
    ) {
      return `金額を変えて戻ると違う仕訳（${amount}）`;
    }
  }
  return null;
}

describe('借方・貸方の入力から戻る', () => {
  test('変えていなければ元の状態になり、日付、摘要、金額だけの変更は元の答えを残す', () => {
    const found: string[] = [];
    for (const { state: s, context } of cases(2, 0, 25)) {
      const reason = returnEditedProblem(s, context);
      if (reason !== null) {
        found.push(report(reason, s));
        if (found.length === 8) {
          break;
        }
      }
    }
    expect(found).toEqual([]);
  }, 600_000);

  test('金額を打つと尋ねることが増えるときは、簡易入力で答える', () => {
    const s = state({
      selection: { type: 'account', code: '5200' },
      payment: '1130',
      amount: '5000',
      invoice: 'yes',
    });
    const c = { ...CONTEXT, invoiceSettings: SETTINGS[2]! };
    const back = stateFromDraft(retype(handed(s, c), '250000', '250000'), c)!;
    expect(back).toEqual({ ...s, amount: '250000' });
    expect(planEntry(back, c).missing).toContain('businessOnly');
  });
});

const FREQUENT: FrequentItem[] = [
  {
    id: 'power',
    name: '電気',
    accountCode: '5130',
    paymentAccountCode: '3120',
    createdAt: 1,
    updatedAt: 1,
  },
  {
    id: 'sale',
    name: '売上',
    accountCode: '4110',
    paymentAccountCode: '1130',
    taxRate: 0.08,
    amount: '3000',
    createdAt: 1,
    updatedAt: 1,
  },
  { id: 'goods', name: '消耗品', accountCode: '5200', createdAt: 1, updatedAt: 1 },
];
// 借方・貸方の入力の画面の操作。6 つまで続けて行う
function operate(draft: Draft, c: SimpleContext, r: () => number) {
  let debits = draft.debits.map((l) => ({ ...l }));
  let credits = draft.credits.map((l) => ({ ...l }));
  let applied: AppliedItem | null = null;
  const steps: string[] = [];
  const apply = (item: FrequentItem | null) => {
    const out = applyFrequentItem(
      { debits, credits, description: draft.description },
      item,
      applied,
      { chart: c.chart, ratios: c.ratios },
    );
    debits = out.debits;
    credits = out.credits;
    applied = out.applied;
  };
  const count = 1 + Math.floor(r() * 6);
  for (let i = 0; i < count; i++) {
    const side: LineSide = r() < 0.6 ? 'debit' : 'credit';
    const lines = side === 'debit' ? debits : credits;
    const line = pick(r, lines);
    const kind = pick(r, ['select', 'finder', 'item', 'clear', 'switch', 'type'] as const);
    steps.push(`${kind} ${side}`);
    if (kind === 'select' || kind === 'finder') {
      const code = pick(r, [line.accountCode, '1610', '5130', '5150', '5200', '1510', '1130']);
      if (code !== line.accountCode && code !== '') {
        Object.assign(line, pickAccount(line, side, code, c.ratios));
      }
    } else if (kind === 'item') {
      apply(pick(r, FREQUENT));
    } else if (kind === 'clear') {
      apply(null);
    } else if (kind === 'switch') {
      const mode = r() < 0.5 ? 'business' : 'realEstate';
      debits = emptyUnofferedLines(debits, c.chart, mode);
      credits = emptyUnofferedLines(credits, c.chart, mode);
    } else {
      Object.assign(
        line,
        pick(r, [
          { amount: pick(r, ['100', '5000', '60000']) },
          { taxRate: pick(r, [0, 0.08, 0.1]) },
          { homeOfficeRatio: pick(r, ['', '0.3', '1']) },
          { invoice: pick(r, ['yes', 'no', 'post'] as const) },
        ]),
      );
    }
  }
  return { debits, credits, steps };
}

describe('引き継いだ行を直した後', () => {
  test('仕訳が変わるのは、元の内容を出している行があるときだけで、戻せる', () => {
    const r = random(11);
    const found: string[] = [];
    let changed = 0;
    let unchanged = 0;
    for (const { state: s, context } of cases(3, 0, 80)) {
      const done = finish(s, context, 5);
      if (!complete(done.state, done.plan)) {
        continue;
      }
      const draft = handed(done.state, context);
      const carried = draft.invoiceTotal;
      const amounts = (lines: readonly DraftLine[]) => lines.map((l) => l.amount).join();
      const after = operate(draft, context, r);
      const basis = (debits: DraftLine[]) =>
        carried && amounts(debits) === amounts(draft.debits) ? carried : inclusiveTotal(debits);
      const content = {
        ...draft,
        debits: after.debits,
        credits: after.credits,
        invoiceTotal: basis(after.debits),
      };
      const invoice = {
        ...context.invoiceSettings,
        chart: context.chart,
        date: draft.date,
        total: basis(after.debits),
      };
      const originals = new Map(
        [...draft.origin.content.debits, ...draft.origin.content.credits].map((l) => [l.id, l]),
      );
      const differing = (side: LineSide, lines: DraftLine[]) =>
        lines.filter((l) => differsFromHanded(originals.get(l.id)!, l, side, invoice));
      const shown = [...differing('debit', after.debits), ...differing('credit', after.credits)];
      const before = saved(draft, context)!;
      const now = saved(content, context);
      const same =
        now !== null && comparable({ ...now, entry: before.entry }) === comparable(before);
      if (same) {
        unchanged++;
      } else {
        changed++;
        if (shown.length === 0) {
          found.push(report(`元の内容が出ない ${after.steps.join()}`, done.state));
        }
      }
      for (const line of shown) {
        Object.assign(line, originals.get(line.id));
      }
      const restored = saved({ ...draft, debits: after.debits, credits: after.credits }, context);
      if (
        restored === null ||
        comparable({ ...restored, entry: before.entry }) !== comparable(before)
      ) {
        found.push(report(`戻しても同じにならない ${after.steps.join()}`, done.state));
      }
      if (found.length >= 8) {
        break;
      }
    }
    expect(found.slice(0, 8)).toEqual([]);
    expect(changed).toBeGreaterThan(500);
    expect(unchanged).toBeGreaterThan(100);
  }, 600_000);

  const line = (over: Partial<DraftLine>): DraftLine => ({ ...emptyLine(), ...over });

  test('科目を選ぶと、受け取ったかどうかの答えは残り、請求書がいらない理由は外れる', () => {
    for (const invoice of ['yes', 'no'] as const) {
      expect(pickAccount(line({ invoice }), 'debit', '5200', {}).invoice).toBe(invoice);
    }
    for (const invoice of ['transport', 'post', 'vending', 'smallAmount'] as const) {
      expect(pickAccount(line({ invoice }), 'debit', '5200', {}).invoice).toBe('');
    }
  });

  test('科目を選ぶと、借方は登録した比率になり、税率は残る', () => {
    const picked = pickAccount(
      line({ homeOfficeRatio: '0.3', taxRate: 0.08, subAccountId: 'x' }),
      'debit',
      '5130',
      { '5130': '0.5' },
    );
    expect(picked).toMatchObject({ homeOfficeRatio: '0.5', taxRate: 0.08, subAccountId: '' });
    expect(pickAccount(line({ homeOfficeRatio: '0.3' }), 'debit', '5200', {}).homeOfficeRatio).toBe(
      '',
    );
    expect(
      pickAccount(line({ homeOfficeRatio: '0.3' }), 'credit', '5200', {}).homeOfficeRatio,
    ).toBe('0.3');
  });
});

describe('後で決めた内容', () => {
  beforeEach(async () => {
    await db.delete();
    await db.open();
  });
  afterEach(async () => {
    await db.delete();
  });
  async function reopen(s: SimpleState): Promise<{ state: SimpleState; unreadable: boolean }> {
    await db.delete();
    await db.open();
    await savePendingItem(pendingFromState(s, planEntry(s, CONTEXT)));
    const text = JSON.stringify(await buildPayload({ parts: new Set(BACKUP_PART_IDS) }));
    await db.delete();
    await db.open();
    await restoreFromJson(parseBackupJson(text));
    const [item] = await db.pendingItems.toArray();
    return stateFromPending(item!, CONTEXT);
  }
  const item = (accountCode: string, paymentAccountCode: string): FrequentItem => ({
    id: 'f',
    name: '口座の項目',
    accountCode,
    paymentAccountCode,
    createdAt: 1,
    updatedAt: 1,
  });
  const word: Selection = { type: 'word', id: 'seasonalGift', answers: [], name: 'お歳暮' };
  const onBank = {
    ...applyItem(state({}), item('1130', '1110'), ACCOUNTS_2026),
    debitSub: 'bankA',
    amount: '1000',
  };

  test.each([
    ['当たった語', state({ selection: word, payment: '1130', amount: '1000' })],
    ['支払元の内訳', state({ selection: word, payment: '1130', creditSub: 'bankA' })],
    ['よく使う項目の科目の内訳', onBank],
    [
      'よく使う項目の後に別の内容を選ぶ',
      keepOwnSubAccounts(
        withSelection(onBank, { type: 'account', code: '5200' }),
        CONTEXT.subAccounts,
      ),
    ],
  ])('%s は、保存、バックアップ、復元の後も同じ', async (_name, s) => {
    expect(await reopen(s)).toEqual({ state: s, unreadable: false });
  });

  test('支払元にも科目にも無い内訳は、読めない内容にする', async () => {
    const s = state({
      selection: { type: 'account', code: '5200' },
      payment: '1110',
      amount: '1000',
      creditSub: 'bankA',
      rate: 0.08,
      sharePercent: '30',
      invoice: 'yes',
    });
    const reopened = await reopen(s);
    expect(reopened.unreadable).toBe(true);
    expect(reopened.state).toEqual({
      ...s,
      selection: null,
      creditSub: '',
      rate: null,
      sharePercent: null,
      invoice: '',
    });
  });

  test('選び直すと、使わなくなった内訳は捨てる', () => {
    const next = keepOwnSubAccounts(
      withSelection(onBank, { type: 'account', code: '5200' }),
      CONTEXT.subAccounts,
    );
    expect(next.debitSub).toBe('');
    expect(keepOwnSubAccounts(onBank, CONTEXT.subAccounts).debitSub).toBe('bankA');
  });
});
// 借方・貸方の入力で作れる、1 行ずつの明細。基本の組み合わせに、欄を 1 つか 2 つずつ変えて足す
const DEBIT_ACCOUNTS = [
  '',
  '1110',
  '1130',
  '1310',
  '1420',
  '1510',
  '1515',
  '1610',
  '2120',
  '2160',
  '3120',
  '4110',
  '5130',
  '5150',
  '5200',
  '5350',
];
const CREDIT_ACCOUNTS = [
  '',
  '1110',
  '1130',
  '1310',
  '1610',
  '2120',
  '2160',
  '3120',
  '4110',
  '5200',
];
const DEBIT_CHANGES: Partial<DraftLine>[] = [
  {},
  { taxRate: 0.1 },
  { taxRate: 0.08 },
  { taxRate: 0.05 },
  { taxIncluded: false },
  { subAccountId: 'bankA' },
  { subAccountId: 'proj' },
  { homeOfficeRatio: '1' },
  { homeOfficeRatio: '0.3' },
  { homeOfficeRatio: '0.30' },
  { homeOfficeRatio: '0.333' },
  { homeOfficeRatio: '.5' },
  { homeOfficeRatio: '0' },
  { homeOfficeRatio: '1.5' },
  { taxCategory: 'exempt' },
  { inputUsageCategory: 'common' },
  { itemId: 'item' },
  { quantity: '2' },
  { invoice: 'yes' },
  { invoice: 'no' },
  { invoice: 'transport' },
  { taxRate: 0.1, invoice: 'yes' },
  { taxRate: 0.1, homeOfficeRatio: '0.3', invoice: 'yes' },
];
const CREDIT_CHANGES: Partial<DraftLine>[] = [
  {},
  { taxRate: 0.1 },
  { subAccountId: 'bankB' },
  { subAccountId: 'proj' },
  { homeOfficeRatio: '0.3' },
  { invoice: 'yes' },
  { taxIncluded: false },
  { taxCategory: 'exempt' },
  { itemId: 'item', quantity: '2' },
];
const DRAFT_CONTEXT: SimpleContext = {
  ...CONTEXT,
  ratios: { '5130': '0.5', '5150': '0.4' },
  subAccounts: [
    ...SUBS,
    { id: 'proj', accountCode: '5200', name: '案件A' },
    { id: 'own', accountCode: '3120', name: '個人' },
  ],
};
const AMOUNT_PAIRS = [
  ['', ''],
  ['1000', '1000'],
  ['1,000', '1000'],
  ['250000', '250000'],
  ['1000', ''],
  ['100', '200'],
];
function* drafts(): Generator<DraftInput> {
  const line = (over: Partial<DraftLine>): DraftLine => ({ ...emptyLine(), ...over });
  for (const d of DEBIT_ACCOUNTS) {
    for (const c of CREDIT_ACCOUNTS) {
      for (const [debit, credit] of AMOUNT_PAIRS) {
        const make = (a: Partial<DraftLine>, b: Partial<DraftLine>): DraftInput => ({
          date: DATE,
          description: '内容',
          debits: [line({ accountCode: d, amount: debit!, ...a })],
          credits: [line({ accountCode: c, amount: credit!, ...b })],
        });
        for (const change of DEBIT_CHANGES) {
          yield make(change, {});
        }
        for (const change of CREDIT_CHANGES) {
          yield make({ taxRate: 0.1 }, change);
        }
      }
    }
  }
}
// 簡易入力の行が、借方・貸方の入力の欄を 1 つも落としていないか
function readProblem(draft: DraftInput, s: SimpleState, c: SimpleContext): string | null {
  const plan = planEntry(s, c);
  const total = inclusiveTotal(draft.debits);
  const settings = { ...c.invoiceSettings, chart: c.chart, date: draft.date, total };
  const read = (side: LineSide, lines: readonly DraftLine[]) =>
    lines.map((l) => [
      l.accountCode,
      l.subAccountId,
      parseAmountInput(l.amount)?.toString() ?? l.amount,
      l.taxRate,
      l.taxIncluded,
      l.homeOfficeRatio === '' ? '1' : D(l.homeOfficeRatio).toString(),
      l.taxCategory,
      l.inputUsageCategory,
      l.itemId,
      l.quantity,
      l.accountCode === '' ? l.invoice : (lineInvoice(l, side, settings)?.answer ?? ''),
    ]);
  const fill = (lines: readonly DraftLine[]) =>
    lines.length > 0 ? lines : [{ ...emptyLine(), amount: plan.amount }];
  if (
    JSON.stringify([read('debit', draft.debits), read('credit', draft.credits)]) !==
    JSON.stringify([read('debit', fill(plan.debits)), read('credit', fill(plan.credits))])
  ) {
    return '欄が落ちる';
  }
  const theirs = saved(
    {
      department: '',
      assetRegistration: undefined,
      invoiceTotal: undefined,
      ...draft,
    } as HandedContent,
    c,
  );
  if (theirs && complete(s, plan)) {
    return comparable(theirs) === comparable(fromSimple(s, plan)) ? null : '仕訳が違う';
  }
  return null;
}

describe('借方・貸方の入力で作った内容は、全部の欄が戻るときだけ簡易入力へ移す', () => {
  test('移した内容は欄が落ちず、置いて開き直しても変わらない', () => {
    const found: string[] = [];
    let accepted = 0;
    let refused = 0;
    for (const draft of drafts()) {
      const s = stateFromDraft(draft, DRAFT_CONTEXT);
      if (s === null) {
        refused++;
        continue;
      }
      accepted++;
      let reason = readProblem(draft, s, DRAFT_CONTEXT);
      const plan = planEntry(s, DRAFT_CONTEXT);
      if (reason === null && plan.postpone) {
        const stored = stateFromPending(
          { ...pendingFromState(s, plan), id: 'p', type: 'undecided', createdAt: 1, updatedAt: 1 },
          DRAFT_CONTEXT,
        );
        if (
          stored.unreadable ||
          JSON.stringify(stored.state.selection) !== JSON.stringify(s.selection)
        ) {
          reason = '開くと内容が変わる';
        }
      }
      if (reason !== null) {
        found.push(
          `${reason}: ${JSON.stringify([stripped(draft.debits), stripped(draft.credits)])}`,
        );
        if (found.length === 8) {
          break;
        }
      }
    }
    expect(found).toEqual([]);
    expect(accepted).toBeGreaterThan(500);
    expect(refused).toBeGreaterThan(500);
  }, 600_000);

  const pair = (
    debit: Partial<DraftLine>,
    credit: Partial<DraftLine> = {},
    over: Partial<DraftInput> = {},
  ): DraftInput => ({
    date: DATE,
    description: '備品',
    debits: [{ ...emptyLine(), accountCode: '5200', amount: '1000', taxRate: 0.1, ...debit }],
    credits: [{ ...emptyLine(), accountCode: '1130', amount: '1000', ...credit }],
    ...over,
  });
  test.each([
    ['経費の科目の内訳', pair({ subAccountId: 'proj' }, { subAccountId: 'bankA' })],
    ['事業主借の内訳', pair({}, { accountCode: '3120', subAccountId: 'own' })],
    [
      '固定資産の行の割合',
      pair(
        { accountCode: '1510', homeOfficeRatio: '0.3' },
        {},
        { assetRegistration: { incomeType: 'business' } },
      ),
    ],
    ['割合 0', pair({ homeOfficeRatio: '0' })],
    ['割合 1.5', pair({ homeOfficeRatio: '1.5' })],
    ['部門タグ', pair({}, {}, { department: '営業' })],
    ['科目の無い行の税率', pair({ accountCode: '' })],
    ['科目の無い行の割合', pair({ accountCode: '', taxRate: 0, homeOfficeRatio: '0.3' })],
    ['科目の無い行の請求書', pair({ accountCode: '', taxRate: 0, invoice: 'yes' })],
  ])('%s は簡易入力で表せない', (_name, draft) => {
    expect(stateFromDraft(draft, DRAFT_CONTEXT)).toBeNull();
  });

  test.each([
    ['比率の書き方の差', pair({ homeOfficeRatio: '0.30' })],
    ['按分なしの 1', pair({ homeOfficeRatio: '1' })],
    ['桁区切り', pair({ amount: '1,000' })],
    ['請求書が未回答の経費', pair({ accountCode: '5130', amount: '10000' }, { amount: '10000' })],
    ['科目と金額だけ', pair({ taxRate: 0 }, { accountCode: '' })],
    ['科目の無い金額だけ', pair({ accountCode: '', taxRate: 0 }, { accountCode: '' })],
  ])('%s は表せる', (_name, draft) => {
    expect(stateFromDraft(draft, DRAFT_CONTEXT)).not.toBeNull();
  });
});
