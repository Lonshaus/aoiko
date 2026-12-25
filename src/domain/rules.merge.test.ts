import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { db } from '../db/db';
import type { ParserRule, Vendor } from '../db/types';
import {
  classifyDescriptions,
  findMatchingRule,
  findVendorByDefaultAccount,
  loadRules,
  type CheckRegex,
  type DescriptionClassification,
  type EvaluateRegex,
  type RegexRuleEvaluation,
  type RegexValidity,
} from './rules';
// 正規表現ルールを worker に任せても、判定の順と短絡が findMatchingRule と同じであること。
// evaluateRegex は偽物（時間のかからないパターンを new RegExp で照合するか、結果を決め打ちする）。
function rule(id: string, matchType: ParserRule['matchType'], pattern: string, priority: number) {
  return { id, matchType, pattern, accountCode: `A-${id}`, priority, hitCount: 0 };
}

type Call = { pattern: string; descriptions: string[] };

function evaluation(
  partial: Partial<Extract<RegexRuleEvaluation, { kind: 'done' }>> = {},
): RegexRuleEvaluation {
  return {
    kind: 'done',
    matched: new Set(),
    undetermined: new Set(),
    invalid: false,
    timedOut: false,
    unavailable: false,
    ...partial,
  };
}
// 決め打ちの結果を持たないパターンは、時間のかからない照合で決める。
function fakeEvaluator(
  calls: Call[],
  override: (pattern: string, descriptions: readonly string[]) => RegexRuleEvaluation | null = () =>
    null,
): EvaluateRegex {
  return async (pattern, descriptions) => {
    calls.push({ pattern, descriptions: [...descriptions] });
    const forced = override(pattern, descriptions);
    if (forced !== null) {
      return forced;
    }
    let re: RegExp;
    try {
      re = new RegExp(pattern);
    } catch {
      return evaluation({ invalid: true });
    }
    const matched = new Set<number>();
    descriptions.forEach((d, i) => {
      if (re.test(d)) {
        matched.add(i);
      }
    });
    return evaluation({ matched });
  };
}

type Row = { accountCode: string; ruleId: string; vendorMatched: boolean; undetermined: boolean };
// import-draft と同じ形に落として比べる。
function toRow(c: DescriptionClassification): Row {
  switch (c.kind) {
    case 'rule':
      return {
        accountCode: c.rule.accountCode ?? '',
        ruleId: c.rule.id,
        vendorMatched: false,
        undetermined: false,
      };
    case 'vendor':
      return {
        accountCode: c.vendor.defaultAccountCode ?? '',
        ruleId: '',
        vendorMatched: true,
        undetermined: false,
      };
    case 'undetermined':
      return { accountCode: '', ruleId: '', vendorMatched: false, undetermined: true };
    case 'none':
      return { accountCode: '', ruleId: '', vendorMatched: false, undetermined: false };
  }
}

function legacy(rules: ParserRule[], vendors: Vendor[], description: string): Row {
  const r = findMatchingRule(rules, description);
  const v = r ? null : findVendorByDefaultAccount(vendors, description);
  return {
    accountCode: r?.accountCode ?? v?.defaultAccountCode ?? '',
    ruleId: r?.id ?? '',
    vendorMatched: v !== null,
    undetermined: false,
  };
}

async function classify(
  rules: ParserRule[],
  vendors: Vendor[],
  descriptions: string[],
  evaluate: EvaluateRegex,
) {
  const result = await classifyDescriptions(rules, descriptions, evaluate, vendors);
  if (result === null) {
    throw new Error('aborted');
  }
  return { ...result, mapped: result.rows.map(toRow) };
}

beforeEach(async () => {
  await db.delete();
  await db.open();
});

afterEach(async () => {
  await db.delete();
});

