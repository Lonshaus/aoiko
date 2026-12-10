import { describe, expect, test, vi } from 'vitest';
import { parseCsv } from '../../lib/csv';
import { definitionParser, parseWithDefinition } from './engine';
import type { ParserDefinition } from './types';

vi.mock('../../lib/csv', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/csv')>();
  return { ...actual, parseCsv: vi.fn(actual.parseCsv) };
});

function bank(overrides: Partial<ParserDefinition> = {}): ParserDefinition {
  return {
    schemaVersion: 1,
    displayName: 'テスト銀行',
    accountCode: '1130',
    encoding: 'utf-8',
    header: { mode: 'firstRow', requiredColumns: ['日付', '摘要', '出金', '入金'] },
    emptyValues: [],
    date: '日付',
    rowFilter: 'dateNotEmpty',
    description: ['摘要'],
    amount: { mode: 'split', outColumn: '出金', inColumn: '入金', precedence: 'exclusive' },
    memo: { parts: [], separator: ' / ' },
    ...overrides,
  };
}

function card(overrides: Partial<ParserDefinition> = {}): ParserDefinition {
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
    amount: { mode: 'signed', sources: [{ column: '金額', defaultSide: 'credit' }] },
    memo: { parts: [], separator: ' / ' },
    ...overrides,
  };
}

function positional(overrides: Partial<ParserDefinition> = {}): ParserDefinition {
  return {
    schemaVersion: 1,
    displayName: '位置カード',
    accountCode: '2120',
    encoding: 'shift_jis',
    header: {
      mode: 'none',
      columnNames: ['日', '店', '額', '区分'],
      minColumns: 3,
      firstRowMustNotBeDate: true,
    },
    emptyValues: [],
    date: 0,
    rowFilter: 'dateLike',
    description: [1],
    amount: { mode: 'signed', sources: [{ column: 2, defaultSide: 'credit' }] },
    memo: { parts: [], separator: ' / ' },
    ...overrides,
  };
}

const parse = (def: ParserDefinition, text: string) => parseWithDefinition(def, text);
const missing = (def: ParserDefinition, text: string) =>
  definitionParser('x', def).parseWithReport!(text).missingColumns;

describe('definitionParser', () => {
  test('名前・表示名・科目・文字コードを定義から取る', () => {
    const p = definitionParser('test-bank', bank());
    expect(p.name).toBe('test-bank');
    expect(p.displayName).toBe('テスト銀行');
    expect(p.accountCode).toBe('1130');
    expect(p.encoding).toBe('utf-8');
    expect(p.parse('日付,摘要,出金,入金\n2026/05/01,店,100,')).toHaveLength(1);
  });
});

describe('ヘッダー：1 行目', () => {
  test('2 行未満はヘッダーを確かめずに空配列', () => {
    expect(parse(bank(), '')).toEqual([]);
    expect(parse(bank(), 'まったく別の行')).toEqual([]);
  });

  test('必須の列がそろった 1 行だけならデータの無いヘッダーで、取引は 0 件', () => {
    const def = bank({ header: { mode: 'firstRow', requiredColumns: ['日付', '出金', '入金'] } });
    const report = definitionParser('x', def).parseWithReport!('日付,出金,入金\n');
    expect(report.transactions).toEqual([]);
    expect(report.missingColumns).toEqual(['摘要']);
  });

  test('必須の列が 1 行に 1 つでも欠けていれば従来どおり空の結果で、列も挙げない', () => {
    const report = definitionParser('x', bank()).parseWithReport!('日付,出金,入金');
    expect(report).toEqual({ transactions: [], missingColumns: [] });
  });

  test('ヘッダーだけの CSV でも、使う列がすべてあれば通知する列は無い', () => {
    const report = definitionParser('x', bank()).parseWithReport!('日付,摘要,出金,入金');
    expect(report).toEqual({ transactions: [], missingColumns: [] });
  });

  test('必須列がすべてあれば読める（列の順番は問わない）', () => {
    const r = parse(bank(), '入金,出金,日付,摘要,その他\n,500,2026/05/01,店,x');
    expect(r).toEqual([
      {
        date: '2026-05-01',
        description: '店',
        amount: '500',
        side: 'credit',
        rawRow: { 入金: '', 出金: '500', 日付: '2026/05/01', 摘要: '店', その他: 'x' },
      },
    ]);
  });

  test('欠けている必須列を定義の順に並べて投げる', () => {
    expect(() => parse(bank(), '日付\n2026/05/01')).toThrow(
      'テスト銀行 の CSV ヘッダー形式と一致しません（不足列：摘要, 出金, 入金）',
    );
  });

  test('ヘッダーの列名は前後の空白も区別する', () => {
    expect(() => parse(bank(), '日付, 摘要 ,出金,入金\n2026/05/01,店,1,')).toThrow(
      '（不足列：摘要）',
    );
  });

  test('同名の列が複数あれば最初の列を読む', () => {
    const r = parse(bank(), '日付,摘要,出金,入金,日付\n2026/05/01,店,1,,2026/12/31');
    expect(r[0]?.date).toBe('2026-05-01');
  });
});

