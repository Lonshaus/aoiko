import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { db } from '../db/db';
import type { Account, ParserRule } from '../db/types';
import type { LlmCallOptions } from '../domain/llm';
import type {
  RegexCheckResult,
  RegexRuleResult,
  RegexRunner,
  RegexWorkerLike,
  RegexWorkerMessage,
  RegexWorkerRequest,
} from '../domain/rule-regex-runner';
import type { CsvParser } from '../parsers/types';
import { m } from '../paraglide/messages';
import type { FakeCsvFormatsStore } from './csv-formats.test-helper';
// 正規表現ルールの段階を持つ読み込み。runner は差し替え、時間のかかるパターンはここでは実行しない。
const { parserA, parserB, missingYears, workerModule } = vi.hoisted(() => {
  const parserA: CsvParser = {
    name: 'parser-a',
    displayName: 'パーサーA',
    accountCode: '1130',
    encoding: 'utf-8',
    parse: (text: string) =>
      text.split('\n').map((line, i) => ({
        date: `2026-01-${String(i + 1).padStart(2, '0')}`,
        description: line,
        amount: '1000',
        side: 'credit' as const,
        rawRow: {},
      })),
  };
  const parserB: CsvParser = { ...parserA, name: 'parser-b', displayName: 'パーサーB' };
  return {
    parserA,
    parserB,
    missingYears: { value: [] as number[] },
    workerModule: { loaded: 0, created: 0 },
  };
});

vi.mock('./csv-formats.svelte', async () => {
  const { FakeCsvFormatsStore } = await import('./csv-formats.test-helper');
  return { csvFormats: new FakeCsvFormatsStore([parserA, parserB]) };
});
vi.mock('../db/year-accounts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../db/year-accounts')>()),
  findYearsMissingAccount: async () => missingYears.value,
}));
vi.mock('../lib/llm-adapter', () => {
  const adapter = () => ({
    external: false,
    destinationHost: '',
    generateJson: async (_p: string, _i?: unknown, _o?: LlmCallOptions) => ({
      classifications: [],
    }),
  });
  return {
    createLlmAdapter: async () => adapter(),
    createLlmAdapterWithConfig: async () => ({
      adapter: adapter(),
      config: {
        engine: 'openai-compatible',
        model: 'm',
        apiKey: '',
        baseUrl: 'http://localhost:1',
      },
    }),
  };
});
// 既定の runner が読み込む worker のモジュールの代わり。読み込まれた回数を数え、起動を知らせてから時間のかからない照合を返す偽の worker を作る。
vi.mock('../domain/rule-regex-worker-factory', () => {
  workerModule.loaded += 1;
  return {
    createRegexWorker: (): RegexWorkerLike => {
      workerModule.created += 1;
      const worker: RegexWorkerLike = {
        onmessage: null,
        onerror: null,
        onmessageerror: null,
        terminate: () => {},
        postMessage: (request: RegexWorkerRequest) => {
          void Promise.resolve().then(() => {
            const re = new RegExp(request.pattern);
            const matched = request.descriptions.flatMap((d, i) =>
              i >= request.startIndex && re.test(d) ? [i] : [],
            );
            const send = (message: RegexWorkerMessage) =>
              worker.onmessage?.({ data: message } as MessageEvent<RegexWorkerMessage>);
            send({
              type: 'progress',
              ruleIndex: request.ruleIndex,
              lastCompletedIndex: request.descriptions.length - 1,
              matched,
            });
            send({ type: 'done', ruleIndex: request.ruleIndex, matched });
          });
        },
      };
      void Promise.resolve().then(() =>
        worker.onmessage?.({ data: { type: 'ready' } } as MessageEvent<RegexWorkerMessage>),
      );
      return worker;
    },
  };
});

