import { describe, expect, test } from 'vitest';
import {
  DETAILED_ACCOUNTS,
  ITEM_WORDS,
  type AnswerId,
  type ItemWord,
} from '../tax-schema/2026/item-words';
import { ACCOUNTS_2026 } from '../tax-schema/2026/accounts';
import {
  lookUpWord,
  normalizeSearchText,
  searchItems,
  type ItemSearchOptions,
  type ItemSearchResult,
  type WordLookup,
} from './item-search';

const expense: ItemSearchOptions = { kind: 'expense', locale: 'ja', realEstate: false };
const income: ItemSearchOptions = { kind: 'income', locale: 'ja', realEstate: false };
const keys = (results: ItemSearchResult[]) =>
  results.map((r) => (r.type === 'word' ? r.item.id : r.code));
const search = (query: string, options = expense) => keys(searchItems(query, options));

describe('normalizeSearchText', () => {
  test('全角半角・大文字小文字・片仮名平仮名・空白をそろえる', () => {
    expect(normalizeSearchText('Ｗｉ－Ｆｉ　ダイ')).toBe('wi-fiだい');
    expect(normalizeSearchText('ｽﾏﾎ代')).toBe('すまほ代');
  });
});

describe('searchItems', () => {
  test.each([
    ['電車', 'train', expense],
    ['スマホ', 'mobilePhone', expense],
    ['国民年金', 'nationalPension', expense],
    ['家賃', 'officeRent', expense],
  ] as const)('%s は %s が先頭', (query, id, options) => {
    expect(search(query, options)[0]).toBe(id);
  });

  test('片仮名・平仮名・半角のどれでも同じ結果', () => {
    expect(search('すまほ')).toEqual(search('スマホ'));
    expect(search('ｽﾏﾎ')).toEqual(search('スマホ'));
    expect(search('ＥＴＣ')[0]).toBe('tolls');
  });

  test('一致、前方一致、語を含む、語に含まれる、の順', () => {
    const results = search('駐車場');
    expect(results[0]).toBe('parking');
    expect(search('タクシー代の立替')[0]).toBe('taxi');
    // 長い語を含むほうが先
    expect(search('打ち合わせのコーヒー代').slice(0, 1)).toEqual(['meetingCoffee']);
  });

  test('語が無くても、科目名や説明に当たる科目を返す', () => {
    expect(search('通信費')).toContain('5150');
    // 語の一致が先で、科目はその後ろ
    expect(search('旅費交通費')).toEqual(['businessTrip', '5140']);
  });

  test('決算だけの科目と、使わないときの不動産は出さない', () => {
    expect(search('減価償却')).not.toContain('5210');
    expect(search('修繕費')).not.toContain('5330');
    expect(search('修繕費', { ...expense, realEstate: true })).toContain('5330');
    expect(search('家賃収入', income)).not.toContain('rentIncome');
    expect(search('家賃収入', { ...income, realEstate: true })[0]).toBe('rentIncome');
  });

  test('区分が違う語は出さない', () => {
    expect(search('電車代', income)).toEqual([]);
    expect(search('売上')).not.toContain('sales');
  });

  test('表示言語の語と日本語の語の両方で探す', () => {
    expect(search('laptop', { ...expense, locale: 'en' })[0]).toBe('computer');
    expect(search('パソコン', { ...expense, locale: 'en' })[0]).toBe('computer');
    expect(search('筆電', { ...expense, locale: 'zh-TW' })[0]).toBe('computer');
    expect(search('laptop')).toEqual([]);
  });

  test('多くても 8 件', () => {
    expect(searchItems('代', expense)).toHaveLength(8);
  });

  test.each(['', '   ', 'constructor', '__proto__', 'toString', '.*', '['])(
    '%j は何も返さない',
    (query) => {
      expect(searchItems(query, expense)).toEqual([]);
    },
  );

  test.each(['ja', 'en', 'zh-TW'] as const)('%s の語は、自分の行が 3 件以内に出る', (locale) => {
    const missed: string[] = [];
    for (const item of ITEM_WORDS) {
      for (const word of item.words[locale]) {
        const found = searchItems(word, { kind: item.kind, locale, realEstate: true }).slice(0, 3);
        if (!found.some((r) => r.type === 'word' && r.item.id === item.id)) {
          missed.push(`${item.id}: ${word}`);
        }
      }
    }
    expect(missed).toEqual([]);
  });
});

