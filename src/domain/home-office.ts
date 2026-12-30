import { parseStoredDecimal } from '../lib/amount-input';
import { D, toAmountString } from '../lib/decimal';
import { newId } from '../lib/id';
import type { InputUsageCategory, TaxCategory } from '../db/types';
import type { InvoiceAnswer } from './invoice-answer';
import { m } from '../paraglide/messages';
// 家事按分の自動分解。借方明細で homeOfficeRatio が 1 未満の場合、
// 「事業使用分（経費）」と「個人使用分（1610 事業主貸）」の 2 行に分解する。
// 個人使用分は複数行から合算して 1 行にまとめる（仕訳全体の可読性向上）。

const DRAWING_ACCOUNT_CODE = '1610'; // 事業主貸

export interface SplittableLine {
  id: string;
  side: 'debit' | 'credit';
  accountCode: string;
  subAccountId: string;
  amount: string; // Decimal 文字列、円単位
  taxRate: number;
  taxIncluded: boolean;
  homeOfficeRatio: string; // '' = 適用しない、'0' .. '1' の Decimal 文字列
  taxCategory?: '' | TaxCategory;
  inputUsageCategory?: '' | InputUsageCategory;
  itemId?: string;
  quantity?: string;
  invoice?: InvoiceAnswer;
}

export class HomeOfficeRatioError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HomeOfficeRatioError';
  }
}
// homeOfficeRatio が有効な値か検証。空文字、'1'、'0' .. '1' の範囲のみ許可。
function parseRatio(ratio: string): { apply: boolean; value: ReturnType<typeof D> } {
  const trimmed = ratio.trim();
  if (trimmed === '' || trimmed === '1' || trimmed === '1.0' || trimmed === '1.00') {
    return { apply: false, value: D(1) };
  }
  let d;
  try {
    d = D(trimmed);
  } catch {
    throw new HomeOfficeRatioError(m.error_home_office_ratio_invalid({ value: ratio }));
  }
  if (d.lessThan(0) || d.greaterThan(1)) {
    throw new HomeOfficeRatioError(m.error_home_office_ratio_range({ value: ratio }));
  }
  if (d.isZero()) {
    throw new HomeOfficeRatioError(m.error_home_office_ratio_zero());
  }
  return { apply: true, value: d };
}
// 設定「家事按分の既定比率」用の検証。分割が意味を持つ 0 < 比率 < 1 のみ許可
// （'' と '1' は「適用しない」の意味のため既定比率としては不可）。
export function isValidDefaultRatio(ratio: string): boolean {
  try {
    const { apply, value } = parseRatio(ratio);
    return apply && value.lessThan(1);
  } catch {
    return false;
  }
}
// 入力欄の刻みは 0.01。刻みの起点（min）を値の端数に合わせ、細かい比率も不正にせず、矢印では
// 0.01 ずつ動くようにする
export function ratioStepBase(ratio: string): string {
  const value = parseStoredDecimal(ratio, { allowNegative: false });
  return value === undefined ? '0' : value.modulo('0.01').toFixed();
}
// 借方明細群を受け取り、家事按分のあるものを分解した新しい配列を返す。
// 個人使用分（事業主貸）は合算され、必要なら 1 行追加される。
export function expandHomeOffice(debits: SplittableLine[]): SplittableLine[] {
  const result: SplittableLine[] = [];
  let drawingTotal = D(0);

  for (const line of debits) {
    if (line.side !== 'debit') {
      result.push(line);
      continue;
    }
    const { apply, value: ratio } = parseRatio(line.homeOfficeRatio);
    if (!apply) {
      result.push(line);
      continue;
    }

    const fullAmount = D(line.amount);
    if (fullAmount.isZero()) {
      result.push(line);
      continue;
    }
    // 事業使用分（四捨五入）、個人使用分は差額で計算（円が消えないように）
    const businessAmount = fullAmount.times(ratio).toDecimalPlaces(0);
    const personalAmount = fullAmount.minus(businessAmount);

    if (businessAmount.isZero()) {
      // 結果としてゼロになる場合、ratio が小さすぎたか金額が小さすぎる → 全額個人扱い
      drawingTotal = drawingTotal.plus(personalAmount);
      continue;
    }

    result.push({
      ...line,
      amount: toAmountString(businessAmount),
    });
    drawingTotal = drawingTotal.plus(personalAmount);
  }

  if (drawingTotal.greaterThan(0)) {
    result.push({
      id: newId(),
      side: 'debit',
      accountCode: DRAWING_ACCOUNT_CODE,
      subAccountId: '',
      amount: toAmountString(drawingTotal),
      taxRate: 0,
      taxIncluded: true,
      homeOfficeRatio: '',
    });
  }

  return result;
}
