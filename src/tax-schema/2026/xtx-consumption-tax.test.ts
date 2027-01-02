import { describe, expect, test } from 'vitest';
import {
  buildGeneralXtx,
  buildSimplifiedXtx,
  isConsumptionXtxSupported,
} from './xtx-consumption-tax';
import { D } from '../../lib/decimal';

const filer = {
  riyoshaId: '1234567890123456',
  name: '青井 太郎',
  zip: '1800001',
  address: '東京都武蔵野市〇〇1-2-3',
  zeimushoCode: '01101',
  zeimushoName: '麹町',
};

const common = {
  businessName: 'aoikoウェブ事務所',
  filer,
  taxableBase10: D('10100000'),
  taxableBase8: D('500000'),
  badDebtTax10: D('1000'),
  badDebtTax8: D('0'),
  badDebtRecoveryTax10: D('0'),
  badDebtRecoveryTax8: D('500'),
};

interface Period {
  start: string;
  end: string;
}

const BUILDERS: [string, (year: number, interimPeriod?: Period) => string][] = [
  [
    '一般課税',
    (year, interimPeriod) =>
      buildGeneralXtx({
        ...common,
        year,
        input10: D('100000'),
        input8: D('20000'),
        exportExemptSalesBase: D('0'),
        nonTaxableSalesBase: D('0'),
        inputCommon10: D('0'),
        inputCommon8: D('0'),
        inputNonTaxableOnly10: D('0'),
        inputNonTaxableOnly8: D('0'),
        importTax10: D('0'),
        importTax8: D('0'),
        reverseChargeBase: D('0'),
        reverseChargeTax: D('0'),
        reverseChargeCommonTax: D('0'),
        reverseChargeNonTaxableOnlyTax: D('0'),
        attributionMethod: 'proportional',
        ...(interimPeriod ? { interimPeriod } : {}),
      }),
  ],
  [
    '簡易課税',
    (year, interimPeriod) =>
      buildSimplifiedXtx({
        ...common,
        year,
        category: 5,
        deemedInputRate: 0.5,
        ...(interimPeriod ? { interimPeriod } : {}),
      }),
  ],
  [
    '簡易課税（第四種の兼業）',
    (year, interimPeriod) =>
      buildSimplifiedXtx({
        ...common,
        year,
        category: 1,
        deemedInputRate: 0.9,
        markedTransferBase10: D('100000'),
        markedTransferBase8: D('0'),
        ...(interimPeriod ? { interimPeriod } : {}),
      }),
  ],
];

const procedureVersion = (xml: string): string | undefined =>
  /<RSH00[13]0 VR="([^"]+)"/.exec(xml)?.[1];

describe.each(BUILDERS)('消費税 .xtx の手続 VR：%s', (_method, build) => {
  test.each([
    ['2026-09-01', '2026-09-30', '23.2.0'],
    ['2026-10-01', '2026-10-31', '26.1.0'],
    ['2026-11-01', '2026-11-30', '26.1.0'],
    ['2027-01-01', '2027-01-31', '26.1.0'],
    ['2027-03-01', '2027-03-31', '26.1.0'],
  ])('対象期間 %s〜%s は %s', (start, end, expected) => {
    const year = Number(start.slice(0, 4));
    expect(procedureVersion(build(year, { start, end }))).toBe(expected);
  });

  test('対象期間が無い確定申告は 23.2.0', () => {
    expect(procedureVersion(build(2026))).toBe('23.2.0');
  });

  test('2027 年の第 1 四半期は、手続 VR と日付のほかは 2026 年の同じ数字と同じ', () => {
    const in2026 = build(2026, { start: '2026-01-01', end: '2026-03-31' });
    const in2027 = build(2027, { start: '2027-01-01', end: '2027-03-31' });
    expect(in2027).not.toBe(in2026);
    expect(
      in2027.replace('VR="26.1.0"', 'VR="23.2.0"').replaceAll('<gen:yy>9<', '<gen:yy>8<'),
    ).toBe(in2026);
  });
});

describe('消費税 .xtx を出力できる課税期間', () => {
  test.each([
    [2027, '2027-03-31', true],
    [2027, '2027-04-30', false],
    [2027, '2027-06-30', false],
    [2026, '2026-12-31', true],
  ])('%i 年の %s までの期間は %s', (year, end, expected) => {
    expect(isConsumptionXtxSupported(year, { end })).toBe(expected);
  });

  test.each([
    [2026, true],
    [2027, false],
  ])('%i 年分の確定申告は %s', (year, expected) => {
    expect(isConsumptionXtxSupported(year)).toBe(expected);
  });
});
