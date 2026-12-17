import { definitionParser } from './_declarative/engine';
import type { ParserDefinition } from './_declarative/types';
// セゾンカード（Net Answer）の利用明細 CSV（実データ確認済）。
// エンコーディング：Shift_JIS
// 冒頭の情報行：カード名称 / お支払日 / 今回ご請求額の 3 行＋空行の後にヘッダー行が来る。
// ヘッダー行：利用日, ご利用店名及び商品名, 本人・家族区分, 支払区分名称,
//       締前入金区分, 利用金額, 備考
// クレジットカードのため、全行貸方側（未払金の増加）。返金・キャンセル行は負数 → 絶対値 + 借方。

export const DEFINITION = {
  schemaVersion: 1,
  displayName: 'セゾンカード',
  accountCode: '2120',
  encoding: 'shift_jis',
  header: { mode: 'search', requiredColumns: ['利用日', 'ご利用店名及び商品名', '利用金額'] },
  emptyValues: [],
  date: '利用日',
  rowFilter: 'dateNotEmpty',
  description: ['ご利用店名及び商品名'],
  amount: { mode: 'signed', sources: [{ column: '利用金額', defaultSide: 'credit' }] },
  memo: {
    parts: [
      { column: '本人・家族区分', exclude: ['本人'] },
      { column: '支払区分名称', exclude: ['1回'] },
      { column: '備考', exclude: [] },
    ],
    separator: ' / ',
  },
} satisfies ParserDefinition;

const saisonCardParser = definitionParser('saison-card', DEFINITION);

export default saisonCardParser;
export { saisonCardParser };
