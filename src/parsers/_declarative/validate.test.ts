import { describe, expect, test } from 'vitest';
import { DEFINITION_LIMITS, validateParserDefinition } from './validate';
import type { DefinitionProblemCode, ParserDefinition } from './types';

const REMOVE = Symbol('remove');

function named(): ParserDefinition {
  return {
    schemaVersion: 1,
    displayName: 'テスト銀行',
    accountCode: '1130',
    encoding: 'utf-8',
    header: { mode: 'firstRow', requiredColumns: ['日付', '摘要', '出金', '入金'] },
    emptyValues: ['-'],
    date: '日付',
    rowFilter: 'dateNotEmpty',
    description: ['詳細', '摘要'],
    amount: {
      mode: 'split',
      outColumn: '出金',
      inColumn: '入金',
      precedence: 'outFirst',
      inOnlyWhen: { column: '内容', containsAny: ['返金'] },
    },
    balance: '残高',
    memo: {
      parts: [
        { column: 'メモ', exclude: ['なし'] },
        { column: '回数', exclude: ['1'], template: '{value}回払い' },
      ],
      separator: ' / ',
    },
  };
}

function searchSigned(): ParserDefinition {
  return {
    schemaVersion: 1,
    displayName: 'テストカード',
    accountCode: '2120',
    encoding: 'shift_jis',
    header: { mode: 'search', requiredColumns: ['利用日', '利用先', '金額'] },
    emptyValues: [],
    date: '利用日',
    rowFilter: 'dateLike',
    description: ['利用先'],
    amount: {
      mode: 'signed',
      sources: [
        { column: '金額', defaultSide: 'credit' },
        { column: '払戻', defaultSide: 'debit' },
      ],
    },
    memo: { parts: [], separator: '' },
  };
}

function positional(): ParserDefinition {
  return {
    schemaVersion: 1,
    displayName: '位置カード',
    accountCode: '2120',
    encoding: 'shift_jis',
    header: {
      mode: 'none',
      columnNames: ['日', '店', '額', '区分', '回'],
      minColumns: 4,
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
        { column: 4, defaultSide: 'credit' },
      ],
    },
    balance: 3,
    memo: { parts: [{ column: 3, exclude: ['１'], template: '{value}回目' }], separator: ' / ' },
  };
}

type Node = Record<string, unknown>;
// path は 'memo.parts.0.exclude' のようにドット区切り（配列の添字も数字で書く）
function edit(base: unknown, path: string, value: unknown): unknown {
  const root = structuredClone(base) as Node;
  const keys = path.split('.');
  let node: Node = root;
  for (const k of keys.slice(0, -1)) {
    node = node[k] as Node;
  }
  const last = keys[keys.length - 1]!;
  if (value === REMOVE) {
    delete node[last];
  } else {
    node[last] = value;
  }
  return root;
}

function problems(input: unknown): { path: string; code: DefinitionProblemCode }[] {
  const r = validateParserDefinition(input);
  return r.ok ? [] : r.problems;
}

function expectOk(input: unknown): ParserDefinition {
  const r = validateParserDefinition(input);
  if (!r.ok) {
    throw new Error(`expected ok, got ${JSON.stringify(r.problems)}`);
  }
  return r.definition;
}
// 'memo.parts.0.column' のような edit 用のパスを、問題一覧の書き方 'memo.parts[0].column' に直す
function problemPath(path: string): string {
  return path.replace(/\.(\d+)/g, '[$1]');
}

function expectProblem(input: unknown, path: string, code: DefinitionProblemCode): void {
  const r = validateParserDefinition(input);
  expect(r.ok).toBe(false);
  expect(problems(input)).toContainEqual({ path: problemPath(path), code });
}

const text = (n: number) => 'あ'.repeat(n);
const list = (n: number, f: (i: number) => unknown) => Array.from({ length: n }, (_, i) => f(i));

function collectObjects(v: unknown, out: Set<unknown>): Set<unknown> {
  if (typeof v === 'object' && v !== null) {
    out.add(v);
    for (const child of Object.values(v)) {
      collectObjects(child, out);
    }
  }
  return out;
}

