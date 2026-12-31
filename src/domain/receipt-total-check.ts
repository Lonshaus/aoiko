// 文字認識の出力から、レシート全体の行を読んで合計を確かめる。
// どの行も決まった役割に当てはまったときだけ合計を返し、1 行でも当てはまらなければ
// 合計を返さない。取り違えた値を返すより、元の抽出結果をそのまま残す。
export interface ClosedTotal {
  total: number;
  tender: number | undefined;
  change: number | undefined;
  electronic: number;
}
// 行ごとの正規表現は長い行ほど照合の手間が膨らむ。上限を超える行は切り詰めず、読めない行として扱う。
export const OCR_LINE_MAX_LENGTH = 256;
export function isOverlongOcrLine(line: string): boolean {
  return line.length > OCR_LINE_MAX_LENGTH;
}
// 後読みは空白の位置でだけ試す（桁区切りの長い並びを位置ごとに遡り直さないように）
export const SPACE_AFTER_SEPARATOR_RE =
  /(?=\s)(?<=(?:^|[^\d,.])\d{1,3}(?:[,.]\d{3})*[,.])\s+(?=\d{3}(?!\d))/g;
// 区切り文字・円記号・0 と O の取り違えなど、文字認識が崩す表記だけを直す。
export function normalizeOcrAmountText(line: string): string {
  return line
    .replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0))
    .replace(/(?<=\d)[，、](?=\d{3}(?!\d))/g, ',')
    .replace(/(?<=\d)[,.]{2,}(?=\d{3}(?!\d))/g, ',')
    .replace(SPACE_AFTER_SEPARATOR_RE, '')
    .replace(/[￥\\]/g, '¥')
    .replace(/[✕×ＸⅩ]/g, 'X')
    .replace(/(?<=\d)[Oo〇Ｏ](?=\d|\s|$|円|[)）|.])/g, '0')
    .replace(/(?<![\d,.])\d(?: \d){2,}(?![\d,.])/g, (m) => m.replace(/ /g, ''));
}
// 数字と数字の間の空白だけを残して詰める（別々の数字が 1 つに繋がらないように）。
// 残す空白は 1 文字にする。長い空白を残すと、行末の額を探す式の手間が膨らむ。
export const compact = (s: string): string =>
  s.replace(/(?<![\d\s])\s+|(?<!\s)\s+(?![\d\s])|(?<=\d\s)\s+(?=\d)/g, '');
const toInt = (s: string): number => Number(s.replace(/[,.]/g, ''));
const AMT = String.raw`(\d{1,3}(?:[,.]\d{3})+|\d+)`;
const NUM_RE = /\d{1,3}(?:[,.]\d{3})+|\d+/g;
const ANY_DIGIT_RE = /[\d０-９]/;
const PERCENT_RE = /[（(]?(?<![\d,.])\d{1,2}[%％][)）]?/g;
const TOTAL_WORD_RE = /合計|総額|請求|会計|お支払|お買上|言十/;
const STRONG_TOTAL_WORD_RE = /合計|総額|請求|会計|お支払|言十/;
const YEN_MARK_RE = /[¥￥\\]/;
const PAYMENT_WORD_RE = /現金|お預|お釣|釣銭|電子|クレジット|カード|QR|PayPay|交通系/;
const PAYMENT_LABEL_RE =
  /^(?:現金|お預り|お預かり|お預|お釣り|お釣|釣銭|クレジット(?:カード)?|カード|電子マネー|QR決済|QR|PayPay|交通系IC|交通系)(?:合計)?$/;
const CHANGE_RE = /お釣|釣銭/;
const ELECTRONIC_RE = /電子|クレジット|カード|QR|PayPay|交通系/;
const DISCOUNT_RE = /値引|割引|クーポン|会員割/;
const MINUS_RE = /[-−－▲△]/;
const MARKS = String.raw`[軽減※*＊#＃]*`;
// 内訳の行は語が決まった形だけ
const breakdownRow = (headings: string): RegExp =>
  new RegExp(
    `^[（(]?(?:内税|内消費税等?|うち消費税等?|(?:${headings})?対象(?:額|計)?)¥?${AMT}円?(?:(?:消費)?税(?:等|額)?¥?${AMT}円?)?[)）]?$`,
  );
const BREAKDOWN_ROW_RE = breakdownRow('課税|税率|内税|外税');
// 品目の行が無いレシートは「軽減8%対象」などを品目として足して合計を確かめるため、
// この見出しを内訳と読むのは、そう読まないと確かめられないときだけ
const RATE_HEADING_ROW_RE = breakdownRow('課税|税率|内税|外税|(?:軽減|標準)(?:税率)?');
// 語と額 1 つだけの行（額は行末）
const LABELLED_RE = new RegExp(`^([^\\d]+?)${AMT}円?$`);
const TAX_ROW_RE = new RegExp(`^[（(]?([^\\d]+?)${AMT}円?[)）]?$`);
const LAST_AMOUNT_RE = new RegExp(`${AMT}\\s*円?\\s*${MARKS}\\s*$`);
const NEGATIVE_END_RE = new RegExp(`[-−－▲△]\\s*¥?\\s*\\d[\\d,.]*\\s*円?\\s*${MARKS}\\s*$`);
const NAME_RE = /[^\d\s,.¥円X()（）]/;
// 以下の行は額を持たないと確定できる形だけ（行全体が一致するときに限る）
const DATE_ROW_RE =
  /^(?:\d{4}年\d{1,2}月\d{1,2}日|\d{1,2}月\d{1,2}日|\d{4}[/-]\d{1,2}[/-]\d{1,2})(?:[（(][月火水木金土日][)）])?(?:\s?\d{1,2}[:：]\d{2}(?:[:：]\d{2})?)?$/;
