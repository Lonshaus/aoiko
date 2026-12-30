import type { Account } from '../db/types';
import { ACCOUNTS_2026 } from '../tax-schema/2026/accounts';
import {
  ACCOUNT_DESCRIPTIONS,
  ASSET_DESCRIPTIONS,
  CLOSING_ONLY_ACCOUNT_CODES,
  type DescriptionLocale,
} from '../tax-schema/2026/account-descriptions';
import {
  ITEM_WORDS,
  type AnswerId,
  type ItemWord,
  type Outcome,
} from '../tax-schema/2026/item-words';

export const ITEM_SEARCH_LIMIT = 8;

export type ItemSearchResult = { type: 'word'; item: ItemWord } | { type: 'account'; code: string };
export interface ItemSearchOptions {
  // 省くと支出と収入の両方を探す
  kind?: ItemWord['kind'];
  locale: DescriptionLocale;
  realEstate: boolean;
  // 選ぶ欄が持てる科目。渡すと、科目の候補は区分を問わずこの中から探し、
  // ほかの科目にしか行き着かない語は出さない
  accounts?: readonly Account[];
}
// NFKC・小文字・片仮名は平仮名・空白なしにそろえる。
export function normalizeSearchText(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
    .replace(/\s+/g, '');
}

interface IndexedItem {
  item: ItemWord;
  words: Readonly<Record<DescriptionLocale, readonly string[]>>;
}
const INDEX: readonly IndexedItem[] = ITEM_WORDS.map((item) => ({
  item,
  words: {
    ja: item.words.ja.map(normalizeSearchText),
    en: item.words.en.map(normalizeSearchText),
    'zh-TW': item.words['zh-TW'].map(normalizeSearchText),
  },
}));
// 日本語の語はどの表示言語でも探す。
const wordsFor = (entry: IndexedItem, locale: DescriptionLocale): readonly string[] =>
  locale === 'ja' ? entry.words.ja : [...entry.words.ja, ...entry.words[locale]];

const DESCRIPTIONS = new Map(Object.entries({ ...ACCOUNT_DESCRIPTIONS, ...ASSET_DESCRIPTIONS }));

function accountTexts(code: string, name: string, locale: DescriptionLocale): string[] {
  const descriptions = DESCRIPTIONS.get(code);
  const locales = locale === 'ja' ? (['ja'] as const) : (['ja', locale] as const);
  return [
    name,
    ...(descriptions
      ? locales.flatMap((l) => [descriptions[l].description, descriptions[l].examples])
      : []),
  ].map(normalizeSearchText);
}

