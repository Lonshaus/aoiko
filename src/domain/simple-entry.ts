// 簡易入力の答えから仕訳の行を組み立てる。画面はこの結果を表示して保存するだけにする。
import type { Account, FrequentItem, IncomeType, PendingItem, SubAccount } from '../db/types';
import { amountInputError, parseAmountInput } from '../lib/amount-input';
import { D, type Decimal, toAmountString } from '../lib/decimal';
import { isValidIsoDate } from '../lib/date';
import { taxRateForCategory } from '../lib/tax-category';
import { DEPRECIABLE_ASSET_ACCOUNTS } from '../tax-schema/2026/accounts';
import {
  ASK_FOOD_ANSWERS,
  INDUSTRY_QUESTIONS,
  ITEM_WORDS,
  type AnswerId,
  type ItemWord,
  type NoteId,
  type Outcome,
  type QuestionId,
  type Rate,
  type ReasonId,
} from '../tax-schema/2026/item-words';
import { rateFor } from './entry-tax-rate';
import { emptyLine, type DraftLine } from './frequent-items';
import { expandHomeOffice, isValidDefaultRatio } from './home-office';
import {
  effectiveInvoiceAnswer,
  inclusiveTotal,
  INVOICE_FREE_REASONS,
  invoiceChoices,
  invoiceReasonOffered,
  needsInvoiceAnswer,
  refundInvoiceChoices,
  type InvoiceAnswer,
  type InvoiceChoice,
  type InvoiceFreeReason,
  type InvoiceSettings,
} from './invoice-answer';
import type { PendingItemInput } from './pending-items';

export type SimpleKind = 'expense' | 'income' | 'movement';
export const MOVEMENTS = [
  'cardSettlement',
  'drawing',
  'contribution',
  'cashWithdrawal',
  'cashDeposit',
  'accountTransfer',
  'loanReceived',
  'loanRepaid',
  'purchaseRefund',
  'salesRefund',
  // 科目が足りないか行が複数になるため、借方・貸方の入力へ送るもの
  'securityDeposit',
  'paidForClient',
  'prepaidCard',
] as const;
export type Movement = (typeof MOVEMENTS)[number];
export const INCOME_SOURCES = ['invoice', 'booked', 'advanceRest', 'new'] as const;
export type IncomeSource = (typeof INCOME_SOURCES)[number];
export type YesNo = '' | 'yes' | 'no';
export type SimpleRate = 0 | 0.08 | 0.1;
export const SIMPLE_RATES: readonly SimpleRate[] = [0.1, 0.08, 0];
export type EatingAnswer = (typeof ASK_FOOD_ANSWERS)[number]['answer'];
export type SimpleQuestion = QuestionId | 'eating';
export type SimpleAnswer = AnswerId | EatingAnswer;
export type SimpleReason =
  | ReasonId
  | 'sharedAsset'
  | 'assetRefund'
  | 'pickExpense'
  | 'securityDeposit'
  | 'paidForClient'
  | 'prepaidCard'
  | 'privateOwnMoney'
  | 'ownAccountOwnMoney';
export interface Block {
  type: 'detailed' | 'openingSetup' | 'noEntry' | 'searchAgain';
  reason: SimpleReason;
}

export type Selection =
  // name は選んだときに当たった語。表の語と違う値は使わない
  | { type: 'word'; id: string; answers: SimpleAnswer[]; name?: string }
  // 履歴・よく使う項目・科目の一覧・保留中の項目のように、科目だけが決まるもの
  | { type: 'account'; code: string; rate?: number };

export interface SimpleState {
  kind: SimpleKind;
  movement: Movement | '';
  selection: Selection | null;
  // 支払元か受取先。お金の移動では選べる側の科目
  payment: string;
  debitSub: string;
  creditSub: string;
  date: string;
  description: string;
  amount: string;
  interest: string;
  untaxed: string;
  withheld: string;
  fee: string;
  advance: string;
  purchaseAmount: string;
  cost: string;
  price: string;
  // 家事消費の金額。null は下限
  ownUseAmount: string | null;
  // null は科目や語から決まる値
  rate: SimpleRate | null;
  invoice: InvoiceAnswer;
  feeInvoice: InvoiceAnswer;
  // 事業で使う割合（%）。null は科目に登録した既定の比率
  sharePercent: string | null;
  businessOnly: YesNo;
  isAsset: YesNo;
  assetAccount: string;
  bookedAsAsset: YesNo;
  incomeSource: IncomeSource | '';
  invoiceId: string;
  incomeType: IncomeType | null;
  note: string;
}

export function initialState(date: string, kind: SimpleKind = 'expense'): SimpleState {
  return {
    kind,
    movement: '',
    selection: null,
    payment: '',
    debitSub: '',
    creditSub: '',
    date,
    description: '',
    amount: '',
    interest: '',
    untaxed: '',
    withheld: '',
    fee: '',
    advance: '',
    purchaseAmount: '',
    cost: '',
    price: '',
    ownUseAmount: null,
    rate: null,
    invoice: '',
    feeInvoice: '',
    sharePercent: null,
    businessOnly: '',
    isAsset: '',
    assetAccount: '',
    bookedAsAsset: '',
    incomeSource: '',
    invoiceId: '',
    incomeType: null,
    note: '',
  };
}
// 科目を選び直したとき、前の科目に付く答えを捨てる
export function withSelection(state: SimpleState, selection: Selection | null): SimpleState {
  return {
    ...state,
    selection,
    rate: null,
    invoice: '',
    sharePercent: null,
    businessOnly: '',
    isAsset: '',
    assetAccount: '',
    bookedAsAsset: '',
    incomeSource: '',
    invoiceId: '',
    untaxed: '',
    withheld: '',
    fee: '',
    advance: '',
    incomeType: null,
  };
}

export interface SimpleContext {
  chart: readonly Account[];
  ratios: Readonly<Record<string, string>>;
  invoiceSettings: InvoiceSettings;
  industries: readonly string[];
  subAccounts: readonly SubAccount[];
}

export const PAYMENT_CODES = ['1110', '1130', '2120', '3120'] as const;
export const RECEIVE_CODES = ['1110', '1130', '1610'] as const;
export const REFUND_CODES = ['1110', '1130', '2120', '1610'] as const;
const SUB_ACCOUNT_CODES: ReadonlySet<string> = new Set(['1110', '1130', '2120']);
export function hasSubAccounts(code: string): boolean {
  return SUB_ACCOUNT_CODES.has(code);
}
// 内訳を持てるのは、支払元と、科目を直接選んだときの科目
function subAccountOwners(state: SimpleState): string[] {
  return [state.payment, state.selection?.type === 'account' ? state.selection.code : ''];
}
export function keepOwnSubAccounts(
  state: SimpleState,
  subAccounts: readonly SubAccount[],
): SimpleState {
  const owners = subAccountOwners(state);
  const own = (id: string) =>
    subAccounts.some((s) => s.id === id && owners.includes(s.accountCode)) ? id : '';
  return { ...state, debitSub: own(state.debitSub), creditSub: own(state.creditSub) };
}
// 単価がこの額以上なら固定資産かを尋ねる
export const ASSET_THRESHOLD = 100_000;
const ASSET_CHECK_CODES: ReadonlySet<string> = new Set(['5200', '5160', '5190', '5330']);
const REGISTRABLE_CODES: ReadonlySet<string> = new Set(
  DEPRECIABLE_ASSET_ACCOUNTS.map((a) => a.code),
);
export const ASSET_CHOICES: readonly string[] = [...REGISTRABLE_CODES, '1515'].sort();
const ASSET_CODES: ReadonlySet<string> = new Set(ASSET_CHOICES);
// 固定資産の問いがありうる支出。資産の科目で記帳しても、品目の税率を使う
export function mayBeAsset(code: string, below: string | undefined, fromWord: boolean): boolean {
  return below !== undefined || ASSET_CODES.has(code) || (!fromWord && ASSET_CHECK_CODES.has(code));
}

