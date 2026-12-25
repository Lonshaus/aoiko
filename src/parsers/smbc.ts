import { definitionParser } from './_declarative/engine';
import type { ParserDefinition } from './_declarative/types';
// 三井住友銀行 SMBCダイレクトの CSV 形式（実データ確認済）。
// エンコーディング：Shift_JIS
// ヘッダー：年月日, お引出し, お預入れ, お取り扱い内容, 残高, メモ, ラベル

export const DEFINITION = {
  schemaVersion: 1,
  displayName: '三井住友銀行',
  accountCode: '1130',
  encoding: 'shift_jis',
  header: {
    mode: 'firstRow',
    requiredColumns: ['年月日', 'お引出し', 'お預入れ', 'お取り扱い内容'],
  },
  emptyValues: [],
  date: '年月日',
  rowFilter: 'dateNotEmpty',
  description: ['お取り扱い内容'],
  amount: { mode: 'split', outColumn: 'お引出し', inColumn: 'お預入れ', precedence: 'exclusive' },
  balance: '残高',
  memo: { parts: [{ column: 'メモ', exclude: [] }], separator: ' / ' },
} satisfies ParserDefinition;

const smbcParser = definitionParser('smbc', DEFINITION);

export default smbcParser;
export { smbcParser };