function matchingAccounts(query: string, options: ItemSearchOptions): string[] {
  const category = options.kind === 'expense' ? 'expense' : 'revenue';
  const searched =
    options.accounts ??
    ACCOUNTS_2026.filter(
      (a) =>
        a.category === category &&
        !CLOSING_ONLY_ACCOUNT_CODES.has(a.code) &&
        (options.realEstate || a.incomeType !== 'realEstate'),
    );
  return searched
    .filter((a) =>
      accountTexts(a.code, a.name, options.locale).some((text) => text.includes(query)),
    )
    .map((a) => a.code);
}
// 語の結果がたどり着きうる科目。10 万円未満の経費の科目も含める
function reachableAccounts(outcome: Outcome): string[] {
  if ('ask' in outcome) {
    return outcome.answers.flatMap((a) => reachableAccounts(a.result));
  }
  if ('account' in outcome) {
    return outcome.asset ? [outcome.account, outcome.asset.below] : [outcome.account];
  }
  if ('refundOf' in outcome) {
    return [outcome.refundOf];
  }
  if ('ownUse' in outcome) {
    return ['4110'];
  }
  return 'amounts' in outcome ? [outcome.principal, outcome.interest] : [];
}
// 支出か収入かを決めずに探すとき、欄がその区分の科目を持てない語は出さない
function wordFilter(options: ItemSearchOptions): (item: ItemWord) => boolean {
  const { kind, accounts } = options;
  if (accounts === undefined) {
    return (item) => item.kind === kind;
  }
  const codes = new Set(accounts.map((a) => a.code));
  const categories = new Set(accounts.map((a) => a.category));
  return (item) => {
    if (!categories.has(item.kind === 'expense' ? 'expense' : 'revenue')) {
      return false;
    }
    const reachable = reachableAccounts(item.result);
    return reachable.length === 0 || reachable.some((code) => codes.has(code));
  };
}
// 順位は、語と一致、語が入力で始まる、入力が語を含む（長い語が先）、語が入力を含む、科目名か説明が入力を含む。
export function searchItems(query: string, options: ItemSearchOptions): ItemSearchResult[] {
  const normalized = normalizeSearchText(query);
  if (normalized === '') {
    return [];
  }
  const ranked: { item: ItemWord; rank: number; length: number }[] = [];
  const wanted = wordFilter(options);
  for (const entry of INDEX) {
    const { item } = entry;
    if (!wanted(item) || (item.realEstate && !options.realEstate)) {
      continue;
    }
    const words = wordsFor(entry, options.locale);
    const contained = Math.max(
      0,
      ...words.filter((w) => w.length >= 2 && normalized.includes(w)).map((w) => w.length),
    );
    let rank: number;
    if (words.includes(normalized)) {
      rank = 0;
    } else if (words.some((w) => w.startsWith(normalized))) {
      rank = 1;
    } else if (contained > 0) {
      rank = 2;
    } else if (words.some((w) => w.includes(normalized))) {
      rank = 3;
    } else {
      continue;
    }
    ranked.push({ item, rank, length: rank === 2 ? contained : 0 });
  }
  // sort は安定なので、同順位は表の順のまま
  ranked.sort((a, b) => a.rank - b.rank || b.length - a.length);
  const results: ItemSearchResult[] = [
    ...ranked.map(({ item }): ItemSearchResult => ({ type: 'word', item })),
    ...matchingAccounts(normalized, options).map((code): ItemSearchResult => ({
      type: 'account',
      code,
    })),
  ];
  return results.slice(0, ITEM_SEARCH_LIMIT);
}

type LeafOutcome = Exclude<Outcome, { ask: unknown }>;
type AccountOutcome = Extract<Outcome, { account: string }>;
// 源泉徴収の有無で科目は変わらず、ある場合は行の分け方の案内になるだけなので、無い側へ進む
function skipWithholding(outcome: Outcome): Outcome {
  if (!('ask' in outcome) || outcome.ask !== 'withhold') {
    return outcome;
  }
  return outcome.answers.find((a) => a.answer === 'no')?.result ?? outcome;
}
// どう答えても同じ科目になる質問は、科目を選ぶだけなら尋ねなくてよい
function onlyAccount(from: Outcome): AccountOutcome | null {
  const outcome = skipWithholding(from);
  if (!('ask' in outcome)) {
    return 'account' in outcome ? outcome : null;
  }
  const [first, ...rest] = outcome.answers.map((a) => onlyAccount(a.result));
  const same = rest.every(
    (leaf) => leaf?.account === first?.account && leaf?.asset?.below === first?.asset?.below,
  );
  return first && same ? first : null;
}

export interface WordLookup {
  asked: {
    question: Extract<Outcome, { ask: unknown }>['ask'];
    answers: AnswerId[];
    chosen: AnswerId | '';
  }[];
  // null は質問が残っている
  outcome: LeafOutcome | null;
}
// 語の結果を、科目が変わる質問だけ尋ねながらたどる
export function lookUpWord(item: ItemWord, answers: readonly AnswerId[]): WordLookup {
  const asked: WordLookup['asked'] = [];
  const given = answers.values();
  let outcome = skipWithholding(item.result);
  while ('ask' in outcome) {
    const fixed = onlyAccount(outcome);
    if (fixed) {
      return { asked, outcome: fixed };
    }
    const chosen: AnswerId | '' = given.next().value ?? '';
    const next: Outcome | undefined = outcome.answers.find((a) => a.answer === chosen)?.result;
    asked.push({
      question: outcome.ask,
      answers: outcome.answers.map((a) => a.answer),
      chosen: next === undefined ? '' : chosen,
    });
    if (next === undefined) {
      return { asked, outcome: null };
    }
    outcome = skipWithholding(next);
  }
  return { asked, outcome };
}