const WORDS = new Map(ITEM_WORDS.map((item) => [item.id, item]));
export function wordById(id: string): ItemWord | undefined {
  return WORDS.get(id);
}

export interface AskedQuestion {
  question: SimpleQuestion;
  answers: SimpleAnswer[];
  chosen: SimpleAnswer | '';
}
export type Leaf =
  | {
      type: 'account';
      code: string;
      rate: SimpleRate;
      shared: boolean;
      untaxedPart: boolean;
      below?: string;
      invoiceFree?: InvoiceFreeReason;
      note?: NoteId;
    }
  | { type: 'ownUse'; rate: SimpleRate }
  | { type: 'refund'; code: string; rate: SimpleRate }
  | { type: 'repayment'; principal: string; interest: string }
  | { type: 'block'; block: Block };

export interface Resolution {
  asked: AskedQuestion[];
  leaf: Leaf | null;
  realEstate: boolean;
}

export function toSimpleRate(rate: number | undefined): SimpleRate | undefined {
  return rate === 0 || rate === 0.08 || rate === 0.1 ? rate : undefined;
}
export function accountDefaultRate(code: string, chart: readonly Account[]): SimpleRate {
  const account = chart.find((a) => a.code === code);
  return account === undefined ? 0 : (toSimpleRate(taxRateForCategory(account.taxCategory)) ?? 0);
}
// 語の結果を、選んだ答えに沿ってたどる。尋ねる質問は asked に順に並ぶ
export function resolveSelection(
  selection: Selection | null,
  date: string,
  context: Pick<SimpleContext, 'chart' | 'industries'>,
): Resolution {
  const asked: AskedQuestion[] = [];
  if (selection === null) {
    return { asked, leaf: null, realEstate: false };
  }
  if (selection.type === 'account') {
    const account = context.chart.find((a) => a.code === selection.code);
    return {
      asked,
      realEstate: account?.incomeType === 'realEstate',
      leaf: {
        type: 'account',
        code: selection.code,
        rate: toSimpleRate(selection.rate) ?? accountDefaultRate(selection.code, context.chart),
        shared: false,
        untaxedPart: false,
      },
    };
  }
  const word = WORDS.get(selection.id);
  if (word === undefined) {
    return { asked, leaf: null, realEstate: false };
  }
  const realEstate = word.realEstate === true;
  const answers = selection.answers.values();
  let outcome: Outcome = word.result;
  while ('ask' in outcome) {
    const industry = INDUSTRY_QUESTIONS[outcome.ask];
    const skip =
      industry !== undefined && !context.industries.some((i) => industry.industries.includes(i));
    const chosen: SimpleAnswer | '' = skip ? industry.otherwise : (answers.next().value ?? '');
    const next: Outcome | undefined = outcome.answers.find((a) => a.answer === chosen)?.result;
    if (!skip) {
      asked.push({
        question: outcome.ask,
        answers: outcome.answers.map((a) => a.answer),
        chosen: next === undefined ? '' : chosen,
      });
    }
    if (next === undefined) {
      return { asked, leaf: null, realEstate };
    }
    outcome = next;
  }
  const leafRate = (rate: Exclude<Rate, 'askFood'>) => rateFor(rate, date);
  if ('goto' in outcome) {
    const block: Block = { type: outcome.goto, reason: outcome.reason };
    return { asked, leaf: { type: 'block', block }, realEstate };
  }
  if ('noEntry' in outcome) {
    const type = outcome.noEntry === 'searchAgain' ? 'searchAgain' : 'noEntry';
    return {
      asked,
      leaf: { type: 'block', block: { type, reason: outcome.noEntry } },
      realEstate,
    };
  }
  if ('amounts' in outcome) {
    return {
      asked,
      leaf: { type: 'repayment', principal: outcome.principal, interest: outcome.interest },
      realEstate,
    };
  }
  let rate: Exclude<Rate, 'askFood'>;
  if (outcome.rate === 'askFood') {
    const chosen = answers.next().value ?? '';
    const eating = ASK_FOOD_ANSWERS.find((a) => a.answer === chosen);
    asked.push({
      question: 'eating',
      answers: ASK_FOOD_ANSWERS.map((a) => a.answer),
      chosen: eating?.answer ?? '',
    });
    if (eating === undefined) {
      return { asked, leaf: null, realEstate };
    }
    rate = eating.rate;
  } else {
    rate = outcome.rate;
  }
  if ('ownUse' in outcome) {
    return { asked, leaf: { type: 'ownUse', rate: leafRate(rate) }, realEstate };
  }
  if ('refundOf' in outcome) {
    return {
      asked,
      leaf: { type: 'refund', code: outcome.refundOf, rate: leafRate(rate) },
      realEstate,
    };
  }
  return {
    asked,
    realEstate,
    leaf: {
      type: 'account',
      code: outcome.account,
      rate: leafRate(rate),
      shared: outcome.shared === true,
      untaxedPart: outcome.untaxedPart === true,
      ...(outcome.asset ? { below: outcome.asset.below } : {}),
      ...(outcome.invoiceFree ? { invoiceFree: outcome.invoiceFree } : {}),
      ...(outcome.note ? { note: outcome.note } : {}),
    },
  };
}
// 家事消費の下限。原価と、ふだんの売値の 70%（円未満切り上げ）の高い方
export function ownUseMinimum(cost: string, price: string): Decimal | undefined {
  const c = parseAmountInput(cost);
  const p = parseAmountInput(price);
  if (c === undefined || p === undefined) {
    return undefined;
  }
  const floor = p.times(70).dividedBy(100).toDecimalPlaces(0, 2);
  return c.greaterThan(floor) ? c : floor;
}

function percentOf(ratio: string | undefined): string {
  return ratio !== undefined && isValidDefaultRatio(ratio) ? D(ratio).times(100).toString() : '';
}
export function percentFromRatio(ratio: string): string {
  return percentOf(ratio);
}
// 入力した割合を明細の比率の文字列にする。100% は按分なし。読めない値は undefined
export function ratioFromPercent(percent: string, registered?: string): string | undefined {
  const parsed = parseAmountInput(percent);
  if (percent.trim() === '') {
    return '';
  }
  if (parsed === undefined || !parsed.greaterThan(0) || parsed.greaterThan(100)) {
    return undefined;
  }
  if (parsed.equals(100)) {
    return '';
  }
  // 登録した既定比率のままなら、借方・貸方の入力と同じ文字列で保存する
  if (registered !== undefined && percentOf(registered) === parsed.toString()) {
    return registered;
  }
  return parsed.dividedBy(100).toString();
}