describe('正しい定義', () => {
  test.each([
    ['firstRow + split(outFirst, inOnlyWhen) + 残高 + テンプレート', named()],
    ['search + signed + メモなし', searchSigned()],
    ['none + 列番号', positional()],
    [
      'split(exclusive) で inOnlyWhen なし',
      edit(edit(named(), 'amount.precedence', 'exclusive'), 'amount.inOnlyWhen', REMOVE),
    ],
    ['残高なし', edit(named(), 'balance', REMOVE)],
  ])('%s', (_, input) => {
    expect(expectOk(input)).toStrictEqual(input);
  });

  test('返り値は入力と参照を共有しない新しいオブジェクト', () => {
    for (const input of [named(), searchSigned(), positional()]) {
      const out = expectOk(input);
      const a = collectObjects(input, new Set());
      const b = collectObjects(out, new Set());
      expect([...b].filter((o) => a.has(o))).toEqual([]);
      (input.memo.parts as unknown[]).push({ column: 'x', exclude: [] });
      expect(out.memo.parts.length).toBe(input.memo.parts.length - 1);
    }
  });

  test('Proxy で包んだ入力も素のオブジェクトとして複製する', () => {
    const input = named();
    const proxied = new Proxy(input, {});
    const out = expectOk(proxied);
    expect(out).toStrictEqual(input);
    expect(out).not.toBe(proxied);
  });

  test('任意項目の値が undefined なら無いものとして扱い、出力にも含めない', () => {
    const out = expectOk(edit(edit(named(), 'balance', undefined), 'amount.inOnlyWhen', undefined));
    expect(Object.hasOwn(out, 'balance')).toBe(false);
    expect(Object.hasOwn(out.amount, 'inOnlyWhen')).toBe(false);
    const t = expectOk(edit(named(), 'memo.parts.1.template', undefined));
    expect(Object.hasOwn(t.memo.parts[1]!, 'template')).toBe(false);
  });
});

describe('入力の形', () => {
  test.each([null, undefined, 1, 'x', true, []])('%j はオブジェクトでない', (v) => {
    expectProblem(v, '', 'not_object');
  });

  test.each([
    ['Object.create(null)', () => Object.assign(Object.create(null) as object, named())],
    ['別のプロトタイプ', () => Object.assign(Object.create({ inherited: 1 }) as object, named())],
    ['クラスのインスタンス', () => Object.assign(new (class Def {})(), named())],
  ])('最上位が素のオブジェクトでない（%s）', (_, make) => {
    expectProblem(make(), '', 'not_object');
  });

  test.each([
    ['header', () => Object.assign(Object.create(null) as object, named().header)],
    ['amount', () => new Map()],
    ['memo', () => new Date()],
    [
      'memo.parts.0',
      () => Object.assign(Object.create({}) as object, { column: 'メモ', exclude: [] }),
    ],
    ['amount.inOnlyWhen', () => []],
  ])('%s が素のオブジェクトでない', (path, make) => {
    expectProblem(edit(named(), path, make()), path, 'not_object');
  });

  test.each([
    ['header.requiredColumns', () => ({ 0: '日付', length: 1 })],
    ['emptyValues', () => 'a'],
    ['description', () => new (class extends Array {})()],
    ['memo.parts', () => ({})],
    ['memo.parts.0.exclude', () => null],
    ['amount.inOnlyWhen.containsAny', () => '返金'],
  ])('%s が素の配列でない', (path, make) => {
    expectProblem(edit(named(), path, make()), path, 'not_array');
  });

  test('getter は呼ばずに弾く', () => {
    let called = false;
    const input = named() as unknown as Node;
    Object.defineProperty(input, 'displayName', {
      enumerable: true,
      get() {
        called = true;
        return 'x';
      },
    });
    expectProblem(input, 'displayName', 'not_data_property');
    expect(called).toBe(false);
  });

  test('配列の要素が getter なら弾く', () => {
    const input = named();
    Object.defineProperty(input.emptyValues, 0, { enumerable: true, get: () => '-' });
    expectProblem(input, 'emptyValues[0]', 'not_data_property');
  });

  test('穴のある配列は弾く', () => {
    const sparse: string[] = [];
    sparse[1] = '-';
    expectProblem(edit(named(), 'emptyValues', sparse), 'emptyValues[0]', 'not_string');
  });

  test('長さだけ大きい配列は中身を見ずに弾く', () => {
    expectProblem(
      edit(named(), 'emptyValues', new Array(1_000_000)),
      'emptyValues',
      'count_out_of_range',
    );
  });
});