describe('(i) 上位のルールが決めた行は下位の正規表現ルールに渡さない', () => {
  test.each([
    ['description-includes', 'amazon'],
    ['vendor-name', 'Amazon'],
    ['regex', '^Amazon'],
  ] as const)('上位が %s のとき', async (matchType, pattern) => {
    await db.parserRules.bulkAdd([
      rule('high', matchType, pattern, 20),
      rule('low', 'regex', 'HANG-IF-SEEN', 10),
    ]);
    const rules = await loadRules();
    const calls: Call[] = [];
    // 下位のルールに上位で決まった行が渡れば、判定できなかったことにしてしまう偽物。
    const evaluate = fakeEvaluator(calls, (p, ds) =>
      p === 'HANG-IF-SEEN'
        ? evaluation({
            undetermined: new Set(ds.flatMap((d, i) => (d.startsWith('Amazon') ? [i] : []))),
            timedOut: ds.some((d) => d.startsWith('Amazon')),
          })
        : null,
    );
    const { mapped, timedOutRules } = await classify(
      rules,
      [],
      ['Amazon 書籍', 'Rakuten', 'Amazon 書籍'],
      evaluate,
    );
    const low = calls.filter((c) => c.pattern === 'HANG-IF-SEEN');
    expect(low).toEqual([{ pattern: 'HANG-IF-SEEN', descriptions: ['Rakuten'] }]);
    expect(timedOutRules).toEqual([]);
    expect(mapped.map((r) => r.ruleId)).toEqual(['high', '', 'high']);
  });

  test('同じ取引内容は 1 回だけ渡し、結果はその内容のすべての行に戻す', async () => {
    await db.parserRules.add(rule('r', 'regex', '電気', 5));
    const calls: Call[] = [];
    const { mapped } = await classify(
      await loadRules(),
      [],
      ['電気料金', 'ガス', '電気料金', 'ガス', '電気料金'],
      fakeEvaluator(calls),
    );
    expect(calls).toEqual([{ pattern: '電気', descriptions: ['電気料金', 'ガス'] }]);
    expect(mapped.map((r) => r.ruleId)).toEqual(['r', '', 'r', '', 'r']);
  });
});