export type MissingField =
  | 'movement'
  | 'selection'
  | 'question'
  | 'incomeSource'
  | 'invoiceChoice'
  | 'payment'
  | 'subAccount'
  | 'amount'
  | 'interest'
  | 'advance'
  | 'cost'
  | 'price'
  | 'ownUseMinimum'
  | 'untaxed'
  | 'withheld'
  | 'fee'
  | 'purchaseAmount'
  | 'invoice'
  | 'feeInvoice'
  | 'share'
  | 'businessOnly'
  | 'isAsset'
  | 'assetAccount'
  | 'bookedAsAsset';

export interface AssetWish {
  incomeType: IncomeType;
  // 固定資産かの問いに答える前。引き継ぎ先で資産の科目を選ぶことが「はい」にあたる
  open?: true;
}
export interface SimplePlan {
  asked: AskedQuestion[];
  leaf: Leaf | null;
  block: Block | null;
  // 損益か相手側として決まった科目。未定は ''
  account: string;
  rate: SimpleRate | null;
  show: {
    incomeSource: boolean;
    payment: boolean;
    amount: boolean;
    interest: boolean;
    advance: boolean;
    ownUse: boolean;
    withheld: boolean;
    fee: boolean;
    feeInvoice: boolean;
    untaxed: boolean;
    rate: boolean;
    invoice: boolean;
    refundInvoice: boolean;
    share: boolean;
    businessOnly: boolean;
    isAsset: boolean;
    assetAccount: boolean;
    bookedAsAsset: boolean;
  };
  payments: string[];
  invoiceChoice: InvoiceAnswer;
  invoiceChoices: InvoiceChoice[];
  sharePercent: string;
  minimum: Decimal | null;
  // 仕訳の金額。家事消費は下限を初期値にする
  amount: string;
  total: Decimal;
  debits: DraftLine[];
  credits: DraftLine[];
  debitSubFor: string;
  creditSubFor: string;
  invoiceTotal: Decimal | null;
  assetRegistration: { incomeType: IncomeType } | null;
  // 借方・貸方の入力へ持ち越す固定資産の登録。科目が未定でも残る
  assetWish: AssetWish | null;
  // 金額によって科目や台帳への登録が変わる
  amountDecides: boolean;
  missing: MissingField[];
  // 利用者が表示を切った科目
  inactive: string[];
  postpone: boolean;
}

function line(values: Partial<DraftLine>): DraftLine {
  return { ...emptyLine(), ...values };
}
function amountOf(raw: string): Decimal {
  return parseAmountInput(raw) ?? D(0);
}
// 入力欄の文字列のまま行へ写す。読めない値は空欄にする
function lineAmount(raw: string): string {
  const parsed = parseAmountInput(raw);
  return parsed === undefined ? '' : toAmountString(parsed);
}
function present(raw: string): boolean {
  return raw.trim() !== '';
}
// 金額の未入力では、差し引いた負の額を行に入れない
function taxedAmount(raw: string, untaxed: Decimal): string {
  const total = parseAmountInput(raw);
  return total === undefined ? '' : toAmountString(total.minus(untaxed));
}

export function planEntry(state: SimpleState, context: SimpleContext): SimplePlan {
  const usesSelection = state.kind !== 'movement' || state.movement === 'purchaseRefund';
  const resolution = resolveSelection(usesSelection ? state.selection : null, state.date, context);
  const plan: SimplePlan = {
    asked: resolution.asked,
    leaf: resolution.leaf,
    block: null,
    account: '',
    rate: null,
    show: {
      incomeSource: false,
      payment: false,
      amount: true,
      interest: false,
      advance: false,
      ownUse: false,
      withheld: false,
      fee: false,
      feeInvoice: false,
      untaxed: false,
      rate: false,
      invoice: false,
      refundInvoice: false,
      share: false,
      businessOnly: false,
      isAsset: false,
      assetAccount: false,
      bookedAsAsset: false,
    },
    payments: [],
    invoiceChoice: '',
    invoiceChoices: [],
    sharePercent: state.sharePercent ?? '',
    minimum: null,
    amount: state.amount,
    total: D(0),
    debits: [],
    credits: [],
    debitSubFor: '',
    creditSubFor: '',
    invoiceTotal: null,
    assetRegistration: null,
    assetWish: null,
    amountDecides: false,
    missing: [],
    inactive: [],
    postpone: false,
  };
  if (state.kind === 'movement') {
    planMovement(plan, state, context, resolution);
  } else if (state.kind === 'expense') {
    planExpense(plan, state, context, resolution);
  } else {
    planIncome(plan, state, context, resolution);
  }
  finish(plan, state, context);
  plan.assetWish = assetWish(plan, state, resolution);
  return plan;
}
// 資産の科目がまだ決まっていなくても、固定資産として登録する見込みは失わない。借方・貸方の入力で
// 資産の科目を選んで記帳すれば、簡易入力で仕上げたときと同じく登録待ちになる
function assetWish(plan: SimplePlan, state: SimpleState, resolution: Resolution): AssetWish | null {
  if (state.kind !== 'expense' || state.businessOnly === 'no' || state.isAsset === 'no') {
    return plan.assetRegistration;
  }
  const open =
    plan.missing.includes('businessOnly') ||
    plan.missing.includes('isAsset') ||
    (plan.amountDecides && plan.missing.includes('amount'));
  if (state.isAsset === '' && (plan.assetRegistration !== null || !open)) {
    return plan.assetRegistration;
  }
  const leaf = resolution.leaf;
  const codes = leaf?.type === 'account' ? [leaf.code, leaf.below ?? ''] : [];
  const incomeType = incomeTypeFor(state, resolution.realEstate, codes);
  return state.isAsset === 'yes' ? { incomeType } : { incomeType, open: true };
}

