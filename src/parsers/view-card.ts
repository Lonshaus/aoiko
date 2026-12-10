import { definitionParser } from './_declarative/engine';
import type { ParserDefinition } from './_declarative/types';
// ビューカード（VIEW's NET。JRE CARD 等）の利用明細 CSV（実データ確認済）。
// エンコーディング：Shift_JIS
// 冒頭の情報行：会員番号 / 対象カード / お支払日 / 今回お支払金額の 4 行＋空行の後にヘッダー行。
// ヘッダー行：ご利用年月日, ご利用箇所, ご利用額, 払戻額,
//       ご請求額（うち手数料・利息）, 支払区分（回数）, 今回回数,
//       今回ご請求額・弁済金（うち手数料・利息）, 現地通貨額, 通貨略称, 換算レート
// ヘッダー行の直後に「****-****-****-XXXX 氏名」のカード会員行（1 セル）が挟まるため、
// 日付らしくない行は読み飛ばす。
// ご利用額があれば貸方（未払金の増）、払戻額のみなら借方（未払金の減）。

export const DEFINITION = {
  schemaVersion: 1,
  displayName: 'ビューカード',
  accountCode: '2120',
  encoding: 'shift_jis',
  header: { mode: 'search', requiredColumns: ['ご利用年月日', 'ご利用箇所', 'ご利用額'] },
  emptyValues: [],
  date: 'ご利用年月日',
  rowFilter: 'dateLike',
  description: ['ご利用箇所'],
  amount: {
    mode: 'signed',
    sources: [
      { column: 'ご利用額', defaultSide: 'credit' },
      { column: '払戻額', defaultSide: 'debit' },
    ],
  },
  memo: {
    parts: [{ column: '支払区分（回数）', exclude: ['１回払', '1回払'] }],
    separator: ' / ',
  },
} satisfies ParserDefinition;

const viewCardParser = definitionParser('view-card', DEFINITION);

export default viewCardParser;
export { viewCardParser };
