import { afterEach, describe, expect, test } from 'vitest';
import { m } from '../../paraglide/messages';
import { locales, setLocale } from '../../paraglide/runtime';
import { DEFINITION_LIMITS as L } from '../../parsers/_declarative/validate';
import { blankFormModel } from './form-model';
import { problemText } from './problem-text';

describe('問題の文言', () => {
  const model = blankFormModel();

  test('文字数の範囲は欄ごとの上限・下限で出す', () => {
    expect(problemText({ path: 'displayName', code: 'length_out_of_range' }, model)).toBe(
      m.csv_format_problem_length({ min: 1, max: L.displayNameMax }),
    );
    expect(problemText({ path: 'memo.separator', code: 'length_out_of_range' }, model)).toBe(
      m.csv_format_problem_length_max({ max: L.separatorMax }),
    );
    expect(
      problemText({ path: 'memo.parts[0].template', code: 'length_out_of_range' }, model),
    ).toBe(m.csv_format_problem_length_max({ max: L.templateMax }));
    expect(
      problemText({ path: 'header.requiredColumns[0]', code: 'length_out_of_range' }, model),
    ).toBe(m.csv_format_problem_length({ min: 1, max: L.textMax }));
    expect(problemText({ path: 'accountCode', code: 'length_out_of_range' }, model)).toBe(
      m.csv_format_problem_account(),
    );
  });

  test('件数の範囲は最低限の列数を下限に使う', () => {
    const none = { ...blankFormModel(), minColumns: '4' };
    expect(problemText({ path: 'header.columnNames', code: 'count_out_of_range' }, none)).toBe(
      m.csv_format_problem_count({ min: 4, max: L.columnsMax }),
    );
    expect(problemText({ path: 'description', code: 'count_out_of_range' }, model)).toBe(
      m.csv_format_problem_count({ min: 1, max: L.descriptionMax }),
    );
  });

  test('列番号と最低限の列数', () => {
    const none = { ...blankFormModel(), columnNames: ['a', 'b', 'c'] };
    expect(problemText({ path: 'date', code: 'column_ref_out_of_range' }, none)).toBe(
      m.csv_format_problem_column_range({ max: 2 }),
    );
    expect(problemText({ path: 'date', code: 'column_ref_type' }, none)).toBe(
      m.csv_format_problem_column_index(),
    );
    expect(problemText({ path: 'header.minColumns', code: 'number_out_of_range' }, none)).toBe(
      m.common_integer_invalid({ min: 1, max: L.columnsMax }),
    );
  });

  test('その他の種類', () => {
    expect(problemText({ path: 'displayName', code: 'unsafe_chars' }, model)).toBe(
      m.csv_format_problem_unsafe(),
    );
    expect(problemText({ path: 'accountCode', code: 'whitespace_or_control' }, model)).toBe(
      m.csv_format_problem_whitespace(),
    );
    expect(problemText({ path: 'displayName', code: 'invisible_char' }, model)).toBe(
      m.csv_format_problem_invisible(),
    );
    expect(problemText({ path: 'accountCode', code: 'invisible_char' }, model)).toBe(
      m.csv_format_problem_invisible(),
    );
    expect(problemText({ path: 'displayName', code: 'bad_spacing' }, model)).toBe(
      m.csv_format_problem_spacing(),
    );
    expect(problemText({ path: 'date', code: 'date_not_required' }, model)).toBe(
      m.csv_format_problem_date_not_required(),
    );
    expect(
      problemText({ path: 'memo.parts[0].template', code: 'template_placeholder' }, model),
    ).toBe(m.csv_format_problem_template({ placeholder: '{value}' }));
    expect(problemText({ path: 'header', code: 'unknown_key' }, model)).toBe(
      m.csv_format_problem_invalid(),
    );
  });
});

describe('見えない文字と空白の並びの文言', () => {
  const model = blankFormModel();

  afterEach(() => {
    setLocale('ja', { reload: false });
  });

  test('日本語の文言', () => {
    setLocale('ja', { reload: false });
    expect(problemText({ path: 'displayName', code: 'invisible_char' }, model)).toBe(
      '見えない文字は使えません',
    );
    expect(problemText({ path: 'displayName', code: 'bad_spacing' }, model)).toBe(
      '先頭・末尾の空白や連続した空白は使えません',
    );
  });

  test.each(locales)('%s では各言語の新しい文言を出す', (locale) => {
    setLocale(locale, { reload: false });
    const invisible = problemText({ path: 'displayName', code: 'invisible_char' }, model);
    const spacing = problemText({ path: 'displayName', code: 'bad_spacing' }, model);
    expect(invisible).toBe(m.csv_format_problem_invisible({}, { locale }));
    expect(spacing).toBe(m.csv_format_problem_spacing({}, { locale }));
    expect(invisible).not.toBe(m.csv_format_problem_invalid({}, { locale }));
    expect(spacing).not.toBe(m.csv_format_problem_invalid({}, { locale }));
    expect(invisible).not.toBe(spacing);
    for (const other of locales.filter((l) => l !== locale)) {
      expect(invisible).not.toBe(m.csv_format_problem_invisible({}, { locale: other }));
      expect(spacing).not.toBe(m.csv_format_problem_spacing({}, { locale: other }));
    }
  });
});
