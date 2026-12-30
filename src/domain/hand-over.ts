// 簡易入力と借方・貸方の入力の受け渡し。仕訳の行にするのは仕上がった内容だけで、仕上がっていない
// 内容は科目の無い行と、仕上げ方を全部たどって作る一覧で渡す。
import type { IncomeType, LineSide } from '../db/types';
import { parseAmountInput, parseStoredDecimal } from '../lib/amount-input';
import { isValidIsoDate } from '../lib/date';
import { D, toAmountString, type Decimal } from '../lib/decimal';
import { SMALL_AMOUNT_PURCHASE_LIMIT } from './consumption-tax';
import { defaultRatioFor, emptyLine, type DraftLine } from './frequent-items';
import {
  inclusiveTotal,
  INVOICE_FREE_REASONS,
  lineInvoice,
  type InvoiceAnswer,
  type InvoiceFreeReason,
  type InvoiceQuestionContext,
} from './invoice-answer';
import {
  accountDefaultRate,
  ASSET_CHOICES,
  ASSET_THRESHOLD,
  hasSubAccounts,
  INCOME_SOURCES,
  initialState,
  planEntry,
  resolveSelection,
  toSimpleRate,
  type AssetWish,
  type Block,
  type MissingField,
  type Movement,
  type SimpleAnswer,
  type SimpleContext,
  type SimpleKind,
  type SimplePlan,
  type SimpleReason,
  type SimpleState,
} from './simple-entry';

export interface HandedContent {
  date: string;
  description: string;
  // 簡易入力に欄が無い見出し。空でなければ簡易入力では表せない
  department: string;
  debits: DraftLine[];
  credits: DraftLine[];
  // 固定資産の登録の見込み。台帳に載る科目の借方があるときだけ登録待ちになる
  assetRegistration: AssetWish | undefined;
  // 請求書がいらない理由の上限と比べる取引額。省略時は借方の税込合計
  invoiceTotal: Decimal | undefined;
}
// 引き継いだ時点の状態と明細。戻るときと、直した行を比べるときに使う
export interface Origin {
  state: SimpleState;
  complete: boolean;
  content: HandedContent;
}
export interface HandOver extends HandedContent {
  incomeType: IncomeType;
  origin: Origin;
}

export function isComplete(plan: SimplePlan, date: string): boolean {
  return (
    plan.block === null &&
    plan.missing.length === 0 &&
    plan.inactive.length === 0 &&
    isValidIsoDate(date)
  );
}
function amountLine(raw: string): DraftLine {
  const parsed = parseAmountInput(raw);
  return { ...emptyLine(), amount: parsed === undefined ? '' : toAmountString(parsed) };
}
// 簡易入力が組み立てた行のままの内容
function contentOf(state: SimpleState, plan: SimplePlan): HandedContent {
  const fill = (lines: readonly DraftLine[]) =>
    lines.length > 0 ? lines.map((l) => ({ ...l })) : [amountLine(plan.amount)];
  return {
    date: state.date,
    description: state.description,
    department: '',
    debits: fill(plan.debits),
    credits: fill(plan.credits),
    assetRegistration: plan.assetWish ?? undefined,
    invoiceTotal: plan.invoiceTotal ?? undefined,
  };
}
// 仕上がっていない内容は、科目の無い行を借方と貸方に 1 つずつ置く。
// 借方・貸方の入力で続ける取引は、支払や入金の行の科目も渡す
function openContent(state: SimpleState, plan: SimplePlan): HandedContent {
  const debit = amountLine(plan.amount);
  const credit = amountLine(plan.amount);
  if (
    plan.block?.type === 'detailed' &&
    plan.block.reason !== 'badDebt' &&
    plan.show.payment &&
    plan.payments.includes(state.payment) &&
    !plan.inactive.includes(state.payment)
  ) {
    const line = state.kind === 'expense' ? credit : debit;
    line.accountCode = state.payment;
    line.subAccountId =
      [...plan.debits, ...plan.credits].find((l) => l.accountCode === state.payment)
        ?.subAccountId ?? '';
  }
  return {
    date: state.date,
    description: state.description,
    department: '',
    debits: [debit],
    credits: [credit],
    assetRegistration: plan.assetWish ?? undefined,
    invoiceTotal: undefined,
  };
}
function searches(state: SimpleState): boolean {
  return state.kind !== 'movement' || state.movement === 'purchaseRefund';
}
function copied(content: HandedContent): HandedContent {
  return {
    ...content,
    debits: content.debits.map((l) => ({ ...l })),
    credits: content.credits.map((l) => ({ ...l })),
  };
}
// 引き継ぐ内容。仕上がっていれば簡易入力の行のまま、そうでなければ日付、摘要、金額だけを渡す
export function draftFromPlan(
  state: SimpleState,
  plan: SimplePlan,
  context: SimpleContext,
): HandOver {
  const complete = isComplete(plan, state.date);
  const content = complete ? contentOf(state, plan) : openContent(state, plan);
  const selection = searches(state) ? state.selection : null;
  const realEstate =
    state.incomeType === 'realEstate' ||
    resolveSelection(selection, state.date, context).realEstate;
  return {
    ...content,
    incomeType: realEstate ? 'realEstate' : 'business',
    origin: { state: { ...state }, complete, content: copied(content) },
  };
}

