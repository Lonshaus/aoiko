import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { ACCOUNTS_2026, DEPRECIABLE_ASSET_ACCOUNTS } from './accounts';
import { ITEM_WORDS, type ItemWord, type Outcome } from './item-words';

const CHART = new Map(ACCOUNTS_2026.map((a) => [a.code, a]));
const isAsset = (code: string) => /^15/.test(code);

interface Leaf {
  path: string;
  outcome: Exclude<Outcome, { ask: string }>;
}
function leaves(outcome: Outcome, path: string[] = []): Leaf[] {
  if ('ask' in outcome) {
    return outcome.answers.flatMap((a) => leaves(a.result, [...path, a.answer]));
  }
  return [{ path: path.join('/'), outcome }];
}
function accountsOf(outcome: Leaf['outcome']): string[] {
  if ('account' in outcome) {
    return [outcome.account, ...(outcome.asset ? [outcome.asset.below] : [])];
  }
  if ('refundOf' in outcome) {
    return [outcome.refundOf];
  }
  return 'amounts' in outcome ? [outcome.principal, outcome.interest] : [];
}
function rateOf(outcome: Leaf['outcome']): string {
  if ('rate' in outcome) {
    return outcome.rate;
  }
  if ('goto' in outcome) {
    return outcome.goto;
  }
  return 'noEntry' in outcome ? 'noEntry' : 'amounts';
}
const ratesOf = (item: ItemWord) =>
  Object.fromEntries(leaves(item.result).map((l) => [l.path, rateOf(l.outcome)]));
const ALL_LEAVES = ITEM_WORDS.flatMap((item) =>
  leaves(item.result).map((leaf) => ({ id: item.id, ...leaf })),
);

