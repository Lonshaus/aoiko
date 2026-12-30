import { describe, expect, test } from 'vitest';
import { D } from '../lib/decimal';
import { ACCOUNTS_2026 } from '../tax-schema/2026/accounts';
import {
  effectiveInvoiceAnswer,
  inclusiveTotal,
  invoiceLineFields,
  invoiceReasonOffered,
  needsInvoiceAnswer,
  type InvoiceQuestionContext,
} from './invoice-answer';

const base: InvoiceQuestionContext = {
  taxRegistration: 'taxable',
  taxFilingMethod: 'general',
  smallAmountSpecial: {},
  chart: ACCOUNTS_2026,
  date: '2026-03-04',
  total: D(5000),
};
const expense = { side: 'debit', accountCode: '5200', taxRate: 0.1 } as const;
const small = { basePeriodSales: D(1_000_000) };

describe('needsInvoiceAnswer', () => {
  test.each([
    ['本則課税の経費', {}, {}, true],
    ['申告方式が未設定', {}, { taxFilingMethod: undefined }, true],
    ['固定資産の購入', { accountCode: '1510' }, {}, true],
    ['8% の経費', { taxRate: 0.08 }, {}, true],
    ['免税事業者', {}, { taxRegistration: 'tax-free' }, false],
    ['登録が未設定', {}, { taxRegistration: undefined }, false],
    ['簡易課税', {}, { taxFilingMethod: 'simplified' }, false],
    ['2 割特例', {}, { taxFilingMethod: 'two-wari' }, false],
    ['3 割特例', {}, { taxFilingMethod: 'three-wari' }, false],
    ['税率 0', { taxRate: 0 }, {}, false],
    ['貸方', { side: 'credit' }, {}, false],
    ['売上', { accountCode: '4110' }, {}, false],
    ['負債', { accountCode: '2120' }, {}, false],
    ['預金', { accountCode: '1130' }, {}, false],
    ['事業主貸', { accountCode: '1610' }, {}, false],
    ['科目が未選択', { accountCode: '' }, {}, false],
    ['特定課税仕入れ', { taxCategory: 'reverseCharge' }, {}, false],
    ['少額特例の 1 万円未満', {}, { smallAmountSpecial: small }, false],
    ['少額特例でも 1 万円以上', {}, { smallAmountSpecial: small, total: D(10_000) }, true],
    ['少額特例の期限後', {}, { smallAmountSpecial: small, date: '2029-10-01' }, true],
  ] as const)('%s', (_name, line, context, expected) => {
    expect(
      needsInvoiceAnswer({ ...expense, ...line }, {
        ...base,
        ...context,
      } as InvoiceQuestionContext),
    ).toBe(expected);
  });
});

describe('請求書がいらない理由', () => {
  test('交通機関と自動販売機は 3 万円未満、郵便は上限なし', () => {
    expect(invoiceReasonOffered('transport', D(29_999))).toBe(true);
    expect(invoiceReasonOffered('transport', D(30_000))).toBe(false);
    expect(invoiceReasonOffered('vending', D(29_999))).toBe(true);
    expect(invoiceReasonOffered('vending', D(30_000))).toBe(false);
    expect(invoiceReasonOffered('post', D(300_000))).toBe(true);
  });

  test('上限を超えた理由は未回答と同じ', () => {
    expect(effectiveInvoiceAnswer('transport', D(30_000))).toBe('');
    expect(effectiveInvoiceAnswer('yes', D(30_000))).toBe('yes');
    expect(effectiveInvoiceAnswer('post', D(30_000))).toBe('post');
  });

  test('自動販売機の支払いに交通機関の摘要は付かない', () => {
    expect(invoiceLineFields('vending', D(160)).memo).toContain('自動販売機');
    expect(invoiceLineFields('vending', D(160)).memo).not.toContain('公共交通機関');
  });

  test('税抜の行は税込にして合計する', () => {
    expect(
      inclusiveTotal([
        { amount: '10,000', taxRate: 0.1, taxIncluded: false },
        { amount: '500', taxRate: 0.1, taxIncluded: true },
        { amount: 'x', taxRate: 0, taxIncluded: true },
      ]).toString(),
    ).toBe('11500');
  });
});
