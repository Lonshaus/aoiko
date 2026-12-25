// 新しい CSV パーサーを追加するためのテンプレート。
// このファイルは Auto-discovery から除外されます（先頭の _ により）。
//
// 使い方:
//   1. このファイルを `my-bank.ts` 等にリネーム
//   2. DEFINITION の値を実際の銀行/カードのものに置換（各項目の意味は _declarative/types.ts）
//   3. `_template.example.test.ts` を同じ名前でコピー、テストを書く
//   4. `fixtures/my-bank-sample.csv` を匿名化したサンプルとして作成
//   5. `npm run test` で検証
//   6. PR を投げる

import { definitionParser } from './_declarative/engine';
import type { ParserDefinition } from './_declarative/types';

export const DEFINITION = {
  schemaVersion: 1,
  displayName: 'マイ銀行',
  accountCode: '1130', // 1110 現金 / 1130 普通預金 / 2120 未払金（カード）から選ぶ
  encoding: 'shift_jis', // 'utf-8' or 'shift_jis'
  header: { mode: 'firstRow', requiredColumns: ['日付', '摘要', '出金額', '入金額'] },
  emptyValues: [],
  date: '日付',
  rowFilter: 'dateNotEmpty',
  description: ['摘要'],
  // 出金額 → 貸方（普通預金から出金）、入金額 → 借方（普通預金へ入金）
  amount: { mode: 'split', outColumn: '出金額', inColumn: '入金額', precedence: 'exclusive' },
  balance: '残高',
  memo: { parts: [], separator: ' / ' },
} satisfies ParserDefinition;

const myBankParser = definitionParser('my-bank', DEFINITION);

export default myBankParser;