describe('キー', () => {
  test.each([
    ['', 'extra'],
    ['header', 'extra'],
    ['amount', 'extra'],
    ['amount.inOnlyWhen', 'extra'],
    ['memo', 'extra'],
    ['memo.parts.0', 'extra'],
  ])('%s の未知のキーは弾く', (path, key) => {
    const target = path === '' ? key : `${path}.${key}`;
    expectProblem(edit(named(), target, 1), target, 'unknown_key');
  });

  test.each([
    ['', 'extra'],
    ['header', 'extra'],
    ['amount', 'extra'],
    ['amount.sources.0', 'extra'],
  ])('signed / search 側：%s の未知のキーは弾く', (path, key) => {
    const target = path === '' ? key : `${path}.${key}`;
    expectProblem(edit(searchSigned(), target, 1), target, 'unknown_key');
  });

  test('none の header の未知のキーは弾く', () => {
    expectProblem(
      edit(positional(), 'header.requiredColumns', ['日']),
      'header.requiredColumns',
      'unknown_key',
    );
  });

  test('別の mode のキーは弾く', () => {
    expectProblem(edit(named(), 'header.minColumns', 3), 'header.minColumns', 'unknown_key');
    expectProblem(edit(named(), 'amount.sources', []), 'amount.sources', 'unknown_key');
    expectProblem(
      edit(searchSigned(), 'amount.precedence', 'exclusive'),
      'amount.precedence',
      'unknown_key',
    );
  });

  test('シンボルのキーは弾く', () => {
    const input = named() as unknown as Record<symbol, unknown>;
    input[Symbol('s')] = 1;
    expect(problems(input).map((p) => p.code)).toContain('unknown_key');
  });

  const levels: [string, (json: string) => string][] = [
    ['最上位', (j) => j.replace('{', '{"__proto__":{"polluted":1},')],
    ['header', (j) => j.replace('"header":{', '"header":{"__proto__":{"polluted":1},')],
    ['amount', (j) => j.replace('"amount":{', '"amount":{"__proto__":{"polluted":1},')],
    [
      'amount.inOnlyWhen',
      (j) => j.replace('"inOnlyWhen":{', '"inOnlyWhen":{"__proto__":{"polluted":1},'),
    ],
    ['memo', (j) => j.replace('"memo":{', '"memo":{"__proto__":{"polluted":1},')],
    ['memo.parts.0', (j) => j.replace('"parts":[{', '"parts":[{"__proto__":{"polluted":1},')],
  ];
  test.each(levels)(
    'JSON 由来の __proto__ キー（%s）は弾き、プロトタイプを汚さない',
    (level, inject) => {
      const input: unknown = JSON.parse(inject(JSON.stringify(named())));
      const path = level === '最上位' ? '__proto__' : `${level}.__proto__`;
      expectProblem(input, path, 'unknown_key');
      expect(({} as Node).polluted).toBeUndefined();
    },
  );

  test.each(['constructor', 'toString', 'hasOwnProperty'])('キー %s は弾く', (key) => {
    expectProblem(edit(named(), key, 'x'), key, 'unknown_key');
    expectProblem(edit(named(), `memo.${key}`, 'x'), `memo.${key}`, 'unknown_key');
  });

  test.each(['__proto__', 'constructor', 'toString'])(
    '列名 %s は普通の文字列として通す',
    (name) => {
      const input = edit(edit(named(), 'header.requiredColumns', ['日付', name]), 'description', [
        name,
      ]);
      const out = expectOk(edit(input, 'memo.parts.0.column', name));
      expect(out.description).toEqual([name]);
      expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    },
  );

  test('科目コード __proto__・toString は通り、constructor は 10 文字を超えるので弾く', () => {
    expect(expectOk(edit(named(), 'accountCode', '__proto__')).accountCode).toBe('__proto__');
    expect(expectOk(edit(named(), 'accountCode', 'toString')).accountCode).toBe('toString');
    expectProblem(
      edit(named(), 'accountCode', 'constructor'),
      'accountCode',
      'length_out_of_range',
    );
  });

  test.each([
    ['', 'schemaVersion'],
    ['', 'displayName'],
    ['', 'accountCode'],
    ['', 'encoding'],
    ['', 'header'],
    ['', 'emptyValues'],
    ['', 'date'],
    ['', 'rowFilter'],
    ['', 'description'],
    ['', 'amount'],
    ['', 'memo'],
    ['header', 'mode'],
    ['header', 'requiredColumns'],
    ['amount', 'mode'],
    ['amount', 'outColumn'],
    ['amount', 'inColumn'],
    ['amount', 'precedence'],
    ['amount.inOnlyWhen', 'column'],
    ['amount.inOnlyWhen', 'containsAny'],
    ['memo', 'parts'],
    ['memo', 'separator'],
    ['memo.parts.0', 'column'],
    ['memo.parts.0', 'exclude'],
  ])('%s.%s が無ければ弾く', (path, key) => {
    const target = path === '' ? key : `${path}.${key}`;
    expectProblem(edit(named(), target, REMOVE), target, 'missing');
  });

  test.each([
    ['header', 'columnNames'],
    ['header', 'minColumns'],
    ['header', 'firstRowMustNotBeDate'],
    ['amount', 'sources'],
    ['amount.sources.0', 'column'],
    ['amount.sources.0', 'defaultSide'],
  ])('none / signed：%s.%s が無ければ弾く', (path, key) => {
    expectProblem(edit(positional(), `${path}.${key}`, REMOVE), `${path}.${key}`, 'missing');
  });
});