const { importDraft } = await import('./import-draft.svelte');
const { analysis } = await import('./analysis.svelte');
const { ledger } = await import('./ledger.svelte');
const { formatEntry } = await import('./csv-formats.test-helper');
const csvFormats = (await import('./csv-formats.svelte'))
  .csvFormats as unknown as FakeCsvFormatsStore;

const DEFAULT_FACTORY = importDraft.regexRunnerFactory;

const ACCOUNTS: Account[] = [
  { code: '5200', year: 2026, name: '消耗品費', category: 'expense', displayOrder: 1 },
];

const CATASTROPHIC = '^(a+)+$';
const SLOW_ROW = `${'a'.repeat(40)}!`;

function csv(lines: string[], name = 'a.csv'): File {
  return new File([lines.join('\n')], name, { type: 'text/csv' });
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function rule(id: string, matchType: ParserRule['matchType'], pattern: string, priority: number) {
  return { id, matchType, pattern, accountCode: `${id}-code`, priority, hitCount: 0 };
}
// 決め打ちの結果を返す runner。gate を渡すと、開いてから答える。
function fakeRunnerFactory(
  answer: (pattern: string, descriptions: readonly string[]) => RegexRuleResult,
  gate?: Promise<void>,
  checkAnswer: (pattern: string) => RegexCheckResult = () => 'valid',
) {
  const signals: AbortSignal[] = [];
  const calls: { pattern: string; descriptions: string[] }[] = [];
  const checks: string[] = [];
  const disposed = vi.fn();
  const factory = vi.fn(async (signal: AbortSignal): Promise<RegexRunner> => {
    signals.push(signal);
    return {
      evaluate: async (pattern, descriptions) => {
        calls.push({ pattern, descriptions: [...descriptions] });
        if (gate) {
          await gate;
        }
        return answer(pattern, descriptions);
      },
      check: async (pattern) => {
        checks.push(pattern);
        return checkAnswer(pattern);
      },
      dispose: disposed,
    };
  });
  return { factory, signals, calls, checks, disposed };
}

function result(
  partial: Partial<Extract<RegexRuleResult, { kind: 'done' }>> = {},
): RegexRuleResult {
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
// 指定の内容を判定できなかったことにし、ほかは時間のかからない照合で決める。
function slowOn(slow: string) {
  return (pattern: string, descriptions: readonly string[]): RegexRuleResult => {
    if (pattern === CATASTROPHIC) {
      const undetermined = new Set(descriptions.flatMap((d, i) => (d === slow ? [i] : [])));
      return result({ undetermined, timedOut: undetermined.size > 0 });
    }
    const re = new RegExp(pattern);
    return result({
      matched: new Set(descriptions.flatMap((d, i) => (re.test(d) ? [i] : []))),
    });
  };
}

async function seedCatastrophic(): Promise<void> {
  await db.parserRules.bulkAdd([
    rule('cat', 'regex', CATASTROPHIC, 20),
    rule('inc', 'description-includes', 'a', 10),
  ]);
  await db.vendors.add({ id: 'v', name: 'aaa', defaultAccountCode: '5200' });
}

beforeEach(async () => {
  await db.delete();
  await db.open();
  vi.spyOn(ledger, 'accounts', 'get').mockReturnValue(ACCOUNTS);
  missingYears.value = [];
});

afterEach(async () => {
  importDraft.reset();
  csvFormats.reset();
  importDraft.selectedParserName = 'parser-a';
  importDraft.regexRunnerFactory = DEFAULT_FACTORY;
  importDraft.success = '';
  importDraft.llmStatus = '';
  if (analysis.job !== null) {
    analysis.finish(analysis.job, 'cancelled');
  }
  vi.restoreAllMocks();
  await db.delete();
});

describe('正規表現の段階を飛ばすとき（worker のモジュールも runner も使わない）', () => {
  test('正規表現ルールが無ければ従来どおり分類する', async () => {
    await db.parserRules.add(rule('inc', 'description-includes', 'amazon', 10));
    const spy = vi.spyOn(importDraft, 'regexRunnerFactory');
    expect(await importDraft.loadFile(csv(['Amazon', 'other']))).toBe('clear-input');
    expect(importDraft.rows.map((r) => r.matchedRuleId)).toEqual(['inc', '']);
    expect(spy).not.toHaveBeenCalled();
    expect(workerModule.loaded).toBe(0);
    expect(importDraft.regexRunning).toBe(false);
  });

  test('科目の無い年度があって分類しないときは、正規表現ルールがあっても使わない', async () => {
    missingYears.value = [2026];
    await seedCatastrophic();
    const spy = vi.spyOn(importDraft, 'regexRunnerFactory');
    await importDraft.loadFile(csv([SLOW_ROW, 'b']));
    expect(importDraft.rows.every((r) => r.counterpartAccountCode === '')).toBe(true);
    expect(importDraft.rows.some((r) => r.ruleUndetermined)).toBe(false);
    expect(spy).not.toHaveBeenCalled();
    expect(workerModule.loaded).toBe(0);
  });
});

describe('既定の runner', () => {
  test('正規表現ルールがあるときだけ worker のモジュールを読み込み、その worker で分類する', async () => {
    await db.parserRules.bulkAdd([
      rule('re', 'regex', '^ordinary', 20),
      rule('inc', 'description-includes', 'shop', 10),
    ]);
    await importDraft.loadFile(csv(['ordinary row', 'shop', 'none']));
    expect(workerModule.loaded).toBe(1);
    expect(workerModule.created).toBe(1);
    expect(importDraft.rows.map((r) => r.matchedRuleId)).toEqual(['re', 'inc', '']);
    expect(importDraft.rows.map((r) => r.counterpartAccountCode)).toEqual([
      're-code',
      'inc-code',
      '',
    ]);
    expect(importDraft.regexUnavailable).toBe(false);
  });
});

describe('判定できなかった行', () => {
  test('相手科目・ルール・取引先のどれも入れず、印を付け、警告にルールを出す', async () => {
    await seedCatastrophic();
    const { factory, disposed } = fakeRunnerFactory(slowOn(SLOW_ROW));
    importDraft.regexRunnerFactory = factory;
    await importDraft.loadFile(csv([SLOW_ROW, 'aaa shop', 'xyz', SLOW_ROW]));
    const [slow, inc, none, slow2] = importDraft.rows;
    for (const row of [slow, slow2]) {
      expect(row).toMatchObject({
        counterpartAccountCode: '',
        matchedRuleId: '',
        vendorMatched: false,
        ruleUndetermined: true,
      });
    }
    expect(inc).toMatchObject({ counterpartAccountCode: 'inc-code', matchedRuleId: 'inc' });
    expect(inc!.ruleUndetermined).toBeUndefined();
    expect(none!.ruleUndetermined).toBeUndefined();
    expect('ruleUndetermined' in none!).toBe(false);
    expect(importDraft.ruleTimeouts).toEqual([{ pattern: CATASTROPHIC, count: 2 }]);
    expect(importDraft.regexUnavailable).toBe(false);
    expect(disposed).toHaveBeenCalledTimes(1);
  });

  test('AI 分類の対象から外す', async () => {
    await seedCatastrophic();
    importDraft.regexRunnerFactory = fakeRunnerFactory(slowOn(SLOW_ROW)).factory;
    await importDraft.loadFile(csv([SLOW_ROW, 'xyz', 'bbb']));
    const prepared = await importDraft.prepareClassify();
    expect(prepared).not.toBeNull();
    expect(prepared!.targets.map((t) => t.index)).toEqual([1, 2]);
  });

  test('判定できなかった行しか残っていなければ分類対象なし', async () => {
    await seedCatastrophic();
    importDraft.regexRunnerFactory = fakeRunnerFactory(slowOn(SLOW_ROW)).factory;
    await importDraft.loadFile(csv([SLOW_ROW, 'aaa']));
    expect(await importDraft.prepareClassify()).toBeNull();
    expect(importDraft.llmStatus).toBe(m.import_llm_no_target());
  });

  test('worker を使えなかったときと、正しくない正規表現のルールを知らせる', async () => {
    await db.parserRules.bulkAdd([rule('bad', 'regex', '(', 30), rule('re', 'regex', 'x', 20)]);
    importDraft.regexRunnerFactory = fakeRunnerFactory((pattern, ds) =>
      pattern === '('
        ? result({ invalid: true })
        : result({ undetermined: new Set(ds.map((_, i) => i)), unavailable: true }),
    ).factory;
    await importDraft.loadFile(csv(['x1', 'y']));
    expect(importDraft.regexUnavailable).toBe(true);
    expect(importDraft.invalidRegexPatterns).toEqual(['(']);
    expect(importDraft.ruleTimeouts).toEqual([]);
    expect(importDraft.rows.every((r) => r.ruleUndetermined === true)).toBe(true);
  });

  test('すべての行が上位のルールで決まっても、下位の正しくない正規表現ルールを知らせる', async () => {
    await db.parserRules.bulkAdd([
      rule('inc', 'description-includes', 'row', 20),
      rule('bad', 'regex', '[a-', 10),
    ]);
    const { factory, calls, checks, disposed } = fakeRunnerFactory(
      () => result(),
      undefined,
      (pattern) => (pattern === '[a-' ? 'invalid' : 'valid'),
    );
    importDraft.regexRunnerFactory = factory;
    await importDraft.loadFile(csv(['row 1', 'row 2']));
    expect(importDraft.invalidRegexPatterns).toEqual(['[a-']);
    expect(importDraft.rows.map((r) => r.matchedRuleId)).toEqual(['inc', 'inc']);
    expect(importDraft.rows.some((r) => r.ruleUndetermined)).toBe(false);
    expect(importDraft.ruleTimeouts).toEqual([]);
    expect(importDraft.regexUnavailable).toBe(false);
    expect(calls).toEqual([]);
    expect(checks).toEqual(['[a-']);
    expect(disposed).toHaveBeenCalledTimes(1);
  });

  test('評価の間は regexRunning が立ち、終われば下りる', async () => {
    await seedCatastrophic();
    const gate = deferred();
    importDraft.regexRunnerFactory = fakeRunnerFactory(slowOn(SLOW_ROW), gate.promise).factory;
    const loading = importDraft.loadFile(csv([SLOW_ROW]));
    await vi.waitFor(() => expect(importDraft.regexRunning).toBe(true));
    gate.resolve();
    await loading;
    expect(importDraft.regexRunning).toBe(false);
  });
});

describe('評価の間に形式・読み込みが変わったとき', () => {
  async function startPending(lines = [SLOW_ROW, 'aaa shop']) {
    await seedCatastrophic();
    const gate = deferred();
    const runner = fakeRunnerFactory(slowOn(SLOW_ROW), gate.promise);
    importDraft.regexRunnerFactory = runner.factory;
    const first = importDraft.loadFile(csv(lines, 'first.csv'));
    await vi.waitFor(() => expect(runner.calls.length).toBeGreaterThan(0));
    expect(importDraft.fileName).toBe('first.csv');
    expect(importDraft.fileHash).not.toBe('');
    return { first, gate, runner };
  }

  test('CSV 形式が変わったら、従来どおり破棄して通知する', async () => {
    const { first, gate } = await startPending();
    csvFormats.emit({
      available: [
        formatEntry({ ...parserA, displayName: '編集したA' }, 'edited', 'builtin:parser-a', 9),
        formatEntry(parserB),
      ],
      enabled: true,
    });
    gate.resolve();
    expect(await first).toBe('clear-input');
    expect(importDraft.rows).toEqual([]);
    expect(importDraft.fileHash).toBe('');
    expect(importDraft.loadedFormat).toBeNull();
    expect(importDraft.parserChangedNotice).toBe(m.import_format_changed_notice());
  });

  test('次の loadFile が始まったら、古い読み込みは何も書かず keep-input を返す', async () => {
    const { first, gate, runner } = await startPending();
    importDraft.regexRunnerFactory = fakeRunnerFactory(slowOn(SLOW_ROW)).factory;
    expect(runner.signals[0]!.aborted).toBe(false);
    expect(await importDraft.loadFile(csv(['second row', 'zzz'], 'second.csv'))).toBe(
      'clear-input',
    );
    expect(runner.signals[0]!.aborted).toBe(true);
    const second = {
      rows: importDraft.rows.map((r) => r.description),
      fileName: importDraft.fileName,
      fileHash: importDraft.fileHash,
      loadedFormat: importDraft.loadedFormat,
    };
    expect(second.rows).toEqual(['second row', 'zzz']);
    expect(second.fileName).toBe('second.csv');
    gate.resolve();
    expect(await first).toBe('keep-input');
    expect(importDraft.rows.map((r) => r.description)).toEqual(second.rows);
    expect(importDraft.fileName).toBe(second.fileName);
    expect(importDraft.fileHash).toBe(second.fileHash);
    expect(importDraft.loadedFormat).toEqual(second.loadedFormat);
    expect(importDraft.ruleTimeouts).toEqual([]);
  });

  test('reset() したら、古い読み込みは何も書かず clear-input を返す', async () => {
    const { first, gate, runner } = await startPending();
    importDraft.reset();
    expect(runner.signals[0]!.aborted).toBe(true);
    gate.resolve();
    expect(await first).toBe('clear-input');
    expect(importDraft.rows).toEqual([]);
    expect(importDraft.fileName).toBe('');
    expect(importDraft.fileHash).toBe('');
    expect(importDraft.loadedFormat).toBeNull();
    expect(importDraft.ruleTimeouts).toEqual([]);
    expect(importDraft.regexRunning).toBe(false);
  });

  test('取込元を別の形式にしたら、すぐに下書きを空にし、古い形式の行は出さない', async () => {
    const { first, gate, runner } = await startPending();
    importDraft.selectedParserName = 'parser-b';
    expect(importDraft.rows).toEqual([]);
    expect(importDraft.fileName).toBe('');
    expect(importDraft.fileHash).toBe('');
    expect(importDraft.loadedFormat).toBeNull();
    expect(runner.signals[0]!.aborted).toBe(true);
    gate.resolve();
    expect(await first).toBe('clear-input');
    expect(importDraft.selectedParserName).toBe('parser-b');
    expect(importDraft.rows).toEqual([]);
    expect(importDraft.fileName).toBe('');
    expect(importDraft.fileHash).toBe('');
    expect(importDraft.loadedFormat).toBeNull();
  });

  test('今と同じ形式を代入しても読み込みは続く', async () => {
    const { first, gate, runner } = await startPending();
    importDraft.selectedParserName = 'parser-a';
    gate.resolve();
    expect(await first).toBe('clear-input');
    expect(runner.signals[0]!.aborted).toBe(false);
    expect(importDraft.rows.map((r) => r.description)).toEqual([SLOW_ROW, 'aaa shop']);
    expect(importDraft.fileName).toBe('first.csv');
    expect(importDraft.loadedFormat?.name).toBe('parser-a');
  });

  test('読み込み中でなければ、取込元の代入は値を変えるだけ', async () => {
    await importDraft.loadFile(csv(['row']));
    importDraft.selectedParserName = 'parser-b';
    expect(importDraft.selectedParserName).toBe('parser-b');
    expect(importDraft.rows).toHaveLength(1);
    expect(importDraft.fileName).toBe('a.csv');
  });
});