export type OpenField = MissingField | 'date';
export interface Way {
  state: SimpleState;
  plan: SimplePlan;
}
const DEPTH_LIMIT = 40;
// 金額はコードが分ける範囲ごとに 1 つ
const SAMPLE_AMOUNTS = [
  SMALL_AMOUNT_PURCHASE_LIMIT - 1,
  INVOICE_FREE_REASONS.transport.limit! - 1,
  ASSET_THRESHOLD - 1,
  ASSET_THRESHOLD,
].map(String);
const [SMALL, MEDIUM, , LARGE] = SAMPLE_AMOUNTS as [string, string, string, string];
// 少額特例の期間の中と後
const SAMPLE_DATES = ['2026-03-04', '2029-10-01'];

function missingFields(state: SimpleState, plan: SimplePlan): OpenField[] {
  return isValidIsoDate(state.date) ? [...plan.missing] : ['date', ...plan.missing];
}
// 打ち込む欄と、その値が受け付けられないときに足りなくなる項目
const TYPED_FIELDS: readonly [keyof SimpleState, readonly MissingField[]][] = [
  ['amount', ['amount']],
  ['ownUseAmount', ['amount', 'ownUseMinimum']],
  ['interest', ['interest']],
  ['advance', ['advance']],
  ['withheld', ['withheld']],
  ['fee', ['fee']],
  ['untaxed', ['untaxed']],
  ['purchaseAmount', ['purchaseAmount']],
  ['cost', ['cost']],
  ['price', ['price']],
  ['sharePercent', ['share']],
];
// 値が入っているのに足りないとされた欄。家事消費の金額は ownUseAmount が持つ
function rejectedFields(state: SimpleState, plan: SimplePlan) {
  const hidden: keyof SimpleState = plan.show.ownUse ? 'amount' : 'ownUseAmount';
  return TYPED_FIELDS.filter(
    ([key, fields]) =>
      key !== hidden &&
      String(state[key] ?? '').trim() !== '' &&
      fields.some((f) => plan.missing.includes(f)),
  );
}
// 足りない欄に入れて試す値
function fillings({ state, plan }: Way, field: OpenField): Partial<SimpleState>[] {
  const values = <K extends keyof SimpleState>(key: K, list: readonly SimpleState[K][]) =>
    list.map((value) => ({ [key]: value }) as Partial<SimpleState>);
  const ownUse = () =>
    values('ownUseAmount', [null, toAmountString((plan.minimum ?? D(0)).plus(1))]);
  switch (field) {
    case 'date':
      return values('date', SAMPLE_DATES);
    case 'question': {
      const { selection } = state;
      const next = plan.asked.findIndex((q) => q.chosen === '');
      if (selection?.type !== 'word' || next === -1) {
        return [];
      }
      const before = plan.asked.slice(0, next).map((q) => q.chosen as SimpleAnswer);
      return values(
        'selection',
        plan.asked[next]!.answers.map((answer) => ({
          ...selection,
          answers: [...before, answer],
        })),
      );
    }
    case 'payment':
      return values('payment', plan.payments);
    case 'incomeSource':
      return values(
        'incomeSource',
        INCOME_SOURCES.filter((s) => s !== 'invoice'),
      );
    case 'businessOnly':
    case 'isAsset':
    case 'bookedAsAsset':
      return values(field, ['yes', 'no']);
    case 'assetAccount':
      return values('assetAccount', ASSET_CHOICES);
    case 'invoice':
    case 'feeInvoice':
      return values(field, plan.invoiceChoices);
    case 'amount': {
      if (plan.show.ownUse) {
        return ownUse();
      }
      // 消費税のかからない金額を入れてあれば、その問いが出る金額も試す
      const untaxed = parseAmountInput(state.untaxed);
      return values(
        'amount',
        untaxed?.greaterThan(0) ? [...SAMPLE_AMOUNTS, toAmountString(untaxed)] : SAMPLE_AMOUNTS,
      );
    }
    case 'ownUseMinimum':
      return ownUse();
    case 'share':
      return values('sharePercent', ['30', '100']);
    case 'interest':
    case 'advance':
      return values(field, ['0', '1', '1000000']);
    case 'cost':
    case 'price': {
      // 入れてある家事消費の金額が下限に届かなくなる値も試す
      const typed = parseAmountInput(state.ownUseAmount ?? '') ?? D(0);
      return values(field, ['0', '1', '1000000', toAmountString(typed.times(2).plus(1))]);
    }
    case 'untaxed':
    case 'withheld':
      return values(field, ['', '1']);
    case 'fee':
    case 'purchaseAmount':
      return values(field, ['', SMALL, MEDIUM, LARGE]);
    // 品目、お金の動き、口座の内訳は仮の値を決められない
    default:
      return [];
  }
}
function* walk(
  way: Way,
  context: SimpleContext,
  asked: Set<OpenField>,
  depth: number,
): Generator<Way | null> {
  const missing = missingFields(way.state, way.plan);
  // 受け付けられない値はほかの問いや記帳しない理由を左右するので、日付と語の質問の次に入れ直す。
  // 記帳しない理由が出ていても、その値を直せば無くなることがある
  const rejected = new Set<OpenField>(
    rejectedFields(way.state, way.plan).flatMap(([, fields]) => fields),
  );
  let order = missing.filter((f) => f === 'date' || f === 'question' || rejected.has(f));
  if (way.plan.block === null) {
    // 利用者はどの欄から答えてもよいので、この時点で足りない欄はすべて尋ねうる
    for (const field of missing) {
      asked.add(field);
    }
    order = [...new Set([...order, ...missing])];
  }
  if (order.length === 0) {
    yield way;
    return;
  }
  if (depth === 0) {
    yield null;
    return;
  }
  for (const field of order) {
    asked.add(field);
    const next = fillings(way, field)
      .map((filling) => {
        const state = { ...way.state, ...filling };
        return { state, plan: planEntry(state, context) };
      })
      // 受け付けられた値だけを使う。語の質問は続けて次が出る
      .filter((n) => field === 'question' || !missingFields(n.state, n.plan).includes(field));
    if (next.length > 0) {
      for (const n of next) {
        yield* walk(n, context, asked, depth - 1);
      }
      return;
    }
  }
  yield way;
}
// 仕上げ方を順にたどる。asked にはたどる途中で足りなかった欄が入る。深さの上限を超えた先は null
export function openOutcomes(
  state: SimpleState,
  context: SimpleContext,
  asked: Set<OpenField> = new Set(),
  depth = DEPTH_LIMIT,
): Generator<Way | null> {
  return walk({ state, plan: planEntry(state, context) }, context, asked, depth);
}
// null は仕上げ方によって違う値
export interface SummaryLine {
  side: LineSide;
  accountCode: string | null;
  subAccountId: string | null;
  amount: string | null;
  taxRate: number | null;
  // 事業で使う割合（%）。費用の科目の行だけが持つ
  share?: string | null;
  // 請求書の有無を尋ねる行だけが持つ
  invoice?: InvoiceAnswer | null;
}
export type Heading =
  | { type: 'block'; reason: SimpleReason }
  | { type: 'inactive'; codes: string[] }
  | { type: 'open' };