describe('値の種類', () => {
  test.each([
    [1, null],
    [2, 'unsupported_version'],
    [99, 'unsupported_version'],
    ['1', 'invalid_value'],
    [0, 'invalid_value'],
    [1.5, 'invalid_value'],
    [null, 'invalid_value'],
  ] as const)('schemaVersion %j', (v, code) => {
    const input = edit(named(), 'schemaVersion', v);
    if (code === null) {
      expectOk(input);
    } else {
      expectProblem(input, 'schemaVersion', code);
    }
  });

  test.each([
    ['encoding', 'utf8'],
    ['encoding', 'UTF-8'],
    ['rowFilter', 'all'],
    ['amount.precedence', 'inFirst'],
    ['header.mode', 'auto'],
    ['amount.mode', 'sum'],
  ])('%s = %j は弾く', (path, v) => {
    expectProblem(edit(named(), path, v), path, 'invalid_value');
  });

  test('defaultSide の不正値は弾く', () => {
    expectProblem(
      edit(searchSigned(), 'amount.sources.0.defaultSide', 'left'),
      'amount.sources.0.defaultSide',
      'invalid_value',
    );
  });

  test.each([
    ['displayName', 1],
    ['accountCode', 1130],
    ['header.requiredColumns.1', 2],
    ['emptyValues.0', null],
    ['memo.separator', 0],
    ['memo.parts.0.exclude.0', true],
    ['memo.parts.1.template', 1],
    ['amount.inOnlyWhen.containsAny.0', {}],
  ])('%s が文字列でなければ弾く', (path, v) => {
    expectProblem(edit(named(), path, v), path, 'not_string');
  });

  test('none の minColumns が整数でなければ弾く', () => {
    expectProblem(edit(positional(), 'header.minColumns', 4.5), 'header.minColumns', 'not_integer');
    expectProblem(edit(positional(), 'header.minColumns', '4'), 'header.minColumns', 'not_integer');
  });

  test('firstRowMustNotBeDate が真偽値でなければ弾く', () => {
    expectProblem(
      edit(positional(), 'header.firstRowMustNotBeDate', 'true'),
      'header.firstRowMustNotBeDate',
      'not_boolean',
    );
  });

  test('日付列は必須列に含まれていなければならない', () => {
    expectProblem(edit(named(), 'date', '詳細'), 'date', 'date_not_required');
  });

  test.each([
    'date',
    'description.0',
    'amount.outColumn',
    'amount.inColumn',
    'amount.inOnlyWhen.column',
    'balance',
    'memo.parts.0.column',
  ])('ヘッダーのある形式で %s に列番号は使えない', (path) => {
    expectProblem(edit(named(), path, 0), path, 'column_ref_type');
  });

  test.each(['date', 'description.0', 'amount.sources.0.column', 'balance', 'memo.parts.0.column'])(
    'ヘッダーの無い形式で %s に列名は使えない',
    (path) => {
      expectProblem(edit(positional(), path, '日'), path, 'column_ref_type');
    },
  );

  test.each([
    [-1, 'column_ref_out_of_range'],
    [5, 'column_ref_out_of_range'],
    [1.5, 'not_integer'],
  ] as const)('列番号 %j', (v, code) => {
    for (const path of [
      'date',
      'description.0',
      'amount.sources.1.column',
      'balance',
      'memo.parts.0.column',
    ]) {
      expectProblem(edit(positional(), path, v), path, code);
    }
  });

  test('列番号は 0 と列名の数 - 1 まで使える', () => {
    expectOk(edit(edit(positional(), 'date', 4), 'balance', 0));
  });

  test.each(['11 30', '1130 ', '\u3000', '11\u00a030'])(
    '科目コード %j は空白を含むので弾く',
    (v) => {
      expectProblem(edit(named(), 'accountCode', v), 'accountCode', 'whitespace_or_control');
    },
  );

  test.each(['{value}', '{value}回払い', '第{value}回', '$&{value}$1'])(
    'テンプレート %j は通す',
    (t) => {
      expectOk(edit(named(), 'memo.parts.1.template', t));
    },
  );

  test.each(['', '回払い', '{value}{value}', '{value}と{value}', '{Value}', '{ value }', '{value'])(
    'テンプレート %j は {value} がちょうど 1 回でないので弾く',
    (t) => {
      expectProblem(
        edit(named(), 'memo.parts.1.template', t),
        'memo.parts[1].template',
        'template_placeholder',
      );
    },
  );
});

