import { describe, expect, test } from 'vitest';
import { ACCOUNTS_2026 } from '../tax-schema/2026';
import { groupByCategory, isOfferedFor, withCurrentAccount } from './account-groups';

const codes = (groups: ReturnType<typeof groupByCategory>) =>
  groups.flatMap((g) => g.items.map((a) => a.code));

describe('所得区分ごとの科目', () => {
  test('不動産では資産・負債・純資産と不動産の収益・費用だけになる', () => {
    const offered = ACCOUNTS_2026.filter((a) => isOfferedFor(a, 'realEstate'));
    expect(offered.map((a) => a.code)).toContain('1130');
    expect(offered.map((a) => a.code)).toContain('3120');
    expect(
      offered.filter(
        (a) =>
          (a.category === 'revenue' || a.category === 'expense') && a.incomeType !== 'realEstate',
      ),
    ).toEqual([]);
  });

  test('事業の一覧は、所得区分が事業の科目と同じ', () => {
    expect(ACCOUNTS_2026.filter((a) => isOfferedFor(a, 'business'))).toEqual(
      ACCOUNTS_2026.filter((a) => (a.incomeType ?? 'business') === 'business'),
    );
  });
});

describe('選択中の科目の追加', () => {
  const groups = groupByCategory(ACCOUNTS_2026.filter((a) => a.code === '1110'));

  test('一覧に無い科目は自分の区分に入る', () => {
    const shown = withCurrentAccount(groups, '5270', ACCOUNTS_2026);
    expect(shown.map((g) => g.category)).toEqual(['asset', 'expense']);
    expect(codes(shown)).toEqual(['1110', '5270']);
  });

  test.each(['', '1110', '9999'])('%j は一覧を変えない', (value) => {
    expect(withCurrentAccount(groups, value, ACCOUNTS_2026)).toBe(groups);
  });
});