function requireAmount(plan: SimplePlan): void {
  if (!amountOf(plan.amount).greaterThan(0)) {
    plan.missing.push('amount');
  }
}
function requirePayment(plan: SimplePlan, state: SimpleState, offered: readonly string[]): string {
  plan.show.payment = true;
  // 受け取っていないという答えは、選べない取引では未選択に戻す
  const chosen = state.payment === '1310' && !offered.includes('1310') ? '' : state.payment;
  // よく使う項目の支払科目は、決まった 4 つ以外でも選択肢に足す
  const extra = chosen !== '' && !offered.includes(chosen) ? [chosen] : [];
  plan.payments = [...offered, ...extra];
  if (chosen === '') {
    plan.missing.push('payment');
  }
  return chosen;
}
function resolveQuestion(plan: SimplePlan, resolution: Resolution, state: SimpleState): void {
  if (resolution.leaf === null) {
    plan.missing.push(
      resolution.asked.length > 0
        ? 'question'
        : state.selection === null
          ? 'selection'
          : 'question',
    );
  }
  if (resolution.leaf?.type === 'block') {
    plan.block = resolution.leaf.block;
  }
}
function invoiceQuestion(
  plan: SimplePlan,
  state: SimpleState,
  context: SimpleContext,
  lineInfo: { accountCode: string; taxRate: number },
  total: Decimal,
  preselect: InvoiceFreeReason | undefined,
  given: InvoiceAnswer,
): { answer: InvoiceAnswer; asked: boolean } {
  const asked = needsInvoiceAnswer(
    { side: 'debit', ...lineInfo },
    { ...context.invoiceSettings, chart: context.chart, date: state.date, total },
  );
  if (!asked) {
    return { answer: '', asked: false };
  }
  const chosen =
    given || (preselect !== undefined && invoiceReasonOffered(preselect, total) ? preselect : '');
  return { answer: effectiveInvoiceAnswer(chosen, total), asked: true };
}
// 科目ごとの既定の比率と利用者の入力から、明細の比率を決める
function shareFor(
  plan: SimplePlan,
  state: SimpleState,
  context: SimpleContext,
  code: string,
  options: { required: boolean; always: boolean; businessOnly?: boolean },
): string {
  const registered = context.ratios[code];
  const preset = percentOf(registered);
  // 仕事専用と答えた取引には登録した比率を入れない。欄は残して、直せるようにする
  const percent = state.sharePercent ?? (options.businessOnly ? '' : preset);
  plan.sharePercent = percent;
  plan.show.share = options.always || options.required || percent !== '' || preset !== '';
  if (!plan.show.share) {
    return '';
  }
  const ratio = ratioFromPercent(percent, registered);
  if (ratio === undefined || (options.required && !present(percent))) {
    plan.missing.push('share');
    return '';
  }
  return ratio;
}
function answeredBusinessOnly(resolution: Resolution): boolean {
  return resolution.asked.some((q) => q.chosen === 'businessOnly');
}
function isExpenseAccount(context: SimpleContext, code: string): boolean {
  return context.chart.find((a) => a.code === code)?.category === 'expense';
}
function incomeTypeFor(
  state: SimpleState,
  realEstate: boolean,
  codes: readonly string[],
): IncomeType {
  return state.incomeType === 'realEstate' || realEstate || codes.some((c) => c.startsWith('53'))
    ? 'realEstate'
    : 'business';
}

interface AssetDecision {
  code: string;
  registration: { incomeType: IncomeType } | null;
  // 按分を尋ねる科目。台帳に載る資産は按分できないので ''
  shareAccount: string;
  shareRequired: boolean;
}
// 資産になりうる支出の科目を決める
function decideAsset(
  plan: SimplePlan,
  state: SimpleState,
  leaf: Extract<Leaf, { type: 'account' }>,
  realEstate: boolean,
): AssetDecision {
  const { code, below } = leaf;
  const plain: AssetDecision = {
    code,
    registration: null,
    shareAccount: code,
    shareRequired: leaf.shared,
  };
  const known = parseAmountInput(plan.amount);
  const large = known !== undefined && known.greaterThanOrEqualTo(ASSET_THRESHOLD);
  const fromWord = state.selection?.type === 'word';
  const assetResult = below !== undefined || ASSET_CODES.has(code);
  const checkResult = !fromWord && ASSET_CHECK_CODES.has(code) && large;
  plan.amountDecides = below !== undefined || (!fromWord && ASSET_CHECK_CODES.has(code));
  if (!assetResult && !checkResult) {
    return plain;
  }
  plan.show.businessOnly = true;
  const unanswered = state.businessOnly === '';
  if (unanswered) {
    plan.missing.push('businessOnly');
  }
  const registered = (account: string): AssetDecision => ({
    code: account,
    registration: REGISTRABLE_CODES.has(account)
      ? { incomeType: incomeTypeFor(state, realEstate, [code, below ?? '']) }
      : null,
    shareAccount: '',
    shareRequired: false,
  });
  const expense = (account: string): AssetDecision => ({
    code: account,
    registration: null,
    shareAccount: state.businessOnly === 'yes' ? '' : account,
    shareRequired: state.businessOnly === 'no' || leaf.shared,
  });
  if (below !== undefined && !large) {
    return expense(below);
  }
  // 事業だけかが決まるまで、次の質問は出さない
  if (unanswered) {
    return { code, registration: null, shareAccount: '', shareRequired: false };
  }
  if (state.businessOnly === 'no') {
    plan.block = { type: 'detailed', reason: 'sharedAsset' };
    return { code, registration: null, shareAccount: code, shareRequired: false };
  }
  if (below === undefined && ASSET_CODES.has(code)) {
    return registered(code);
  }
  plan.show.isAsset = true;
  if (state.isAsset === '') {
    plan.missing.push('isAsset');
    return { ...registered(code), registration: null };
  }
  if (state.isAsset === 'no') {
    return expense(below ?? code);
  }
  if (below !== undefined) {
    return registered(code);
  }
  plan.show.assetAccount = true;
  if (!ASSET_CODES.has(state.assetAccount)) {
    plan.missing.push('assetAccount');
    return { ...registered(code), code };
  }
  return registered(state.assetAccount);
}

function planExpense(
  plan: SimplePlan,
  state: SimpleState,
  context: SimpleContext,
  resolution: Resolution,
): void {
  plan.postpone = true;
  resolveQuestion(plan, resolution, state);
  requireAmount(plan);
  const payment = requirePayment(plan, state, PAYMENT_CODES);
  const leaf = resolution.leaf;
  const creditSide = (amount: string) => [line({ accountCode: payment, amount })];
  if (leaf?.type === 'repayment') {
    plan.show.amount = false;
    plan.missing = plan.missing.filter((m) => m !== 'amount');
    planRepayment(plan, state, leaf.principal, leaf.interest, payment);
    return;
  }
  if (leaf?.type !== 'account') {
    plan.debits = [line({ amount: lineAmount(plan.amount) })];
    plan.credits = creditSide(lineAmount(plan.amount));
    return;
  }
  const asset = decideAsset(plan, state, leaf, resolution.realEstate);
  const code = asset.code;
  plan.account = code;
  plan.assetRegistration = asset.registration;
  plan.show.rate = true;
  plan.rate = state.rate ?? leaf.rate;
  if (code === '1610' && payment === '3120') {
    plan.block = { type: 'noEntry', reason: 'privateOwnMoney' };
  }
  const ratio =
    asset.shareAccount !== '' && isExpenseAccount(context, asset.shareAccount)
      ? shareFor(plan, state, context, asset.shareAccount, {
          required: asset.shareRequired,
          always: state.selection?.type === 'account' || asset.shareRequired,
          businessOnly: answeredBusinessOnly(resolution),
        })
      : '';
  plan.show.untaxed = leaf.untaxedPart || present(state.untaxed);
  const total = amountOf(plan.amount);
  const untaxed = amountOf(state.untaxed);
  const split = plan.show.untaxed && untaxed.greaterThan(0);
  if (
    plan.show.untaxed &&
    present(state.untaxed) &&
    (parseAmountInput(state.untaxed) === undefined || !untaxed.lessThan(total))
  ) {
    plan.missing.push('untaxed');
  }
  const taxed = split ? taxedAmount(plan.amount, untaxed) : lineAmount(plan.amount);
  const invoice = invoiceQuestion(
    plan,
    state,
    context,
    { accountCode: code, taxRate: plan.rate },
    inclusiveTotal([{ amount: lineAmount(plan.amount), taxRate: plan.rate, taxIncluded: true }]),
    leaf.invoiceFree,
    state.invoice,
  );
  applyInvoice(plan, invoice);
  plan.debits = [
    line({
      accountCode: code,
      amount: taxed,
      taxRate: plan.rate,
      homeOfficeRatio: ratio,
      invoice: invoice.answer,
    }),
    ...(split
      ? [line({ accountCode: code, amount: toAmountString(untaxed), homeOfficeRatio: ratio })]
      : []),
  ];
  plan.credits = creditSide(lineAmount(plan.amount));
}

