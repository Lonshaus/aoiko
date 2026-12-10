import { definitionParser } from './_declarative/engine';
import type { ParserDefinition } from './_declarative/types';
// ライフカード（LIFE-Web Desk）の利用明細 CSV（実データ確認済）。
// エンコーディング：Shift_JIS
// 冒頭の情報行：支払日 / 会員氏名 / カード名、当月ご請求金額の内訳、ご契約内容など
// 複数の小さな表が前後に並ぶ。明細表のヘッダー行は次のとおり：
//   明細No., 契約, 回数, 利用日, 利用先, 利用金額, ATM利用料, 手数料,
//   支払総額, 支払回数/何回目, 当月支払金額, 支払残高
// 明細表の後ろにも別の内訳表（回数指定払・リボ等）が続くため、
// 利用日が日付らしくない行は読み飛ばす（後続表の見出し・データを除外）。
// クレジットのため全行貸方側（未払金の増加）。返金・キャンセル行は負数 → 絶対値 + 借方。

export const DEFINITION = {
  schemaVersion: 1,
  displayName: 'ライフカード',
  accountCode: '2120',
  encoding: 'shift_jis',
  header: { mode: 'search', requiredColumns: ['利用日', '利用先', '利用金額'] },
  emptyValues: [],
  date: '利用日',
  rowFilter: 'dateLike',
  description: ['利用先'],
  amount: { mode: 'signed', sources: [{ column: '利用金額', defaultSide: 'credit' }] },
  memo: {
    parts: [
      { column: '契約', exclude: ['ショッピング'] },
      { column: '支払回数/何回目', exclude: ['1回払'] },
    ],
    separator: ' / ',
  },
} satisfies ParserDefinition;

const lifeCardParser = definitionParser('life-card', DEFINITION);

export default lifeCardParser;
export { lifeCardParser };
