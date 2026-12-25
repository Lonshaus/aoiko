import { describe, expect, test } from 'vitest';
import { BUILTIN_DEFINITIONS } from '../../parsers';
import type { ParserDefinition } from '../../parsers/_declarative/types';
import { validateParserDefinition } from '../../parsers/_declarative/validate';
import {
  appendDescriptionRef,
  blankFormModel,
  dropDescriptionRef,
  fromFormModel,
  switchHeaderMode,
  toFormModel,
} from './form-model';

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

  describe('切り替えて元に戻す', () => {
    for (const [name, def] of BUILTIN_DEFINITIONS) {
      test(`${name}：反対の種類へ切り替えて戻すと、同じ定義で検証も通る`, () => {
        const model = toFormModel(def);
        switchHeaderMode(model, def.header.mode === 'none' ? 'firstRow' : 'none');
        switchHeaderMode(model, def.header.mode);
        expect(fromFormModel(model)).toEqual(fromFormModel(toFormModel(def)));
        expect(validateParserDefinition(fromFormModel(model)).ok).toBe(true);
      });
    }

    test('列名のあるもの同士を挟んでも戻る', () => {
      const model = toFormModel(BUILTIN_DEFINITIONS.get('paypay')!);
      switchHeaderMode(model, 'none');
      switchHeaderMode(model, 'search');
      expect(model.inColumn).toBe('入金金額（円）');
      expect(validateParserDefinition(fromFormModel(model)).ok).toBe(true);
    });

    test('途中で利用者が入れた値は戻すときに上書きしない', () => {
      const model = toFormModel(BUILTIN_DEFINITIONS.get('paypay')!);
      switchHeaderMode(model, 'none');
      expect(model.inColumn).toBe('');
      model.inColumn = '1';
      switchHeaderMode(model, 'firstRow');
      expect(model.inColumn).toBe('出金金額（円）');
    });

    test('消された覚えは戻したあと残らない', () => {
      const model = toFormModel(BUILTIN_DEFINITIONS.get('paypay')!);
      switchHeaderMode(model, 'none');
      switchHeaderMode(model, 'firstRow');
      expect(model.clearedRefs).toEqual({});
      model.inColumn = '';
      switchHeaderMode(model, 'none');
      expect(model.inColumn).toBe('');
    });

    test('残高も戻る', () => {
      const def = { ...BUILTIN_DEFINITIONS.get('paypay')!, balance: '残高' };
      const model = toFormModel(def);
      switchHeaderMode(model, 'none');
      expect(model.balance).toBe('');
      switchHeaderMode(model, 'firstRow');
      expect(model.balance).toBe('残高');
    });

    test('列番号が範囲外のヘッダーなしの形式も戻る', () => {
      const def = BUILTIN_DEFINITIONS.get('smbc-card')!;
      const model = toFormModel(def);
      model.columnNames = model.columnNames.slice(0, 2);
      model.balance = '9';
      switchHeaderMode(model, 'firstRow');
      expect(model.balance).toBe('');
      switchHeaderMode(model, 'none');
      expect(model.balance).toBe('9');
    });

    describe('行を増減してから戻す', () => {
      const base = (): ParserDefinition => ({
        schemaVersion: 1,
        displayName: '見本',
        accountCode: '1130',
        encoding: 'utf-8',
        header: { mode: 'firstRow', requiredColumns: ['日付', '内容', '金額'] },
        emptyValues: [],
        date: '日付',
        rowFilter: 'dateNotEmpty',
        description: ['内容'],
        amount: { mode: 'signed', sources: [{ column: '金額', defaultSide: 'credit' }] },
        memo: { parts: [], separator: ' / ' },
      });

      test('メモの先頭の行を消しても、残った行は自分の列と設定が戻る', () => {
        const model = toFormModel({
          ...base(),
          memo: {
            parts: [
              { column: 'メモ1', exclude: ['x'], template: 'A{value}' },
              { column: 'メモ2', exclude: ['y'], template: 'B{value}' },
            ],
            separator: ' / ',
          },
        });
        switchHeaderMode(model, 'none');
        expect(model.memoParts.map((p) => p.column)).toEqual(['', '']);
        model.memoParts.splice(0, 1);
        switchHeaderMode(model, 'firstRow');
        expect(model.memoParts).toEqual([
          { column: 'メモ2', exclude: ['y'], template: 'B{value}' },
        ]);
        expect(model.clearedRefs).toEqual({});
      });

      test('金額の列の先頭の行を消しても、残った行は自分の列と向きが戻る', () => {
        const model = toFormModel({
          ...base(),
          amount: {
            mode: 'signed',
            sources: [
              { column: '金額', defaultSide: 'credit' },
              { column: '払戻', defaultSide: 'debit' },
            ],
          },
        });
        switchHeaderMode(model, 'none');
        expect(model.sources.map((s) => s.column)).toEqual(['2', '']);
        model.sources.splice(0, 1);
        switchHeaderMode(model, 'firstRow');
        expect(model.sources).toEqual([{ column: '払戻', defaultSide: 'debit' }]);
      });

      test('消した行の覚えは、あとから足した行に移らない', () => {
        const model = toFormModel({
          ...base(),
          memo: {
            parts: [{ column: 'メモ1', exclude: [], template: '' }],
            separator: ' / ',
          },
        });
        switchHeaderMode(model, 'none');
        model.memoParts.splice(0, 1);
        model.memoParts.push({ column: '', exclude: [], template: '' });
        switchHeaderMode(model, 'firstRow');
        expect(model.memoParts.map((p) => p.column)).toEqual(['']);
      });

      test('摘要の行数が変わったら、摘要の覚えは捨てる', () => {
        const model = toFormModel({ ...base(), description: ['詳細', '備考'] });
        switchHeaderMode(model, 'none');
        expect(model.description).toEqual(['', '']);
        model.description.splice(0, 1);
        switchHeaderMode(model, 'firstRow');
        expect(model.description).toEqual(['']);
        expect(model.clearedRefs).toEqual({});
      });

      test('摘要の行が同じ並びなら戻す', () => {
        const model = toFormModel({ ...base(), description: ['詳細', '内容'] });
        switchHeaderMode(model, 'none');
        expect(model.description).toEqual(['', '1']);
        switchHeaderMode(model, 'firstRow');
        expect(model.description).toEqual(['詳細', '内容']);
      });

      const removeAndAdd = (model: ReturnType<typeof toFormModel>, index: number): void => {
        model.description.splice(index, 1);
        dropDescriptionRef(model, index);
        model.description.push('');
        appendDescriptionRef(model);
      };

      test('摘要の行を消して足してから戻しても、消した行の列名は戻らない', () => {
        const model = toFormModel({
          ...base(),
          header: { mode: 'firstRow', requiredColumns: ['日付', 'A', '金額'] },
          description: ['A', 'B'],
        });
        switchHeaderMode(model, 'none');
        expect(model.description).toEqual(['1', '']);
        removeAndAdd(model, 1);
        switchHeaderMode(model, 'firstRow');
        expect(model.description).toEqual(['A', '']);
      });

      test('2 行とも空になっていて先頭を消して足すと、残った行は自分の列名が戻る', () => {
        const model = toFormModel({
          ...base(),
          header: { mode: 'firstRow', requiredColumns: ['日付', '金額'] },
          description: ['B', 'C'],
        });
        switchHeaderMode(model, 'none');
        expect(model.description).toEqual(['', '']);
        removeAndAdd(model, 0);
        switchHeaderMode(model, 'firstRow');
        expect(model.description).toEqual(['C', '']);
      });

      test('2 行とも空になっていて 2 行目を消して足すと、残った行は自分の列名が戻る', () => {
        const model = toFormModel({
          ...base(),
          header: { mode: 'firstRow', requiredColumns: ['日付', '金額'] },
          description: ['B', 'C'],
        });
        switchHeaderMode(model, 'none');
        removeAndAdd(model, 1);
        switchHeaderMode(model, 'firstRow');
        expect(model.description).toEqual(['B', '']);
      });

      test('行を足すだけなら、元の行の列名はそのまま戻る', () => {
        const model = toFormModel({
          ...base(),
          header: { mode: 'firstRow', requiredColumns: ['日付', '金額'] },
          description: ['B', 'C'],
        });
        switchHeaderMode(model, 'none');
        model.description.push('');
        appendDescriptionRef(model);
        switchHeaderMode(model, 'firstRow');
        expect(model.description).toEqual(['B', 'C', '']);
      });

      test('行を消すだけなら、後ろの行の覚えが 1 つ前へ詰まる。消した行の覚えは残らない', () => {
        const model = toFormModel({
          ...base(),
          header: { mode: 'firstRow', requiredColumns: ['日付', '金額'] },
          description: ['A', 'B', 'C'],
          balance: '残高',
        });
        switchHeaderMode(model, 'none');
        expect(Object.keys(model.clearedRefs).sort()).toEqual([
          'balance',
          'description:0',
          'description:1',
          'description:2',
        ]);
        model.description.splice(1, 1);
        dropDescriptionRef(model, 1);
        expect(Object.keys(model.clearedRefs).sort()).toEqual([
          'balance',
          'description:0',
          'description:1',
        ]);
        switchHeaderMode(model, 'firstRow');
        expect(model.description).toEqual(['A', 'C']);
        expect(model.balance).toBe('残高');
      });

      test('摘要の並びを入れ替えたら、摘要の覚えは捨てる', () => {
        const model = toFormModel({ ...base(), description: ['詳細', '内容'] });
        switchHeaderMode(model, 'none');
        model.description.reverse();
        switchHeaderMode(model, 'firstRow');
        expect(model.description).toEqual(['内容', '']);
      });
    });
  });
});