describe('ヘッダー：探索', () => {
  const header = '利用日,利用先,金額,区分';

  test('先頭の情報行を飛ばしてヘッダー行を見つける', () => {
    const r = parse(card(), `カード名,テスト\n\n,\n${header}\n2026/05/01,店,100,1回`);
    expect(r).toHaveLength(1);
    expect(r[0]?.rawRow).toEqual({ 利用日: '2026/05/01', 利用先: '店', 金額: '100', 区分: '1回' });
  });

  test('ヘッダー行は 30 行目（0 始まり 29）まで探し、それより後は見ない', () => {
    const lead = (k: number) => Array.from({ length: k }, (_, i) => `情報${i}`).join('\n');
    expect(parse(card(), `${lead(29)}\n${header}\n2026/05/01,店,1,`)).toHaveLength(1);
    expect(() => parse(card(), `${lead(30)}\n${header}\n2026/05/01,店,1,`)).toThrow(
      '（不足列：利用日, 利用先, 金額）',
    );
  });

  test('見つからないときの不足列は 1 行目と突き合わせる', () => {
    expect(() => parse(card(), '利用日,金額\n2026/05/01,1')).toThrow('（不足列：利用先）');
    expect(() => parse(card(), '')).toThrow('（不足列：利用日, 利用先, 金額）');
  });

  test('空白付きの列名で見つかったヘッダー行は、完全一致しない列を不足として投げる', () => {
    expect(() => parse(card(), `情報\n 利用日 ,利用先,金額\n2026/05/01,店,1`)).toThrow(
      '（不足列：利用日）',
    );
  });

  test('ヘッダーだけなら空配列', () => {
    expect(parse(card(), header)).toEqual([]);
  });
});

describe('ヘッダーなし（位置で読む）', () => {
  test('1 行目の会員情報を読み飛ばし、列名で rawRow を作る', () => {
    const r = parse(positional(), '氏名,番号\n2026/04/01,店,1000,1\n,,,合計');
    expect(r).toEqual([
      {
        date: '2026-04-01',
        description: '店',
        amount: '1000',
        side: 'credit',
        rawRow: { 日: '2026/04/01', 店: '店', 額: '1000', 区分: '1' },
      },
    ]);
  });

  test('最初の空でない行が日付なら別形式として投げる', () => {
    expect(() => parse(positional(), ',,\n 2026/04/01 ,店,1')).toThrow(
      '位置カード の CSV 形式と一致しません（最初の行が日付です）',
    );
  });

  test('firstRowMustNotBeDate が false なら先頭の日付行も読む', () => {
    const def = positional({
      header: {
        mode: 'none',
        columnNames: ['日', '店', '額'],
        minColumns: 3,
        firstRowMustNotBeDate: false,
      },
    });
    expect(parse(def, '2026/04/01,店,1')).toHaveLength(1);
  });

  test('日付の行の列数が minColumns 未満なら金額を読む前に投げる', () => {
    expect(() => parse(positional(), '氏名\n2026/04/01,店')).toThrow(
      '位置カード の CSV 形式と一致しません（列数が不足しています）',
    );
    expect(parse(positional(), '氏名\n合計,店')).toEqual([]);
  });

  test('空のファイルは空配列', () => {
    expect(parse(positional(), '')).toEqual([]);
  });
});

