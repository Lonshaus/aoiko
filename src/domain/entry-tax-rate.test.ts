import { describe, expect, test } from 'vitest';
import { rateFor } from './entry-tax-rate';

describe('rateFor', () => {
  test.each([
    ['standard', 0.1],
    ['food', 0.08],
    ['newspaper', 0.08],
    ['none', 0],
  ] as const)('%s は %s', (rate, expected) => {
    expect(rateFor(rate, '2026-03-04')).toBe(expected);
  });
});
