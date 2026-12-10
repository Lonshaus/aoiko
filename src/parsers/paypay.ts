import { definitionParser } from './_declarative/engine';
import type { ParserDefinition } from './_declarative/types';
// PayPay 取引履歴 CSV（実データ確認済）。
// エンコーディング：UTF-8（BOM 付き。parseCsv が BOM を除去する）
// ヘッダー：取引日, 出金金額（円）, 入金金額（円）, 海外出金金額, 通貨,
//           変換レート（円）, 利用国, 取引内容, 取引先, 取引方法,
//           支払い区分, 利用者, 取引番号
// 取引日は時刻付き（'YYYY/MM/DD HH:MM:SS'）。空値は '-'。
//
// このアカウントは PayPay 残高ではなくクレジット（PayPayカード／クレジット VISA）
// 決済で運用されている前提のため accountCode は 2120（未払金）。
// 出金金額（円）がある支払い行は貸方（未払金の増）として取り込む。
// 入金行のうち「返金・返品・キャンセル」は借方（未払金の減）として取り込み、
// それ以外の入金（ポイント・残高の獲得など）は仕訳対象外として読み飛ばす。
// 残高チャージ運用が必要になった場合は別 parser で対応する。

export const DEFINITION = {
  schemaVersion: 1,
  displayName: 'PayPay（クレジット決済）',
  accountCode: '2120',
  encoding: 'utf-8',
  header: { mode: 'firstRow', requiredColumns: ['取引日', '出金金額（円）', '取引先'] },
  emptyValues: ['-'],
  date: '取引日',
  rowFilter: 'dateNotEmpty',
  description: ['取引先'],
  amount: {
    mode: 'split',
    outColumn: '出金金額（円）',
    inColumn: '入金金額（円）',
    precedence: 'outFirst',
    inOnlyWhen: { column: '取引内容', containsAny: ['返金', '返品', 'キャンセル'] },
  },
  memo: {
    parts: [
      { column: '取引方法', exclude: [] },
      { column: '取引内容', exclude: ['支払い'] },
    ],
    separator: ' / ',
  },
} satisfies ParserDefinition;

const paypayParser = definitionParser('paypay', DEFINITION);

export default paypayParser;
export { paypayParser };
