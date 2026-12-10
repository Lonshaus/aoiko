import type { ParserEncoding } from '../types';
// CSV 形式の定義（スキーマ第 1 版）。利用者のコードは含まず、engine.ts が解釈するデータだけを持つ。
// 列の指定は、ヘッダーのある形式では列名、ヘッダーの無い形式（mode: 'none'）では 0 始まりの列番号。
export type ColumnRef = string | number;

export type Side = 'debit' | 'credit';

export type DefinitionHeader =
  | { mode: 'firstRow'; requiredColumns: string[] }
  // 先頭 30 行から必須列をすべて含む行を探す
  | { mode: 'search'; requiredColumns: string[] }
  | {
      mode: 'none';
      columnNames: string[];
      minColumns: number;
      firstRowMustNotBeDate: boolean;
    };

export interface AmountSource {
  column: ColumnRef;
  defaultSide: Side;
}

export interface InOnlyWhen {
  column: ColumnRef;
  containsAny: string[];
}

export type DefinitionAmount =
  | { mode: 'signed'; sources: AmountSource[] }
  | {
      mode: 'split';
      // 出金列 → 貸方、入金列 → 借方
      outColumn: ColumnRef;
      inColumn: ColumnRef;
      precedence: 'exclusive' | 'outFirst';
      inOnlyWhen?: InOnlyWhen;
    };

export interface MemoPart {
  column: ColumnRef;
  exclude: string[];
  template?: string;
}

export interface DefinitionMemo {
  parts: MemoPart[];
  separator: string;
}

export interface ParserDefinition {
  schemaVersion: 1;
  displayName: string;
  accountCode: string;
  encoding: ParserEncoding;
  header: DefinitionHeader;
  // 前後の空白を除いた値がこのいずれかと等しいセルは空として扱う
  emptyValues: string[];
  date: ColumnRef;
  rowFilter: 'dateNotEmpty' | 'dateLike';
  // 最初に空でない列を摘要にする
  description: ColumnRef[];
  amount: DefinitionAmount;
  balance?: ColumnRef;
  memo: DefinitionMemo;
}

export type DefinitionProblemCode =
  | 'not_object'
  | 'not_array'
  | 'not_data_property'
  | 'unknown_key'
  | 'missing'
  | 'invalid_value'
  | 'unsupported_version'
  | 'not_string'
  | 'not_integer'
  | 'not_boolean'
  | 'length_out_of_range'
  | 'count_out_of_range'
  | 'number_out_of_range'
  | 'unsafe_chars'
  | 'whitespace_or_control'
  | 'invisible_char'
  | 'bad_spacing'
  | 'column_ref_type'
  | 'column_ref_out_of_range'
  | 'date_not_required'
  | 'template_placeholder';

export interface DefinitionProblem {
  path: string;
  code: DefinitionProblemCode;
}
