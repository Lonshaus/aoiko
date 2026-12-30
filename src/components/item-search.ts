import type { Account, IncomeType } from '../db/types';
import { normalizeSearchText } from '../domain/item-search';
import {
  CLOSING_ONLY_ACCOUNT_CODES,
  type DescriptionLocale,
} from '../tax-schema/2026/account-descriptions';
import type { ItemWord, Outcome } from '../tax-schema/2026/item-words';
// 検索欄で選んだもの。extra は呼び出し側が足した候補
export type SearchPick =
  { type: 'word'; id: string } | { type: 'account'; code: string } | { type: 'extra'; key: string };
export interface ExtraResult {
  key: string;
  source: 'frequent' | 'history';
  label: string;
  code: string;
}
// 支出・収入の一覧に並べる科目。所得の区分ごとに分ける
export function listedAccounts(
  accounts: readonly Account[],
  kind: ItemWord['kind'],
  realEstate: boolean,
): { type: IncomeType; items: Account[] }[] {
  const category = kind === 'expense' ? 'expense' : 'revenue';
  const listed = accounts.filter(
    (a) => a.category === category && !CLOSING_ONLY_ACCOUNT_CODES.has(a.code),
  );
  const types: IncomeType[] = realEstate ? ['business', 'realEstate'] : ['business'];
  return types
    .map((type) => ({ type, items: listed.filter((a) => (a.incomeType ?? 'business') === type) }))
    .filter((group) => group.items.length > 0);
}
// 語の結果がたどり着きうる科目
export function outcomeAccounts(outcome: Outcome): string[] {
  if ('ask' in outcome) {
    return [...new Set(outcome.answers.flatMap((a) => outcomeAccounts(a.result)))];
  }
  if ('account' in outcome) {
    return [outcome.account];
  }
  if ('refundOf' in outcome) {
    return [outcome.refundOf];
  }
  if ('ownUse' in outcome) {
    return ['4110'];
  }
  return 'amounts' in outcome ? [outcome.principal, outcome.interest] : [];
}
// 表示言語の語のうち、入力に合うものを見出しにする
export function matchedWord(item: ItemWord, query: string, locale: DescriptionLocale): string {
  const words = item.words[locale];
  const normalized = normalizeSearchText(query);
  return (
    words.find((w) => normalized !== '' && normalizeSearchText(w).includes(normalized)) ??
    words[0] ??
    ''
  );
}
// 摘要の初期値。語より詳しく打った入力はそのまま、そうでなければ語にする
export function suggestedDescription(
  item: ItemWord,
  query: string,
  locale: DescriptionLocale,
): string {
  const normalized = normalizeSearchText(query);
  const words = locale === 'ja' ? item.words.ja : [...item.words[locale], ...item.words.ja];
  const detailed = words.some((w) => normalized.includes(normalizeSearchText(w)));
  return detailed ? query.trim() : matchedWord(item, query, locale);
}
