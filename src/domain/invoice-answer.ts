import { D, type Decimal } from '../lib/decimal';
import { parseAmountInput } from '../lib/amount-input';
import {
  countsAsPurchaseInput,
  isNonInvoicePurchaseLine,
  isSmallAmountPurchase,
  isSmallAmountSpecialPeriod,
  taxInclusiveAmount,
  type SmallAmountSpecialInputs,
} from './consumption-tax';
import type { Account, LineSide, TaxCategory, TaxFilingMethod, TaxRegistration } from '../db/types';

export type InvoiceFreeReason = 'transport' | 'vending' | 'post';
// smallAmount は少額特例の対象だった購入の返金で、返金の行にだけ使う
export type InvoiceAnswer = '' | 'yes' | 'no' | 'smallAmount' | InvoiceFreeReason;
export type InvoiceChoice = Exclude<InvoiceAnswer, ''>;
const SMALL_AMOUNT_REFUND_MEMO = '少額特例の対象だった購入の返金';
// limit は税込の 1 回の取引額で、この額未満だけが対象。memo は帳簿に残す理由
export const INVOICE_FREE_REASONS: Readonly<
  Record<InvoiceFreeReason, { limit?: number; memo: string }>
> = {
  transport: { limit: 30_000, memo: '請求書不要（3万円未満の公共交通機関）' },
  vending: { limit: 30_000, memo: '請求書不要（3万円未満の自動販売機・自動サービス機）' },
  post: { memo: '請求書不要（ポストに投函した郵便）' },
};

export function invoiceReasonOffered(reason: InvoiceFreeReason, total: Decimal): boolean {
  const { limit } = INVOICE_FREE_REASONS[reason];
  return limit === undefined || total.lessThan(limit);
}
// 取引額で選べる答え。smallAmount は少額特例の対象だった購入の返金にだけ出す
export function invoiceChoices(total: Decimal, smallAmount = false): InvoiceChoice[] {
  const reasons = (Object.keys(INVOICE_FREE_REASONS) as InvoiceFreeReason[]).filter((r) =>
    invoiceReasonOffered(r, total),
  );
  return ['yes', ...reasons, ...(smallAmount ? (['smallAmount'] as const) : []), 'no'];
}
// 上限を超えた理由は、答えていないのと同じに扱う。
export function effectiveInvoiceAnswer(answer: InvoiceAnswer, total: Decimal): InvoiceAnswer {
  if (answer === '' || answer === 'yes' || answer === 'no' || answer === 'smallAmount') {
    return answer;
  }
  return invoiceReasonOffered(answer, total) ? answer : '';
}

export function invoiceLineFields(
  answer: InvoiceAnswer,
  total: Decimal,
): { invoiceCompliant: boolean; memo?: string } {
  const effective = effectiveInvoiceAnswer(answer, total);
  if (effective === '' || effective === 'no') {
    return { invoiceCompliant: false };
  }
  if (effective === 'yes') {
    return { invoiceCompliant: true };
  }
  if (effective === 'smallAmount') {
    return { invoiceCompliant: true, memo: SMALL_AMOUNT_REFUND_MEMO };
  }
  return { invoiceCompliant: true, memo: INVOICE_FREE_REASONS[effective].memo };
}
// 読めない金額は 0 として数える。
export function inclusiveTotal(
  lines: readonly { amount: string; taxRate: number; taxIncluded: boolean }[],
): Decimal {
  return lines.reduce(
    (sum, line) =>
      sum.plus(
        taxInclusiveAmount({ ...line, amount: (parseAmountInput(line.amount) ?? D(0)).toString() }),
      ),
    D(0),
  );
}

export interface InvoiceSettings {
  taxRegistration: TaxRegistration | undefined;
  taxFilingMethod: TaxFilingMethod | undefined;
  smallAmountSpecial: SmallAmountSpecialInputs;
}
export interface InvoiceQuestionContext extends InvoiceSettings {
  chart: readonly Account[];
  date: string;
  total: Decimal;
}
// 答えで消費税の額が変わる行だけに請求書の有無を尋ねる。
export function needsInvoiceAnswer(
  line: { side: LineSide; accountCode: string; taxRate: number; taxCategory?: '' | TaxCategory },
  context: InvoiceQuestionContext,
): boolean {
  if (
    context.taxRegistration !== 'taxable' ||
    (context.taxFilingMethod ?? 'general') !== 'general' ||
    line.taxRate <= 0
  ) {
    return false;
  }
  const account = context.chart.find((a) => a.code === line.accountCode);
  if (account === undefined) {
    return false;
  }
  const candidate = {
    side: line.side,
    taxRate: line.taxRate,
    invoiceCompliant: false,
    ...(line.taxCategory ? { taxCategory: line.taxCategory } : {}),
  };
  if (!isNonInvoicePurchaseLine(candidate, account)) {
    return false;
  }
  return !(
    isSmallAmountSpecialPeriod(context.smallAmountSpecial) &&
    isSmallAmountPurchase(context.total, context.date)
  );
}
// 仕入れや経費の返金で尋ねる選択肢。尋ねないときは null。
// 返金の行は少額特例の判定に入らないため、特例の期間でも尋ねる
export function refundInvoiceChoices(
  line: { accountCode: string; taxRate: number; taxCategory?: '' | TaxCategory },
  context: InvoiceQuestionContext,
): InvoiceChoice[] | null {
  if (!needsInvoiceAnswer({ ...line, side: 'debit' }, { ...context, smallAmountSpecial: {} })) {
    return null;
  }
  const small =
    isSmallAmountSpecialPeriod(context.smallAmountSpecial) &&
    isSmallAmountPurchase(context.total, context.date);
  return invoiceChoices(context.total, small);
}
export interface LineInvoice {
  choices: InvoiceChoice[];
  // 今の選択肢に無い答えは未回答
  answer: InvoiceAnswer;
}
// 借方・貸方の入力の行に出す請求書の欄。画面の表示と保存の両方で使い、出さない行の答えは保存しない。
// 貸方は返金で、経費の科目と、答えを持っている仕入の資産の科目に出す
export function lineInvoice(
  line: {
    accountCode: string;
    taxRate: number;
    taxCategory?: '' | TaxCategory;
    invoice: InvoiceAnswer;
  },
  side: LineSide,
  context: InvoiceQuestionContext,
): LineInvoice | null {
  let choices: InvoiceChoice[] | null = null;
  if (side === 'debit') {
    choices = needsInvoiceAnswer({ ...line, side }, context) ? invoiceChoices(context.total) : null;
  } else {
    const account = context.chart.find((a) => a.code === line.accountCode);
    if (
      account !== undefined &&
      (account.category === 'expense' ||
        (line.invoice !== '' && countsAsPurchaseInput({ side: 'debit' }, account)))
    ) {
      choices = refundInvoiceChoices(line, context);
    }
  }
  if (choices === null) {
    return null;
  }
  const answer = (choices as InvoiceAnswer[]).includes(line.invoice) ? line.invoice : '';
  return { choices, answer };
}