describe('行の絞り込み', () => {
  test('dateNotEmpty は日付が空の行だけ飛ばし、読めない日付は投げる', () => {
    const def = bank();
    expect(parse(def, '日付,摘要,出金,入金\n,店,1,\n2026/05/01,店,2,')).toHaveLength(1);
    expect(() => parse(def, '日付,摘要,出金,入金\n合計,店,1,')).toThrow(/日付形式/);
    expect(() => parse(def, '日付,摘要,出金,入金\n2026/13/01,店,1,')).toThrow(/範囲/);
  });

  test('dateLike は日付らしくない行を飛ばす', () => {
    const r = parse(card(), '利用日,利用先,金額\n合計,店,1\n2026年5月1日,店,2');
    expect(r).toHaveLength(1);
    expect(r[0]?.date).toBe('2026-05-01');
  });

  test('金額の無い行は日付を読む前に飛ばす', () => {
    expect(parse(bank(), '日付,摘要,出金,入金\n2026/99/99,店,,')).toEqual([]);
  });
});

describe('金額：符号付き', () => {
  test('負数は絶対値にして側を反転する', () => {
    const r = parse(card(), '利用日,利用先,金額\n2026/05/01,店,"-1,000"\n2026/05/02,店,▲ 50');
    expect(r.map((t) => [t.amount, t.side])).toEqual([
      ['1000', 'debit'],
      ['50', 'debit'],
    ]);
  });

  test('最初に空でない列を使い、すべて空なら飛ばす', () => {
    const def = card({
      header: { mode: 'search', requiredColumns: ['利用日', '利用先', '金額', '払戻'] },
      amount: {
        mode: 'signed',
        sources: [
          { column: '金額', defaultSide: 'credit' },
          { column: '払戻', defaultSide: 'debit' },
        ],
      },
    });
    const r = parse(
      def,
      '利用日,利用先,金額,払戻\n2026/05/01,a,100,\n2026/05/02,b,,30\n2026/05/03,c,,\n2026/05/04,d,5,9',
    );
    expect(r.map((t) => [t.description, t.amount, t.side])).toEqual([
      ['a', '100', 'credit'],
      ['b', '30', 'debit'],
      ['d', '5', 'credit'],
    ]);
  });

  test('カンマだけの金額は空の金額として行に残す（後段の金額検査が指摘する）', () => {
    const r = parse(card(), '利用日,利用先,金額\n2026/05/01,店,","');
    expect(r).toEqual([
      {
        date: '2026-05-01',
        description: '店',
        amount: '',
        side: 'credit',
        rawRow: { 利用日: '2026/05/01', 利用先: '店', 金額: ',' },
      },
    ]);
  });
});

