import type { Account, AccountProfile } from '../db/types';
import {
  COMMON_ACCOUNT_CODES,
  INDUSTRIES,
  PROFILE_QUESTIONS,
  QUESTION_ACCOUNTS,
} from '../tax-schema/2026/account-profile';

export interface VisibilityContext {
  profile: AccountProfile | undefined;
  // 帳簿や登録内容が使っている科目コード（domain/account-references.ts）
  referencedCodes: ReadonlySet<string>;
}
// 上の条件ほど強い。利用者が切り替えた値は、プロフィールより常に優先する。
export function isAccountVisible(
  account: Pick<Account, 'code' | 'isActive' | 'incomeType'>,
  { profile, referencedCodes }: VisibilityContext,
): boolean {
  if (typeof account.isActive === 'boolean') {
    return account.isActive;
  }
  // 不動産所得の科目は、不動産所得の設定で切り替える
  if (account.incomeType === 'realEstate') {
    return true;
  }
  const { code } = account;
  if (referencedCodes.has(code)) {
    return true;
  }
  const answered = (answer: boolean, list: 'showOnYes' | 'hideOnNo'): boolean =>
    PROFILE_QUESTIONS.some(
      (q) => profile?.[q] === answer && QUESTION_ACCOUNTS[q][list].includes(code),
    );
  if (answered(false, 'hideOnNo')) {
    return false;
  }
  if (answered(true, 'showOnYes') || COMMON_ACCOUNT_CODES.has(code)) {
    return true;
  }
  return INDUSTRIES.some(
    (industry) =>
      profile?.industries.includes(industry.id) === true &&
      (industry.additions as readonly string[]).includes(code),
  );
}
// 保存された値を読む。形が崩れていれば未設定とし、このバージョンに無い業種は無視する。
export function readAccountProfile(value: unknown): AccountProfile | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined;
  }
  const stored = value as Record<string, unknown>;
  const industries: unknown = stored.industries;
  if (!Array.isArray(industries) || !industries.every((id) => typeof id === 'string')) {
    return undefined;
  }
  const profile: AccountProfile = {
    industries: INDUSTRIES.map((i) => i.id).filter((id) => industries.includes(id)),
  };
  for (const q of PROFILE_QUESTIONS) {
    const answer = stored[q];
    if (answer === undefined) {
      continue;
    }
    if (typeof answer !== 'boolean') {
      return undefined;
    }
    profile[q] = answer;
  }
  return profile;
}

export function hasProfileContent(profile: AccountProfile | undefined): boolean {
  return (
    profile !== undefined &&
    (profile.industries.length > 0 || PROFILE_QUESTIONS.some((q) => profile[q] !== undefined))
  );
}

export function diffVisibility(
  accounts: readonly Account[],
  before: VisibilityContext,
  after: VisibilityContext,
): { appear: Account[]; disappear: Account[] } {
  const appear: Account[] = [];
  const disappear: Account[] = [];
  for (const account of accounts) {
    const was = isAccountVisible(account, before);
    if (was !== isAccountVisible(account, after)) {
      (was ? disappear : appear).push(account);
    }
  }
  return { appear, disappear };
}
