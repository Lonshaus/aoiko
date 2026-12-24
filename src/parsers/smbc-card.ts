import { definitionParser } from './_declarative/engine';
import type { ParserDefinition } from './_declarative/types';
// 三井住友カード（NL / Olive 含む）Vpass の利用明細 CSV（実データ確認済）。
// この CSV にはヘッダー行が無く、1 行目はカード会員情報（氏名 / 番号 / 種別）。
// 2 行目以降がデータで、列は位置で解釈する（1 サンプルからの推定。
// 列構成が異なるファイルが出たら要再確認）：
//   [0]利用日 [1]ご利用店名・内容 [2]ご利用金額 [3]支払区分
//   [4]何回目 [5]今回お支払額（確定額。キャッシュバックは負値）[6]備考
// 末尾に日付の無い請求合計行が付くため、利用日が日付らしくない行は読み飛ばす。
// 先頭が日付なら別形式の誤選択とみなし、データ行は最低 6 列（利用日〜今回お支払額）を要求する。
// クレジットのため通常は貸方（未払金の増）。取消・返金・キャッシュバック等の負値
// （- のほか ▲ △ 全角マイナスも使われる）は借方（未払金の減）として扱う。

export const DEFINITION = {
  schemaVersion: 1,
  displayName: '三井住友カード',
  accountCode: '2120',
  encoding: 'shift_jis',
  header: {
    mode: 'none',
    columnNames: [
      '利用日',
      'ご利用店名・内容',
      'ご利用金額',
      '支払区分',
      '何回目',
      '今回お支払額',
      '備考',
    ],
    minColumns: 6,
    firstRowMustNotBeDate: true,
  },
  emptyValues: [],
  date: 0,
  rowFilter: 'dateLike',
  description: [1],
  amount: {
    mode: 'signed',
    sources: [
      { column: 2, defaultSide: 'credit' },
      { column: 5, defaultSide: 'credit' },
    ],
  },
  memo: {
    parts: [
      { column: 3, exclude: ['１', '1'] },
      { column: 4, exclude: ['１', '1'], template: '{value}回目' },
    ],
    separator: ' / ',
  },
} satisfies ParserDefinition;

const smbcCardParser = definitionParser('smbc-card', DEFINITION);

export default smbcCardParser;
export { smbcCardParser };