describe('金額：出金列と入金列', () => {
  const head = '日付,摘要,出金,入金,内容';

  test('exclusive は片方だけ入っている行を読み、両方・どちらも空は飛ばす', () => {
    const r = parse(
      bank(),
      `${head}\n2026/05/01,a,"1,000",,\n2026/05/02,b,,200,\n2026/05/03,c,1,2,\n2026/05/04,d,,,`,
    );
    expect(r.map((t) => [t.description, t.amount, t.side])).toEqual([
      ['a', '1000', 'credit'],
      ['b', '200', 'debit'],
    ]);
  });

  test('符号は解釈しない', () => {
    const r = parse(bank(), `${head}\n2026/05/01,a,-100,,`);
    expect(r[0]?.amount).toBe('-100');
  });

  test('outFirst は出金を優先し、条件が無ければ入金も読む', () => {
    const def = bank({
      amount: { mode: 'split', outColumn: '出金', inColumn: '入金', precedence: 'outFirst' },
    });
    const r = parse(def, `${head}\n2026/05/01,a,100,200,\n2026/05/02,b,,200,`);
    expect(r.map((t) => [t.amount, t.side])).toEqual([
      ['100', 'credit'],
      ['200', 'debit'],
    ]);
  });

  test('outFirst + inOnlyWhen は条件列にキーワードを含む入金だけ読む', () => {
    const def = bank({
      amount: {
        mode: 'split',
        outColumn: '出金',
        inColumn: '入金',
        precedence: 'outFirst',
        inOnlyWhen: { column: '内容', containsAny: ['返金', 'キャンセル'] },
      },
    });
    const r = parse(
      def,
      `${head}\n2026/05/01,a,,100,一部返金\n2026/05/02,b,,200,ポイント\n2026/05/03,c,,300,\n2026/05/04,d,,400,キャンセル`,
    );
    expect(r.map((t) => t.description)).toEqual(['a', 'd']);
    expect(r.map((t) => t.side)).toEqual(['debit', 'debit']);
  });

  test('条件列がヘッダーに無ければ入金は読まない', () => {
    const def = bank({
      amount: {
        mode: 'split',
        outColumn: '出金',
        inColumn: '入金',
        precedence: 'outFirst',
        inOnlyWhen: { column: '内容', containsAny: ['返金'] },
      },
    });
    expect(parse(def, '日付,摘要,出金,入金\n2026/05/01,a,,100')).toEqual([]);
  });
});

describe('セルの読み方', () => {
  test('前後の空白を除き、emptyValues と等しいセルは空として扱う', () => {
    const def = bank({
      emptyValues: ['-', 'なし'],
      amount: { mode: 'split', outColumn: '出金', inColumn: '入金', precedence: 'outFirst' },
      memo: { parts: [{ column: 'メモ', exclude: [] }], separator: ' / ' },
    });
    const r = parse(def, '日付,摘要,出金,入金,メモ\n 2026/05/01 , 店 , - ,300, なし \n-,店,1,,');
    expect(r).toEqual([
      {
        date: '2026-05-01',
        description: '店',
        amount: '300',
        side: 'debit',
        rawRow: { 日付: ' 2026/05/01 ', 摘要: ' 店 ', 出金: ' - ', 入金: '300', メモ: ' なし ' },
      },
    ]);
  });

  test('列数が足りない行の欠けたセルは空', () => {
    const r = parse(bank({ balance: '残高' }), '日付,摘要,出金,入金,残高\n2026/05/01,店,100');
    expect(r[0]).toEqual({
      date: '2026-05-01',
      description: '店',
      amount: '100',
      side: 'credit',
      rawRow: { 日付: '2026/05/01', 摘要: '店', 出金: '100', 入金: '', 残高: '' },
    });
  });

  test('必須でない列がヘッダーに無ければ空として読む', () => {
    const def = bank({ description: ['詳細', '摘要'], balance: '残高' });
    const r = parse(def, '日付,摘要,出金,入金\n2026/05/01,店,100,');
    expect(r[0]?.description).toBe('店');
    expect(r[0]).not.toHaveProperty('balance');
  });

  test('BOM・CRLF・CR を扱う', () => {
    expect(
      parse(bank(), '\ufeff日付,摘要,出金,入金\r\n2026/05/01,a,1,\r2026/05/02,b,,2\r\n'),
    ).toHaveLength(2);
  });
});