describe('語の表', () => {
  test('id は重ならない', () => {
    const ids = ITEM_WORDS.map((i) => i.id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
  });

  test('3 言語の語がそろい、英語と中国語（繁体字）は 1 から 3 語', () => {
    for (const item of ITEM_WORDS) {
      expect(item.words.ja.length, item.id).toBeGreaterThan(0);
      for (const locale of ['en', 'zh-TW'] as const) {
        expect(item.words[locale].length, item.id).toBeGreaterThanOrEqual(1);
        expect(item.words[locale].length, item.id).toBeLessThanOrEqual(3);
      }
      expect(
        Object.values(item.words)
          .flat()
          .every((w) => w.trim() === w && w !== ''),
        item.id,
      ).toBe(true);
    }
  });

  test('出てくる科目はすべて勘定科目の表にある', () => {
    const unknown = ALL_LEAVES.flatMap((l) =>
      accountsOf(l.outcome)
        .filter((code) => !CHART.has(code))
        .map((code) => `${l.id}: ${code}`),
    );
    expect(unknown).toEqual([]);
  });

  test('質問は 2 つ以上の答えを持ち、3 段以内で葉に着く', () => {
    const check = (outcome: Outcome, depth: number, id: string) => {
      if (!('ask' in outcome)) {
        return;
      }
      expect(depth, id).toBeLessThan(3);
      expect(outcome.answers.length, id).toBeGreaterThanOrEqual(2);
      const answers = outcome.answers.map((a) => a.answer);
      expect(new Set(answers).size, id).toBe(answers.length);
      for (const a of outcome.answers) {
        check(a.result, depth + 1, id);
      }
    };
    for (const item of ITEM_WORDS) {
      check(item.result, 0, item.id);
    }
  });

  test('資産の科目には私用との共用を付けない', () => {
    const offending = ALL_LEAVES.filter(
      (l) => 'account' in l.outcome && l.outcome.shared && isAsset(l.outcome.account),
    );
    expect(offending.map((l) => l.id)).toEqual([]);
  });

  test('資産の科目は、建物と土地を除き 10 万円未満の費用科目を持つ', () => {
    for (const { id, outcome } of ALL_LEAVES) {
      if (!('account' in outcome) || !isAsset(outcome.account)) {
        continue;
      }
      if (outcome.account !== '1511' && outcome.account !== '1515') {
        expect(outcome.asset, id).toBeDefined();
      }
      if (outcome.asset) {
        expect(
          DEPRECIABLE_ASSET_ACCOUNTS.map((a) => a.code),
          id,
        ).toContain(outcome.account);
        expect(CHART.get(outcome.asset.below)?.category, id).toBe('expense');
      }
    }
  });

  test('不動産の語は不動産の科目を持つ', () => {
    for (const item of ITEM_WORDS.filter((i) => i.realEstate)) {
      const codes = leaves(item.result).flatMap((l) => accountsOf(l.outcome));
      expect(
        codes.some((code) => CHART.get(code)?.incomeType === 'realEstate'),
        item.id,
      ).toBe(true);
    }
  });
});
// 出典の表の写し（語・科目・質問・税率の 4 列）。表の 1 行が 1 件（分割した行は 2 件）になる。
const TABLE = readFileSync('src/tax-schema/2026/item-words.table.fixture.txt', 'utf8')
  .split('\n')
  .filter((line) => line !== '' && !line.startsWith('#'))
  .map((line) => {
    const [words = '', accounts = '', question = '', rate = ''] = line.split('|');
    return { words: words.split(', '), accounts: accounts.split(', '), question, rate };
  });
const itemsOfRow = (words: readonly string[]) =>
  ITEM_WORDS.filter((i) => i.words.ja.every((w) => words.includes(w)));

const PLAIN_RATES = new Map([
  ['10', 'standard'],
  ['8*', 'food'],
  ['不', 'none'],
  ['非', 'none'],
  ['免', 'none'],
  ['対象外', 'none'],
]);
const domestic = { domestic: 'standard', overseas: 'none' };
const byFood = { food: 'food', other: 'standard' };
const allStandard = { software: 'standard', books: 'standard', materials: 'standard' };
const taxed = { yes: 'standard', no: 'none' };
const meal = { yes: 'askFood', no: 'none' };
const none = { '': 'none' };
// 税率の欄が 1 つの値でない行の、葉ごとの税率
const EXPECTED: Record<string, Record<string, string>> = {
  ネット広告: { '': 'standard' },
  切手: { yes: 'standard', no: 'standard' },
  はがき: { '': 'standard' },
  会計ソフト: allStandard,
  サブスク: allStandard,
  アプリ: { '': 'standard' },
  電子書籍: { yes: 'standard', no: 'none' },
  新聞: { paper: 'newspaper', digital: 'standard' },
  軽油: { businessOnly: 'standard', shared: 'standard' },
  飛行機代: domestic,
  ホテル: domestic,
  出張: domestic,
  ビザ: none,
  空港使用料: domestic,
  打ち合わせのコーヒー: meal,
  ランチミーティング: meal,
  お中元: byFood,
  手土産: byFood,
  ご祝儀: { client: 'none', employee: 'none' },
  展示会: domestic,
  収入印紙: none,
  商工会費: none,
  青色申告会の会費: none,
  車検: { '': 'detailed' },
  従業員の社会保険: none,
  自宅の家賃: { businessOnly: 'none', shared: 'none', privateOnly: 'none' },
  共益費: { home: 'none', office: 'standard' },
  地代: none,
  礼金: {
    'home/yes': 'detailed',
    'home/no': 'none',
    'office/yes': 'detailed',
    'office/no': 'standard',
  },
  貸し倒れ: { '': 'detailed' },
  決済手数料: taxed,
  資格試験: { 'yes/yes': 'standard', 'yes/no': 'none', no: 'none' },
  キャンセル料: taxed,
  仕入: byFood,
  食材: { 'yes/food': 'food', 'yes/other': 'standard', no: 'none' },
  商標登録: taxed,
  開業前の費用: { yes: 'openingSetup', no: 'noEntry' },
  売上: byFood,
  リベートをもらった: byFood,
  空き箱の売却: { '': 'standard' },
  ポイント: { yes: 'none', no: 'noEntry' },
  前金: none,
  商品を自分で使った: byFood,
  家賃収入: { residential: 'none', business: 'standard', land: 'none' },
  駐車場収入: { '': 'standard' },
  礼金収入: { residential: 'none', business: 'standard' },
  '水道代をもらった(借主)': { residential: 'none', business: 'standard' },
};

describe('出典の表との対応', () => {
  test('212 行がすべて語になり、語は表のとおり', () => {
    expect(TABLE).toHaveLength(212);
    expect(ITEM_WORDS).toHaveLength(214);
    expect(TABLE.flatMap((row) => itemsOfRow(row.words).flatMap((i) => i.words.ja))).toEqual(
      TABLE.flatMap((row) => row.words),
    );
  });

  test('相手を尋ねる行は、表の科目に 5170 があるときだけ取引先を、5220 があるときだけ従業員を出す', () => {
    const rows = TABLE.filter((row) => row.question === 'WHO');
    expect(rows).toHaveLength(7);
    for (const row of rows) {
      for (const item of itemsOfRow(row.words)) {
        const outcome = item.result;
        const answers = 'ask' in outcome ? outcome.answers.map((a) => a.answer) : [];
        expect(answers.includes('client'), item.id).toBe(row.accounts.includes('5170'));
        expect(answers.includes('employee'), item.id).toBe(row.accounts.includes('5220'));
      }
    }
  });

  test('質問の欄が FAMILY の行は家族かを、WITHHOLD の行は源泉徴収を最初に尋ねる', () => {
    for (const [code, question] of [
      ['FAMILY', 'family'],
      ['WITHHOLD', 'withhold'],
    ] as const) {
      const rows = TABLE.filter((row) => row.question === code);
      expect(rows.length).toBeGreaterThanOrEqual(3);
      for (const item of rows.flatMap((row) => itemsOfRow(row.words))) {
        expect('ask' in item.result ? item.result.ask : '', item.id).toBe(question);
      }
    }
  });

  test('固定資産の科目が 1 つの行は、その科目を持つ', () => {
    const fixed = (code: string) => code.startsWith('151');
    for (const row of TABLE.filter((r) => r.accounts.filter(fixed).length === 1)) {
      const codes = itemsOfRow(row.words).flatMap((i) =>
        leaves(i.result).flatMap((l) => accountsOf(l.outcome)),
      );
      expect(codes, row.words[0]).toContain(row.accounts.find(fixed));
    }
  });

  test('税率の欄に条件がある行は、葉ごとの税率が決めたとおり', () => {
    const conditional = TABLE.filter((row) => !PLAIN_RATES.has(row.rate));
    const items = conditional.flatMap((row) => itemsOfRow(row.words));
    for (const item of items) {
      const key = item.words.ja[0]!;
      expect(EXPECTED[key], `${key} の期待値がない`).toBeDefined();
      expect(ratesOf(item), key).toEqual(EXPECTED[key]);
    }
    expect(Object.keys(EXPECTED).sort()).toEqual(items.map((i) => i.words.ja[0]!).sort());
  });

  test('1 つの値の行は、事業主貸でない葉がその税率（飲食は尋ねて決める）', () => {
    for (const row of TABLE.filter((r) => PLAIN_RATES.has(r.rate))) {
      for (const item of itemsOfRow(row.words)) {
        for (const { path, outcome } of leaves(item.result)) {
          if (!('rate' in outcome) || ('account' in outcome && outcome.account === '1610')) {
            continue;
          }
          // 自宅の家賃と、指示して働いてもらった分（給料賃金）は消費税の対象外
          const untaxed =
            (item.id === 'officeRent' && path === 'home') ||
            (item.id === 'contractWork' && path.startsWith('directed'));
          const expected = untaxed ? 'none' : PLAIN_RATES.get(row.rate);
          expect([expected, 'askFood'], `${item.id} ${path}`).toContain(outcome.rate);
        }
      }
    }
  });
});
