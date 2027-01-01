import { describe, expect, test } from 'vitest';
import {
  FOOD_RATE_END,
  FOOD_RATE_START,
  NATIONAL_RATE,
  TAXABLE_RATES,
  isReducedRate,
  isTaxableRate,
  offersFoodRate,
  rateHint,
  reducedFoodRateOn,
  selectableRates,
} from './consumption-tax-rates';

describe('消費税の税率', () => {
  test('税率の並びと国税分の率', () => {
    expect(TAXABLE_RATES).toEqual([0.1, 0.08, 0.01]);
    expect(TAXABLE_RATES.map((r) => NATIONAL_RATE[r])).toEqual(['0.078', '0.0624', '0.0078']);
  });

  test('課税される税率と軽減税率の判定', () => {
    expect([0.1, 0.08, 0.01].every(isTaxableRate)).toBe(true);
    expect([0, 0.05, 0.0937, 1].some(isTaxableRate)).toBe(false);
    expect([0.1, 0.08, 0.01, 0].map(isReducedRate)).toEqual([false, true, true, false]);
  });

  test('飲食料品の税率は期間の両端の日を含めて 1%', () => {
    expect(FOOD_RATE_START).toBe('2027-04-01');
    expect(FOOD_RATE_END).toBe('2029-03-31');
    expect(reducedFoodRateOn('2027-03-31')).toBe(0.08);
    expect(reducedFoodRateOn('2027-04-01')).toBe(0.01);
    expect(reducedFoodRateOn('2029-03-31')).toBe(0.01);
    expect(reducedFoodRateOn('2029-04-01')).toBe(0.08);
  });

  test('1% の選択肢は開始日以降か、今の値が 1% のときに出す', () => {
    expect(offersFoodRate('2027-03-31', 0.1)).toBe(false);
    expect(offersFoodRate('2027-04-01', 0.1)).toBe(true);
    expect(offersFoodRate('2029-04-01', 0)).toBe(true);
    expect(offersFoodRate('2027-03-31', 0.01)).toBe(true);
    expect(offersFoodRate('', 0.08)).toBe(false);
    expect(selectableRates('2027-03-31', 0.08)).toEqual([0.1, 0.08]);
    expect(selectableRates('2027-04-01', 0.08)).toEqual([0.1, 0.08, 0.01]);
  });

  test('注記は期間内の 8% と期間外の 1% にだけ出す', () => {
    expect(rateHint(0.08, '2027-03-31')).toBeNull();
    expect(rateHint(0.08, '2027-04-01')).toBe('eight');
    expect(rateHint(0.08, '2029-03-31')).toBe('eight');
    expect(rateHint(0.08, '2029-04-01')).toBeNull();
    expect(rateHint(0.01, '2027-03-31')).toBe('one');
    expect(rateHint(0.01, '2027-04-01')).toBeNull();
    expect(rateHint(0.01, '2029-04-01')).toBe('one');
    expect(rateHint(0.1, '2027-04-01')).toBeNull();
  });
});
