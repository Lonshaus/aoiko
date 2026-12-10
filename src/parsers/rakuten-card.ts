import { definitionParser } from './_declarative/engine';
import type { ParserDefinition } from './_declarative/types';
// 楽天カードの利用明細 CSV（e-NAVI ダウンロード、実データ確認済）。
// エンコーディング：UTF-8（BOM 付き。parseCsv が BOM を除去する）
// ヘッダー：利用日, 利用店名・商品名, 利用者, 支払方法, 利用金額,
//           手数料/利息, 支払総額, {N}月支払金額, {N}月繰越残高, 新規サイン
// クレジットカードのため、すべての行は貸方側（未払金の増加）として扱う。
// 返金・キャンセル行は負数 → 絶対値 + 借方（未払金の減少）。
// 後日銀行口座から引落し時、別途仕訳（未払金/普通預金）が必要。

export const DEFINITION = {
  schemaVersion: 1,
  displayName: '楽天カード',
  accountCode: '2120', // 未払金
  encoding: 'utf-8',
  header: { mode: 'firstRow', requiredColumns: ['利用日', '利用店名・商品名', '利用金額'] },
  emptyValues: [],
  date: '利用日',
  rowFilter: 'dateNotEmpty',
  description: ['利用店名・商品名'],
  amount: { mode: 'signed', sources: [{ column: '利用金額', defaultSide: 'credit' }] },
  memo: {
    parts: [
      { column: '利用者', exclude: ['本人'] },
      { column: '支払方法', exclude: ['1回', '1回払い'] },
    ],
    separator: ' / ',
  },
} satisfies ParserDefinition;

const rakutenCardParser = definitionParser('rakuten-card', DEFINITION);

export default rakutenCardParser;
export { rakutenCardParser };
