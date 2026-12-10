import { describe, expect, test } from 'vitest';
import {
  COARSE_REPORT_INTERVAL_MS,
  evaluateRegexRule,
  SLOW_MATCH_MS,
  type RegexMode,
} from './rule-regex-match';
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

describe('evaluateRegexRule：時間のかかった照合', () => {
  // 行ごとの照合時間を決め打ちにする。matcher が呼ばれるたびに、その行の分だけ時計を進める。
  function timed(cost: (text: string) => number) {
    let clock = 0;
    return {
      now: () => clock,
      matcher: (re: RegExp, text: string) => {
        clock += cost(text);
        return re.test(text);
      },
    };
  }

  test('不一致に 50 ms 以上かかった行は slow として返し、その前の行までを報告してから止まる', () => {
    expect(SLOW_MATCH_MS).toBe(50);
    const seen: string[] = [];
    const clock = timed((text) => (text === 'aSLOW!' ? 50 : 1));
    const matcher = (re: RegExp, text: string) => {
      seen.push(text);
      return clock.matcher(re, text);
    };
    const { result, reports } = run('^a+$', ['aa', 'b', 'aSLOW!', 'aaa'], {
      mode: 'coarse',
      now: clock.now,
      matcher,
    });
    expect(result).toEqual({ kind: 'slow', index: 2 });
    expect(reports).toEqual([{ last: 1, matched: [0] }]);
    expect(seen).toEqual(['aa', 'b', 'aSLOW!', 'aSLOW!']);
  });

  test('1 回目だけ遅かった不一致は slow にせず、次の行へ進む', () => {
    let clock = 0;
    const seen: string[] = [];
    const matcher = (re: RegExp, text: string) => {
      seen.push(text);
      clock += text === 'b' && seen.filter((t) => t === 'b').length === 1 ? 100 : 1;
      return re.test(text);
    };
    const { result } = run('^a+$', ['aa', 'b', 'aaa'], {
      mode: 'exact',
      now: () => clock,
      matcher,
    });
    expect(result).toEqual({ kind: 'done', matched: [0, 2] });
    expect(seen).toEqual(['aa', 'b', 'b', 'aaa']);
  });

  test('2 回とも遅い不一致だけを slow にする。照合は 1 行につき 2 回まで', () => {
    let clock = 0;
    let calls = 0;
    const matcher = (re: RegExp, text: string) => {
      calls += 1;
      clock += text === 'b' ? 100 : 1;
      return re.test(text);
    };
    const { result } = run('^a+$', ['aa', 'b', 'aaa'], { now: () => clock, matcher });
    expect(result).toEqual({ kind: 'slow', index: 1 });
    expect(calls).toBe(3);
  });

  test('遅かった 1 回目の後に 2 回目が一致すれば、その行は一致として数える', () => {
    let clock = 0;
    let calls = 0;
    const matcher = () => {
      calls += 1;
      clock += 100;
      return calls === 2;
    };
    const { result } = run('x', ['a'], { now: () => clock, matcher });
    expect(result).toEqual({ kind: 'done', matched: [0] });
  });

  test('遅かった一致は 2 回目を測らずに信じる', () => {
    let calls = 0;
    let clock = 0;
    const matcher = () => {
      calls += 1;
      clock += 5000;
      return true;
    };
    const { result } = run('x', ['a'], { now: () => clock, matcher });
    expect(result).toEqual({ kind: 'done', matched: [0] });
    expect(calls).toBe(1);
  });

  test('一致なら時間がかかっても一致として扱う', () => {
    const clock = timed((text) => (text === 'aaaa' ? 5000 : 1));
    const { result } = run('^a+$', ['aaaa', 'b'], { now: clock.now, matcher: clock.matcher });
    expect(result).toEqual({ kind: 'done', matched: [0] });
  });

  test('50 ms 未満の不一致はそのまま不一致', () => {
    const clock = timed(() => SLOW_MATCH_MS - 1);
    const { result } = run('^a+$', ['b', 'c', 'aa'], { mode: 'exact', ...clock });
    expect(result).toEqual({ kind: 'done', matched: [2] });
  });

  test('先頭の行が slow なら、まだ何も照合していない位置を報告してから返す', () => {
    const clock = timed(() => 60);
    const { result, reports } = run('^a+$', ['b', 'aa'], { startIndex: 0, ...clock });
    expect(result).toEqual({ kind: 'slow', index: 0 });
    expect(reports).toEqual([{ last: -1, matched: [] }]);
  });

  test("'exact' では報告済みの行を重ねて報告しないが、遅い行の 2 回目の前に直前の位置をもう一度報告する", () => {
    const clock = timed((text) => (text === 'SLOW' ? 80 : 1));
    const { result, reports } = run('^a', ['a', 'b', 'SLOW'], { mode: 'exact', ...clock });
    expect(result).toEqual({ kind: 'slow', index: 2 });
    expect(reports).toEqual([
      { last: 0, matched: [0] },
      { last: 1, matched: [] },
      { last: 1, matched: [] },
    ]);
  });

  describe('2 回目の照合に別の持ち時間を渡す', () => {
    // 照合と報告の順を 1 本の記録に残す。主スレッドは報告のたびにタイマーを張り直す。
    function traced(cost: (text: string, attempt: number) => number) {
      const events: string[] = [];
      const attempts = new Map<string, number>();
      let clock = 0;
      const matcher = (re: RegExp, text: string) => {
        const attempt = (attempts.get(text) ?? 0) + 1;
        attempts.set(text, attempt);
        events.push(`match:${text}#${attempt}`);
        clock += cost(text, attempt);
        return re.test(text);
      };
      return {
        events,
        now: () => clock,
        matcher,
        onProgress: (last: number, matched: number[]) =>
          events.push(`report:${last}[${matched.join(',')}]`),
      };
    }

    function evaluate(
      t: ReturnType<typeof traced>,
      descriptions: string[],
      mode: RegexMode,
      startIndex = 0,
    ) {
      return evaluateRegexRule(
        '^a+$',
        descriptions,
        startIndex,
        mode,
        t.onProgress,
        t.now,
        t.matcher,
      );
    }

    test("'exact': 遅かった不一致の 2 回目の前に、直前の位置を報告する", () => {
      const t = traced((text, attempt) => (text === 'b' && attempt === 1 ? 100 : 1));
      const result = evaluate(t, ['aa', 'b', 'aaa'], 'exact');
      expect(result).toEqual({ kind: 'done', matched: [0, 2] });
      expect(t.events).toEqual([
        'match:aa#1',
        'report:0[0]',
        'match:b#1',
        'report:0[]',
        'match:b#2',
        'report:1[]',
        'match:aaa#1',
        'report:2[2]',
      ]);
    });

    test("'coarse': 溜まっていた一致も同じ報告で渡し、あとで重ねて報告しない", () => {
      const t = traced((text, attempt) => (text === 'b' && attempt === 1 ? 60 : 0));
      const result = evaluate(t, ['aa', 'aaa', 'b', 'aaaa'], 'coarse');
      expect(result).toEqual({ kind: 'done', matched: [0, 1, 3] });
      expect(t.events).toEqual([
        'match:aa#1',
        'match:aaa#1',
        'match:b#1',
        'report:1[0,1]',
        'match:b#2',
        'match:aaaa#1',
        'report:3[3]',
      ]);
    });

    test('走査の先頭の行が遅いときは、startIndex の 1 つ前を報告してから 2 回目を測る', () => {
      const t = traced((text, attempt) => (text === 'b' && attempt === 1 ? 100 : 1));
      evaluate(t, ['aa', 'aa', 'b', 'aa'], 'coarse', 2);
      expect(t.events.slice(0, 3)).toEqual(['match:b#1', 'report:1[]', 'match:b#2']);
    });

    test('2 回とも遅いときも、2 回目の前に 1 回だけ報告してから slow を返す', () => {
      const t = traced((text) => (text === 'b' ? 100 : 1));
      const result = evaluate(t, ['aa', 'b', 'aaa'], 'exact');
      expect(result).toEqual({ kind: 'slow', index: 1 });
      expect(t.events).toEqual([
        'match:aa#1',
        'report:0[0]',
        'match:b#1',
        'report:0[]',
        'match:b#2',
      ]);
    });

    test('遅くない不一致と、遅かった一致は 2 回目も報告も増やさない', () => {
      const t = traced((text) => (text === 'aaaa' ? 500 : 49));
      evaluate(t, ['b', 'aaaa'], 'exact');
      expect(t.events).toEqual(['match:b#1', 'report:0[]', 'match:aaaa#1', 'report:1[1]']);
    });
  });

  test('照合が投げた行も、時間がかかっていれば slow', () => {
    let clock = 0;
    const matcher = (_re: RegExp, text: string) => {
      clock += 70;
      if (text === 'boom') {
        throw new RangeError('Maximum call stack size exceeded');
      }
      return false;
    };
    const { result } = run('x', ['a', 'b', 'boom'], { startIndex: 2, now: () => clock, matcher });
    expect(result).toEqual({ kind: 'slow', index: 2 });
  });
});