function applyInvoice(plan: SimplePlan, invoice: { answer: InvoiceAnswer; asked: boolean }): void {
  if (!invoice.asked) {
    return;
  }
  plan.show.invoice = true;
  plan.invoiceChoice = invoice.answer;
  plan.invoiceChoices = invoiceChoices(amountOf(plan.amount));
  if (invoice.answer === '') {
    plan.missing.push('invoice');
  }
}

function planRepayment(
  plan: SimplePlan,
  state: SimpleState,
  principal: string,
  interest: string,
  payment: string,
): void {
  plan.show.amount = true;
  plan.show.interest = true;
  const p = amountOf(plan.amount);
  const i = amountOf(state.interest);
  if (parseAmountInput(plan.amount) === undefined) {
    plan.missing.push('amount');
  }
  if (parseAmountInput(state.interest) === undefined) {
    plan.missing.push('interest');
  } else if (!p.plus(i).greaterThan(0) && !plan.missing.includes('amount')) {
    plan.missing.push('amount');
  }
  plan.account = principal;
  plan.debits = [
    line({ accountCode: principal, amount: lineAmount(plan.amount) }),
    line({ accountCode: interest, amount: lineAmount(state.interest) }),
  ].filter((l) => l.amount !== '0');
  plan.credits = [
    line({
      accountCode: payment,
      amount: sumText(plan.amount, state.interest),
    }),
  ];
}
// 相手科目が借方の行に並ぶ入金（源泉徴収と手数料を引かれた受取）
function receiptLines(
  plan: SimplePlan,
  state: SimpleState,
  context: SimpleContext,
  payment: string,
): { debits: DraftLine[]; sum: string } {
  plan.show.withheld = true;
  plan.show.fee = true;
  const fee = amountOf(state.fee);
  for (const field of ['withheld', 'fee'] as const) {
    if (present(state[field]) && parseAmountInput(state[field]) === undefined) {
      plan.missing.push(field);
    }
  }
  const invoice = invoiceQuestion(
    plan,
    state,
    context,
    { accountCode: '5910', taxRate: 0.1 },
    fee,
    undefined,
    state.feeInvoice,
  );
  if (invoice.asked && fee.greaterThan(0)) {
    plan.show.feeInvoice = true;
    plan.invoiceChoice = invoice.answer;
    plan.invoiceChoices = invoiceChoices(fee);
    if (invoice.answer === '') {
      plan.missing.push('feeInvoice');
    }
  }
  plan.invoiceTotal = fee;
  const debits = [
    line({ accountCode: payment, amount: lineAmount(plan.amount) }),
    line({
      accountCode: '1610',
      amount: present(state.withheld) ? lineAmount(state.withheld) : '0',
    }),
    line({
      accountCode: '5910',
      amount: present(state.fee) ? lineAmount(state.fee) : '0',
      taxRate: 0.1,
      invoice: invoice.asked ? invoice.answer : '',
    }),
  ].filter((l, i) => i === 0 || (l.amount !== '0' && l.amount !== ''));
  const given = (raw: string) => (present(raw) ? raw : '0');
  return { debits, sum: sumText(plan.amount, given(state.withheld), given(state.fee)) };
}
// 合計の行は、足す金額が全部読めるときだけ入れる。一部だけの合計は渡さない
function sumText(...parts: string[]): string {
  const values = parts.map((p) => parseAmountInput(p));
  if (values.some((v) => v === undefined)) {
    return '';
  }
  const sum = values.reduce<Decimal>((total, v) => total.plus(v!), D(0));
  return sum.greaterThan(0) ? toAmountString(sum) : '';
}

function planIncome(
  plan: SimplePlan,
  state: SimpleState,
  context: SimpleContext,
  resolution: Resolution,
): void {
  resolveQuestion(plan, resolution, state);
  const leaf = resolution.leaf;
  if (leaf?.type === 'ownUse') {
    planOwnUse(plan, state, leaf.rate);
    return;
  }
  if (leaf?.type === 'refund') {
    const payment = requirePayment(plan, state, RECEIVE_CODES);
    requireAmount(plan);
    planRefundLines(plan, state, context, {
      code: leaf.code,
      rate: state.rate ?? leaf.rate,
      payment,
      ratio: '',
    });
    return;
  }
  if (leaf?.type !== 'account') {
    plan.postpone = true;
    const payment = requirePayment(plan, state, [...RECEIVE_CODES, '1310']);
    requireAmount(plan);
    plan.debits = [line({ accountCode: payment, amount: lineAmount(plan.amount) })];
    plan.credits = [line({ amount: lineAmount(plan.amount) })];
    return;
  }
  const code = leaf.code;
  plan.account = code;
  const revenue = context.chart.find((a) => a.code === code)?.category === 'revenue';
  const source = code === '4110' ? state.incomeSource : 'new';
  plan.show.incomeSource = code === '4110';
  plan.postpone = revenue && (source === '' || source === 'new');
  if (source === '') {
    plan.missing.push('incomeSource');
  }
  const offered: readonly string[] =
    revenue && (source === '' || source === 'new') ? [...RECEIVE_CODES, '1310'] : RECEIVE_CODES;
  const payment = requirePayment(plan, state, offered);
  requireAmount(plan);
  const rate = state.rate ?? leaf.rate;

  if (source === 'invoice' || source === 'booked') {
    if (source === 'invoice' && state.invoiceId === '') {
      plan.missing.push('invoiceChoice');
    }
    const receipt = receiptLines(plan, state, context, payment);
    plan.account = '1310';
    plan.debits = receipt.debits;
    plan.credits = [line({ accountCode: '1310', amount: receipt.sum })];
    return;
  }
  plan.show.rate = true;
  plan.rate = rate;
  if (source === 'advanceRest') {
    plan.show.advance = true;
    if (!amountOf(state.advance).greaterThan(0)) {
      plan.missing.push('advance');
    }
    plan.debits = [
      line({ accountCode: '2150', amount: lineAmount(state.advance) }),
      line({ accountCode: payment, amount: lineAmount(plan.amount) }),
    ];
    plan.credits = [
      line({
        accountCode: code,
        amount: sumText(state.advance, plan.amount),
        taxRate: rate,
      }),
    ];
    return;
  }
  if (payment === '1610' && code === '3120') {
    plan.block = { type: 'noEntry', reason: 'ownAccountOwnMoney' };
  }
  plan.show.withheld = code === '4110' && payment !== '1310';
  const withheld = plan.show.withheld ? amountOf(state.withheld) : D(0);
  if (
    plan.show.withheld &&
    present(state.withheld) &&
    parseAmountInput(state.withheld) === undefined
  ) {
    plan.missing.push('withheld');
  }
  plan.debits = [
    line({ accountCode: payment, amount: lineAmount(plan.amount) }),
    ...(withheld.greaterThan(0)
      ? [line({ accountCode: '1610', amount: toAmountString(withheld) })]
      : []),
  ];
  plan.credits = [
    line({
      accountCode: code,
      amount: withheld.greaterThan(0)
        ? sumText(plan.amount, state.withheld)
        : lineAmount(plan.amount),
      taxRate: rate,
    }),
  ];
}

