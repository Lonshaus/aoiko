import { definitionParser } from './_declarative/engine';
import type { ParserDefinition } from './_declarative/types';
// SBI新生銀行 パワーダイレクトの入出金明細 CSV ダウンロード形式（実データ確認済）。
// 旧「新生銀行」が 2023-01 に SBI グループ入りして改名した個人向け銀行。
// 住信SBIネット銀行（sbi-hybrid）とは別行なので注意。
// エンコーディング：UTF-8（BOM 付き。parseCsv が BOM を除去する）
// ヘッダー：取引日, 摘要, 出金金額, 入金金額, 残高, メモ
// 数値：桁区切りのカンマあり、片側のみ取引（出金か入金）
// 日付：YYYY/MM/DD

export const DEFINITION = {
  schemaVersion: 1,
  displayName: 'SBI新生銀行',
  accountCode: '1130',
  encoding: 'utf-8',
  header: { mode: 'firstRow', requiredColumns: ['取引日', '摘要', '出金金額', '入金金額'] },
  emptyValues: [],
  date: '取引日',
  rowFilter: 'dateNotEmpty',
  description: ['摘要'],
  amount: { mode: 'split', outColumn: '出金金額', inColumn: '入金金額', precedence: 'exclusive' },
  balance: '残高',
  memo: { parts: [{ column: 'メモ', exclude: [] }], separator: ' / ' },
} satisfies ParserDefinition;

const sbiShinseiParser = definitionParser('sbi-shinsei', DEFINITION);

export default sbiShinseiParser;
export { sbiShinseiParser };
