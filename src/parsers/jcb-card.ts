import { definitionParser } from './_declarative/engine';
import type { ParserDefinition } from './_declarative/types';
// JCB 発行カード（MyJCB Web 明細。リクルートカード等の提携カードも同形式）の
// 利用明細 CSV（実データ確認済）。
// エンコーディング：Shift_JIS
// 冒頭の情報行：今回のお支払日等 4 行＋「【ご利用明細】」行の後にヘッダー行が来る。
// ヘッダー行：ご利用者, カテゴリ, ご利用日, ご利用先など, ご利用金額(￥),
//       支払区分, 今回回数, 訂正サイン, お支払い金額(￥), 国内／海外, 摘要, 備考
// 取込額は「ご利用金額(￥)」（利用総額）。クレジットのため全行貸方側。
// キャンセル・返金行は負数 → 絶対値 + 借方（未払金の減少）。

export const DEFINITION = {
  schemaVersion: 1,
  displayName: 'JCBカード',
  accountCode: '2120',
  encoding: 'shift_jis',
  header: { mode: 'search', requiredColumns: ['ご利用日', 'ご利用先など', 'ご利用金額(￥)'] },
  emptyValues: [],
  date: 'ご利用日',
  rowFilter: 'dateNotEmpty',
  description: ['ご利用先など'],
  amount: { mode: 'signed', sources: [{ column: 'ご利用金額(￥)', defaultSide: 'credit' }] },
  memo: { parts: [{ column: '摘要', exclude: [] }], separator: ' / ' },
} satisfies ParserDefinition;

const jcbCardParser = definitionParser('jcb-card', DEFINITION);

export default jcbCardParser;
export { jcbCardParser };