describe('選ぶ欄の科目に絞る検索', () => {
  const fields = (...codes: string[]): ItemSearchOptions => ({
    locale: 'ja',
    realEstate: false,
    accounts: ACCOUNTS_2026.filter((a) => codes.includes(a.code)),
  });
  const found = (query: string, options: ItemSearchOptions) => keys(searchItems(query, options));

  test('科目の候補は、区分を問わず欄の科目だけから探す', () => {
    expect(found('預金', fields('1130', '5140'))).toContain('1130');
    expect(found('預金', fields('5140'))).not.toContain('1130');
  });

  test('欄に無い科目にしか行き着かない語は出さない', () => {
    expect(found('電車', fields('5140'))).toContain('train');
    expect(found('電車', fields('5200'))).not.toContain('train');
  });

  test('欄に収益の科目が無ければ、収入の語は出さない', () => {
    const sales = ITEM_WORDS.find((w) => w.id === 'sales')!;
    expect(found(sales.words.ja[0]!, fields('4110'))).toContain('sales');
    expect(found(sales.words.ja[0]!, fields('5140'))).not.toContain('sales');
  });
});

describe('語をたどって科目を決める', () => {
  const word = (id: string) => ITEM_WORDS.find((w) => w.id === id)!;

  test('どう答えても同じ科目なら尋ねない', () => {
    const { asked, outcome } = lookUpWord(word('landline'), []);
    expect(asked).toEqual([]);
    expect(outcome).toMatchObject({ account: '5150' });
  });

  test('科目が変わる質問は尋ね、答えた先の結果を返す', () => {
    const open = ITEM_WORDS.find((w) => {
      const { asked, outcome } = lookUpWord(w, []);
      return asked.length === 1 && outcome === null;
    })!;
    const [question] = lookUpWord(open, []).asked;
    for (const answer of question!.answers) {
      const next = lookUpWord(open, [answer]);
      expect(next.asked[0]?.chosen).toBe(answer);
    }
  });

  test('どの語も、答えを順に選べば結果に着く', () => {
    for (const item of ITEM_WORDS) {
      const answers: Parameters<typeof lookUpWord>[1][number][] = [];
      let state = lookUpWord(item, answers);
      while (state.outcome === null) {
        answers.push(state.asked.at(-1)!.answers[0]!);
        state = lookUpWord(item, answers);
        expect(answers.length).toBeLessThan(5);
      }
      expect(state.outcome).not.toHaveProperty('ask');
    }
  });
});

describe('科目を選ぶだけの場面', () => {
  // どの答えの道もたどり、尋ねる質問と行き着く先を集める
  function walk(item: ItemWord, answers: AnswerId[] = []): WordLookup[] {
    const state = lookUpWord(item, answers);
    if (state.outcome !== null) {
      return [state];
    }
    return state.asked.at(-1)!.answers.flatMap((a) => walk(item, [...answers, a]));
  }
  const all = ITEM_WORDS.flatMap((item) => walk(item));

  test('源泉徴収は尋ねず、無い場合の科目に進む', () => {
    expect(all.flatMap((s) => s.asked.map((q) => q.question))).not.toContain('withhold');
    const design = lookUpWord(
      ITEM_WORDS.find((w) => w.id === 'designOrder')!,
      [],
    );
    expect(design).toMatchObject({ asked: [], outcome: { account: '5240' } });
  });

  test('借方・貸方の入力へ送る結果には、代わりに示す科目の組がある', () => {
    const reasons = all.flatMap((s) =>
      s.outcome && 'goto' in s.outcome && s.outcome.goto === 'detailed' ? [s.outcome.reason] : [],
    );
    expect([...new Set(reasons)].sort()).toEqual(Object.keys(DETAILED_ACCOUNTS).sort());
    const chart = new Set(ACCOUNTS_2026.map((a) => a.code));
    expect(
      Object.values(DETAILED_ACCOUNTS)
        .flat()
        .filter((c) => !chart.has(c!)),
    ).toEqual([]);
  });
});
