import { describe, expect, test } from 'vitest';
import { ACCOUNTS_2026 } from '../tax-schema/2026';
import { CLOSING_ONLY_ACCOUNT_CODES } from '../tax-schema/2026/account-descriptions';
import { listedAccounts } from './item-search';

const codes = (category: 'expense' | 'revenue', incomeType: 'business' | 'realEstate') =>
  ACCOUNTS_2026.filter(
    (a) =>
      a.category === category &&
      (a.incomeType ?? 'business') === incomeType &&
      !CLOSING_ONLY_ACCOUNT_CODES.has(a.code),
  ).map((a) => a.code);

const listed = (kind: 'expense' | 'income', realEstate: boolean) =>
  listedAccounts(ACCOUNTS_2026, kind, realEstate).map((g) => [g.type, g.items.map((a) => a.code)]);

describe('一覧に並べる科目', () => {
  test.each([
    ['expense', 'expense', '5200', '5360'],
    ['income', 'revenue', '4110', '4210'],
  ] as const)(
    '%s は区分の合う科目を、不動産所得を使うときだけ 2 組に分ける',
    (kind, category, business, realEstate) => {
      expect(listed(kind, false)).toEqual([['business', codes(category, 'business')]]);
      expect(listed(kind, true)).toEqual([
        ['business', codes(category, 'business')],
        ['realEstate', codes(category, 'realEstate')],
      ]);
      expect(codes(category, 'business')).toContain(business);
      expect(codes(category, 'realEstate')).toContain(realEstate);
    },
  );

  test('決算のときだけ使う科目は並べない', () => {
    const shown = (['expense', 'income'] as const).flatMap((kind) =>
      listed(kind, true).flatMap(([, items]) => items as string[]),
    );
    expect(CLOSING_ONLY_ACCOUNT_CODES.size).toBeGreaterThan(0);
    expect(shown.filter((code) => CLOSING_ONLY_ACCOUNT_CODES.has(code))).toEqual([]);
  });

  test('科目の無い組は出さない', () => {
    const only = ACCOUNTS_2026.filter((a) => a.code === '4210');
    expect(listedAccounts(only, 'income', true).map((g) => g.type)).toEqual(['realEstate']);
    expect(listedAccounts(only, 'expense', true)).toEqual([]);
  });
});