describe('(ii) すべて判定できたときは従来の結果と同じ', () => {
  const VENDORS: Vendor[] = [
    { id: 'v1', name: 'TEPCO', defaultAccountCode: '5130' },
    { id: 'v2', name: '東京電力', defaultAccountCode: '5131' },
    { id: 'v3', name: 'Amazon', defaultAccountCode: '5200' },
    { id: 'v4', name: 'ヤマト' },
  ];
  const DESCRIPTIONS = [
    'Amazon.co.jp 書籍',
    'Amazon 返金',
    'AMAZON MARKETPLACE',
    'AWS Charge',
    '電気料金 TEPCO',
    '東京電力 電気料金',
    'ヤマト運輸',
    'Netflix',
    'カード　支払',
    '',
    'Amazon.co.jp 書籍',
  ];

  test('優先度の同点・照合方式の混在・正しくない正規表現を含む一覧', async () => {
    await db.parserRules.bulkAdd([
      rule('a', 'regex', '^(?!.*返金)Amazon', 30),
      rule('b', 'description-includes', 'amazon', 20),
      rule('c', 'regex', 'TEPCO|電気', 20),
      rule('d', 'vendor-name', '東京電力', 20),
      rule('e', 'regex', '(', 15),
      rule('f', 'regex', 'カード\\s支払', 10),
      rule('g', 'description-includes', 'aws', 10),
      rule('h', 'regex', '^$', 1),
    ]);
    const rules = await loadRules();
    const calls: Call[] = [];
    const { mapped, invalidRules, timedOutRules, workerUnavailable } = await classify(
      rules,
      VENDORS,
      DESCRIPTIONS,
      fakeEvaluator(calls),
    );
    expect(mapped).toEqual(DESCRIPTIONS.map((d) => legacy(rules, VENDORS, d)));
    expect(invalidRules.map((r) => r.id)).toEqual(['e']);
    expect(timedOutRules).toEqual([]);
    expect(workerUnavailable).toBe(false);
    // 各正規表現ルールは、上位で決まらなかった内容だけを受け取る。
    for (const call of calls) {
      const index = rules.findIndex((r) => r.pattern === call.pattern);
      const higher = rules.slice(0, index);
      const expected = [...new Set(DESCRIPTIONS)].filter(
        (d) => findMatchingRule(higher, d) === null,
      );
      expect(call.descriptions).toEqual(expected);
    }
  });

  test('下位の正規表現ルールが、上位で決まった行でだけ止まる場合も結果は同じ', async () => {
    await db.parserRules.bulkAdd([
      rule('top', 'description-includes', 'amazon', 50),
      rule('slow', 'regex', 'SLOW', 40),
      rule('tie1', 'regex', 'TEPCO', 40),
      rule('next', 'description-includes', '電気', 30),
    ]);
    const rules = await loadRules();
    const calls: Call[] = [];
    const evaluate = fakeEvaluator(calls, (p, ds) =>
      p === 'SLOW'
        ? evaluation({
            undetermined: new Set(ds.flatMap((d, i) => (/amazon/i.test(d) ? [i] : []))),
            timedOut: ds.some((d) => /amazon/i.test(d)),
          })
        : null,
    );
    const { mapped, timedOutRules } = await classify(rules, VENDORS, DESCRIPTIONS, evaluate);
    expect(mapped).toEqual(DESCRIPTIONS.map((d) => legacy(rules, VENDORS, d)));
    expect(timedOutRules).toEqual([]);
    expect(
      calls.find((c) => c.pattern === 'SLOW')!.descriptions.some((d) => /amazon/i.test(d)),
    ).toBe(false);
  });

  test('上位の正規表現ルールが判定できなかった行は、下位のルールや取引先が一致しても判定できないまま', async () => {
    await db.parserRules.bulkAdd([
      rule('slow', 'regex', 'SLOW', 40),
      rule('next', 'description-includes', 'tepco', 30),
      rule('later', 'regex', 'TEPCO', 20),
    ]);
    const rules = await loadRules();
    const calls: Call[] = [];
    const evaluate = fakeEvaluator(calls, (p, ds) =>
      p === 'SLOW'
        ? evaluation({
            undetermined: new Set(
              ds.flatMap((d, i) => (d.includes('TEPCO') || d === 'Amazon 返金' ? [i] : [])),
            ),
            timedOut: true,
          })
        : null,
    );
    const { mapped, timedOutRules } = await classify(rules, VENDORS, DESCRIPTIONS, evaluate);
    // 4: TEPCO（下位のルールにも取引先にも一致する）、1: Amazon 返金（取引先に一致する）
    expect(mapped[4]).toEqual({
      accountCode: '',
      ruleId: '',
      vendorMatched: false,
      undetermined: true,
    });
    expect(mapped[1]).toEqual({
      accountCode: '',
      ruleId: '',
      vendorMatched: false,
      undetermined: true,
    });
    expect(mapped[0]).toEqual(legacy(rules, VENDORS, DESCRIPTIONS[0]!));
    expect(timedOutRules).toEqual([{ rule: rules[0], undeterminedRows: 2 }]);
    expect(calls.find((c) => c.pattern === 'TEPCO')!.descriptions).not.toContain('電気料金 TEPCO');
  });
});

