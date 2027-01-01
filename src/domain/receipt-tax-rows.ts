import type { JournalLine } from '../db/types';
import { D, toIndexable } from '../lib/decimal';
import { newId } from '../lib/id';
import { TAXABLE_RATES, reducedFoodRateOn } from '../tax-schema/2026/consumption-tax-rates';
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
const SPLIT_RATES: readonly number[] = TAXABLE_RATES;
const PERCENT_SIGN_RE = /[%％]/;
const FOOD_RE = /(?<!\d|(?<![%％])\.)1[%％]/;
// ポイントや値引きの行の 1% は税率ではない
const NOT_FOOD_RATE_RE = /ポイント|ﾎﾟｲﾝﾄ|還元|値引|割引|クーポン|[PＰ]1[%％]/;
const EIGHT_RE = /(?<!\d|(?<![%％])\.)8[%％]/;
const STANDARD_RE = /(?<!\d|(?<![%％])\.)10[%％]|標準/;
// 「8.0%」「８．０％」を「8%」と同じ形にそろえる
const DECIMAL_ZERO_RE = /(?<=\d)[.．]0(?=[%％])/g;
const REDUCED_WORD_RE = /軽減/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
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
// 率の無い「軽減」は取引日で税率が決まるため、日付が読めなければ分けない。
// 率の無い「軽減」と 8% の行が両方あると対象を決められないので分けない。ただし
// mergeIntoEight のときは 8% にまとめて読む（見出しを足さずに合計を確かめられるレシート）。
export function extractAmountsByRate(
  lines: readonly string[],
  totalAmount: string,
  date: string,
  mergeIntoEight = false,
): AmountByRate[] | undefined {
  if (!INTEGER_RE.test(totalAmount)) {
    return undefined;
  }
  // rate が undefined の行は率の無い「軽減」
  const found: { rate: number | undefined; amount: string }[] = [];
  for (const raw of lines) {
    // 読めない行があれば、税率ごとの金額は確かめられない。
    if (isOverlongOcrLine(raw)) {
      return undefined;
    }
    const line = normalizeOcrAmountText(raw)
      .replace(/\s+/g, '')
      .replace(DECIMAL_ZERO_RE, '')
      .replace(/．/g, '.');
    const at = line.indexOf('対象');
    if (at < 0) {
      continue;
    }
    const named = [
      ...(FOOD_RE.test(line) && !NOT_FOOD_RATE_RE.test(line) ? [0.01] : []),
      ...(EIGHT_RE.test(line) ? [0.08] : []),
      ...(STANDARD_RE.test(line) ? [0.1] : []),
    ];
    const reducedWord = REDUCED_WORD_RE.test(line);
    // 率を印字した行は、読めない率でも日付からは決めない
    if (named.length === 0 && (!reducedWord || PERCENT_SIGN_RE.test(line))) {
      continue;
    }
    const amounts = [...line.slice(at + 2).matchAll(AMOUNT_RE)].map((hit) =>
      (hit[1] ?? hit[2] ?? hit[3] ?? '').replace(/[,.]/g, ''),
    );
    if (amounts.length === 0) {
      continue;
    }
    if (named.length > 1 || (reducedWord && named[0] === 0.1)) {
      return undefined;
    }
    found.push({ rate: named[0], amount: amounts.reduce((max, a) => (D(a).gt(D(max)) ? a : max)) });
  }
  let unnumberedRate: number | undefined;
  if (found.some((f) => f.rate === undefined)) {
    const hasEight = found.some((f) => f.rate === 0.08);
    if (found.some((f) => f.rate === 0.01) || (hasEight && !mergeIntoEight)) {
      return undefined;
    }
    if (hasEight) {
      unnumberedRate = 0.08;
    } else if (ISO_DATE_RE.test(date)) {
      unnumberedRate = reducedFoodRateOn(date);
    } else {
      return undefined;
    }
  }
  const candidates = new Map<number, Set<string>>();
  for (const entry of found) {
    const rate = entry.rate ?? unnumberedRate!;
    const set = candidates.get(rate) ?? new Set<string>();
    set.add(entry.amount);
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
// 税率ごとの金額があればその行を 10%・8%・1% の順に並べる。無ければ抽出した税率のまま 1 行にする。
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
