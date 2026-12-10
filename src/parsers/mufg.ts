import { definitionParser } from './_declarative/engine';
import type { ParserDefinition } from './_declarative/types';
// 三菱UFJ 銀行 Direct ダウンロードの CSV 形式（実データ確認済）。
// エンコーディング：Shift_JIS
// ヘッダー：日付, 摘要, 摘要内容, 支払い金額, 預かり金額, 差引残高,
//           メモ, 未資金化区分, 入払区分
// 説明：摘要内容（詳細）優先、無ければ摘要をフォールバック

export const DEFINITION = {
  schemaVersion: 1,
  displayName: '三菱UFJ 銀行',
  accountCode: '1130',
  encoding: 'shift_jis',
  header: { mode: 'firstRow', requiredColumns: ['日付', '摘要', '支払い金額', '預かり金額'] },
  emptyValues: [],
  date: '日付',
  rowFilter: 'dateNotEmpty',
  description: ['摘要内容', '摘要'],
  amount: {
    mode: 'split',
    outColumn: '支払い金額',
    inColumn: '預かり金額',
    precedence: 'exclusive',
  },
  balance: '差引残高',
  memo: { parts: [{ column: 'メモ', exclude: [] }], separator: ' / ' },
} satisfies ParserDefinition;

const mufgParser = definitionParser('mufg', DEFINITION);

export default mufgParser;
export { mufgParser };