describe('上限・下限（境界とその前後）', () => {
  // [説明, 作る関数(n), パス, 下限, 上限, 範囲外のコード]
  // テンプレートは {value} を含む 7 文字が実質の下限なので、下限側は template_placeholder の検査に任せる
  type Case = [
    string,
    (n: number) => unknown,
    string,
    number,
    number,
    DefinitionProblemCode,
    boolean?,
  ];
  const L = DEFINITION_LIMITS;
  const cases: Case[] = [
    [
      'displayName の文字数',
      (n) => edit(named(), 'displayName', text(n)),
      'displayName',
      1,
      L.displayNameMax,
      'length_out_of_range',
    ],
    [
      'accountCode の文字数',
      (n) => edit(named(), 'accountCode', 'A'.repeat(n)),
      'accountCode',
      1,
      L.accountCodeMax,
      'length_out_of_range',
    ],
    [
      '必須列名の文字数',
      (n) => edit(named(), 'header.requiredColumns', ['日付', text(n)]),
      'header.requiredColumns[1]',
      1,
      L.textMax,
      'length_out_of_range',
    ],
    [
      '列名（none）の文字数',
      (n) => edit(positional(), 'header.columnNames.4', text(n)),
      'header.columnNames[4]',
      1,
      L.textMax,
      'length_out_of_range',
    ],
    [
      '列名参照の文字数',
      (n) => edit(named(), 'description.0', text(n)),
      'description[0]',
      1,
      L.textMax,
      'length_out_of_range',
    ],
    [
      'emptyValues の文字数',
      (n) => edit(named(), 'emptyValues.0', text(n)),
      'emptyValues[0]',
      1,
      L.textMax,
      'length_out_of_range',
    ],
    [
      'exclude の文字数',
      (n) => edit(named(), 'memo.parts.0.exclude.0', text(n)),
      'memo.parts[0].exclude[0]',
      1,
      L.textMax,
      'length_out_of_range',
    ],
    [
      'containsAny の文字数',
      (n) => edit(named(), 'amount.inOnlyWhen.containsAny.0', text(n)),
      'amount.inOnlyWhen.containsAny[0]',
      1,
      L.textMax,
      'length_out_of_range',
    ],
    [
      'テンプレートの文字数',
      (n) => edit(named(), 'memo.parts.1.template', `{value}${text(n - 7)}`),
      'memo.parts[1].template',
      7,
      L.templateMax,
      'length_out_of_range',
      true,
    ],
    [
      '区切りの文字数',
      (n) => edit(named(), 'memo.separator', text(n)),
      'memo.separator',
      0,
      L.separatorMax,
      'length_out_of_range',
    ],
    [
      '必須列の数',
      (n) =>
        edit(
          named(),
          'header.requiredColumns',
          list(n, (i) => (i === 0 ? '日付' : `列${i}`)),
        ),
      'header.requiredColumns',
      1,
      L.requiredColumnsMax,
      'count_out_of_range',
    ],
    [
      'emptyValues の数',
      (n) =>
        edit(
          named(),
          'emptyValues',
          list(n, (i) => `空${i}`),
        ),
      'emptyValues',
      0,
      L.emptyValuesMax,
      'count_out_of_range',
    ],
    [
      'description の数',
      (n) =>
        edit(
          named(),
          'description',
          list(n, () => '摘要'),
        ),
      'description',
      1,
      L.descriptionMax,
      'count_out_of_range',
    ],
    [
      'sources の数',
      (n) =>
        edit(
          searchSigned(),
          'amount.sources',
          list(n, () => ({ column: '金額', defaultSide: 'credit' })),
        ),
      'amount.sources',
      1,
      L.sourcesMax,
      'count_out_of_range',
    ],
    [
      'メモの部品の数',
      (n) =>
        edit(
          named(),
          'memo.parts',
          list(n, () => ({ column: 'メモ', exclude: [] })),
        ),
      'memo.parts',
      0,
      L.memoPartsMax,
      'count_out_of_range',
    ],
    [
      'exclude の数',
      (n) =>
        edit(
          named(),
          'memo.parts.0.exclude',
          list(n, (i) => `除外${i}`),
        ),
      'memo.parts[0].exclude',
      0,
      L.excludeMax,
      'count_out_of_range',
    ],
    [
      'containsAny の数',
      (n) =>
        edit(
          named(),
          'amount.inOnlyWhen.containsAny',
          list(n, (i) => `語${i}`),
        ),
      'amount.inOnlyWhen.containsAny',
      1,
      L.containsAnyMax,
      'count_out_of_range',
    ],
    [
      'minColumns の値',
      (n) =>
        edit(
          edit(positional(), 'header.minColumns', n),
          'header.columnNames',
          list(L.columnsMax, (i) => `列${i}`),
        ),
      'header.minColumns',
      1,
      L.columnsMax,
      'number_out_of_range',
    ],
    [
      '列名（none）の数（minColumns = 1）',
      (n) =>
        edit(
          edit(
            edit(positional(), 'header.minColumns', 1),
            'header.columnNames',
            list(n, (i) => `列${i}`),
          ),
          'balance',
          REMOVE,
        ),
      'header.columnNames',
      1,
      L.columnsMax,
      'count_out_of_range',
    ],
  ];

  describe.each(cases)('%s', (_, make, path, min, max, code, noLower) => {
    const fixups = (n: number): unknown => {
      // 列名（none）の数を減らすと参照中の列番号が範囲外になるので、参照を 0 に寄せる
      if (path === 'header.columnNames') {
        let v = make(n);
        for (const p of [
          'date',
          'description.0',
          'amount.sources.0.column',
          'amount.sources.1.column',
          'memo.parts.0.column',
        ]) {
          v = edit(v, p, 0);
        }
        return v;
      }
      return make(n);
    };
    test.each([min, min + 1, max - 1, max].filter((n) => n >= 0))('%i は通す', (n) => {
      expectOk(fixups(n));
    });
    test.each([noLower ? -1 : min - 1, max + 1].filter((n) => n >= 0))('%i は弾く', (n) => {
      expectProblem(fixups(n), path, code);
    });
  });

  test('列名（none）の数は minColumns 以上', () => {
    const base = edit(positional(), 'header.minColumns', 5);
    expectOk(base);
    expectProblem(edit(base, 'header.minColumns', 6), 'header.columnNames', 'count_out_of_range');
  });
});

