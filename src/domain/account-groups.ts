import type { Account, AccountCategory, IncomeType } from '../db/types';

const CATEGORY_ORDER: AccountCategory[] = ['asset', 'liability', 'equity', 'revenue', 'expense'];

const CATEGORY_LABEL: Record<AccountCategory, string> = {
  asset: '資産',
  liability: '負債',
  equity: '純資産',
  revenue: '収益',
  expense: '費用',
};

export interface AccountGroup {
  category: AccountCategory;
  label: string;
  items: Account[];
}
// 収益・費用は所得区分ごとに分かれ、資産・負債・純資産は両方の区分で使う。
export function isOfferedFor(
  account: Pick<Account, 'category' | 'incomeType'>,
  incomeType: IncomeType,
): boolean {
  if (account.category !== 'revenue' && account.category !== 'expense') {
    return true;
  }
  return (account.incomeType ?? 'business') === incomeType;
}

export function groupByCategory(accounts: readonly Account[]): AccountGroup[] {
  return CATEGORY_ORDER.flatMap((category) => {
    const items = accounts.filter((a) => a.category === category);
    return items.length > 0 ? [{ category, label: CATEGORY_LABEL[category], items }] : [];
  });
}
// 選ばれている科目が選択肢に無いと欄が空に見えるため、その科目だけを区分の中へ足す。
export function withCurrentAccount(
  groups: AccountGroup[],
  value: string,
  chart: readonly Account[],
): AccountGroup[] {
  if (value === '' || groups.some((g) => g.items.some((a) => a.code === value))) {
    return groups;
  }
  const current = chart.find((a) => a.code === value);
  if (current === undefined) {
    return groups;
  }
  const items = [...groups.flatMap((g) => g.items), current].sort((a, b) =>
    a.code < b.code ? -1 : 1,
  );
  return groupByCategory(items);
}