describe('摘要・残高・メモ', () => {
  test('摘要は最初に空でない列、すべて空なら空文字', () => {
    const def = bank({ description: ['詳細', '摘要'] });
    const r = parse(
      def,
      '日付,摘要,詳細,出金,入金\n2026/05/01,振込,カ）エー,1,\n2026/05/02,振込,,1,\n2026/05/03,,,1,',
    );
    expect(r.map((t) => t.description)).toEqual(['カ）エー', '振込', '']);
  });

  test('残高は空でなければカンマを除いて入れ、カンマだけでも空文字として残す', () => {
    const def = bank({ balance: '残高' });
    const r = parse(
      def,
      '日付,摘要,出金,入金,残高\n2026/05/01,a,1,,"1,234"\n2026/05/02,b,1,,","\n2026/05/03,c,1,,',
    );
    expect(r[0]?.balance).toBe('1234');
    expect(r[1]?.balance).toBe('');
    expect(r[2]).not.toHaveProperty('balance');
  });

  test('メモは除外値と空を除いてつなぎ、何も無ければ付けない', () => {
    const def = card({
      header: { mode: 'search', requiredColumns: ['利用日', '利用先', '金額'] },
      memo: {
        parts: [
          { column: '利用者', exclude: ['本人'] },
          { column: '回数', exclude: ['1', '１'], template: '{value}回払い' },
        ],
        separator: '｜',
      },
    });
    const r = parse(
      def,
      '利用日,利用先,金額,利用者,回数\n2026/05/01,a,1,家族,3\n2026/05/02,b,1, 本人 ,　１\n2026/05/03,c,1,,12\n2026/05/04,d,1,本人様,',
    );
    expect(r.map((t) => t.memo)).toEqual(['家族｜3回払い', undefined, '12回払い', '本人様']);
    expect(r[1]).not.toHaveProperty('memo');
  });

  test('テンプレートは置換パターンを解釈せず、セルの文字をそのまま埋め込む', () => {
    const def = card({
      memo: { parts: [{ column: '回数', exclude: [], template: '{value}回目' }], separator: ' / ' },
    });
    const cells = ['$&', '$`', "$'", '$$', '$1', '{value}'];
    const text = ['利用日,利用先,金額,回数', ...cells.map((c) => `2026/05/01,店,1,${c}`)].join(
      '\n',
    );
    expect(parse(def, text).map((t) => t.memo)).toEqual(cells.map((c) => `${c}回目`));
  });

  test('区切りが空文字ならそのまま連結する', () => {
    const def = card({
      memo: {
        parts: [
          { column: '利用者', exclude: [] },
          { column: '回数', exclude: [] },
        ],
        separator: '',
      },
    });
    expect(parse(def, '利用日,利用先,金額,利用者,回数\n2026/05/01,a,1,家族,3')[0]?.memo).toBe(
      '家族3',
    );
  });
});

describe('列名が Object.prototype のプロパティ名でも扱える', () => {
  test.each(['__proto__', 'constructor', 'toString', 'hasOwnProperty'])('%s', (name) => {
    const def = bank({
      header: { mode: 'firstRow', requiredColumns: ['日付', name, '出金', '入金'] },
      description: [name],
      memo: { parts: [{ column: name, exclude: [] }], separator: ' / ' },
    });
    const r = parse(def, `日付,${name},出金,入金\n2026/05/01,店名,100,`);
    expect(r).toHaveLength(1);
    expect(r[0]?.description).toBe('店名');
    expect(r[0]?.memo).toBe('店名');
    expect(Object.getPrototypeOf(r[0]?.rawRow)).toBe(Object.prototype);
    expect(() => parse(def, '日付,出金,入金\n2026/05/01,1,')).toThrow(`（不足列：${name}）`);
  });

  test('科目コードが __proto__ 等でもそのまま返す', () => {
    for (const code of ['__proto__', 'constructor', 'toString']) {
      expect(definitionParser('x', bank({ accountCode: code })).accountCode).toBe(code);
    }
  });
});