function planOwnUse(plan: SimplePlan, state: SimpleState, leafRate: SimpleRate): void {
  plan.show.ownUse = true;
  plan.show.rate = true;
  plan.rate = state.rate ?? leafRate;
  plan.account = '4110';
  if (parseAmountInput(state.cost) === undefined) {
    plan.missing.push('cost');
  }
  if (parseAmountInput(state.price) === undefined) {
    plan.missing.push('price');
  }
  const minimum = ownUseMinimum(state.cost, state.price) ?? null;
  plan.minimum = minimum;
  plan.amount = state.ownUseAmount ?? (minimum === null ? '' : toAmountString(minimum));
  requireAmount(plan);
  if (minimum !== null && present(plan.amount) && amountOf(plan.amount).lessThan(minimum)) {
    plan.missing.push('ownUseMinimum');
  }
  plan.debits = [line({ accountCode: '1610', amount: lineAmount(plan.amount) })];
  plan.credits = [
    line({ accountCode: '4110', amount: lineAmount(plan.amount), taxRate: plan.rate }),
  ];
}
// 仕入れや経費の返金。借方は受け取った先、貸方は元の科目
function planRefundLines(
  plan: SimplePlan,
  state: SimpleState,
  context: SimpleContext,
  target: {
    code: string;
    rate: SimpleRate;
    payment: string;
    ratio: string;
    reason?: InvoiceFreeReason;
  },
): void {
  const { code, rate, payment, ratio } = target;
  plan.account = code;
  plan.show.rate = true;
  plan.rate = rate;
  const refund = amountOf(plan.amount);
  const purchase = present(state.purchaseAmount) ? amountOf(state.purchaseAmount) : refund;
  plan.invoiceTotal = purchase;
  const choices = refundInvoiceChoices(
    { accountCode: code, taxRate: rate },
    { ...context.invoiceSettings, chart: context.chart, date: state.date, total: purchase },
  );
  let answer: InvoiceAnswer = '';
  if (choices !== null) {
    plan.show.refundInvoice = true;
    plan.invoiceChoices = choices;
    const reason = target.reason !== undefined && choices.includes(target.reason);
    const given = state.invoice || (reason ? target.reason! : '');
    answer = (choices as InvoiceAnswer[]).includes(given) ? given : '';
    plan.invoiceChoice = answer;
    if (answer === '') {
      plan.missing.push('invoice');
    }
  }
  const total = amountOf(plan.amount);
  const untaxed = amountOf(state.untaxed);
  const split = present(state.untaxed) && untaxed.greaterThan(0);
  if (split && !untaxed.lessThan(total)) {
    plan.missing.push('untaxed');
  }
  const base = [
    line({
      accountCode: code,
      amount: split ? taxedAmount(plan.amount, untaxed) : lineAmount(plan.amount),
      taxRate: rate,
      homeOfficeRatio: ratio,
      invoice: answer,
    }),
    ...(split
      ? [line({ accountCode: code, amount: toAmountString(untaxed), homeOfficeRatio: ratio })]
      : []),
  ];
  plan.debits = [line({ accountCode: payment, amount: lineAmount(plan.amount) })];
  plan.credits = mirrorHomeOffice(base);
}
// 支出と同じ端数処理で貸方も事業分と事業主貸に分ける
function mirrorHomeOffice(lines: DraftLine[]): DraftLine[] {
  if (lines.some((l) => l.amount === '' && l.homeOfficeRatio !== '')) {
    return lines;
  }
  return expandHomeOffice(lines.map((l) => ({ ...l, side: 'debit' as const }))).map(
    ({ side: _side, ...rest }) => line(rest),
  );
}

function planMovement(
  plan: SimplePlan,
  state: SimpleState,
  context: SimpleContext,
  resolution: Resolution,
): void {
  const movement = state.movement;
  if (movement === '') {
    plan.show.amount = false;
    plan.missing.push('movement');
    return;
  }
  if (
    movement === 'securityDeposit' ||
    movement === 'paidForClient' ||
    movement === 'prepaidCard'
  ) {
    plan.block = { type: 'detailed', reason: movement };
    requireAmount(plan);
    plan.debits = [line({ amount: lineAmount(plan.amount) })];
    plan.credits = [line({ amount: lineAmount(plan.amount) })];
    return;
  }
  if (movement === 'purchaseRefund') {
    planPurchaseRefund(plan, state, context, resolution);
    return;
  }
  if (movement === 'loanRepaid') {
    planRepayment(plan, state, '2160', '5250', '1130');
    return;
  }
  requireAmount(plan);
  const amount = lineAmount(plan.amount);
  const fixed = (debit: string, credit: string, taxRate = 0) => {
    plan.debits = [line({ accountCode: debit, amount, taxRate })];
    plan.credits = [line({ accountCode: credit, amount })];
  };
  switch (movement) {
    case 'cardSettlement':
      fixed('2120', '1130');
      break;
    case 'cashWithdrawal':
      fixed('1110', '1130');
      break;
    case 'cashDeposit':
      fixed('1130', '1110');
      break;
    case 'loanReceived':
      fixed('1130', '2160');
      break;
    case 'accountTransfer':
      fixed('1130', '1130');
      break;
    case 'drawing':
      fixed('1610', requirePayment(plan, state, ['1130', '1110']));
      break;
    case 'contribution':
      fixed(requirePayment(plan, state, ['1130', '1110']), '3120');
      break;
    case 'salesRefund': {
      plan.account = '4110';
      plan.show.rate = true;
      plan.rate = state.rate ?? accountDefaultRate('4110', context.chart);
      fixed('4110', requirePayment(plan, state, ['1130', '1110']), plan.rate);
      break;
    }
  }
}