describe('(iii) worker を使えないとき', () => {
  const VENDORS: Vendor[] = [{ id: 'v', name: 'TEPCO', defaultAccountCode: '5130' }];

  test('報告の無い使えない結果なら、残りの行はすべて判定できず、主スレッドでも下位でも照合しない', async () => {
    await db.parserRules.bulkAdd([
      rule('top', 'description-includes', 'amazon', 50),
      rule('re1', 'regex', 'TEPCO', 40),
      rule('inc', 'description-includes', 'tepco', 30),
      rule('re2', 'regex', '.', 20),
    ]);
    const rules = await loadRules();
    const calls: Call[] = [];
    const evaluate = fakeEvaluator(calls, (p, ds) =>
      p === 'TEPCO'
        ? evaluation({ undetermined: new Set(ds.map((_, i) => i)), unavailable: true })
        : null,
    );
    const descriptions = ['Amazon 書籍', '電気料金 TEPCO', 'TEPCO', 'ガス'];
    const { mapped, workerUnavailable, timedOutRules } = await classify(
      rules,
      VENDORS,
      descriptions,
      evaluate,
    );
    expect(workerUnavailable).toBe(true);
    expect(timedOutRules).toEqual([]);
    expect(mapped[0]!.ruleId).toBe('top');
    for (const row of mapped.slice(1)) {
      expect(row).toEqual({
        accountCode: '',
        ruleId: '',
        vendorMatched: false,
        undetermined: true,
      });
    }
    expect(calls.map((c) => c.pattern)).toEqual(['TEPCO']);
  });

  test('異常終了の前に不一致と報告された行は、間に正規表現ルールが無ければ下位のルールへ進む', async () => {
    await db.parserRules.bulkAdd([
      rule('re1', 'regex', 'X', 40),
      rule('inc', 'description-includes', 'tepco', 30),
      rule('inc2', 'description-includes', 'ガス', 25),
      rule('re2', 'regex', '.', 20),
      rule('inc3', 'description-includes', '水道', 10),
    ]);
    const rules = await loadRules();
    const calls: Call[] = [];
    // 渡された順：0 TEPCO、1 ガス、2 水道、3 X 一致、4 未報告。0〜3 は報告済み。
    const evaluate = fakeEvaluator(calls, (p) =>
      p === 'X'
        ? evaluation({ matched: new Set([3]), undetermined: new Set([4]), unavailable: true })
        : null,
    );
    const descriptions = ['TEPCO 電気', 'ガス代', '水道代', 'X 一致', '未報告'];
    const { mapped } = await classify(rules, VENDORS, descriptions, evaluate);
    expect(mapped.map((r) => (r.undetermined ? 'undetermined' : r.ruleId))).toEqual([
      'inc',
      'inc2',
      'undetermined',
      're1',
      'undetermined',
    ]);
    // 水道代は下位の inc3 にも一致するが、その前の正規表現ルール re2 で判定できないことになる。
    expect(mapped[2]).toEqual({
      accountCode: '',
      ruleId: '',
      vendorMatched: false,
      undetermined: true,
    });
    expect(calls.map((c) => c.pattern)).toEqual(['X']);
  });

  test('取消しなら null を返す', async () => {
    await db.parserRules.add(rule('re', 'regex', 'a', 1));
    const result = await classifyDescriptions(await loadRules(), ['a'], async () => ({
      kind: 'aborted',
    }));
    expect(result).toBeNull();
  });
});

