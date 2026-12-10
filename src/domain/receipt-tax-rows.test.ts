import { describe, expect, test } from 'vitest';
import {
  buildAmountsByRate,
  extractAmountsByRate,
  initialTaxRows,
  taxRowsError,
  taxRowsToDebitLines,
} from './receipt-tax-rows';
import { elapsedMs, TIME_LIMIT_MS } from './regex-differential.test-helper';

describe('buildAmountsByRate', () => {
  test('合計と一致する 2 税率を採る', () => {
    const entries = [
      { rate: 0.08, amount: '540' },
      { rate: 0.1, amount: '1100' },
    ];
    expect(buildAmountsByRate(entries, '1640')).toEqual(entries);
  });

  test('1 税率だけで合計と一致するなら採る', () => {
    expect(buildAmountsByRate([{ rate: 0.1, amount: '980' }], '980')).toEqual([
      { rate: 0.1, amount: '980' },
    ]);
  });

  test('合計と合わなければ落とす', () => {
    expect(
      buildAmountsByRate(
        [
          { rate: 0.08, amount: '500' },
          { rate: 0.1, amount: '1000' },
        ],
        '1640',
      ),
    ).toBeUndefined();
  });

  test('税率が重複していれば落とす', () => {
    expect(
      buildAmountsByRate(
        [
          { rate: 0.1, amount: '50' },
          { rate: 0.1, amount: '50' },
        ],
        '100',
      ),
    ).toBeUndefined();
  });

  test('10% と 8% 以外の税率は落とす', () => {
    expect(buildAmountsByRate([{ rate: 0.05, amount: '100' }], '100')).toBeUndefined();
    expect(buildAmountsByRate([{ rate: 0, amount: '100' }], '100')).toBeUndefined();
  });

  test('整数でない金額は落とす', () => {
    expect(buildAmountsByRate([{ rate: 0.1, amount: '12.5' }], '12')).toBeUndefined();
    expect(buildAmountsByRate([{ rate: 0.1, amount: '' }], '0')).toBeUndefined();
    expect(buildAmountsByRate([{ rate: 0.1, amount: 100 }], '100')).toBeUndefined();
  });

  test('負数やカンマ付きの合計は落とす', () => {
    expect(buildAmountsByRate([{ rate: 0.1, amount: '500' }], '-500')).toBeUndefined();
    expect(buildAmountsByRate([{ rate: 0.1, amount: '1640' }], '1,640')).toBeUndefined();
    expect(buildAmountsByRate([{ rate: 0.1, amount: '-500' }], '-500')).toBeUndefined();
  });

  test('空の配列は落とす', () => {
    expect(buildAmountsByRate([], '0')).toBeUndefined();
  });
});

describe('initialTaxRows', () => {
  test('税率ごとの金額は 10% を先に並べる', () => {
    expect(
      initialTaxRows({
        totalAmount: '1640',
        amountsByRate: [
          { rate: 0.08, amount: '540' },
          { rate: 0.1, amount: '1100' },
        ],
      }),
    ).toEqual([
      { rate: 0.1, amount: '1100' },
      { rate: 0.08, amount: '540' },
    ]);
  });

  test.each([
    [undefined, 0],
    [0.1, 0.1],
    [0.08, 0.08],
    [0, 0],
    [0.05, 0.05],
  ])('税率別の金額が無いとき、抽出した税率 %s をそのまま 1 行にする', (taxRate, rate) => {
    const extracted =
      taxRate === undefined ? { totalAmount: '980' } : { totalAmount: '980', taxRate };
    expect(initialTaxRows(extracted)).toEqual([{ rate, amount: '980' }]);
  });

  test('合計が整数でなければ金額は空にする', () => {
    expect(initialTaxRows({ totalAmount: '-500' })).toEqual([{ rate: 0, amount: '' }]);
    expect(initialTaxRows({ totalAmount: '1,640' })).toEqual([{ rate: 0, amount: '' }]);
    expect(initialTaxRows({ totalAmount: '' })).toEqual([{ rate: 0, amount: '' }]);
  });
});