function planPurchaseRefund(
  plan: SimplePlan,
  state: SimpleState,
  context: SimpleContext,
  resolution: Resolution,
): void {
  resolveQuestion(plan, resolution, state);
  requireAmount(plan);
  const payment = requirePayment(plan, state, REFUND_CODES);
  const leaf = resolution.leaf;
  // 返金として記帳できない内容は、経費の科目を選び直してもらう
  if (leaf?.type === 'repayment' || leaf?.type === 'ownUse') {
    plan.block = { type: 'searchAgain', reason: 'pickExpense' };
  }
  if (leaf?.type !== 'account' && leaf?.type !== 'refund') {
    plan.debits = [line({ accountCode: payment, amount: lineAmount(plan.amount) })];
    plan.credits = [line({ amount: lineAmount(plan.amount) })];
    return;
  }
  let code = leaf.code;
  if (leaf.type === 'account') {
    if (leaf.below !== undefined || ASSET_CHECK_CODES.has(code) || ASSET_CODES.has(code)) {
      plan.show.bookedAsAsset = true;
      if (state.bookedAsAsset === '') {
        plan.missing.push('bookedAsAsset');
      } else if (state.bookedAsAsset === 'yes') {
        plan.block = { type: 'detailed', reason: 'assetRefund' };
      }
      if (state.bookedAsAsset === 'no') {
        code = leaf.below ?? code;
        if (ASSET_CODES.has(code)) {
          plan.block = { type: 'searchAgain', reason: 'pickExpense' };
        }
      }
    }
    if (code === '1610' && payment === '1610') {
      plan.block = { type: 'noEntry', reason: 'ownAccountOwnMoney' };
    }
  }
  const rate = state.rate ?? leaf.rate;
  const shared = leaf.type === 'account' && leaf.shared;
  const ratio = isExpenseAccount(context, code)
    ? shareFor(plan, state, context, code, {
        required: shared,
        always: state.selection?.type === 'account' || shared,
        businessOnly: answeredBusinessOnly(resolution),
      })
    : '';
  plan.show.untaxed = (leaf.type === 'account' && leaf.untaxedPart) || present(state.untaxed);
  planRefundLines(plan, state, context, {
    code,
    rate,
    payment,
    ratio,
    ...(leaf.type === 'account' && leaf.invoiceFree ? { reason: leaf.invoiceFree } : {}),
  });
}
// 補助科目、合計、表示を切った科目など、どの取引にも共通の仕上げ
function finish(plan: SimplePlan, state: SimpleState, context: SimpleContext): void {
  const belongs = (code: string, id: string): boolean =>
    context.subAccounts.some((s) => s.id === id && s.accountCode === code);
  const subLine = (lines: DraftLine[]) => lines.find((l) => SUB_ACCOUNT_CODES.has(l.accountCode));
  const debit = subLine(plan.debits);
  const credit = subLine(plan.credits);
  if (debit) {
    plan.debitSubFor = debit.accountCode;
    debit.subAccountId = belongs(debit.accountCode, state.debitSub) ? state.debitSub : '';
  }
  if (credit) {
    plan.creditSubFor = credit.accountCode;
    credit.subAccountId = belongs(credit.accountCode, state.creditSub) ? state.creditSub : '';
  }
  if (
    state.kind === 'movement' &&
    state.movement === 'accountTransfer' &&
    (!debit?.subAccountId || !credit?.subAccountId || debit.subAccountId === credit.subAccountId)
  ) {
    plan.missing.push('subAccount');
  }
  // 円未満や大きすぎる金額は保存できない。請求書の入金だけは端数の残高ちょうどを受けられる
  const invoiceReceipt = state.kind === 'income' && state.incomeSource === 'invoice';
  // 画面に出していない欄の値は行に使わないので、調べない
  const amountFields: [MissingField, boolean, string][] = [
    ['amount', plan.show.amount && !invoiceReceipt, plan.amount],
    ['interest', plan.show.interest, state.interest],
    ['advance', plan.show.advance, state.advance],
    ['withheld', plan.show.withheld, state.withheld],
    ['fee', plan.show.fee, state.fee],
    ['untaxed', plan.show.untaxed, state.untaxed],
    ['purchaseAmount', plan.show.refundInvoice, state.purchaseAmount],
    ['cost', plan.show.ownUse, state.cost],
    ['price', plan.show.ownUse, state.price],
  ];
  for (const [field, shown, raw] of amountFields) {
    if (shown && amountInputError(raw) !== '' && !plan.missing.includes(field)) {
      plan.missing.push(field);
    }
  }
  // 科目の無い行がある仕訳は、ほかに不足が無くても保存させない
  if (
    plan.block === null &&
    plan.missing.length === 0 &&
    [...plan.debits, ...plan.credits].some((l) => l.accountCode === '')
  ) {
    plan.missing.push('selection');
  }
  plan.total = plan.debits.reduce((sum, l) => sum.plus(amountOf(l.amount)), D(0));
  const codes = new Set([...plan.debits, ...plan.credits].map((l) => l.accountCode));
  plan.inactive = context.chart
    .filter((a) => a.isActive === false && codes.has(a.code))
    .map((a) => a.code);
}

export function canSave(plan: SimplePlan, description: string): boolean {
  return (
    plan.block === null &&
    plan.missing.length === 0 &&
    plan.inactive.length === 0 &&
    description.trim() !== ''
  );
}
// よく使う項目は科目・支払・税率・金額・摘要を入れる
export function applyItem(
  state: SimpleState,
  item: FrequentItem,
  chart: readonly Account[],
): SimpleState {
  const account = chart.find((a) => a.code === item.accountCode);
  const category = account?.category;
  const next = withSelection(
    {
      ...state,
      kind: category === 'revenue' || category === 'equity' ? 'income' : 'expense',
      movement: '',
    },
    {
      type: 'account',
      code: item.accountCode,
      ...(item.taxRate !== undefined ? { rate: item.taxRate } : {}),
    },
  );
  // 支払方法を登録していない項目では、同じ種類の取引で選んだ支払方法と内訳を残す
  const kept = item.paymentAccountCode === undefined && next.kind === state.kind;
  return {
    ...next,
    // 税率を登録した項目では、項目の税率を使う
    ...(item.taxRate !== undefined ? { rate: null } : {}),
    payment: item.paymentAccountCode ?? (kept ? state.payment : ''),
    amount: item.amount ?? state.amount,
    // 支払方法が変わるときは、前の内訳を残さない
    ...(kept ? {} : { debitSub: '', creditSub: '' }),
  };
}
// 保留中の項目の行に欄があるものは、form に重ねて持たない
export type PendingForm = Omit<SimpleState, 'kind' | 'description' | 'date' | 'amount'>;
const ROW_FIELDS: ReadonlySet<string> = new Set(['kind', 'description', 'date', 'amount']);
// 欄の一覧は initialState から作り、足した欄が保存から漏れないようにする
const FORM_KEYS = Object.keys(initialState('')).filter(
  (key) => !ROW_FIELDS.has(key),
) as (keyof PendingForm)[];
export function pendingForm(source: PendingForm): PendingForm {
  return Object.fromEntries(FORM_KEYS.map((key) => [key, source[key]])) as unknown as PendingForm;
}