const PHONE_ROW_RE = /^(?:TEL|Tel|tel|電話|☎|℡)?[:：]?0\d{1,4}-\d{1,4}-\d{3,4}$/;
const REGISTRATION_ROW_RE = /^(?:登録番号|事業者登録番号)?[:：]?T\d{13}$/;
export const COUNT_ROW_RE = /^(?=[^\d¥]*点数)[^\d¥]*\d{1,3}点?$/;
// 基準額・券の額は 1,000・500 のような切りのよい数だけ（前の額と繋がって読まれた数字を取り違えない）
const ROUND = String.raw`(?<![\d,.])[1-9](?:0*|0{0,2}(?:[,.]000)+)`;
const NEXT_TIME_ROW_RE = new RegExp(`^次回[^\\d]*${ROUND}円?(?:引き?|割引|OFF)?$`);
// 基準額より前に数字が無く、後ろは枚数・回数が 1 つまで
const THRESHOLD_ROW_RE = new RegExp(
  `^[^\\d¥]*${ROUND}円?(?:以上で|ごとに|毎に|につき)[^\\d]*(?:\\d{1,3}(?:枚|ポイント|回)[^\\d]*)?$`,
);
// 案内の行に出てよい合計の語は「お買上」だけ
function isPromoRow(row: string): boolean {
  return (
    !STRONG_TOTAL_WORD_RE.test(row) && (NEXT_TIME_ROW_RE.test(row) || THRESHOLD_ROW_RE.test(row))
  );
}
function labelled(row: string): { label: string; amount: number } | undefined {
  const m = LABELLED_RE.exec(row);
  if (!m || MINUS_RE.test(m[1]!)) {
    return undefined;
  }
  return { label: m[1]!, amount: toInt(m[2]!) };
}
// 数字の並びの途中からは試さない（長い並びで照合の手間が膨らむ）
export const QUANTITY_LINE_RE = /(?<!\d)(\d+)\s*[コ個点]?\s*X\s*単?\s*(\d+)(?:\s+(\d+))?\s*円?\s*$/;
// 「2 コ X 単 170 340」のように数量と単価が行末の額と繋がった行を、行の額だけに直す。
function repairQuantityLine(row: string): string {
  const m = QUANTITY_LINE_RE.exec(row);
  if (!m) {
    return row;
  }
  const quantity = Number(m[1]);
  const head = row.slice(0, m.index);
  if (m[3]) {
    return Number(m[2]) * quantity === Number(m[3]) ? `${head} ${m[3]}` : row;
  }
  const digits = m[2]!;
  for (let cut = 1; cut < digits.length; cut++) {
    const unit = digits.slice(0, cut);
    const amount = digits.slice(cut);
    if (!amount.startsWith('0') && Number(unit) * quantity === Number(amount)) {
      return `${head} ${amount}`;
    }
  }
  return row;
}
export function closedTotal(lines: string[]): ClosedTotal | undefined {
  return closedTotalBy(lines, BREAKDOWN_ROW_RE) ?? closedTotalBy(lines, RATE_HEADING_ROW_RE);
}

export function closesWithoutRateHeadings(lines: string[]): boolean {
  return closedTotalBy(lines, BREAKDOWN_ROW_RE) !== undefined;
}

