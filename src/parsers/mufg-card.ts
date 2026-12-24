import { definitionParser } from './_declarative/engine';
import type { ParserDefinition } from './_declarative/types';
// 三菱UFJカード（旧 MUFG カード / DC カード系）の利用明細 CSV（実データ確認済）。
// 銀行口座の mufg.ts（1130）とは別物。本 parser はクレジットカード（2120 未払金）。
// エンコーディング：Shift_JIS
// ヘッダー：確定情報, お支払日, ご利用店名（海外ご利用店名／海外都市名）,
//           ご利用日, 支払回数, 何回目, ご利用金額（円）,
//           現地通貨額・通貨名称・換算レート
// ヘッダー行直後に「,,【氏名 様】,,,,,」のカード会員行が挟まる（ご利用日が空）。
// 日付は和式「YYYY年M月D日」。ご利用日が日付らしくない行は読み飛ばす。
// クレジットのため全行貸方側（未払金の増加）。返金・キャンセル行は負数 → 絶対値 + 借方。

export const DEFINITION = {
  schemaVersion: 1,
  displayName: '三菱UFJカード',
  accountCode: '2120',
  encoding: 'shift_jis',
  header: {
    mode: 'firstRow',
    requiredColumns: ['ご利用店名（海外ご利用店名／海外都市名）', 'ご利用日', 'ご利用金額（円）'],
  },
  emptyValues: [],
  date: 'ご利用日',
  rowFilter: 'dateLike',
  description: ['ご利用店名（海外ご利用店名／海外都市名）'],
  amount: { mode: 'signed', sources: [{ column: 'ご利用金額（円）', defaultSide: 'credit' }] },
  memo: {
    parts: [{ column: '支払回数', exclude: ['１', '1'], template: '{value}回払い' }],
    separator: ' / ',
  },
} satisfies ParserDefinition;

const mufgCardParser = definitionParser('mufg-card', DEFINITION);

export default mufgCardParser;
export { mufgCardParser };
