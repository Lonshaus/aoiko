import { describe, expect, test } from 'vitest';
import {
  BUILTIN_FORMAT_ID,
  BUILTIN_PREFIX,
  CUSTOM_FORMAT_ID,
  isWellFormedFormatRecord,
  MAX_CSV_FORMATS,
} from './record';

const CUSTOM_ID = 'custom-00000000-0000-4000-8000-000000000001';

function customRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: CUSTOM_ID,
    definition: { schemaVersion: 1 },
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  };
}

function builtinRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return customRow({ id: 'builtin:paypay', builtinName: 'paypay', ...overrides });
}

function without(row: Record<string, unknown>, key: string): Record<string, unknown> {
  const copy = { ...row };
  delete copy[key];
  return copy;
}

describe('定数', () => {
  test('id の形と上限', () => {
    expect(BUILTIN_PREFIX).toBe('builtin:');
    expect(MAX_CSV_FORMATS).toBe(200);
    expect(BUILTIN_FORMAT_ID.test('builtin:smbc-card')).toBe(true);
    expect(CUSTOM_FORMAT_ID.test(CUSTOM_ID)).toBe(true);
  });
});

describe('受け付ける行', () => {
  const cases: [string, unknown][] = [
    ['builtin: と一致する builtinName', builtinRow()],
    [
      '数字とハイフンを含む組み込み名',
      builtinRow({ id: 'builtin:smbc-card2', builtinName: 'smbc-card2' }),
    ],
    ['builtinName の無い custom- の行', customRow()],
    ['整数の時刻', customRow({ createdAt: 1764547200000, updatedAt: 1764547200001 })],
    ['小数や負の時刻も有限なら受け付ける', customRow({ createdAt: 0.5, updatedAt: -1 })],
    [
      '定義の中に自前の __proto__ がある（中身は validateParserDefinition が断る）',
      customRow({ definition: JSON.parse('{"__proto__":{"x":1},"schemaVersion":1}') as object }),
    ],
    ['定義の prototype が null', customRow({ definition: Object.create(null) as object })],
    ['定義がクラスのインスタンス', customRow({ definition: new Date(0) })],
  ];

  test.each(cases)('%s', (_label, row) => {
    expect(isWellFormedFormatRecord(row)).toBe(true);
  });
});

describe('断る行', () => {
  const cases: [string, unknown][] = [
    ['id が数値', customRow({ id: 1 })],
    ['id が決まった形でない', customRow({ id: 'my-format' })],
    ['custom- の uuid に大文字', customRow({ id: 'custom-0000000A-0000-4000-8000-000000000001' })],
    ['custom- の uuid が短い', customRow({ id: 'custom-0000-4000' })],
    ['id が無い', without(customRow(), 'id')],
    ['builtin: の名前が空', builtinRow({ id: 'builtin:', builtinName: '' })],
    ['builtin: の名前に大文字', builtinRow({ id: 'builtin:PayPay', builtinName: 'PayPay' })],
    ['builtin: なのに builtinName が無い', without(builtinRow(), 'builtinName')],
    ['builtinName が id と食い違う', builtinRow({ builtinName: 'smbc' })],
    ['custom- なのに builtinName がある', customRow({ builtinName: 'paypay' })],
    ['builtinName が文字列でない', builtinRow({ builtinName: 1 })],
    ['definition が配列', customRow({ definition: [] })],
    ['definition が文字列', customRow({ definition: 'x' })],
    ['definition が null', customRow({ definition: null })],
    ['definition が無い', without(customRow(), 'definition')],
    ['createdAt が文字列', customRow({ createdAt: '1' })],
    ['updatedAt が無い', without(customRow(), 'updatedAt')],
    ['createdAt が NaN', customRow({ createdAt: Number.NaN })],
    ['updatedAt が NaN', customRow({ updatedAt: Number.NaN })],
    ['createdAt が Infinity', customRow({ createdAt: Number.POSITIVE_INFINITY })],
    ['updatedAt が -Infinity', customRow({ updatedAt: Number.NEGATIVE_INFINITY })],
    ['行が null', null],
    ['行が undefined', undefined],
    ['行が文字列', 'custom'],
    ['行が数値', 1],
    ['行が配列', [customRow()]],
  ];

  test.each(cases)('%s', (_label, row) => {
    expect(isWellFormedFormatRecord(row)).toBe(false);
  });

  test.each(['id', 'builtinName', 'definition', 'createdAt', 'updatedAt'])(
    '%s が getter なら呼ばずに断る',
    (key) => {
      const row = builtinRow();
      const value = row[key];
      delete row[key];
      let called = false;
      Object.defineProperty(row, key, {
        enumerable: true,
        get() {
          called = true;
          return value;
        },
      });
      expect(isWellFormedFormatRecord(row)).toBe(false);
      expect(called).toBe(false);
    },
  );

  test.each(['id', 'definition', 'createdAt', 'updatedAt'])(
    '%s が prototype にしか無い行は断る',
    (key) => {
      const base = customRow();
      const row = Object.create({ [key]: base[key] }) as Record<string, unknown>;
      for (const [k, v] of Object.entries(base)) {
        if (k !== key) {
          row[k] = v;
        }
      }
      expect(isWellFormedFormatRecord(row)).toBe(false);
    },
  );

  test.each([
    ['custom', customRow()],
    ['builtin', builtinRow()],
  ])('%s 行に __proto__ の自前の項目があれば断る', (_label, base) => {
    // JSON.parse は __proto__ を prototype の設定ではなく自前の項目として作る（IndexedDB から読んだ行と同じ）
    const row = JSON.parse(
      JSON.stringify(base).replace('{', '{"__proto__":{"extra":1},'),
    ) as unknown;
    expect(Object.getOwnPropertyDescriptor(row, '__proto__')).toBeDefined();
    expect(isWellFormedFormatRecord(base)).toBe(true);
    expect(isWellFormedFormatRecord(row)).toBe(false);
  });

  test('builtinName が prototype にしか無い builtin: 行は断る', () => {
    const row = Object.create({ builtinName: 'paypay' }) as Record<string, unknown>;
    Object.assign(row, without(builtinRow(), 'builtinName'));
    expect(isWellFormedFormatRecord(row)).toBe(false);
  });
});