describe('走査が届かなかった正規表現ルールも、worker で確かめて正しくないものを知らせる', () => {
  const NativeRegExp = globalThis.RegExp;
  const nativeString = {
    match: String.prototype.match,
    matchAll: String.prototype.matchAll,
    search: String.prototype.search,
  };

  function restoreRegexSpy(): void {
    globalThis.RegExp = NativeRegExp;
    String.prototype.match = nativeString.match;
    String.prototype.matchAll = nativeString.matchAll;
    String.prototype.search = nativeString.search;
  }
  // 実行中に主スレッドで文字列から正規表現が作られたら、その元の文字列を記録する。
  async function watchMainThreadRegex<T>(
    run: () => Promise<T>,
  ): Promise<{ value: T; sources: string[] }> {
    const sources: string[] = [];
    const record = (arg: unknown) => {
      if (!(arg instanceof NativeRegExp)) {
        sources.push(String(arg));
      }
    };
    function wrap<F extends (...args: never[]) => unknown>(native: F): F {
      return function (this: unknown, ...args: unknown[]) {
        record(args[0]);
        return Reflect.apply(native, this, args);
      } as unknown as F;
    }
    globalThis.RegExp = new Proxy(NativeRegExp, {
      construct(target, args: unknown[]) {
        sources.push(String(args[0]));
        return Reflect.construct(target, args) as object;
      },
      apply(target, thisArg, args: unknown[]) {
        sources.push(String(args[0]));
        return Reflect.apply(target, thisArg, args) as unknown;
      },
    });
    String.prototype.match = wrap(nativeString.match);
    String.prototype.matchAll = wrap(nativeString.matchAll);
    String.prototype.search = wrap(nativeString.search);
    try {
      return { value: await run(), sources };
    } finally {
      restoreRegexSpy();
    }
  }
  // 決め打ちの結果だけを返す（正規表現を作らない）。
  function scripted(
    calls: Call[],
    answer: (pattern: string, descriptions: readonly string[]) => RegexRuleEvaluation,
  ): EvaluateRegex {
    return async (pattern, descriptions) => {
      calls.push({ pattern, descriptions: [...descriptions] });
      return answer(pattern, descriptions);
    };
  }

  function fakeCheck(answers: Record<string, RegexValidity>, otherwise: RegexValidity = 'valid') {
    const table = new Map(Object.entries(answers));
    const checked: string[] = [];
    const check: CheckRegex = async (pattern) => {
      checked.push(pattern);
      return table.get(pattern) ?? otherwise;
    };
    return { checked, check };
  }

  async function classifyChecked(
    rules: ParserRule[],
    descriptions: string[],
    evaluate: EvaluateRegex,
    check: CheckRegex,
  ) {
    const { value, sources } = await watchMainThreadRegex(() =>
      classifyDescriptions(rules, descriptions, evaluate, [], check),
    );
    if (value === null) {
      throw new Error('aborted');
    }
    return { ...value, mapped: value.rows.map(toRow), sources };
  }

  afterEach(() => {
    restoreRegexSpy();
  });

  test('(i) すべての行が上位で決まっても、下位の正しくない正規表現ルールを知らせる', async () => {
    await db.parserRules.bulkAdd([
      rule('high', 'description-includes', 'a', 20),
      rule('low', 'regex', '(', 10),
    ]);
    const rules = await loadRules();
    const descriptions = ['a1', 'A2', 'a1'];
    const calls: Call[] = [];
    const { checked, check } = fakeCheck({ '(': 'invalid' });
    const result = await classifyChecked(
      rules,
      descriptions,
      scripted(calls, () => evaluation()),
      check,
    );
    expect(result.sources).not.toContain('(');
    expect(result.invalidRules.map((r) => r.id)).toEqual(['low']);
    expect(calls).toEqual([]);
    expect(checked).toEqual(['(']);
    expect(result.mapped).toEqual(descriptions.map((d) => legacy(rules, [], d)));
    expect(result.timedOutRules).toEqual([]);
    expect(result.workerUnavailable).toBe(false);
  });

  test('(ii) 走査で見つけたものと、走査の後で確かめたものを、ルールの順に並べる', async () => {
    await db.parserRules.bulkAdd([
      rule('bad1', 'regex', '(', 30),
      rule('inc', 'description-includes', 'a', 20),
      rule('ok', 'regex', 'x', 15),
      rule('bad2', 'regex', '[a-', 10),
    ]);
    const calls: Call[] = [];
    const { checked, check } = fakeCheck({ '[a-': 'invalid' });
    const result = await classifyDescriptions(
      await loadRules(),
      ['a1', 'a2'],
      fakeEvaluator(calls),
      [],
      check,
    );
    expect(result!.invalidRules.map((r) => r.id)).toEqual(['bad1', 'bad2']);
    expect(calls.map((c) => c.pattern)).toEqual(['(']);
    expect(checked).toEqual(['x', '[a-']);
  });

  test.each([
    [
      '使えない結果の後に行が残らないとき',
      (p: string, ds: readonly string[]) =>
        p === 'TEPCO'
          ? evaluation({ undetermined: new Set(ds.map((_, i) => i)), unavailable: true })
          : evaluation(),
    ],
    [
      '使えない結果の後も行が残り、次の正規表現ルールで判定できないことになるとき',
      (p: string) =>
        p === 'TEPCO'
          ? evaluation({ undetermined: new Set([0]), unavailable: true })
          : evaluation(),
    ],
  ])('(iii) %s、残りの正規表現ルールは確かめず知らせない', async (_, answer) => {
    await db.parserRules.bulkAdd([
      rule('top', 'description-includes', 'amazon', 50),
      rule('re1', 'regex', 'TEPCO', 40),
      rule('re2', 'regex', '(', 30),
      rule('inc', 'description-includes', 'gas', 20),
      rule('re3', 'regex', '[a-', 10),
    ]);
    const calls: Call[] = [];
    const { checked, check } = fakeCheck({}, 'invalid');
    const result = await classifyChecked(
      await loadRules(),
      ['Amazon', 'TEPCO', 'gas'],
      scripted(calls, answer),
      check,
    );
    for (const pattern of ['(', '[a-']) {
      expect(result.sources).not.toContain(pattern);
    }
    expect(checked).toEqual([]);
    expect(result.invalidRules).toEqual([]);
    expect(result.workerUnavailable).toBe(true);
    expect(calls.map((c) => c.pattern)).toEqual(['TEPCO']);
  });

  test('(iv) 確かめられなかったら、そのルールも残りも主スレッドで確かめず知らせない', async () => {
    await db.parserRules.bulkAdd([
      rule('high', 'description-includes', 'a', 20),
      rule('paren', 'regex', '(', 10),
      rule('bracket', 'regex', '[a-', 5),
    ]);
    const rules = await loadRules();
    const descriptions = ['a1', 'a2'];
    const { checked, check } = fakeCheck({ '(': 'unknown' }, 'invalid');
    const result = await classifyChecked(
      rules,
      descriptions,
      scripted([], () => evaluation()),
      check,
    );
    for (const pattern of ['(', '[a-']) {
      expect(result.sources).not.toContain(pattern);
    }
    expect(result.invalidRules).toEqual([]);
    expect(checked).toEqual(['(']);
    expect(result.mapped).toEqual(descriptions.map((d) => legacy(rules, [], d)));
    expect(result.timedOutRules).toEqual([]);
    expect(result.workerUnavailable).toBe(false);
  });

  test('(v) 確かめている間に取り消されたら null を返す', async () => {
    await db.parserRules.bulkAdd([
      rule('high', 'description-includes', 'a', 20),
      rule('low', 'regex', '(', 10),
    ]);
    const { check } = fakeCheck({ '(': 'aborted' });
    expect(
      await classifyDescriptions(await loadRules(), ['a'], async () => evaluation(), [], check),
    ).toBeNull();
  });

  test('(vi) 走査で評価したパターンや同じパターンは確かめ直さず、ルールごとに知らせる', async () => {
    await db.parserRules.bulkAdd([
      rule('walkBad', 'regex', '(', 50),
      rule('walkOk', 'regex', 'x', 45),
      rule('inc', 'description-includes', 'a', 40),
      rule('dupBad', 'regex', '(', 30),
      rule('dupOk', 'regex', 'x', 25),
      rule('bracket1', 'regex', '[a-', 20),
      rule('bracket2', 'regex', '[a-', 15),
      rule('y1', 'regex', 'y', 10),
      rule('y2', 'regex', 'y', 5),
    ]);
    const calls: Call[] = [];
    const { checked, check } = fakeCheck({ '[a-': 'invalid' });
    const result = await classifyDescriptions(
      await loadRules(),
      ['a1', 'a2'],
      fakeEvaluator(calls),
      [],
      check,
    );
    expect(calls.map((c) => c.pattern)).toEqual(['(', 'x']);
    expect(checked).toEqual(['[a-', 'y']);
    expect(result!.invalidRules.map((r) => r.id)).toEqual([
      'walkBad',
      'dupBad',
      'bracket1',
      'bracket2',
    ]);
  });

  test('(vii) checkRegex を渡さなければ、走査が届かなかったルールは今までどおり知らせない', async () => {
    await db.parserRules.bulkAdd([
      rule('high', 'description-includes', 'a', 20),
      rule('low', 'regex', '(', 10),
    ]);
    const result = await classifyDescriptions(await loadRules(), ['a'], fakeEvaluator([]));
    expect(result!.invalidRules).toEqual([]);
  });
});