describe('taxRowsError', () => {
  const valid = [
    { rate: 0.1, amount: '1100' },
    { rate: 0.08, amount: '540' },
  ];

  test.each(['1,640', '-500', ''])('合計が「%s」のときは行が整数なら何も言わない', (total) => {
    expect(taxRowsError(valid, total)).toBe('');
  });

  test('合計と一致する行は問題なし', () => {
    expect(taxRowsError(valid, '1640')).toBe('');
  });

  test('空の行・整数でない行は invalid', () => {
    expect(taxRowsError([{ rate: 0.1, amount: '' }], '100')).toBe('receipt_tax_rows_invalid');
    expect(taxRowsError([{ rate: 0.1, amount: '12.5' }], '100')).toBe('receipt_tax_rows_invalid');
    expect(taxRowsError([{ rate: 0.1, amount: '-1' }], '100')).toBe('receipt_tax_rows_invalid');
  });

  test('同じ税率が重なれば duplicate', () => {
    expect(
      taxRowsError(
        [
          { rate: 0.1, amount: '1000' },
          { rate: 0.1, amount: '640' },
        ],
        '1640',
      ),
    ).toBe('receipt_tax_rows_duplicate');
  });

  test('合計と合わなければ mismatch', () => {
    expect(taxRowsError([{ rate: 0.1, amount: '1000' }], '1640')).toBe('receipt_tax_rows_mismatch');
  });
});

describe('taxRowsToDebitLines', () => {
  const options = { entryId: 'e1', accountCode: '5910', invoiceCompliant: true };

  test('行ごとに借方の仕訳行を作る', () => {
    const lines = taxRowsToDebitLines(
      [
        { rate: 0.1, amount: '1100' },
        { rate: 0.08, amount: '540' },
      ],
      options,
    );
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({
      entryId: 'e1',
      side: 'debit',
      accountCode: '5910',
      amount: '1100',
      amountIndexed: '00000000001100.00',
      taxRate: 0.1,
      taxIncluded: true,
      invoiceCompliant: true,
    });
    expect(lines[1]).toMatchObject({ amount: '540', taxRate: 0.08, invoiceCompliant: true });
    expect(lines[0]?.id).not.toBe(lines[1]?.id);
  });

  test('金額 0 の行は落とす', () => {
    const lines = taxRowsToDebitLines(
      [
        { rate: 0.1, amount: '980' },
        { rate: 0.08, amount: '0' },
      ],
      options,
    );
    expect(lines.map((l) => [l.amount, l.taxRate])).toEqual([['980', 0.1]]);
  });

  test('全行が 0 なら 0 円の 1 行を残す', () => {
    const lines = taxRowsToDebitLines(
      [
        { rate: 0, amount: '0' },
        { rate: 0.08, amount: '0' },
      ],
      { ...options, invoiceCompliant: false },
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ amount: '0', taxRate: 0, invoiceCompliant: false });
  });
});

