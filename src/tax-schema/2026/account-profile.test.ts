import { describe, expect, test } from 'vitest';
import { ACCOUNTS_2026 } from './accounts';
import {
  COMMON_ACCOUNT_CODES,
  INDUSTRIES,
  PROFILE_QUESTIONS,
  QUESTION_ACCOUNTS,
} from './account-profile';

const CHART = new Set(ACCOUNTS_2026.map((a) => a.code));

describe('科目の表示に使う製品データ', () => {
  test('よく使う科目は 22 件で、すべて事業の科目', () => {
    expect(COMMON_ACCOUNT_CODES.size).toBe(22);
    const realEstate = ACCOUNTS_2026.filter((a) => a.incomeType === 'realEstate').map(
      (a) => a.code,
    );
    expect(realEstate.filter((c) => COMMON_ACCOUNT_CODES.has(c))).toEqual([]);
  });

  test('書かれている科目コードはすべて 2026 年の勘定科目にある', () => {
    const codes = [
      ...COMMON_ACCOUNT_CODES,
      ...PROFILE_QUESTIONS.flatMap((q) => [
        ...QUESTION_ACCOUNTS[q].showOnYes,
        ...QUESTION_ACCOUNTS[q].hideOnNo,
      ]),
      ...INDUSTRIES.flatMap((i) => i.additions),
    ];
    expect(codes.filter((c) => !CHART.has(c))).toEqual([]);
  });

  test('業種の id は重複しない', () => {
    const ids = INDUSTRIES.map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