export function pendingFromState(state: SimpleState, plan: SimplePlan): PendingItemInput {
  // 「資産かどうか」が未定の科目は、選んだものとして残さない
  const account = plan.missing.some((f) => f === 'isAsset' || f === 'assetAccount')
    ? ''
    : plan.account;
  return {
    kind: state.kind === 'income' ? 'income' : 'expense',
    description: state.description,
    date: state.date,
    amount: state.amount,
    ...(account ? { accountCode: account } : {}),
    form: postponedForm(state, plan),
  };
}
// 画面に出ていない欄の書きかけは直せないので、置く操作を止めないように捨てる
function postponedForm(state: SimpleState, plan: SimplePlan): PendingForm {
  const form = pendingForm(state);
  // 表に無い税率は画面でも科目の既定になるので、残さない
  const { selection } = form;
  if (selection?.type === 'account' && toSimpleRate(selection.rate) === undefined) {
    form.selection = { type: 'account', code: selection.code };
  }
  const shown = {
    interest: plan.show.interest,
    untaxed: plan.show.untaxed,
    withheld: plan.show.withheld,
    fee: plan.show.fee,
    advance: plan.show.advance,
    purchaseAmount: plan.show.refundInvoice,
    cost: plan.show.ownUse,
    price: plan.show.ownUse,
  };
  for (const key of Object.keys(shown) as (keyof typeof shown)[]) {
    if (!shown[key] && amountInputError(form[key]) !== '') {
      form[key] = '';
    }
  }
  if (!plan.show.ownUse && amountInputError(form.ownUseAmount ?? '') !== '') {
    form.ownUseAmount = null;
  }
  return form;
}
// 読めない値は undefined を返す
type Reader<T> = (value: unknown) => T | undefined;
const isObjectValue = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const readText: Reader<string> = (value) => (typeof value === 'string' ? value : undefined);
const readAmount: Reader<string> = (value) =>
  typeof value === 'string' && amountInputError(value) === '' ? value : undefined;
function oneOf<const T>(choices: readonly T[]): Reader<T> {
  return (value) => (choices.includes(value as T) ? (value as T) : undefined);
}
function orNull<T>(read: Reader<T>): Reader<T | null> {
  return (value) => (value === null ? null : read(value));
}
const readYesNo = oneOf<YesNo>(['', 'yes', 'no']);
const readInvoice = oneOf<InvoiceAnswer>([
  '',
  'yes',
  'no',
  'smallAmount',
  ...(Object.keys(INVOICE_FREE_REASONS) as InvoiceFreeReason[]),
]);
function selectionReader(chart: readonly Account[]): Reader<Selection> {
  return (value) => {
    if (!isObjectValue(value)) {
      return undefined;
    }
    const { type, id, answers, code, rate, name } = value;
    if (type === 'word') {
      if (typeof id !== 'string' || !WORDS.has(id) || !Array.isArray(answers)) {
        return undefined;
      }
      // 読めない答えから後は、質問をもう一度尋ねる
      const end = answers.findIndex((a) => typeof a !== 'string');
      return {
        type,
        id,
        answers: (end === -1 ? answers : answers.slice(0, end)) as SimpleAnswer[],
        ...(typeof name === 'string' ? { name } : {}),
      };
    }
    if (type !== 'account' || typeof code !== 'string' || !chart.some((a) => a.code === code)) {
      return undefined;
    }
    if (rate === undefined) {
      return { type, code };
    }
    return typeof rate === 'number' && toSimpleRate(rate) !== undefined
      ? { type, code, rate }
      : undefined;
  };
}
function formReaders(chart: readonly Account[]): {
  [K in keyof PendingForm]: Reader<PendingForm[K]>;
} {
  // 科目の表に無い支払元は、尋ね直す
  const readPayment: Reader<string> = (value) => {
    if (typeof value !== 'string') {
      return undefined;
    }
    return chart.some((a) => a.code === value) ? value : '';
  };
  return {
    movement: oneOf<Movement | ''>(['', ...MOVEMENTS]),
    selection: orNull(selectionReader(chart)),
    payment: readPayment,
    debitSub: readText,
    creditSub: readText,
    interest: readAmount,
    untaxed: readAmount,
    withheld: readAmount,
    fee: readAmount,
    advance: readAmount,
    purchaseAmount: readAmount,
    cost: readAmount,
    price: readAmount,
    ownUseAmount: orNull(readAmount),
    rate: orNull(oneOf<SimpleRate>(SIMPLE_RATES)),
    invoice: readInvoice,
    feeInvoice: readInvoice,
    sharePercent: orNull(readText),
    businessOnly: readYesNo,
    isAsset: readYesNo,
    assetAccount: oneOf<string>(['', ...ASSET_CHOICES]),
    bookedAsAsset: readYesNo,
    incomeSource: oneOf<IncomeSource | ''>(['', ...INCOME_SOURCES]),
    invoiceId: readText,
    incomeType: orNull(oneOf<IncomeType>(['business', 'realEstate'])),
    note: readText,
  };
}
// 保存された行は値を確かめていない。読めない値は推測で埋めず、品目や科目を選び直してもらう
export function stateFromPending(
  item: PendingItem,
  context: Pick<SimpleContext, 'chart' | 'subAccounts'>,
): { state: SimpleState; unreadable: boolean } {
  let unreadable = item.kind !== 'expense' && item.kind !== 'income';
  const kind: SimpleKind = item.kind === 'income' ? 'income' : 'expense';
  const base = initialState('', kind);
  function read<T>(reader: Reader<T>, value: unknown, fallback: T): T {
    const result = reader(value);
    if (result === undefined) {
      unreadable = true;
      return fallback;
    }
    return result;
  }
  const stored: unknown = item.form;
  const source = isObjectValue(stored) ? stored : {};
  const readers = formReaders(context.chart);
  const form = Object.fromEntries(
    FORM_KEYS.map((key) => [
      key,
      read<unknown>(readers[key] as Reader<unknown>, source[key], base[key]),
    ]),
  ) as unknown as PendingForm;
  const state: SimpleState = {
    ...form,
    kind,
    description: read(readText, item.description, ''),
    date: read(
      (v) => (v === '' || (typeof v === 'string' && isValidIsoDate(v)) ? v : undefined),
      item.date,
      '',
    ),
    amount: read(readAmount, item.amount, ''),
  };
  // 請求書の入金は置けない。残高が変わっているので、請求書は選び直してもらう
  if (state.incomeSource === 'invoice') {
    state.incomeSource = '';
    state.invoiceId = '';
  }
  // 支払元にも選んだ科目にも無い内訳は壊れた値
  const owners = subAccountOwners(state);
  const foreign = (id: string) =>
    context.subAccounts.some((s) => s.id === id && !owners.includes(s.accountCode));
  if (state.payment === source.payment && (foreign(state.debitSub) || foreign(state.creditSub))) {
    unreadable = true;
    state.debitSub = '';
    state.creditSub = '';
  }
  // 消した内訳を指していたら、支払方法から尋ね直す
  const known = (id: string) => id === '' || context.subAccounts.some((s) => s.id === id);
  if (!known(kind === 'expense' ? state.creditSub : state.debitSub)) {
    state.payment = '';
  }
  state.debitSub = known(state.debitSub) ? state.debitSub : '';
  state.creditSub = known(state.creditSub) ? state.creditSub : '';
  return { state: unreadable ? withSelection(state, null) : state, unreadable };
}

export function isPristine(state: SimpleState, today: string): boolean {
  const empty = initialState(today, state.kind);
  return (Object.keys(empty) as (keyof SimpleState)[]).every((k) => state[k] === empty[k]);
}
