import type { JournalLine } from '../db/types';
import { D, toIndexable } from '../lib/decimal';
import { newId } from '../lib/id';
import type { AmountByRate, ReceiptExtracted } from './ocr';
import { isOverlongOcrLine, normalizeOcrAmountText } from './receipt-total-check';
// 領収書の税込金額を税率ごとの行に分ける純関数。画面の行編集・仕訳行の組み立て・
// 文字認識の行から税率別の金額を読む処理が使う。

export type TaxRow = {
  rate: number;
  amount: string;
};

export type TaxRowsErrorKey =
  '' | 'receipt_tax_rows_invalid' | 'receipt_tax_rows_duplicate' | 'receipt_tax_rows_mismatch';

const INTEGER_RE = /^\d+$/;
const ZERO_RE = /^0+$/;
const SPLIT_RATES: readonly number[] = [0.1, 0.08];
const REDUCED_RE = /(?<![\d.])8[%％]|軽減/;
const STANDARD_RE = /(?<![\d.])10[%％]|標準/;
const AMOUNT_RE =
  /(?:¥(\d{1,3}(?:[,.]\d{3})+|\d+)|(\d{1,3}(?:[,.]\d{3})+|\d+)円|(\d{1,3}(?:[,.]\d{3})+))(?![%％\d])/g;
// 税率ごとの金額を採るのは、整数だけで構成され、税率が重複せず、合計が総額と一致するときだけ。
// 税抜の数字や読み違いは合計が合わなくなるので、推測せずここで落とす。
export function buildAmountsByRate(
  entries: readonly { rate: unknown; amount: unknown }[],
  totalAmount: string,
): AmountByRate[] | undefined {
  if (entries.length === 0 || !INTEGER_RE.test(totalAmount)) {
    return undefined;
  }
  const result: AmountByRate[] = [];
  for (const entry of entries) {
    const rate = SPLIT_RATES.find((r) => r === entry.rate);
    if (
      rate === undefined ||
      typeof entry.amount !== 'string' ||
      !INTEGER_RE.test(entry.amount) ||
      result.some((r) => r.rate === rate)
    ) {
      return undefined;
    }
    result.push({ rate: rate as AmountByRate['rate'], amount: entry.amount });
  }
  const sum = result.reduce((acc, r) => acc.plus(D(r.amount)), D(0));
  return sum.equals(D(totalAmount)) ? result : undefined;
}
// 「8%対象 ¥540」のような税率の行から、税率ごとの税込額を読む。
// 税額は対象額より小さいので、行の最大の額だけをその税率の候補にする。
// 候補の組のうち合計に一致するものがちょうど 1 つのときだけ返す。
export function extractAmountsByRate(
  lines: readonly string[],
  totalAmount: string,
): AmountByRate[] | undefined {
  if (!INTEGER_RE.test(totalAmount)) {
    return undefined;
  }
  const candidates = new Map<number, Set<string>>();
  for (const raw of lines) {
    // 読めない行があれば、税率ごとの金額は確かめられない。
    if (isOverlongOcrLine(raw)) {
      return undefined;
    }
    const line = normalizeOcrAmountText(raw).replace(/\s+/g, '');
    const at = line.indexOf('対象');
    if (at < 0) {
      continue;
    }
    const reduced = REDUCED_RE.test(line);
    const standard = STANDARD_RE.test(line);
    if (!reduced && !standard) {
      continue;
    }
    const amounts = [...line.slice(at + 2).matchAll(AMOUNT_RE)].map((hit) =>
      (hit[1] ?? hit[2] ?? hit[3] ?? '').replace(/[,.]/g, ''),
    );
    if (amounts.length === 0) {
      continue;
    }
    if (reduced && standard) {
      return undefined;
    }
    const rate = reduced ? 0.08 : 0.1;
    const set = candidates.get(rate) ?? new Set<string>();
    set.add(amounts.reduce((max, a) => (D(a).gt(D(max)) ? a : max)));
    candidates.set(rate, set);
  }
  let combinations: { rate: number; amount: string }[][] = [[]];
  for (const [rate, set] of candidates) {
    combinations = combinations.flatMap((c) => [...set].map((amount) => [...c, { rate, amount }]));
  }
  const total = D(totalAmount);
  const matching = combinations.filter(
    (c) => c.length > 0 && c.reduce((acc, e) => acc.plus(D(e.amount)), D(0)).equals(total),
  );
  const only = matching[0];
  return matching.length === 1 && only !== undefined
    ? buildAmountsByRate(only, totalAmount)
    : undefined;
}
// 税率ごとの金額があればその行を 10%・8% の順に並べる。無ければ抽出した税率のまま 1 行にする。
export function initialTaxRows(
  extracted: Pick<ReceiptExtracted, 'totalAmount' | 'taxRate' | 'amountsByRate'>,
): TaxRow[] {
  if (extracted.amountsByRate !== undefined && extracted.amountsByRate.length > 0) {
    return [...extracted.amountsByRate]
      .sort((a, b) => b.rate - a.rate)
      .map((r) => ({ rate: r.rate, amount: r.amount }));
  }
  const amount = INTEGER_RE.test(extracted.totalAmount) ? extracted.totalAmount : '';
  return [{ rate: extracted.taxRate ?? 0, amount }];
}
// 合計が整数でない間はエラーにしない（合計の検証が別に報告する）。
export function taxRowsError(rows: readonly TaxRow[], totalAmount: string): TaxRowsErrorKey {
  if (!INTEGER_RE.test(totalAmount)) {
    return '';
  }
  if (rows.some((r) => !INTEGER_RE.test(r.amount))) {
    return 'receipt_tax_rows_invalid';
  }
  if (new Set(rows.map((r) => r.rate)).size !== rows.length) {
    return 'receipt_tax_rows_duplicate';
  }
  const sum = rows.reduce((acc, r) => acc.plus(D(r.amount)), D(0));
  return sum.equals(D(totalAmount)) ? '' : 'receipt_tax_rows_mismatch';
}

export function taxRowsToDebitLines(
  rows: readonly TaxRow[],
  options: { entryId: string; accountCode: string; invoiceCompliant: boolean },
): JournalLine[] {
  const nonZero = rows.filter((r) => !ZERO_RE.test(r.amount));
  // 合計 0 は仕訳の検証まで届かせて、従来と同じ理由で止める。
  const kept = nonZero.length > 0 ? nonZero : rows.slice(0, 1);
  return kept.map((r) => ({
    id: newId(),
    entryId: options.entryId,
    side: 'debit',
    accountCode: options.accountCode,
    amount: r.amount,
    amountIndexed: toIndexable(r.amount),
    taxRate: r.rate,
    taxIncluded: true,
    invoiceCompliant: options.invoiceCompliant,
  }));
}
