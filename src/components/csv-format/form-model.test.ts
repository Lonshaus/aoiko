import { describe, expect, test } from 'vitest';
import { BUILTIN_DEFINITIONS } from '../../parsers';
import type { ParserDefinition } from '../../parsers/_declarative/types';
import { validateParserDefinition } from '../../parsers/_declarative/validate';
import { blankFormModel, fromFormModel, switchHeaderMode, toFormModel } from './form-model';

describe('定義とフォームの値の往復', () => {
  for (const [name, def] of BUILTIN_DEFINITIONS) {
    test(`${name}：フォームの値に直して戻すと同じ定義になる`, () => {
      const result = validateParserDefinition(fromFormModel(toFormModel(def)));
      expect(result).toEqual({ ok: true, definition: def });
    });
  }

  test('空の形式は検証を通らない', () => {
    expect(validateParserDefinition(fromFormModel(blankFormModel())).ok).toBe(false);
  });

  test('ヘッダーなしの列番号は数字だけなら数値、それ以外は文字列のまま検証に渡す', () => {
    const model = toFormModel(BUILTIN_DEFINITIONS.get('smbc-card')!);
    model.date = 'x';
    model.balance = '3';
    const candidate = fromFormModel(model) as ParserDefinition;
    expect(candidate.date).toBe('x');
    expect(candidate.balance).toBe(3);
    const result = validateParserDefinition(candidate);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problems).toContainEqual({ path: 'date', code: 'column_ref_type' });
    }
  });

  test('空欄の残高・書式・使わない入金の条件は定義に入れない', () => {
    const model = toFormModel(BUILTIN_DEFINITIONS.get('paypay')!);
    model.inOnlyWhenEnabled = false;
    model.memoParts[0]!.template = '';
    const candidate = fromFormModel(model) as ParserDefinition;
    expect(candidate.balance).toBeUndefined();
    expect(candidate.amount).not.toHaveProperty('inOnlyWhen');
    expect(candidate.memo.parts[0]).not.toHaveProperty('template');
  });

  test('最低限の列数が数字でなければ文字列のまま渡し、検証に断らせる', () => {
    const model = toFormModel(BUILTIN_DEFINITIONS.get('smbc-card')!);
    model.minColumns = '六';
    const result = validateParserDefinition(fromFormModel(model));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problems).toContainEqual({ path: 'header.minColumns', code: 'not_integer' });
    }
  });
});

describe('ヘッダーの有無の切り替え', () => {
  test('列名から列番号へ、列番号から列名へ読み替える', () => {
    const model = toFormModel(BUILTIN_DEFINITIONS.get('paypay')!);
    switchHeaderMode(model, 'none');
    expect(model.columnNames).toEqual(['取引日', '出金金額（円）', '取引先']);
    expect(model.minColumns).toBe('3');
    expect(model.date).toBe('0');
    expect(model.description).toEqual(['2']);
    expect(model.outColumn).toBe('1');
    expect(model.inColumn).toBe('');
    switchHeaderMode(model, 'firstRow');
    expect(model.date).toBe('取引日');
    expect(model.description).toEqual(['取引先']);
    expect(model.outColumn).toBe('出金金額（円）');
  });

  test('列名のあるもの同士の切り替えでは何も読み替えない', () => {
    const model = toFormModel(BUILTIN_DEFINITIONS.get('paypay')!);
    switchHeaderMode(model, 'search');
    expect(model.headerMode).toBe('search');
    expect(model.date).toBe('取引日');
  });

  test('列名が空のまま列名ありに戻すと、日付の列を必須の列名に入れる', () => {
    const model = toFormModel(BUILTIN_DEFINITIONS.get('smbc-card')!);
    model.requiredColumns = [''];
    switchHeaderMode(model, 'firstRow');
    expect(model.date).toBe('利用日');
    expect(model.requiredColumns).toEqual(['利用日']);
    expect(validateParserDefinition(fromFormModel(model)).ok).toBe(true);
  });
});