describe('表示を崩す文字', () => {
  const bad = ['\u0000', '\u0007', '\n', '\u007f', '\u200e', '\u202e', '\u2066'];
  const stringFields: [string, () => ParserDefinition, string][] = [
    ['displayName', named, 'displayName'],
    ['accountCode', named, 'accountCode'],
    ['header.requiredColumns.1', named, 'header.requiredColumns[1]'],
    ['header.columnNames.0', positional, 'header.columnNames[0]'],
    ['emptyValues.0', named, 'emptyValues[0]'],
    ['description.0', named, 'description[0]'],
    ['amount.outColumn', named, 'amount.outColumn'],
    ['amount.inColumn', named, 'amount.inColumn'],
    ['amount.inOnlyWhen.column', named, 'amount.inOnlyWhen.column'],
    ['amount.inOnlyWhen.containsAny.0', named, 'amount.inOnlyWhen.containsAny[0]'],
    ['amount.sources.0.column', searchSigned, 'amount.sources[0].column'],
    ['balance', named, 'balance'],
    ['memo.parts.0.column', named, 'memo.parts[0].column'],
    ['memo.parts.0.exclude.0', named, 'memo.parts[0].exclude[0]'],
    ['memo.parts.1.template', named, 'memo.parts[1].template'],
    ['memo.separator', named, 'memo.separator'],
  ];
  test.each(stringFields)('%s', (path, make, expected) => {
    for (const c of bad) {
      const original = edit(make(), 'schemaVersion', 1) as Node;
      const current = path.split('.').reduce<unknown>((n, k) => (n as Node)[k], original);
      const value = path === 'memo.parts.1.template' ? `{value}${c}` : `${String(current)}${c}`;
      expectProblem(edit(make(), path, value), expected, 'unsafe_chars');
    }
  });

  test('日付列名に入っていれば必須列側でも弾く', () => {
    const input = edit(
      edit(named(), 'header.requiredColumns.0', '日付\u202e'),
      'date',
      '日付\u202e',
    );
    expectProblem(input, 'header.requiredColumns[0]', 'unsafe_chars');
    expectProblem(input, 'date', 'unsafe_chars');
  });

  test.each([
    ['encoding', 'utf-8\u202e'],
    ['rowFilter', 'dateLike\u0000'],
    ['header.mode', 'firstRow\u200e'],
    ['amount.mode', 'split\u2066'],
    ['amount.precedence', 'outFirst\n'],
  ])('選択肢の項目 %s に入っていれば弾く', (path, v) => {
    expect(validateParserDefinition(edit(named(), path, v)).ok).toBe(false);
  });

  test('defaultSide に入っていれば弾く', () => {
    expectProblem(
      edit(searchSigned(), 'amount.sources.0.defaultSide', 'credit\u202e'),
      'amount.sources[0].defaultSide',
      'invalid_value',
    );
  });
});

