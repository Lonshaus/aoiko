// 消費税の税率。0.01 は飲食料品に期間を限って適用される軽減税率
export type TaxableRate = 0.1 | 0.08 | 0.01;
export const TAXABLE_RATES: readonly TaxableRate[] = [0.1, 0.08, 0.01];
// 国税分の率。地方消費税はどの税率でも国税の 22/78
export const NATIONAL_RATE: Readonly<Record<TaxableRate, string>> = {
  0.1: '0.078',
  0.08: '0.0624',
  0.01: '0.0078',
};
export const FOOD_RATE_START = '2027-04-01';
export const FOOD_RATE_END = '2029-03-31';

export function isTaxableRate(rate: number): rate is TaxableRate {
  return rate === 0.1 || rate === 0.08 || rate === 0.01;
}

export function isReducedRate(rate: number): boolean {
  return rate === 0.08 || rate === 0.01;
}

function isInFoodRatePeriod(date: string): boolean {
  return date >= FOOD_RATE_START && date <= FOOD_RATE_END;
}

export function reducedFoodRateOn(date: string): 0.08 | 0.01 {
  return isInFoodRatePeriod(date) ? 0.01 : 0.08;
}
// 返品・貸倒れ・現金主義の売上げは元の税率のままなので、期間の終了後も選べる
export function offersFoodRate(date: string, current: number): boolean {
  return date >= FOOD_RATE_START || current === 0.01;
}

export function selectableRates(date: string, current: number): readonly TaxableRate[] {
  return offersFoodRate(date, current) ? TAXABLE_RATES : [0.1, 0.08];
}

export function rateHint(rate: number, date: string): 'eight' | 'one' | null {
  if (rate === 0.08 && isInFoodRatePeriod(date)) {
    return 'eight';
  }
  if (rate === 0.01 && !isInFoodRatePeriod(date)) {
    return 'one';
  }
  return null;
}
