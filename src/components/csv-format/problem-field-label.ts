import { m } from '../../paraglide/messages';
import type { DefinitionProblem } from '../../parsers/_declarative/types';
import { blankFormModel } from './form-model';
import { problemText } from './problem-text';
// JSON 読み込みの問題を、編集フォームの欄の見出しで示す。パスの添字（[0]）は番号に直す。
const SEPARATOR = ' / ';
const item = (label: string, n: number) => m.csv_formats_import_field_item({ label, n });
const memoPart = (n: number) => m.csv_format_memo_part({ n });
const nested = (parent: string, child: string) => `${parent}${SEPARATOR}${child}`;

type Labeler = (n: readonly number[]) => string;

const LABELS: ReadonlyMap<string, Labeler> = new Map<string, Labeler>([
  ['schemaVersion', () => m.csv_formats_import_field_schema_version()],
  ['builtinName', () => m.csv_formats_import_field_builtin_name()],
  ['displayName', () => m.csv_format_field_display_name()],
  ['accountCode', () => m.csv_format_field_account()],
  ['encoding', () => m.csv_format_field_encoding()],
  ['header', () => m.csv_format_section_header()],
  ['header.mode', () => m.csv_format_field_header_mode()],
  ['header.requiredColumns', () => m.csv_format_field_required_columns()],
  ['header.requiredColumns[]', (n) => item(m.csv_format_field_required_columns(), n[0]!)],
  ['header.columnNames', () => m.csv_formats_import_field_column_names()],
  ['header.columnNames[]', (n) => item(m.csv_formats_import_field_column_names(), n[0]!)],
  ['header.minColumns', () => m.csv_format_field_min_columns()],
  ['header.firstRowMustNotBeDate', () => m.csv_format_field_first_row_not_date()],
  ['emptyValues', () => m.csv_format_field_empty_values()],
  ['emptyValues[]', (n) => item(m.csv_format_field_empty_values(), n[0]!)],
  ['date', () => m.csv_format_field_date()],
  ['rowFilter', () => m.csv_format_field_row_filter()],
  ['description', () => m.csv_formats_import_field_description()],
  ['description[]', (n) => item(m.csv_formats_import_field_description(), n[0]!)],
  ['amount', () => m.csv_format_section_amount()],
  ['amount.mode', () => m.csv_format_field_amount_mode()],
  ['amount.sources', () => m.csv_formats_import_field_sources()],
  ['amount.sources[]', (n) => item(m.csv_formats_import_field_sources(), n[0]!)],
  ['amount.sources[].column', (n) => item(m.csv_formats_import_field_sources(), n[0]!)],
  [
    'amount.sources[].defaultSide',
    (n) =>
      nested(item(m.csv_formats_import_field_sources(), n[0]!), m.csv_format_field_default_side()),
  ],
  ['amount.outColumn', () => m.csv_formats_import_field_out_column()],
  ['amount.inColumn', () => m.csv_formats_import_field_in_column()],
  ['amount.precedence', () => m.csv_format_field_precedence()],
  ['amount.inOnlyWhen', () => m.csv_format_field_in_only_when()],
  ['amount.inOnlyWhen.column', () => m.csv_format_field_in_only_when_column()],
  ['amount.inOnlyWhen.containsAny', () => m.csv_format_field_keywords()],
  ['amount.inOnlyWhen.containsAny[]', (n) => item(m.csv_format_field_keywords(), n[0]!)],
  ['balance', () => m.csv_formats_import_field_balance()],
  ['memo', () => m.csv_format_section_memo()],
  ['memo.separator', () => m.csv_format_field_separator()],
  ['memo.parts', () => m.csv_format_section_memo()],
  ['memo.parts[]', (n) => memoPart(n[0]!)],
  ['memo.parts[].column', (n) => nested(memoPart(n[0]!), m.csv_format_field_memo_column())],
  ['memo.parts[].exclude', (n) => nested(memoPart(n[0]!), m.csv_format_field_memo_exclude())],
  [
    'memo.parts[].exclude[]',
    (n) => nested(memoPart(n[0]!), item(m.csv_format_field_memo_exclude(), n[1]!)),
  ],
  [
    'memo.parts[].template',
    (n) => nested(memoPart(n[0]!), m.csv_formats_import_field_memo_template()),
  ],
]);
// 表に無いパスは null を返す（未知のキーの場所は利用者のファイルの文字そのものなので、画面に出さない）。
export function problemFieldLabel(path: string): string | null {
  if (path.includes('[]')) {
    return null;
  }
  const numbers: number[] = [];
  const pattern = path.replace(/\[(\d+)\]/g, (_, digits: string) => {
    numbers.push(Number(digits) + 1);
    return '[]';
  });
  const labeler = LABELS.get(pattern);
  return labeler === undefined ? null : labeler(numbers);
}
// 列番号の上限は定義の列数が分からないので、範囲は挙げずに種類だけを伝える。
function reasonText(problem: DefinitionProblem): string {
  if (problem.code === 'missing') {
    return m.csv_formats_import_reason_missing();
  }
  if (problem.code === 'column_ref_out_of_range') {
    return m.csv_format_problem_column_index();
  }
  return problemText(problem, blankFormModel());
}
// index は 1 から数えた番号。欄を特定できない問題は、定義の形が違うという文にする。
export function invalidEntryText(index: number, problem: DefinitionProblem | undefined): string {
  const field =
    problem === undefined || problem.code === 'unknown_key'
      ? null
      : problemFieldLabel(problem.path);
  if (problem === undefined || field === null) {
    return m.csv_formats_import_invalid_entry_shape({ index });
  }
  return m.csv_formats_import_invalid_entry({ index, field, reason: reasonText(problem) });
}