export interface Summary {
  state: SimpleState;
  // 仕上がった内容（家事消費）には出さない
  heading: Heading | null;
  open: OpenField[];
  lines: SummaryLine[];
  // lines のうちの品目の行
  item: SummaryLine | null;
  // 答えや金額によって記帳しないことになる理由
  blockedBy: Block['reason'][];
  // 品目に付く、請求書がいらない理由
  freeReason: InvoiceFreeReason | null;
  assetRefund: boolean;
  splitRefund: boolean;
  // 利用者が入れた内容。値は state にある
  entered: (keyof SimpleState)[];
}

function same<T>(values: readonly T[]): T | null {
  return values.length > 0 && values.every((v) => v === values[0]) ? values[0]! : null;
}
// 空欄は 100%
function percentText(percent: string): string {
  return percent.trim() === '' ? '100' : (parseAmountInput(percent)?.toString() ?? percent);
}
function ratioValue(ratio: string): Decimal | undefined {
  return parseStoredDecimal(ratio.trim(), { allowNegative: false });
}
function ratioPercent(ratio: string): string {
  return ratio === '' ? '100' : (ratioValue(ratio)?.times(100).toString() ?? ratio);
}
function canonicalAmount(raw: string): string {
  return parseAmountInput(raw)?.toString() ?? raw;
}
function isExpense(code: string, context: Pick<SimpleContext, 'chart'>): boolean {
  return context.chart.find((a) => a.code === code)?.category === 'expense';
}
function planRow(line: DraftLine, side: LineSide, context: SimpleContext): SummaryLine {
  return {
    side,
    accountCode: line.accountCode,
    subAccountId: line.subAccountId,
    amount: line.amount,
    taxRate: line.taxRate,
    ...(isExpense(line.accountCode, context) ? { share: ratioPercent(line.homeOfficeRatio) } : {}),
    invoice: line.invoice,
  };
}
// 仕上げ方ごとの同じ行を 1 行にまとめる。違う欄は null
function merge(rows: readonly SummaryLine[]): SummaryLine {
  const shared = rows.some((r) => r.share !== undefined);
  const asked = rows.some((r) => r.invoice);
  return {
    side: rows[0]!.side,
    accountCode: same(rows.map((r) => r.accountCode)),
    subAccountId: same(rows.map((r) => r.subAccountId)),
    amount: same(rows.map((r) => r.amount)),
    taxRate: same(rows.map((r) => r.taxRate)),
    ...(shared ? { share: same(rows.map((r) => r.share ?? '100')) } : {}),
    ...(asked ? { invoice: same(rows.map((r) => r.invoice)) as InvoiceAnswer | null } : {}),
  };
}
// 仕上げ方が無いときの品目の行の金額。返金の貸方は事業分と事業主貸に分かれるので、入れた額から出す
function unfinishedAmount(state: SimpleState, plan: SimplePlan, side: LineSide): string | null {
  if (plan.missing.includes('amount')) {
    return null;
  }
  if (state.kind === 'movement' && state.movement === 'purchaseRefund') {
    const total = parseAmountInput(plan.amount);
    const split = plan.show.untaxed && !plan.missing.includes('untaxed');
    const untaxed = split ? parseAmountInput(state.untaxed) : undefined;
    return total === undefined ? null : toAmountString(total.minus(untaxed ?? 0));
  }
  return (side === 'debit' ? plan.debits : plan.credits)[0]?.amount || null;
}
function itemLine(
  state: SimpleState,
  plan: SimplePlan,
  finished: readonly Way[],
  side: LineSide,
  blocked: boolean,
  context: SimpleContext,
): SummaryLine {
  const rows = finished.flatMap(({ plan: end }) => {
    const line = (side === 'debit' ? end.debits : end.credits)[0];
    return line === undefined ? [] : [planRow(line, side, context)];
  });
  if (rows.length === 0) {
    return {
      side,
      accountCode: null,
      subAccountId: null,
      amount: unfinishedAmount(state, plan, side),
      taxRate: plan.show.rate ? plan.rate : null,
    };
  }
  const line = merge(rows);
  // 割合は行ではなく仕上げ方の欄から読み、支出と、貸方を分ける返金を同じにする
  if (line.share !== undefined) {
    line.share = same(
      finished.map(({ plan: end }) => (end.show.share ? percentText(end.sharePercent) : '100')),
    );
  }
  return blocked ? { ...line, accountCode: null } : line;
}
// 行は側と科目と、同じ科目の中の順で見分ける
function keyedRows(
  plan: SimplePlan,
  itemSide: LineSide | null,
  context: SimpleContext,
): Map<string, SummaryLine> {
  const rows = new Map<string, SummaryLine>();
  const counts = new Map<string, number>();
  for (const [side, lines] of [
    ['debit', plan.debits],
    ['credit', plan.credits],
  ] as const) {
    for (const line of side === itemSide ? lines.slice(1) : lines) {
      const key = `${side} ${line.accountCode}`;
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      rows.set(`${key} ${count}`, planRow(line, side, context));
    }
  }
  return rows;
}
// 品目の行のほかは、どの仕上げ方にもある行だけを出す。必須の金額を 0 で試した仕上げ方には
// その行が無くてよく、金額は未定にする
function otherLines(
  state: SimpleState,
  finished: readonly Way[],
  itemSide: LineSide | null,
  context: SimpleContext,
): SummaryLine[] {
  const ends = finished.map((way) => ({
    rows: keyedRows(way.plan, itemSide, context),
    zero: (['amount', 'interest'] as const).some(
      (f) => state[f] !== way.state[f] && way.state[f] === '0',
    ),
  }));
  const base = (ends.find((e) => !e.zero) ?? ends[0])?.rows ?? new Map<string, SummaryLine>();
  return [...base.keys()].flatMap((key) => {
    if (!ends.every((e) => e.zero || e.rows.has(key))) {
      return [];
    }
    const present = ends.flatMap((e) => e.rows.get(key) ?? []);
    const line = merge(present);
    return [present.length < ends.length ? { ...line, amount: null } : line];
  });
}
// 返金の個人使用分は少ない額だと 0 円に丸まるので、どの割合でも 1 円で行が残るかを確かめる
function keepsPrivateLine(finished: readonly Way[], context: SimpleContext): boolean {
  const shares = new Map(
    finished.map((w) => [`${w.plan.account} ${w.plan.sharePercent}`, w.state]),
  );
  return [...shares.values()].every((s) =>
    planEntry({ ...s, amount: '1', untaxed: '' }, context).credits.some(
      (l) => l.accountCode === '1610',
    ),
  );
}
// 金額と割合は丸めがあり、試した値だけでは確かめられないので、未定の欄があれば入れた額だけを出す
const AMOUNT_OPEN: ReadonlySet<OpenField> = new Set([
  'amount',
  'interest',
  'advance',
  'cost',
  'price',
  'untaxed',
  'withheld',
  'fee',
  'purchaseAmount',
  'share',
]);
// 入れた額がそのまま行に出る欄
const AMOUNTS_ON_LINES = ['amount', 'interest', 'advance', 'untaxed', 'withheld', 'fee'] as const;
function typedAmounts(state: SimpleState, plan: SimplePlan): Set<string> {
  return new Set(
    AMOUNTS_ON_LINES.filter(
      (field) =>
        plan.show[field] &&
        !plan.missing.includes(field) &&
        !(field === 'amount' && plan.show.ownUse),
    ).map((field) => canonicalAmount(state[field])),
  );
}
function resultKey(plan: SimplePlan): string {
  const line = (l: DraftLine) => [
    l.accountCode,
    l.subAccountId,
    l.amount,
    l.taxRate,
    l.homeOfficeRatio,
    l.invoice,
  ];
  return JSON.stringify([
    plan.block,
    plan.missing,
    plan.debits.map(line),
    plan.credits.map(line),
    plan.assetRegistration,
    plan.invoiceTotal?.toString(),
  ]);
}
// その値が無い状態の仕上げ方に値を戻すと、結果の変わるものがあるか
function matters(
  state: SimpleState,
  context: SimpleContext,
  key: keyof SimpleState,
  finished: boolean,
  depth: number,
): boolean {
  const without = { ...state, [key]: initialState(state.date)[key] };
  for (const way of openOutcomes(without, context, new Set(), depth)) {
    if (way === null) {
      return true;
    }
    const plan = planEntry({ ...way.state, [key]: state[key] }, context);
    // 記帳できる仕上げ方があるときは、同じ理由で記帳しないままの違いは数えない
    if (finished && plan.block && plan.block.reason === way.plan.block?.reason) {
      continue;
    }
    if (resultKey(plan) !== resultKey(way.plan)) {
      return true;
    }
  }
  return false;
}
// 日付、摘要、金額は借方・貸方の入力の欄に渡る。note は入力欄が無い
const NOT_LISTED: ReadonlySet<keyof SimpleState> = new Set([
  'kind',
  'movement',
  'selection',
  'date',
  'description',
  'amount',
  'note',
]);
function enteredKeys(
  state: SimpleState,
  plan: SimplePlan,
  context: SimpleContext,
  finished: readonly Way[],
  overflow: boolean,
  depth: number,
): (keyof SimpleState)[] {
  const empty = initialState(state.date);
  const entered: (keyof SimpleState)[] = ['kind'];
  if (state.movement !== '') {
    entered.push('movement');
  }
  if (state.selection !== null) {
    entered.push('selection');
  }
  for (const key of Object.keys(empty) as (keyof SimpleState)[]) {
    if (NOT_LISTED.has(key) || state[key] === empty[key]) {
      continue;
    }
    const value = JSON.stringify(state[key]);
    const stands =
      finished.length === 0 || finished.some((w) => JSON.stringify(w.state[key]) === value);
    if (overflow || (stands && matters(state, context, key, finished.length > 0, depth))) {
      entered.push(key);
    }
  }
  // 画面に出ている欄で受け付けられなかった入力は、打ったとおりに出す
  for (const [key] of rejectedFields(state, plan)) {
    if (!entered.includes(key)) {
      entered.push(key);
    }
  }
  return entered;
}
// 行に同じ値を出した税率、割合、請求書の答えは繰り返さない
function onLine(
  state: SimpleState,
  key: keyof SimpleState,
  item: SummaryLine | null,
  lines: readonly SummaryLine[],
): boolean {
  if (key === 'rate') {
    return item?.taxRate === state.rate;
  }
  if (key === 'sharePercent') {
    return item?.share === percentText(state.sharePercent ?? '');
  }
  if (key === 'invoice') {
    return item?.invoice === state.invoice;
  }
  return (
    key === 'feeInvoice' &&
    lines.some((l) => l.accountCode === '5910' && l.invoice === state.feeInvoice)
  );
}
// 仕上がっていない内容の一覧。仕上がっていれば、行に無い値がある家事消費のほかは null
export function summarize(
  state: SimpleState,
  context: SimpleContext,
  depth = DEPTH_LIMIT,
): Summary | null {
  const plan = planEntry(state, context);
  if (isComplete(plan, state.date)) {
    return plan.show.ownUse
      ? {
          state,
          heading: null,
          open: [],
          lines: [],
          item: null,
          blockedBy: [],
          freeReason: null,
          assetRefund: false,
          splitRefund: false,
          entered: ['cost', 'price'],
        }
      : null;
  }
  const asked = new Set<OpenField>();
  const ways = [...openOutcomes(state, context, asked, depth)];
  const overflow = ways.includes(null);
  const ends = overflow ? [] : (ways as Way[]);
  const finished = ends.filter(
    (w) => w.plan.block === null && missingFields(w.state, w.plan).length === 0,
  );
  const open = [
    ...new Set(
      [...missingFields(state, plan), ...asked].map((f) => (f === 'ownUseMinimum' ? 'amount' : f)),
    ),
  ];
  const side: LineSide =
    state.kind === 'expense' || (!searches(state) && state.movement === 'salesRefund')
      ? 'debit'
      : 'credit';
  // 返済は 2 行の科目が決まっているので、品目の行を分けない
  const hasItem = searches(state)
    ? state.selection !== null && plan.leaf?.type !== 'repayment'
    : state.movement === 'salesRefund';
  const blocked = ends.filter((w) => w.plan.block !== null);
  const item = hasItem ? itemLine(state, plan, finished, side, blocked.length > 0, context) : null;
  const refund = state.kind === 'movement' && state.movement === 'purchaseRefund';
  // 金額が未定の返金では、事業主貸の行が必ず出るとは限らない
  const uncertain = refund && open.includes('amount') && !keepsPrivateLine(finished, context);
  const others = otherLines(state, finished, hasItem ? side : null, context).filter(
    (l) => !(uncertain && l.side === 'credit' && l.accountCode === '1610'),
  );
  const lines = [...(item ? [item] : []), ...others].sort((a, b) =>
    a.side === b.side ? 0 : a.side === 'debit' ? -1 : 1,
  );
  if (overflow || open.some((f) => AMOUNT_OPEN.has(f))) {
    const typed = overflow ? new Set<string>() : typedAmounts(state, plan);
    for (const line of lines) {
      if (line.amount !== null && !typed.has(line.amount)) {
        line.amount = null;
      }
    }
  }
  const reasons = finished.map((w) =>
    w.plan.leaf?.type === 'account' ? w.plan.leaf.invoiceFree : undefined,
  );
  const heading: Heading = plan.block
    ? { type: 'block', reason: plan.block.reason }
    : plan.inactive.length > 0
      ? { type: 'inactive', codes: plan.inactive }
      : { type: 'open' };
  return {
    state,
    heading,
    open,
    lines,
    item,
    blockedBy: [...new Set(blocked.map((w) => w.plan.block!.reason))].filter(
      (r) => r !== plan.block?.reason,
    ),
    freeReason:
      item?.invoice === null && state.invoice === '' ? (reasons.find((r) => r) ?? null) : null,
    assetRefund: plan.block?.reason === 'assetRefund',
    splitRefund:
      refund &&
      (overflow ||
        open.includes('share') ||
        finished.some(
          (w) => w.plan.account !== '1610' && w.plan.credits.some((l) => l.accountCode === '1610'),
        )),
    entered: enteredKeys(state, plan, context, finished, overflow, depth).filter(
      (key) => !onLine(state, key, item, lines),
    ),
  };
}
// 借方・貸方の入力の行を、一覧の行と同じ形にする
function describeLine(
  line: DraftLine,
  side: LineSide,
  context: InvoiceQuestionContext,
): SummaryLine {
  const invoice = lineInvoice(line, side, context);
  return {
    side,
    accountCode: line.accountCode,
    subAccountId: line.subAccountId,
    amount: canonicalAmount(line.amount),
    taxRate: line.taxRate,
    ...(isExpense(line.accountCode, context) ? { share: ratioPercent(line.homeOfficeRatio) } : {}),
    ...(invoice ? { invoice: invoice.answer || 'no' } : {}),
  };
}
// 引き継いだ行を一覧の行と同じ形にする。請求書の有無は引き継いだ時点の日付と取引額で読む
export function describeHanded(
  handed: HandedContent,
  line: DraftLine,
  side: LineSide,
  context: SimpleContext,
): SummaryLine {
  const { date, total } = scopeOf(handed, context);
  return describeLine(line, side, {
    ...context.invoiceSettings,
    chart: context.chart,
    date,
    total,
  });
}
// 引き継いだ行と今の行が、簡易入力にもある欄で違うか。請求書の有無は今の日付と取引額で比べる
export function differsFromHanded(
  handed: DraftLine,
  current: DraftLine,
  side: LineSide,
  context: InvoiceQuestionContext,
): boolean {
  const read = (line: DraftLine) => {
    const answer = lineInvoice(line, side, context)?.answer ?? '';
    return JSON.stringify([
      line.accountCode,
      line.subAccountId,
      canonicalAmount(line.amount),
      line.taxRate,
      ratioPercent(line.homeOfficeRatio),
      answer === 'no' ? '' : answer,
    ]);
  };
  return read(handed) !== read(current);
}
// 借方・貸方の入力で科目を選んだ行
export function pickAccount(
  line: DraftLine,
  side: LineSide,
  accountCode: string,
  ratios: Readonly<Record<string, string>>,
): DraftLine {
  return {
    ...line,
    accountCode,
    subAccountId: '',
    homeOfficeRatio:
      side === 'debit' ? defaultRatioFor(accountCode, side, ratios) : line.homeOfficeRatio,
    // 請求書がいらない理由は前の科目に付く答えなので残さない
    invoice: line.invoice === 'yes' || line.invoice === 'no' ? line.invoice : '',
  };
}
// 借方・貸方の入力の内容。department などの省略は空と同じ
export interface DraftInput {
  date: string;
  description: string;
  department?: string;
  debits: readonly DraftLine[];
  credits: readonly DraftLine[];
  assetRegistration?: AssetWish | undefined;
  invoiceTotal?: Decimal | undefined;
  origin?: Origin | undefined;
}
interface Scope {
  date: string;
  total: Decimal;
  context: SimpleContext;
}
// 明細の欄を 1 つずつ、書き方の差を除いて比べる。型に欄を足すと、ここが型の誤りになる
const COMPARED_LINE: {
  [K in keyof Omit<DraftLine, 'id'>]: (line: DraftLine, side: LineSide, scope: Scope) => unknown;
} = {
  accountCode: (l) => l.accountCode,
  subAccountId: (l) => l.subAccountId,
  amount: (l) => canonicalAmount(l.amount),
  taxRate: (l) => l.taxRate,
  taxIncluded: (l) => l.taxIncluded,
  // 科目のある行の 1 は按分なしと同じ
  homeOfficeRatio: (l) => {
    const value = ratioValue(l.homeOfficeRatio);
    if (value?.equals(1)) {
      return l.accountCode === '' ? '1' : '';
    }
    return value?.toString() ?? l.homeOfficeRatio;
  },
  taxCategory: (l) => l.taxCategory,
  inputUsageCategory: (l) => l.inputUsageCategory,
  itemId: (l) => l.itemId,
  quantity: (l) => l.quantity,
  // 画面が尋ねていない答えは保存されない。科目の無い行の値はそのまま比べる
  invoice: (l, side, { date, total, context }) =>
    l.accountCode === ''
      ? l.invoice
      : (lineInvoice(l, side, {
          ...context.invoiceSettings,
          chart: context.chart,
          date,
          total,
        })?.answer ?? ''),
};
const COMPARED_HEADER: {
  [K in keyof Omit<HandedContent, 'debits' | 'credits'>]-?: (content: HandedContent) => string;
} = {
  date: (c) => c.date,
  description: (c) => c.description,
  department: (c) => c.department,
  assetRegistration: (c) =>
    c.assetRegistration
      ? `${c.assetRegistration.incomeType}${c.assetRegistration.open ? '?' : ''}`
      : '',
  invoiceTotal: (c) => c.invoiceTotal?.toString() ?? '',
};
function comparable(content: HandedContent, scope: Scope, except: readonly string[] = []): string {
  const header = Object.entries(COMPARED_HEADER)
    .filter(([name]) => !except.includes(name))
    .map(([, read]) => read(content));
  const fields = Object.entries(COMPARED_LINE).filter(([name]) => !except.includes(name));
  const side = (lines: readonly DraftLine[], name: LineSide) =>
    lines.map((l) => fields.map(([, read]) => read(l, name, scope)));
  return JSON.stringify([header, side(content.debits, 'debit'), side(content.credits, 'credit')]);
}
function scopeOf(content: HandedContent, context: SimpleContext): Scope {
  return {
    date: content.date,
    total: content.invoiceTotal ?? inclusiveTotal(content.debits),
    context,
  };
}

