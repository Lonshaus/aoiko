import { definitionParser } from '../_declarative/engine';
import type { ParserDefinition } from '../_declarative/types';
// au PAY カード（旧 au WALLET クレジットカード）の利用明細 CSV（実データ確認済）。
// エンコーディング：Shift_JIS
// ヘッダー：ご利用者, 支払区分, 利用日, 利用店名, 利用金額, 摘要
// クレジットのため全行貸方側（未払金の増加）。返金・キャンセル行は負数 → 絶対値 + 借方。

export const DEFINITION = {
  schemaVersion: 1,
  displayName: 'au PAY カード',
  accountCode: '2120',
  encoding: 'shift_jis',
  header: { mode: 'firstRow', requiredColumns: ['利用日', '利用店名', '利用金額'] },
  emptyValues: [],
  date: '利用日',
  rowFilter: 'dateNotEmpty',
  description: ['利用店名'],
  amount: { mode: 'signed', sources: [{ column: '利用金額', defaultSide: 'credit' }] },
  memo: {
    parts: [
      { column: '支払区分', exclude: ['通常払い'] },
      { column: '摘要', exclude: [] },
    ],
    separator: ' / ',
  },
} satisfies ParserDefinition;

const auPayCardParser = definitionParser('aupay-card', DEFINITION);

export default auPayCardParser;
export { auPayCardParser };