describe('extractAmountsByRate', () => {
  const reduced = { rate: 0.08, amount: '540' };
  const standard = { rate: 0.1, amount: '1100' };
  const forms: [string, string[]][] = [
    ['8%対象 ¥X', ['8%対象 ¥540', '10%対象 ¥1,100']],
    ['(8%対象 ¥X 内消費税 ¥T)', ['(8%対象 ¥540 内消費税 ¥40)', '(10%対象 ¥1,100 内消費税 ¥100)']],
    ['8%対象 ¥X 税 ¥T', ['8%対象 ¥540 税 ¥40', '10%対象 ¥1,100 税 ¥100']],
    [
      '8%対象 ¥X と別行の 8%消費税 ¥T',
      ['8%対象 ¥540', '8%消費税 ¥40', '10%対象 ¥1,100', '10%消費税 ¥100'],
    ],
    ['軽減税率対象 ¥X / 標準税率対象 ¥X', ['軽減税率対象 ¥540', '標準税率対象 ¥1,100']],
    ['(税率8%対象 ¥X)', ['(税率8%対象 ¥540)', '(税率10%対象 ¥1,100)']],
  ];

  test.each(forms)('税込の行 %s から税率ごとの金額を読む', (_, rows) => {
    const lines = ['テスト商店', 'パン 軽 ¥540', '文具 ¥1,100', '合計 ¥1,640', ...rows];
    expect(extractAmountsByRate(lines, '1640')).toEqual([reduced, standard]);
  });

  test.each([
    ['8%対象 ¥X', ['8%対象 ¥500', '10%対象 ¥1,000']],
    ['(8%対象 ¥X 消費税 ¥T)', ['(8%対象 ¥500 消費税 ¥40)', '(10%対象 ¥1,000 消費税 ¥100)']],
    ['8%対象 ¥X 税 ¥T', ['8%対象 ¥500 税 ¥40', '10%対象 ¥1,000 税 ¥100']],
    ['軽減税率対象 ¥X', ['軽減税率対象 ¥500', '標準税率対象 ¥1,000']],
    ['(税率8%対象 ¥X)', ['(税率8%対象 ¥500)', '(税率10%対象 ¥1,000)']],
  ])('税抜の行 %s は合計と合わないので読まない', (_, rows) => {
    expect(extractAmountsByRate(['合計 ¥1,640', ...rows], '1640')).toBeUndefined();
  });

  test('税率の行が 1 つ無いと合計に届かないので読まない', () => {
    expect(extractAmountsByRate(['合計 ¥1,640', '8%対象 ¥540'], '1640')).toBeUndefined();
    expect(extractAmountsByRate(['合計 ¥1,640', '10%対象 ¥1,100'], '1640')).toBeUndefined();
  });

  test('1 つの税率だけの領収書は、その税率の金額が合計と一致すれば読む', () => {
    expect(extractAmountsByRate(['合計 ¥1,100', '10%対象 ¥1,100'], '1100')).toEqual([standard]);
  });

  test.each(['※印は軽減税率(8%)対象商品', '軽減税率8%対象 2点', '*は軽減税率対象'])(
    '税率を名指す注意書き「%s」は金額として読まない',
    (note) => {
      expect(
        extractAmountsByRate([note, '8%対象 ¥540', '10%対象 ¥1,100', '合計 ¥1,640'], '1640'),
      ).toEqual([reduced, standard]);
    },
  );

  test('両方の税率を名指す行があれば読まない', () => {
    expect(
      extractAmountsByRate(['8%・10%対象 ¥1,640', '8%対象 ¥540', '10%対象 ¥1,100'], '1640'),
    ).toBeUndefined();
  });

  test('合計になる組が 2 つあれば読まない', () => {
    expect(
      extractAmountsByRate(
        ['8%対象 ¥540', '8%対象 ¥600', '10%対象 ¥1,100', '10%対象 ¥1,040'],
        '1640',
      ),
    ).toBeUndefined();
  });

  test('行の金額は最大のものだけを候補にする', () => {
    expect(extractAmountsByRate(['(8%対象 ¥1,080 内消費税 ¥80)'], '530')).toBeUndefined();
    expect(extractAmountsByRate(['(8%対象 ¥1,080 内消費税 ¥80)'], '1080')).toEqual([
      { rate: 0.08, amount: '1080' },
    ]);
    expect(extractAmountsByRate(['(8%対象 ¥1,080 内消費税 ¥80)'], '1000')).toBeUndefined();
  });

  test('合計が整数でなければ読まない', () => {
    expect(extractAmountsByRate(['10%対象 ¥1,100'], '1,100')).toBeUndefined();
    expect(extractAmountsByRate(['10%対象 ¥1,100'], '')).toBeUndefined();
  });

  test.each([
    ['Tesseract の区切り（カンマと空白）', ['8%対象 \\540', '10%対象 \\1, 100']],
    ['Tesseract の区切り（ピリオド）', ['8%対象 \\540', '10%対象 \\1.100']],
    ['Vision の全角読点', ['8%対象 ¥540', '10%対象 ￥1、100']],
    ['Vision の全角カンマ', ['8%対象 ￥540', '10%対象 ¥1，100']],
    ['円の表記', ['8%対象 540円', '10%対象 1,100円']],
    ['全角数字', ['８%対象 ¥５４０', '10%対象 ¥1,100']],
  ])('%s でも読む', (_, rows) => {
    expect(extractAmountsByRate(rows, '1640')).toEqual([reduced, standard]);
  });
});

describe('extractAmountsByRate：長すぎる行', () => {
  const standardLine = (length: number): string =>
    '10%対象' + ' '.repeat(length - '10%対象¥1,100'.length) + '¥1,100';

  test('上限ちょうどの行は読み、1 文字超えた行があれば返さない', () => {
    expect(standardLine(257)).toHaveLength(257);
    expect(extractAmountsByRate(['8%対象 ¥540', standardLine(256)], '1640')).toEqual([
      { rate: 0.08, amount: '540' },
      { rate: 0.1, amount: '1100' },
    ]);
    expect(extractAmountsByRate(['8%対象 ¥540', standardLine(257)], '1640')).toBeUndefined();
    expect(
      extractAmountsByRate(['8%対象 ¥540', '10%対象 ¥1,100', 'ア'.repeat(257)], '1640'),
    ).toBeUndefined();
  });

  test('長い数字の行でも照合の手間が膨らまない', () => {
    const line = '8%対象' + '1'.repeat(80000) + 'X';
    expect(elapsedMs(() => extractAmountsByRate([line], '100'))).toBeLessThan(TIME_LIMIT_MS);
  });
});