function percentFromLine(ratio: string): string {
  const value = ratioValue(ratio);
  return value !== undefined && value.greaterThan(0) && value.lessThanOrEqualTo(D(1))
    ? value.times(100).toString()
    : '';
}
// 簡易入力の形を読み取る。欄が落ちないかは呼び出し側が確かめる
function shapeOf(
  draft: HandedContent,
  context: Pick<SimpleContext, 'chart' | 'ratios'>,
): SimpleState | null {
  const [debit, ...moreDebits] = draft.debits;
  const [credit, ...moreCredits] = draft.credits;
  if (!debit || !credit || moreDebits.length > 0 || moreCredits.length > 0) {
    return null;
  }
  const d = debit.accountCode;
  const c = credit.accountCode;
  const category = (code: string) => context.chart.find((a) => a.code === code)?.category;
  const base = (kind: SimpleKind): SimpleState => ({
    ...initialState(draft.date, kind),
    description: draft.description,
    amount: debit.amount || credit.amount,
    debitSub: hasSubAccounts(d) ? debit.subAccountId : '',
    creditSub: hasSubAccounts(c) ? credit.subAccountId : '',
    incomeType: draft.assetRegistration?.incomeType ?? null,
  });
  const movement = (name: Movement, payment = ''): SimpleState => ({
    ...base('movement'),
    movement: name,
    payment,
  });
  if (d === '2120' && c === '1130') {
    return movement('cardSettlement');
  }
  if (d === '1610' && (c === '1130' || c === '1110')) {
    return movement('drawing', c);
  }
  if ((d === '1130' || d === '1110') && c === '3120') {
    return movement('contribution', d);
  }
  if (d === '1110' && c === '1130') {
    return movement('cashWithdrawal');
  }
  if (d === '1130' && c === '1110') {
    return movement('cashDeposit');
  }
  if (d === '1130' && c === '1130') {
    return movement('accountTransfer');
  }
  if (d === '1130' && c === '2160') {
    return movement('loanReceived');
  }
  const payments: readonly string[] = ['', '1110', '1130', '2120', '3120'];
  const receives: readonly string[] = ['', '1110', '1130', '1610', '1310'];
  // 科目の既定と同じ税率は、利用者が選んだ値にしない
  const chosen = (rate: number, code: string) =>
    rate === accountDefaultRate(code, context.chart) ? null : (toSimpleRate(rate) ?? null);
  if (category(c) === 'revenue' && receives.includes(d)) {
    return {
      ...base('income'),
      payment: d,
      selection: { type: 'account', code: c },
      rate: chosen(credit.taxRate, c),
    };
  }
  const asset = draft.assetRegistration !== undefined && ASSET_CHOICES.includes(d);
  if ((d === '' || category(d) === 'expense' || asset) && payments.includes(c)) {
    const registered = context.ratios[d];
    const preset =
      registered !== undefined &&
      ratioValue(registered)?.equals(ratioValue(debit.homeOfficeRatio) ?? -1) === true;
    return {
      ...base('expense'),
      payment: c,
      // 科目の無い行に入れた税率などは読まず、明細の比較で表せないとする
      selection: d === '' ? null : { type: 'account', code: d },
      rate: d === '' ? null : chosen(debit.taxRate, d),
      invoice: d === '' ? '' : debit.invoice,
      sharePercent: d === '' || preset ? null : percentFromLine(debit.homeOfficeRatio),
      ...(draft.assetRegistration !== undefined
        ? { businessOnly: 'yes' as const, isAsset: 'yes' as const }
        : {}),
    };
  }
  return null;
}
// 簡易入力から渡した内容を戻す。undefined は明細から読み取る
function restore(
  origin: Origin,
  given: HandedContent,
  context: SimpleContext,
): SimpleState | null | undefined {
  const handed = origin.content;
  // 請求書の答えは、渡したときの取引額でそろえて比べる
  const scope = { ...scopeOf(handed, context), date: given.date };
  const equal = (a: HandedContent, b: HandedContent, except: readonly string[]) =>
    comparable(a, scope, except) === comparable(b, scope, except);
  if (!equal(given, handed, ['date', 'description', 'amount', 'invoiceTotal'])) {
    return origin.complete ? undefined : null;
  }
  const back = { ...origin.state, date: given.date, description: given.description };
  const amounts = (c: HandedContent) =>
    JSON.stringify([...c.debits, ...c.credits].map((l) => canonicalAmount(l.amount)));
  if (amounts(given) === amounts(handed)) {
    return back;
  }
  const ownUse = planEntry(origin.state, context).show.ownUse;
  const withAmount = (amount: string): SimpleState =>
    ownUse ? { ...back, ownUseAmount: amount } : { ...back, amount };
  const debit = given.debits[0]!.amount;
  const credit = given.credits[0]!.amount;
  const paired = canonicalAmount(debit) === canonicalAmount(credit);
  if (!origin.complete) {
    return !paired && debit !== '' && credit !== '' ? null : withAmount(debit || credit);
  }
  const single = given.debits.length === 1 && given.credits.length === 1;
  for (const amount of [debit, credit]) {
    const candidate = withAmount(amount);
    const plan = planEntry(candidate, context);
    if (equal(contentOf(candidate, plan), given, ['invoiceTotal'])) {
      return candidate;
    }
    // 金額で尋ねることが増える場合は、簡易入力で答えてもらう
    if (!isComplete(plan, candidate.date) && single && paired) {
      return candidate;
    }
  }
  return undefined;
}
// 借方・貸方の入力の内容を簡易入力の状態にする。表せないときは null
export function stateFromDraft(draft: DraftInput, context: SimpleContext): SimpleState | null {
  const given: HandedContent = {
    date: draft.date,
    description: draft.description,
    department: draft.department ?? '',
    debits: [...draft.debits],
    credits: [...draft.credits],
    assetRegistration: draft.assetRegistration,
    invoiceTotal: draft.invoiceTotal,
  };
  if (draft.origin) {
    const restored = restore(draft.origin, given, context);
    if (restored !== undefined) {
      return restored;
    }
  }
  const state = shapeOf(given, context);
  if (state === null) {
    return null;
  }
  const read = contentOf(state, planEntry(state, context));
  return comparable(read, scopeOf(read, context)) === comparable(given, scopeOf(given, context))
    ? state
    : null;
}
