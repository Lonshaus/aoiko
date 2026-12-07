import { describe, expect, test } from 'vitest';
import { COARSE_REPORT_INTERVAL_MS, evaluateRegexRule, type RegexMode } from './rule-regex-match';
// 照合結果は new RegExp(pattern).test(description) と同じであること。時間のかかるパターンはここでは実行しない。
const DESCRIPTIONS = [
  'Amazon.co.jp',
  'Amazon 返金',
  'AWS Charge',
  '電気料金 TEPCO',
  'ＴＥＰＣＯ',
  'abcabc',
  'abcabd',
  'カード　支払',
  'カード 支払',
  '🍣 寿司',
  '寿司',
  '',
];

const PATTERNS = [
  'amazon',
  'Amazon',
  '電気|TEPCO',
  '^AWS',
  'TEPCO$',
  '^(?!.*返金)Amazon',
  '(abc)\\1',
  'カード\\s支払',
  '^.\\s寿司$',
  '^🍣 ',
  '^$',
];

type Report = { last: number; matched: number[] };

function run(
  pattern: string,
  descriptions: readonly string[],
  options: {
    startIndex?: number;
    mode?: RegexMode;
    now?: () => number;
    matcher?: (re: RegExp, text: string) => boolean;
  } = {},
) {
  const reports: Report[] = [];
  const result = evaluateRegexRule(
    pattern,
    descriptions,
    options.startIndex ?? 0,
    options.mode ?? 'coarse',
    (last, matched) => reports.push({ last, matched: [...matched] }),
    options.now ?? (() => 0),
    options.matcher,
  );
  return { result, reports };
}

describe('evaluateRegexRule：照合結果', () => {
  test.each(PATTERNS)('パターン %j の一致は new RegExp().test() と同じ', (pattern) => {
    const expected = DESCRIPTIONS.flatMap((d, i) => (new RegExp(pattern).test(d) ? [i] : []));
    for (const mode of ['coarse', 'exact'] as const) {
      const { result, reports } = run(pattern, DESCRIPTIONS, { mode });
      expect(result).toEqual({ kind: 'done', matched: expected });
      expect(reports.flatMap((r) => r.matched)).toEqual(expected);
    }
  });

  test('先読み・後方参照・全角空白の \\s・サロゲートペアの例が実際に効いている', () => {
    expect(run('^(?!.*返金)Amazon', DESCRIPTIONS).result).toEqual({ kind: 'done', matched: [0] });
    expect(run('(abc)\\1', DESCRIPTIONS).result).toEqual({ kind: 'done', matched: [5] });
    expect(run('カード\\s支払', DESCRIPTIONS).result).toEqual({ kind: 'done', matched: [7, 8] });
    // フラグ無しなので . はサロゲートペアの片方にしか当たらない（従来どおり）。
    expect(run('^.\\s寿司$', DESCRIPTIONS).result).toEqual({ kind: 'done', matched: [] });
  });

  test('正規表現として正しくないパターンは invalid を返し、報告しない', () => {
    for (const pattern of ['(', '[a-', '*a', 'a{2,1}']) {
      const { result, reports } = run(pattern, DESCRIPTIONS);
      expect(result).toEqual({ kind: 'invalid' });
      expect(reports).toEqual([]);
    }
  });

  test('startIndex より前の行は照合しない', () => {
    const { result, reports } = run('Amazon', DESCRIPTIONS, { startIndex: 1, mode: 'exact' });
    expect(result).toEqual({ kind: 'done', matched: [1] });
    expect(reports[0]).toEqual({ last: 1, matched: [1] });
    expect(reports.map((r) => r.last)).toEqual(DESCRIPTIONS.slice(1).map((_, i) => i + 1));
  });

  test('startIndex が末尾を越えていれば何も照合せず done', () => {
    const { result, reports } = run('a', ['a', 'b'], { startIndex: 2 });
    expect(result).toEqual({ kind: 'done', matched: [] });
    expect(reports).toEqual([]);
  });
});

describe('evaluateRegexRule：test() が投げた行', () => {
  test('その行は不一致として扱い、後ろの行も照合を続ける', () => {
    const seen: string[] = [];
    const matcher = (re: RegExp, text: string) => {
      seen.push(text);
      if (text === 'boom') {
        throw new RangeError('Maximum call stack size exceeded');
      }
      return re.test(text);
    };
    const { result, reports } = run('o', ['foo', 'boom', 'zoo', 'bar'], {
      mode: 'exact',
      matcher,
    });
    expect(seen).toEqual(['foo', 'boom', 'zoo', 'bar']);
    expect(result).toEqual({ kind: 'done', matched: [0, 2] });
    expect(reports).toEqual([
      { last: 0, matched: [0] },
      { last: 1, matched: [] },
      { last: 2, matched: [2] },
      { last: 3, matched: [] },
    ]);
  });
});

describe('evaluateRegexRule：進み具合の報告', () => {
  test("'exact' では 1 行ごとに報告する", () => {
    const { reports } = run('a', ['a', 'b', 'a'], { mode: 'exact' });
    expect(reports).toEqual([
      { last: 0, matched: [0] },
      { last: 1, matched: [] },
      { last: 2, matched: [2] },
    ]);
  });

  test("'coarse' では時計が進まなければ最後に 1 回だけ報告する", () => {
    const { reports } = run('a', ['a', 'b', 'a', 'c'], { mode: 'coarse' });
    expect(reports).toEqual([{ last: 3, matched: [0, 2] }]);
  });

  test("'coarse' では前の報告から 50 ms 経った行で報告し、最後にも報告する", () => {
    // 行を 1 つ照合するたびに時計を 20 ms 進める。
    let clock = 0;
    let calls = 0;
    const now = () => clock;
    const matcher = (re: RegExp, text: string) => {
      calls += 1;
      clock += 20;
      return re.test(text);
    };
    const descriptions = ['a', 'b', 'a', 'b', 'a', 'b', 'a'];
    const { result, reports } = run('a', descriptions, { mode: 'coarse', now, matcher });
    expect(calls).toBe(7);
    expect(COARSE_REPORT_INTERVAL_MS).toBe(50);
    expect(reports).toEqual([
      { last: 2, matched: [0, 2] },
      { last: 5, matched: [4] },
      { last: 6, matched: [6] },
    ]);
    expect(result).toEqual({ kind: 'done', matched: [0, 2, 4, 6] });
  });

  test('報告した位置より前の行はすべて報告済み（一致の取りこぼしが無い）', () => {
    let clock = 0;
    const matcher = (re: RegExp, text: string) => {
      clock += 17;
      return re.test(text);
    };
    const descriptions = Array.from({ length: 40 }, (_, i) => (i % 3 === 0 ? 'hit' : 'miss'));
    const { reports } = run('hit', descriptions, { now: () => clock, matcher });
    let covered = -1;
    const matched: number[] = [];
    for (const r of reports) {
      expect(r.last).toBeGreaterThan(covered);
      for (const i of r.matched) {
        expect(i).toBeGreaterThan(covered);
        expect(i).toBeLessThanOrEqual(r.last);
      }
      matched.push(...r.matched);
      covered = r.last;
    }
    expect(covered).toBe(descriptions.length - 1);
    expect(matched).toEqual(descriptions.flatMap((d, i) => (d === 'hit' ? [i] : [])));
  });
});