describe('ヘッダーに無い列名（parseWithReport）', () => {
  const head = '日付,摘要,出金,入金';

  test.each([
    ['摘要', bank({ description: ['詳細', '摘要'] }), ['詳細']],
    [
      '金額の列（符号付き）',
      card({
        amount: {
          mode: 'signed',
          sources: [
            { column: '金額', defaultSide: 'credit' },
            { column: '払戻', defaultSide: 'debit' },
          ],
        },
      }),
      ['払戻'],
    ],
    [
      '出金の列',
      bank({
        header: { mode: 'firstRow', requiredColumns: ['日付', '摘要'] },
        amount: { mode: 'split', outColumn: '支払', inColumn: '入金', precedence: 'exclusive' },
      }),
      ['支払'],
    ],
    [
      '入金の列',
      bank({
        header: { mode: 'firstRow', requiredColumns: ['日付', '摘要'] },
        amount: { mode: 'split', outColumn: '出金', inColumn: '預入', precedence: 'exclusive' },
      }),
      ['預入'],
    ],
    [
      '入金の条件の列',
      bank({
        amount: {
          mode: 'split',
          outColumn: '出金',
          inColumn: '入金',
          precedence: 'outFirst',
          inOnlyWhen: { column: '内容', containsAny: ['返金'] },
        },
      }),
      ['内容'],
    ],
  ])('%s が無ければ挙げる', (_, def, expected) => {
    const text =
      def.header.mode === 'search'
        ? '利用日,利用先,金額\n2026/05/01,店,1'
        : `${head}\n2026/05/01,店,1,`;
    expect(missing(def, text)).toEqual(expected);
  });

  test('同じ列名は 1 回だけ挙げ、定義の順に並べる', () => {
    const def = bank({
      header: { mode: 'firstRow', requiredColumns: ['日付'] },
      description: ['詳細', '摘要'],
      amount: {
        mode: 'split',
        outColumn: '詳細',
        inColumn: '入金',
        precedence: 'outFirst',
        inOnlyWhen: { column: '摘要', containsAny: ['返金'] },
      },
    });
    expect(missing(def, '日付,入金\n2026/05/01,1')).toEqual(['詳細', '摘要']);
  });

  test('メモと残高の列は無くても挙げない', () => {
    const def = bank({
      balance: '残高',
      memo: { parts: [{ column: 'メモ', exclude: [] }], separator: ' / ' },
    });
    expect(missing(def, `${head}\n2026/05/01,店,1,`)).toEqual([]);
  });

  test('すべてあれば空配列', () => {
    expect(missing(bank(), `${head}\n2026/05/01,店,1,`)).toEqual([]);
  });

  test('ヘッダーの無い形式は空配列', () => {
    expect(missing(positional(), '氏名\n2026/04/01,店,1000')).toEqual([]);
  });

  test('ヘッダーを決められないときは空配列', () => {
    const def = bank({
      header: { mode: 'firstRow', requiredColumns: ['日付'] },
      description: ['詳細'],
    });
    expect(missing(def, '')).toEqual([]);
    expect(missing(def, '別の列')).toEqual([]);
  });

  test('必須の列がそろった 1 行だけのときは、データの無いヘッダーとして足りない列を挙げる', () => {
    const def = bank({
      header: { mode: 'firstRow', requiredColumns: ['日付'] },
      description: ['詳細'],
    });
    expect(missing(def, '日付')).toEqual(['詳細', '出金', '入金']);
  });

  test('必須の列が無ければ parse と同じエラーを投げる', () => {
    const text = '日付\n2026/05/01';
    const parser = definitionParser('x', bank());
    expect(() => parser.parseWithReport!(text)).toThrow(/摘要/);
    expect(() => parser.parse(text)).toThrow(/摘要/);
  });

  describe('1 回の解析で足りる', () => {
    const text = '日付,摘要,出金,入金\n2026/05/01,店,100,\n2026/05/02,店,,200';

    test('parseWithReport は CSV を 1 回だけ読み、parse と同じ取引を返す', () => {
      const def = bank({ description: ['詳細', '摘要'] });
      const parser = definitionParser('x', def);
      const expected = parser.parse(text);

      vi.mocked(parseCsv).mockClear();
      const report = parser.parseWithReport!(text);

      expect(vi.mocked(parseCsv)).toHaveBeenCalledTimes(1);
      expect(report.transactions).toEqual(expected);
      expect(report.missingColumns).toEqual(['詳細']);
    });

    test('ヘッダーの無い形式でも 1 回', () => {
      const parser = definitionParser('x', positional());
      vi.mocked(parseCsv).mockClear();

      const report = parser.parseWithReport!('氏名\n2026/04/01,店,1000');

      expect(vi.mocked(parseCsv)).toHaveBeenCalledTimes(1);
      expect(report.transactions).toHaveLength(1);
      expect(report.missingColumns).toEqual([]);
    });
  });
});