function closedTotalBy(lines: string[], breakdownRe: RegExp): ClosedTotal | undefined {
  let sum = 0;
  let items = 0;
  let total: number | undefined;
  let paying = false;
  let tender: number | undefined;
  let change: number | undefined;
  let electronic = 0;
  for (const line of lines) {
    if (isOverlongOcrLine(line)) {
      return undefined;
    }
    if (!ANY_DIGIT_RE.test(line)) {
      // 数字の読めない合計の行・額の行があれば、合計は確かめられない。
      if (YEN_MARK_RE.test(line) || TOTAL_WORD_RE.test(line.replace(/\s+/g, ''))) {
        return undefined;
      }
      continue;
    }
    const row = compact(normalizeOcrAmountText(line));
    if (
      DATE_ROW_RE.test(row) ||
      PHONE_ROW_RE.test(row) ||
      REGISTRATION_ROW_RE.test(row) ||
      COUNT_ROW_RE.test(row) ||
      isPromoRow(row)
    ) {
      continue;
    }
    // 税率だけが数字の行は額を持たない
    const body = row.replace(PERCENT_RE, '');
    if (!/\d/.test(body)) {
      if (TOTAL_WORD_RE.test(body)) {
        return undefined;
      }
      continue;
    }
    if (PAYMENT_WORD_RE.test(body)) {
      const parts = labelled(body);
      // 支払の行は決まった見出しだけを認める。「カード割引」のような行を支払に数えない。
      if (
        total === undefined ||
        !parts ||
        !PAYMENT_LABEL_RE.test(parts.label.replace(/[¥￥\\:：]/g, ''))
      ) {
        return undefined;
      }
      paying = true;
      if (CHANGE_RE.test(body)) {
        if (tender === undefined || change !== undefined) {
          return undefined;
        }
        change = parts.amount;
      } else if (ELECTRONIC_RE.test(body)) {
        electronic += parts.amount;
      } else {
        if (tender !== undefined) {
          return undefined;
        }
        tender = parts.amount;
      }
      continue;
    }
    if (TOTAL_WORD_RE.test(body)) {
      const parts = labelled(body);
      if (!parts) {
        return undefined;
      }
      if (total === undefined) {
        if (items === 0 || parts.amount !== sum || parts.amount <= 0) {
          return undefined;
        }
        total = parts.amount;
      } else if (parts.amount !== total && !(change !== undefined && parts.amount === tender)) {
        return undefined;
      }
      continue;
    }
    if (body.includes('小計')) {
      if (total !== undefined || labelled(body)?.amount !== sum) {
        return undefined;
      }
      continue;
    }
    const breakdown = breakdownRe.exec(body);
    if (breakdown) {
      // 内税・課税対象の内訳。合計を超える数字があれば役割が判らない。
      const bound = total ?? sum;
      if (
        toInt(breakdown[1]!) > bound ||
        (breakdown[2] !== undefined && toInt(breakdown[2]) > bound)
      ) {
        return undefined;
      }
      continue;
    }
    // 合計の行より下に置けるのは、ここまでの役割の行だけ。
    if (total !== undefined) {
      return undefined;
    }
    if (body.includes('税')) {
      const m = body.includes('込') ? null : TAX_ROW_RE.exec(body);
      if (!m || MINUS_RE.test(m[1]!)) {
        return undefined;
      }
      const tax = toInt(m[2]!);
      // ここまでの和と同じ額の行は、語の読めない合計・小計かもしれない（下の品目の行も同じ）。
      if (items > 0 && tax === sum) {
        return undefined;
      }
      sum += tax;
      continue;
    }
    const repaired = repairQuantityLine(row);
    const m = LAST_AMOUNT_RE.exec(repaired);
    if (!m || !NAME_RE.test(repaired.slice(0, m.index))) {
      return undefined;
    }
    const amount = toInt(m[1]!);
    if (items > 0 && amount === sum) {
      return undefined;
    }
    sum += DISCOUNT_RE.test(row) || NEGATIVE_END_RE.test(repaired) ? -amount : amount;
    items += 1;
  }
  if (total === undefined) {
    return undefined;
  }
  if (paying) {
    if (change !== undefined && change >= tender!) {
      return undefined;
    }
    if (electronic + (tender ?? 0) - (change ?? 0) !== total) {
      return undefined;
    }
  }
  return { total, tender, change, electronic };
}
// 日付の行と案内の行を除く全ての行に印字された数字
export function printedAmounts(lines: string[]): Set<number> {
  const out = new Set<number>();
  for (const line of lines) {
    if (!ANY_DIGIT_RE.test(line)) {
      continue;
    }
    const row = compact(normalizeOcrAmountText(line));
    if (DATE_ROW_RE.test(row) || isPromoRow(row)) {
      continue;
    }
    for (const m of row.matchAll(NUM_RE)) {
      out.add(toInt(m[0]));
    }
  }
  return out;
}
// 抽出した合計 released を、全行から確かめた合計で置き換えてよいときだけ置き換える。
export function decideTotal(released: string, lines: string[]): string {
  return decideClosedTotal(released, lines, closedTotal(lines));
}
// closed は closedTotal(lines) の結果。呼び出し側で求め済みなら再計算しない。
export function decideClosedTotal(
  released: string,
  lines: string[],
  closed: ClosedTotal | undefined,
): string {
  if (closed === undefined) {
    return released;
  }
  const verified = String(closed.total);
  if (released === verified) {
    return released;
  }
  if (released !== '') {
    if (!/^\d+$/.test(released)) {
      return released;
    }
    const value = Number(released);
    if (value === closed.total) {
      return released;
    }
    if (printedAmounts(lines).has(value)) {
      // 印字された額は、現金だけの支払で預り額か釣銭と読み違えたと判るときに限り置き換える。
      const cashOnly =
        closed.tender !== undefined && closed.change !== undefined && closed.electronic === 0;
      if (!cashOnly || (value !== closed.tender && value !== closed.change)) {
        return released;
      }
    }
  }
  return verified;
}
