import { m } from '../../paraglide/messages';
import type { DefinitionProblem } from '../../parsers/_declarative/types';
import { DEFINITION_LIMITS as L } from '../../parsers/_declarative/validate';
import type { FormModel } from './form-model';
// 検証が返す問題（場所と種類）を、その欄の下に出す文に直す。上限・下限は場所から決まる。
const PLACEHOLDER = '{value}';

function textLimits(path: string): { min: number; max: number } {
  if (path === 'displayName') {
    return { min: 1, max: L.displayNameMax };
  }
  if (path === 'memo.separator') {
    return { min: 0, max: L.separatorMax };
  }
  if (path.endsWith('.template')) {
    return { min: 0, max: L.templateMax };
  }
  return { min: 1, max: L.textMax };
}

function countLimits(path: string, model: FormModel): { min: number; max: number } {
  if (path === 'header.columnNames') {
    const min = Number(model.minColumns);
    return { min: Number.isInteger(min) && min >= 1 ? min : 1, max: L.columnsMax };
  }
  if (path === 'header.requiredColumns') {
    return { min: 1, max: L.requiredColumnsMax };
  }
  if (path === 'emptyValues') {
    return { min: 0, max: L.emptyValuesMax };
  }
  if (path === 'description') {
    return { min: 1, max: L.descriptionMax };
  }
  if (path === 'amount.sources') {
    return { min: 1, max: L.sourcesMax };
  }
  if (path === 'memo.parts') {
    return { min: 0, max: L.memoPartsMax };
  }
  if (path.endsWith('.exclude')) {
    return { min: 0, max: L.excludeMax };
  }
  return { min: 1, max: L.containsAnyMax };
}

export function problemText(problem: DefinitionProblem, model: FormModel): string {
  const { path, code } = problem;
  switch (code) {
    case 'length_out_of_range': {
      if (path === 'accountCode') {
        return m.csv_format_problem_account();
      }
      const { min, max } = textLimits(path);
      return min === 0
        ? m.csv_format_problem_length_max({ max })
        : m.csv_format_problem_length({ min, max });
    }
    case 'count_out_of_range':
      return m.csv_format_problem_count(countLimits(path, model));
    case 'not_integer':
    case 'number_out_of_range':
      if (path === 'header.minColumns') {
        return m.common_integer_invalid({ min: 1, max: L.columnsMax });
      }
      return m.csv_format_problem_column_index();
    case 'column_ref_type':
      return m.csv_format_problem_column_index();
    case 'column_ref_out_of_range':
      return m.csv_format_problem_column_range({
        max: Math.max(model.columnNames.length - 1, 0),
      });
    case 'unsafe_chars':
      return m.csv_format_problem_unsafe();
    case 'whitespace_or_control':
      return m.csv_format_problem_whitespace();
    case 'invisible_char':
      return m.csv_format_problem_invisible();
    case 'bad_spacing':
      return m.csv_format_problem_spacing();
    case 'date_not_required':
      return m.csv_format_problem_date_not_required();
    case 'template_placeholder':
      return m.csv_format_problem_template({ placeholder: PLACEHOLDER });
    default:
      return m.csv_format_problem_invalid();
  }
}