describe('見えない文字と空白の並び', () => {
  const hex = (c: string) => c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0');
  const invisible = [
    '\u200b',
    '\u200d',
    '\u2028',
    '\u2029',
    '\ufeff',
    '\u00ad',
    '\u3164',
    '\u1160',
    '\uffa0',
    '\u034f',
    '\u2800',
    '\u061c',
  ];

  test.each(invisible.map((c) => [hex(c), c]))('表示名の U+%s は invisible_char で弾く', (_, c) => {
    expectProblem(edit(named(), 'displayName', `テスト${c}銀行`), 'displayName', 'invisible_char');
  });

  test.each([
    ['先頭の空白', ' テスト銀行'],
    ['末尾の空白', 'テスト銀行 '],
    ['末尾の全角空白', 'テスト銀行\u3000'],
    ['連続した空白', 'テスト  銀行'],
    ['空白と全角空白の連続', 'テスト \u3000銀行'],
  ])('表示名の%sは bad_spacing で弾く', (_, v) => {
    expectProblem(edit(named(), 'displayName', v), 'displayName', 'bad_spacing');
  });

  function codesAt(input: unknown, path: string): string[] {
    const r = validateParserDefinition(input);
    return r.ok ? [] : r.problems.filter((p) => p.path === path).map((p) => p.code);
  }

  test.each(['\u2028', '\u2029', '\ufeff'].map((c) => [hex(c), c]))(
    '表示名の先頭の U+%s は invisible_char だけを出し、bad_spacing は重ねない',
    (_, c) => {
      expect(codesAt(edit(named(), 'displayName', `${c}テスト銀行`), 'displayName')).toEqual([
        'invisible_char',
      ]);
    },
  );

  test.each(['\u2028', '\u2029', '\ufeff'].map((c) => [hex(c), c]))(
    '表示名の末尾と連続した U+%s は invisible_char だけを出す',
    (_, c) => {
      expect(codesAt(edit(named(), 'displayName', `テスト銀行${c}`), 'displayName')).toEqual([
        'invisible_char',
      ]);
      expect(codesAt(edit(named(), 'displayName', `テスト${c}${c}銀行`), 'displayName')).toEqual([
        'invisible_char',
      ]);
    },
  );

  test('見えない文字に本物の末尾の空白が重なれば、両方の問題を出す', () => {
    expect(codesAt(edit(named(), 'displayName', '\ufeffテスト銀行 '), 'displayName')).toEqual([
      'invisible_char',
      'bad_spacing',
    ]);
  });

  test.each(['\u2028', '\u2029', '\ufeff'].map((c) => [hex(c), c]))(
    '科目コードの U+%s は従来どおり whitespace_or_control で弾く',
    (_, c) => {
      expectProblem(
        edit(named(), 'accountCode', `11${c}30`),
        'accountCode',
        'whitespace_or_control',
      );
    },
  );

  test.each(['\u200b', '\u200d', '\u00ad'].map((c) => [hex(c), c]))(
    '科目コードの U+%s は invisible_char で弾く',
    (_, c) => {
      expectProblem(edit(named(), 'accountCode', `11${c}30`), 'accountCode', 'invisible_char');
    },
  );

  const columnFields: [string, () => ParserDefinition][] = [
    ['header.requiredColumns.1', named],
    ['header.columnNames.0', positional],
    ['date', named],
    ['description.0', named],
    ['amount.outColumn', named],
    ['amount.inColumn', named],
    ['amount.inOnlyWhen.column', named],
    ['amount.sources.0.column', searchSigned],
    ['balance', named],
    ['memo.parts.0.column', named],
  ];
  test.each(columnFields)(
    '列名・列の指定 %s の見えない文字は invisible_char で弾く',
    (path, make) => {
      for (const c of invisible) {
        expectProblem(edit(make(), path, `列${c}名`), path, 'invisible_char');
      }
    },
  );

  test('ヘッダーの形が決まらないときの列名の指定でも弾く', () => {
    const input = edit(edit(named(), 'header.mode', 'other'), 'description.0', '摘\u200b要');
    expectProblem(input, 'description.0', 'invisible_char');
  });

  const valueFields: [string, () => ParserDefinition, (c: string) => string][] = [
    ['emptyValues.0', named, (c) => `-${c}`],
    ['amount.inOnlyWhen.containsAny.0', named, (c) => `返${c}金`],
    ['memo.parts.0.exclude.0', named, (c) => `な${c}し`],
    ['memo.parts.1.template', named, (c) => `{value}${c}回`],
    ['memo.separator', named, (c) => ` ${c} `],
  ];
  test.each(valueFields)('値の欄 %s の見えない文字は従来どおり通す', (path, make, value) => {
    for (const c of invisible) {
      const definition = expectOk(edit(make(), path, value(c)));
      const saved = path.split('.').reduce<unknown>((n, k) => (n as Node)[k], definition);
      expect(saved).toBe(value(c));
    }
  });

  test.each([
    '三菱UFJ 銀行',
    'au PAY カード',
    'テスト\u3000銀行',
    '葛\u{E0100}飾',
    '☺\ufe0f カード',
  ])('表示名 %j は通す', (v) => {
    expect(expectOk(edit(named(), 'displayName', v)).displayName).toBe(v);
  });
});

describe('問題の一覧', () => {
  test('複数の問題をまとめて返す', () => {
    let input = edit(named(), 'displayName', '');
    input = edit(input, 'memo.separator', text(11));
    input = edit(input, 'extra', 1);
    expect(problems(input)).toEqual(
      expect.arrayContaining([
        { path: 'displayName', code: 'length_out_of_range' },
        { path: 'memo.separator', code: 'length_out_of_range' },
        { path: 'extra', code: 'unknown_key' },
      ]),
    );
  });
});
