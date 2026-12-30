import { describe, expect, test } from 'vitest';
import type { Account, AccountProfile } from '../db/types';
import { ACCOUNTS_2026 } from '../tax-schema/2026';
import { COMMON_ACCOUNT_CODES, INDUSTRIES } from '../tax-schema/2026/account-profile';
import {
  diffVisibility,
  hasProfileContent,
  isAccountVisible,
  readAccountProfile,
} from './account-visibility';

const NONE: ReadonlySet<string> = new Set();

function account(code: string, extra: Partial<Account> = {}): Account {
  return { code, year: 2026, name: code, category: 'expense', displayOrder: 0, ...extra };
}

function profile(extra: Partial<AccountProfile> = {}): AccountProfile {
  return { industries: [], ...extra };
}

function visibleCodes(p: AccountProfile | undefined): string[] {
  return ACCOUNTS_2026.filter((a) =>
    isAccountVisible(a, { profile: p, referencedCodes: NONE }),
  ).map((a) => a.code);
}

describe('表示の規則と順序', () => {
  test.each<[string, Account, AccountProfile | undefined, readonly string[], boolean]>([
    [
      '1: 手動で無効はすべてに優先',
      account('5200', { isActive: false }),
      undefined,
      ['5200'],
      false,
    ],
    [
      '1: 手動で有効はすべてに優先',
      account('5020', { isActive: true }),
      profile({ stock: false }),
      [],
      true,
    ],
    [
      '1: 手動で無効は不動産の科目にも効く',
      account('4210', { isActive: false, incomeType: 'realEstate' }),
      undefined,
      [],
      false,
    ],
    ['2: 不動産の科目は表示', account('4210', { incomeType: 'realEstate' }), undefined, [], true],
    [
      '3: 使用中の科目は「いいえ」より強い',
      account('2160'),
      profile({ loans: false }),
      ['2160'],
      true,
    ],
    ['4:「いいえ」はよく使う科目より強い', account('2160'), profile({ loans: false }), [], false],
    [
      '4:「いいえ」は別の質問の「はい」より強い',
      account('2160'),
      profile({ loans: false, stock: true }),
      [],
      false,
    ],
    ['5:「はい」で表示', account('5020'), profile({ stock: true }), [], true],
    ['6: よく使う科目', account('5200'), undefined, [], true],
    ['6: 選んだ業種の追加', account('1530'), profile({ industries: ['design'] }), [], true],
    ['7: それ以外は非表示', account('5270'), profile({ industries: ['design'] }), [], false],
  ])('%s', (_label, target, p, referenced, expected) => {
    expect(isAccountVisible(target, { profile: p, referencedCodes: new Set(referenced) })).toBe(
      expected,
    );
  });

  test('未設定で使っていない帳簿では、よく使う 22 件と不動産の科目だけが出る', () => {
    const realEstate = ACCOUNTS_2026.filter((a) => a.incomeType === 'realEstate').map(
      (a) => a.code,
    );
    expect(visibleCodes(undefined).sort()).toEqual([...COMMON_ACCOUNT_CODES, ...realEstate].sort());
  });
});

describe('質問の回答', () => {
  const base = new Set(visibleCodes(undefined));
  const appeared = (p: AccountProfile) => visibleCodes(p).filter((c) => !base.has(c));
  const gone = (p: AccountProfile) => [...base].filter((c) => !visibleCodes(p).includes(c));

  test.each<[keyof Omit<AccountProfile, 'industries'>, string[], string[]]>([
    ['stock', ['1340', '5010', '5020', '5030'], []],
    ['staff', ['2140', '5220', '5230', '5820'], []],
    ['bills', ['1210', '2105'], []],
    ['loans', ['5250'], ['2160']],
  ])('%s の はい / いいえ / 未回答', (question, onYes, offOnNo) => {
    expect(appeared(profile({ [question]: true })).sort()).toEqual(onYes);
    expect(appeared(profile({ [question]: false }))).toEqual([]);
    expect(gone(profile({ [question]: false }))).toEqual(offOnNo);
    expect(visibleCodes(profile()).sort()).toEqual([...base].sort());
  });

  test('staff が「いいえ」でも、業種で足した預り金は残る', () => {
    expect(appeared(profile({ industries: ['beauty'], staff: false }))).toContain('2140');
  });

  test('複数の業種の追加をすべて出す', () => {
    expect(appeared(profile({ industries: ['design', 'teaching'] })).sort()).toEqual([
      '1530',
      '2150',
      '5180',
    ]);
  });

  test.each(INDUSTRIES.map((i) => [i.id, i.additions] as const))(
    '%s は追加の科目だけが増える',
    (id, additions) => {
      expect(appeared(profile({ industries: [id] })).sort()).toEqual([...additions].sort());
    },
  );
});

describe('保存された値の読み取り', () => {
  test('知らない業種の id は無視する', () => {
    expect(readAccountProfile({ industries: ['it', 'space'], stock: true })).toEqual({
      industries: ['it'],
      stock: true,
    });
  });

  test.each([
    undefined,
    null,
    'it',
    ['it'],
    {},
    { industries: 'it' },
    { industries: [1] },
    { industries: [], stock: 'yes' },
  ])('形の崩れた値 %j は未設定', (value) => {
    expect(readAccountProfile(value)).toBeUndefined();
  });

  test('何も選んでいない回答は内容なし', () => {
    expect(hasProfileContent(undefined)).toBe(false);
    expect(hasProfileContent(profile())).toBe(false);
    expect(hasProfileContent(profile({ bills: false }))).toBe(true);
    expect(hasProfileContent(profile({ industries: ['it'] }))).toBe(true);
  });
});

test('変更の前後で増える科目と減る科目を返す', () => {
  const diff = diffVisibility(
    ACCOUNTS_2026,
    { profile: undefined, referencedCodes: NONE },
    { profile: profile({ bills: true, loans: false }), referencedCodes: NONE },
  );
  expect(diff.appear.map((a) => a.code)).toEqual(['1210', '2105']);
  expect(diff.disappear.map((a) => a.code)).toEqual(['2160']);
});
