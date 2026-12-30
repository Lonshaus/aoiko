import { describe, expect, test } from 'vitest';
import { ACCOUNTS_2026, DEPRECIABLE_ASSET_ACCOUNTS } from './accounts';
import {
  ACCOUNT_DESCRIPTIONS,
  ASSET_DESCRIPTIONS,
  CLOSING_ONLY_ACCOUNT_CODES,
} from './account-descriptions';

describe('科目の説明', () => {
  test('収益と費用の 43 科目すべてに、3 言語の説明と例がある', () => {
    const codes = ACCOUNTS_2026.filter(
      (a) => a.category === 'revenue' || a.category === 'expense',
    ).map((a) => a.code);
    expect(codes).toHaveLength(43);
    expect(Object.keys(ACCOUNT_DESCRIPTIONS).sort()).toEqual([...codes].sort());
    for (const byLocale of Object.values(ACCOUNT_DESCRIPTIONS)) {
      for (const locale of ['ja', 'en', 'zh-TW'] as const) {
        expect(byLocale[locale].description).not.toBe('');
        expect(byLocale[locale].examples).not.toBe('');
      }
    }
  });

  test('固定資産に選ぶ資産の科目すべてに、3 言語の説明と例がある', () => {
    const codes = [...DEPRECIABLE_ASSET_ACCOUNTS.map((a) => a.code), '1515'].sort();
    expect(Object.keys(ASSET_DESCRIPTIONS).sort()).toEqual(codes);
    for (const byLocale of Object.values(ASSET_DESCRIPTIONS)) {
      for (const locale of ['ja', 'en', 'zh-TW'] as const) {
        expect(byLocale[locale].description).not.toBe('');
        expect(byLocale[locale].examples).not.toBe('');
      }
    }
  });

  test('決算だけの科目は表にある', () => {
    const codes = new Set(ACCOUNTS_2026.map((a) => a.code));
    expect([...CLOSING_ONLY_ACCOUNT_CODES].filter((c) => !codes.has(c))).toEqual([]);
    expect(CLOSING_ONLY_ACCOUNT_CODES.size).toBe(10);
  });
});
