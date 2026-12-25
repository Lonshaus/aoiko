import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import runnerSource from './rule-regex-runner.ts?raw';
import {
  createRegexRunner,
  type RegexRuleResult,
  type RegexWorkerLike,
  type RegexWorkerMessage,
  type RegexWorkerRequest,
} from './rule-regex-runner';
// 偽の worker で応答の途絶・異常終了を再現する。照合は表の値で決め、正規表現は実行しない。
type Mode = RegexWorkerRequest['mode'];

interface Script {
  matches: (description: string) => boolean;
  // その行の照合にかかる時間（ms）。Infinity は応答が途絶える。
  delay?: (description: string, mode: Mode) => number;
  // 'coarse' で何行ごとに報告するか（実物は 50 ms ごと）。
  coarseEvery?: number;
  invalid?: boolean;
  // この添字の行で worker が異常終了する（error イベント）。
  crashAt?: number;
  // 不一致に時間がかかったと worker が報告する行。
  slow?: (description: string) => boolean;
  // 起動してから ready を送るまでの時間（ms）。Infinity は送らない。
  readyAfter?: number;
  // slow の行で 2 回目の照合にかかる時間（ms）。1 回目は delay で決める。
  rerunMs?: number;
  // false なら 2 回目の前の報告をしない（旧実装の worker）。
  rearmBeforeRerun?: boolean;
}

class FakeWorker implements RegexWorkerLike {
  onmessage: ((event: MessageEvent<RegexWorkerMessage>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  requests: RegexWorkerRequest[] = [];
  terminated = false;
  stillRunningAfterTerminate = false;

  constructor(private readonly script: Script) {
    const after = script.readyAfter ?? 0;
    if (after === 0) {
      void Promise.resolve().then(() => this.send({ type: 'ready' }));
    } else if (after !== Number.POSITIVE_INFINITY) {
      setTimeout(() => this.send({ type: 'ready' }), after);
    }
  }

  postMessage(request: RegexWorkerRequest): void {
    this.requests.push(request);
    void Promise.resolve().then(() => this.process(request));
  }

  terminate(): void {
    this.terminated = true;
  }

  private send(message: RegexWorkerMessage): void {
    this.onmessage?.({ data: message } as MessageEvent<RegexWorkerMessage>);
  }

  private async process(request: RegexWorkerRequest): Promise<void> {
    const { ruleIndex, descriptions, startIndex, mode } = request;
    if (this.script.invalid) {
      this.send({ type: 'invalid', ruleIndex });
      return;
    }
    const every = this.script.coarseEvery ?? Number.POSITIVE_INFINITY;
    const all: number[] = [];
    let pending: number[] = [];
    let lastReported = startIndex - 1;
    for (let i = startIndex; i < descriptions.length; i++) {
      const d = descriptions[i] ?? '';
      if (this.script.crashAt === i) {
        this.onerror?.(new ErrorEvent('error'));
        return;
      }
      const ms = this.script.delay?.(d, mode) ?? 0;
      if (ms === Number.POSITIVE_INFINITY) {
        return;
      }
      if (ms > 0) {
        await new Promise((r) => setTimeout(r, ms));
        if (this.terminated) {
          this.stillRunningAfterTerminate = true;
          return;
        }
      }
      if (this.script.slow?.(d) === true && !this.script.matches(d)) {
        // 実物の worker と同じく、2 回目の照合の前に直前の位置を（報告済みでも）報告し直す。
        if (this.script.rearmBeforeRerun !== false) {
          this.send({ type: 'progress', ruleIndex, lastCompletedIndex: i - 1, matched: pending });
          pending = [];
          lastReported = i - 1;
        }
        const rerun = this.script.rerunMs ?? 0;
        if (rerun > 0) {
          await new Promise((r) => setTimeout(r, rerun));
          if (this.terminated) {
            this.stillRunningAfterTerminate = true;
            return;
          }
        }
        if (lastReported !== i - 1) {
          this.send({ type: 'progress', ruleIndex, lastCompletedIndex: i - 1, matched: pending });
        }
        this.send({ type: 'slow', ruleIndex, index: i });
        return;
      }
      if (this.script.matches(d)) {
        all.push(i);
        pending.push(i);
      }
      if (mode === 'exact' || (i - startIndex + 1) % every === 0) {
        this.send({ type: 'progress', ruleIndex, lastCompletedIndex: i, matched: pending });
        pending = [];
        lastReported = i;
      }
    }
    if (lastReported !== descriptions.length - 1 && descriptions.length > startIndex) {
      this.send({
        type: 'progress',
        ruleIndex,
        lastCompletedIndex: descriptions.length - 1,
        matched: pending,
      });
    }
    this.send({ type: 'done', ruleIndex, matched: all });
  }
}

function factory(script: Script) {
  const workers: FakeWorker[] = [];
  const createWorker = vi.fn(() => {
    const w = new FakeWorker(script);
    workers.push(w);
    return w;
  });
  return { workers, createWorker };
}

function done(result: RegexRuleResult) {
  if (result.kind !== 'done') {
    throw new Error(`done ではない: ${result.kind}`);
  }
  return {
    matched: [...result.matched].sort((a, b) => a - b),
    undetermined: [...result.undetermined].sort((a, b) => a - b),
    invalid: result.invalid,
    timedOut: result.timedOut,
    unavailable: result.unavailable,
  };
}

async function settle(promise: Promise<RegexRuleResult>): Promise<RegexRuleResult> {
  await vi.runAllTimersAsync();
  return promise;
}

const hit = (d: string) => d.startsWith('a');

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('(a) 通常の結果', () => {
  test('一致した添字をそのまま返し、worker は次の呼び出しでも使い回す', async () => {
    const { workers, createWorker } = factory({ matches: hit, coarseEvery: 2 });
    const runner = createRegexRunner({ createWorker });
    const first = done(await settle(runner.evaluate('p', ['a1', 'b', 'a2', 'c', 'a3'])));
    expect(first).toEqual({
      matched: [0, 2, 4],
      undetermined: [],
      invalid: false,
      timedOut: false,
      unavailable: false,
    });
    const second = done(await settle(runner.evaluate('q', ['x', 'a'])));
    expect(second.matched).toEqual([1]);
    expect(second.undetermined).toEqual([]);
    expect(createWorker).toHaveBeenCalledTimes(1);
    expect(workers[0]!.requests.map((r) => [r.pattern, r.startIndex, r.mode])).toEqual([
      ['p', 0, 'coarse'],
      ['q', 0, 'coarse'],
    ]);
    expect(workers[0]!.terminated).toBe(false);
  });

  test('正しくないパターンは invalid、どの行も判定できなかったことにはしない', async () => {
    const { createWorker } = factory({ matches: hit, invalid: true });
    const runner = createRegexRunner({ createWorker });
    expect(done(await settle(runner.evaluate('(', ['a', 'b'])))).toEqual({
      matched: [],
      undetermined: [],
      invalid: true,
      timedOut: false,
      unavailable: false,
    });
  });

  test('行が無ければ worker を作らずに空の結果を返す', async () => {
    const { createWorker } = factory({ matches: hit });
    const runner = createRegexRunner({ createWorker });
    expect(done(await settle(runner.evaluate('p', []))).matched).toEqual([]);
    expect(createWorker).not.toHaveBeenCalled();
  });
});

describe('(b) 粗い報告の途中で止まった行', () => {
  test('最後の報告の次から 1 行ずつやり直し、止まった 1 行だけを判定できなかったことにする', async () => {
    const descriptions = ['a0', 'b1', 'a2', 'b3', 'a4', 'HANG', 'a6', 'b7', 'a8', 'b9'];
    const { workers, createWorker } = factory({
      matches: hit,
      coarseEvery: 2,
      delay: (d) => (d === 'HANG' ? Number.POSITIVE_INFINITY : 0),
    });
    const runner = createRegexRunner({ createWorker });
    const result = done(await settle(runner.evaluate('p', descriptions)));
    expect(result).toEqual({
      matched: [0, 2, 4, 6, 8],
      undetermined: [5],
      invalid: false,
      timedOut: true,
      unavailable: false,
    });
    // 粗い報告は 1 と 3 の後。4 は報告前に止まったので、1 行ずつのやり直しで結果が出る。
    expect(workers.map((w) => w.requests.map((r) => [r.startIndex, r.mode]))).toEqual([
      [[0, 'coarse']],
      [[4, 'exact']],
      [[6, 'coarse']],
    ]);
    expect(workers.slice(0, 2).every((w) => w.terminated)).toBe(true);
    expect(workers[2]!.terminated).toBe(false);
  });

  test('報告がまだ 1 つも無い先頭の行で止まったら、その 1 行だけを判定できなかったことにする', async () => {
    const { workers, createWorker } = factory({
      matches: hit,
      delay: (d) => (d === 'HANG' ? Number.POSITIVE_INFINITY : 0),
    });
    const runner = createRegexRunner({ createWorker });
    const result = done(await settle(runner.evaluate('p', ['HANG', 'a1', 'b2'])));
    expect(result.undetermined).toEqual([0]);
    expect(result.matched).toEqual([1]);
    expect(result.timedOut).toBe(true);
    expect(workers.map((w) => w.requests.map((r) => [r.startIndex, r.mode]))).toEqual([
      [[0, 'coarse']],
      [[0, 'exact']],
      [[1, 'coarse']],
    ]);
  });

  test('粗い報告で途絶えても、1 行ずつのやり直しで終われば何も判定できなかったことにせず、数えない', async () => {
    const { workers, createWorker } = factory({
      matches: hit,
      coarseEvery: 3,
      delay: (d, mode) => (d === 'SLOW' && mode === 'coarse' ? Number.POSITIVE_INFINITY : 0),
    });
    const runner = createRegexRunner({ createWorker, maxTimeoutsPerRule: 1 });
    const result = done(await settle(runner.evaluate('p', ['a0', 'b1', 'a2', 'a3', 'SLOW', 'a5'])));
    expect(result).toEqual({
      matched: [0, 2, 3, 5],
      undetermined: [],
      invalid: false,
      timedOut: false,
      unavailable: false,
    });
    // やり直しは最後まで 1 行ずつ。
    expect(workers.map((w) => w.requests.map((r) => [r.startIndex, r.mode]))).toEqual([
      [[0, 'coarse']],
      [[3, 'exact']],
    ]);
  });
});

describe('(c) 上限まで途絶えたルール', () => {
  test('2 回目で打ち切り、まだ照合していない行だけを判定できなかったことにする。次の呼び出しは動く', async () => {
    const descriptions = ['a0', 'HANG1', 'b2', 'HANG3', 'a4', 'a5'];
    const { workers, createWorker } = factory({
      matches: hit,
      delay: (d) => (d.startsWith('HANG') ? Number.POSITIVE_INFINITY : 0),
    });
    const runner = createRegexRunner({ createWorker });
    const result = done(await settle(runner.evaluate('p', descriptions)));
    expect(result).toEqual({
      matched: [0],
      undetermined: [1, 3, 4, 5],
      invalid: false,
      timedOut: true,
      unavailable: false,
    });
    expect(workers.map((w) => w.requests.map((r) => [r.startIndex, r.mode]))).toEqual([
      [[0, 'coarse']],
      [[0, 'exact']],
      [[2, 'coarse']],
      [[2, 'exact']],
    ]);
    expect(workers.every((w) => w.terminated)).toBe(true);
    const next = done(await settle(runner.evaluate('q', ['a', 'b'])));
    expect(next).toEqual({
      matched: [0],
      undetermined: [],
      invalid: false,
      timedOut: false,
      unavailable: false,
    });
    expect(createWorker).toHaveBeenCalledTimes(5);
  });
});

describe('(e) worker を使えないとき', () => {
  test('作れなければ渡した行はすべて判定できず、以後は worker を作らない', async () => {
    const createWorker = vi.fn((): RegexWorkerLike => {
      throw new ReferenceError('Worker is not defined');
    });
    const runner = createRegexRunner({ createWorker });
    expect(done(await settle(runner.evaluate('p', ['a', 'b', 'c'])))).toEqual({
      matched: [],
      undetermined: [0, 1, 2],
      invalid: false,
      timedOut: false,
      unavailable: true,
    });
    expect(done(await settle(runner.evaluate('q', ['a', 'b']))).undetermined).toEqual([0, 1]);
    expect(createWorker).toHaveBeenCalledTimes(1);
  });

  test('報告の後で異常終了したら、報告済みの結果は残し、未報告の行だけを判定できなかったことにする', async () => {
    const { workers, createWorker } = factory({ matches: hit, coarseEvery: 2, crashAt: 4 });
    const runner = createRegexRunner({ createWorker });
    const result = done(await settle(runner.evaluate('p', ['a0', 'b1', 'b2', 'a3', 'a4', 'a5'])));
    expect(result).toEqual({
      matched: [0, 3],
      undetermined: [4, 5],
      invalid: false,
      timedOut: false,
      unavailable: true,
    });
    expect(workers[0]!.terminated).toBe(true);
    const later = done(await settle(runner.evaluate('q', ['a', 'b'])));
    expect(later).toEqual({
      matched: [],
      undetermined: [0, 1],
      invalid: false,
      timedOut: false,
      unavailable: true,
    });
    expect(createWorker).toHaveBeenCalledTimes(1);
  });

  test('一度も応答しない worker でも、主スレッドで照合せずにすべて判定できなかったことになる', async () => {
    const { createWorker } = factory({
      matches: () => true,
      delay: () => Number.POSITIVE_INFINITY,
    });
    const runner = createRegexRunner({ createWorker });
    const result = done(await settle(runner.evaluate('.*', ['a', 'b', 'c', 'd'])));
    expect(result.matched).toEqual([]);
    expect(result.undetermined).toEqual([0, 1, 2, 3]);
    expect(result.timedOut).toBe(true);
  });

  test('このモジュールは正規表現を作らず、照合の関数も読み込まない', () => {
    const code = runnerSource.replace(/\/\/.*$/gm, '');
    expect(code).not.toMatch(
      /RegExp|\.test\(|\.exec\(|\.match\(|matchAll|\/[^/\n*]+\/[dgimsuyv]*\./,
    );
    expect(code).not.toMatch(/^import\s(?!type\s)/m);
  });
});

describe('(f) 止めた worker を待たない', () => {
  test('terminate() の後も走り続ける worker があっても、待たずに次へ進む', async () => {
    const { workers, createWorker } = factory({
      matches: hit,
      delay: (d) => (d === 'LONG' ? 60_000 : 0),
    });
    const runner = createRegexRunner({ createWorker, timeoutMs: 1500 });
    let resolved: RegexRuleResult | null = null;
    void runner.evaluate('p', ['a0', 'LONG', 'a2']).then((r) => {
      resolved = r;
    });
    // 粗い報告の途絶 1 回と、1 行ずつの途絶 1 回。古い worker の 60 秒は待たない。
    await vi.advanceTimersByTimeAsync(3000);
    expect(resolved).not.toBeNull();
    expect(done(resolved!)).toEqual({
      matched: [0, 2],
      undetermined: [1],
      invalid: false,
      timedOut: true,
      unavailable: false,
    });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(workers[0]!.stillRunningAfterTerminate).toBe(true);
    expect(done(resolved!).matched).toEqual([0, 2]);
  });
});

describe('(g) 取消し', () => {
  test('signal で取り消すと今の worker を止めて aborted を返し、以後も worker を作らない', async () => {
    const controller = new AbortController();
    const { workers, createWorker } = factory({
      matches: hit,
      delay: () => Number.POSITIVE_INFINITY,
    });
    const runner = createRegexRunner({ createWorker, signal: controller.signal });
    const pending = runner.evaluate('p', ['a', 'b']);
    await vi.advanceTimersByTimeAsync(100);
    controller.abort();
    expect(await pending).toEqual({ kind: 'aborted' });
    expect(workers).toHaveLength(1);
    expect(workers[0]!.terminated).toBe(true);
    expect(await runner.evaluate('q', ['a'])).toEqual({ kind: 'aborted' });
    expect(createWorker).toHaveBeenCalledTimes(1);
  });
});

describe('(h) 時間内に終わらない行', () => {
  test('どちらの報告でも timeoutMs を越える行は、後で終わるはずでも判定できなかったことにする', async () => {
    const { createWorker } = factory({
      matches: hit,
      delay: (d) => (d === 'aSLOW' ? 2000 : d === 'aOK' ? 1000 : 0),
    });
    const runner = createRegexRunner({ createWorker, timeoutMs: 1500 });
    const result = done(await settle(runner.evaluate('p', ['a0', 'aSLOW', 'aOK', 'b3'])));
    expect(result).toEqual({
      matched: [0, 2],
      undetermined: [1],
      invalid: false,
      timedOut: true,
      unavailable: false,
    });
  });
});

describe('dispose', () => {
  test('使い回していた worker を止める', async () => {
    const { workers, createWorker } = factory({ matches: hit });
    const runner = createRegexRunner({ createWorker });
    await settle(runner.evaluate('p', ['a']));
    runner.dispose();
    expect(workers[0]!.terminated).toBe(true);
  });
});

type Reply = RegexWorkerMessage | 'silent' | 'crash' | 'throw';
// 要求ごとに決め打ちの応答を返す偽の worker。'silent' は応答しない、'throw' は postMessage が投げる。
class ReplyWorker implements RegexWorkerLike {
  onmessage: ((event: MessageEvent<RegexWorkerMessage>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  requests: RegexWorkerRequest[] = [];
  terminated = false;

  constructor(private readonly reply: (request: RegexWorkerRequest) => Reply) {
    void Promise.resolve().then(() =>
      this.onmessage?.({ data: { type: 'ready' } } as MessageEvent<RegexWorkerMessage>),
    );
  }

  postMessage(request: RegexWorkerRequest): void {
    this.requests.push(request);
    const answer = this.reply(request);
    if (answer === 'throw') {
      throw new DOMException('could not be cloned', 'DataCloneError');
    }
    void Promise.resolve().then(() => {
      if (answer === 'crash') {
        this.onerror?.(new ErrorEvent('error'));
      } else if (answer !== 'silent') {
        this.onmessage?.({ data: answer } as MessageEvent<RegexWorkerMessage>);
      }
    });
  }

  terminate(): void {
    this.terminated = true;
  }
}

function replies(reply: (request: RegexWorkerRequest) => Reply) {
  const workers: ReplyWorker[] = [];
  const createWorker = vi.fn(() => {
    const w = new ReplyWorker(reply);
    workers.push(w);
    return w;
  });
  return { workers, createWorker };
}
// 行のある要求には時間のかからない照合で答える。
function rowsDone(request: RegexWorkerRequest): RegexWorkerMessage {
  return {
    type: 'done',
    ruleIndex: request.ruleIndex,
    matched: request.descriptions.flatMap((d, i) => (hit(d) ? [i] : [])),
  };
}

async function settleCheck<T>(promise: Promise<T>): Promise<T> {
  await vi.runAllTimersAsync();
  return promise;
}

describe('(i) パターンが正しいかだけを確かめる check', () => {
  test('行の無い要求を 1 つだけ送り、done は valid、invalid は invalid', async () => {
    const valid = factory({ matches: hit });
    const validRunner = createRegexRunner({ createWorker: valid.createWorker });
    expect(await settleCheck(validRunner.check('p'))).toBe('valid');
    expect(valid.workers).toHaveLength(1);
    expect(valid.workers[0]!.requests).toEqual([
      {
        ruleIndex: expect.any(Number),
        pattern: 'p',
        descriptions: [],
        startIndex: 0,
        mode: 'exact',
      },
    ]);
    expect(valid.workers[0]!.terminated).toBe(false);
    const invalid = factory({ matches: hit, invalid: true });
    const invalidRunner = createRegexRunner({ createWorker: invalid.createWorker });
    expect(await settleCheck(invalidRunner.check('('))).toBe('invalid');
    expect(invalid.workers[0]!.requests.map((r) => [r.pattern, r.descriptions])).toEqual([
      ['(', []],
    ]);
    expect(invalid.workers[0]!.terminated).toBe(false);
  });

  test('応答が無ければ timeoutMs で unknown、worker を止め、次の evaluate は新しい worker で動く', async () => {
    const { workers, createWorker } = replies((request) =>
      request.descriptions.length === 0 ? 'silent' : rowsDone(request),
    );
    const runner = createRegexRunner({ createWorker, timeoutMs: 1500 });
    let answer: string | null = null;
    void runner.check('p').then((a) => {
      answer = a;
    });
    await vi.advanceTimersByTimeAsync(1499);
    expect(answer).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(answer).toBe('unknown');
    expect(workers).toHaveLength(1);
    expect(workers[0]!.terminated).toBe(true);
    expect(done(await settle(runner.evaluate('q', ['a0', 'b1', 'a2'])))).toEqual({
      matched: [0, 2],
      undetermined: [],
      invalid: false,
      timedOut: false,
      unavailable: false,
    });
    expect(createWorker).toHaveBeenCalledTimes(2);
    expect(workers[1]!.terminated).toBe(false);
  });

  test('worker を作れなければ unknown、以後の evaluate は worker を作らずすべて判定できない', async () => {
    const createWorker = vi.fn((): RegexWorkerLike => {
      throw new ReferenceError('Worker is not defined');
    });
    const runner = createRegexRunner({ createWorker });
    await expect(settleCheck(runner.check('p'))).resolves.toBe('unknown');
    expect(done(await settle(runner.evaluate('q', ['a', 'b'])))).toEqual({
      matched: [],
      undetermined: [0, 1],
      invalid: false,
      timedOut: false,
      unavailable: true,
    });
    expect(createWorker).toHaveBeenCalledTimes(1);
  });

  test('異常終了なら unknown、worker を止め、以後の evaluate は worker を作らずすべて判定できない', async () => {
    const { workers, createWorker } = replies((request) =>
      request.descriptions.length === 0 ? 'crash' : rowsDone(request),
    );
    const runner = createRegexRunner({ createWorker });
    expect(await settleCheck(runner.check('p'))).toBe('unknown');
    expect(workers[0]!.terminated).toBe(true);
    expect(done(await settle(runner.evaluate('q', ['a', 'b'])))).toEqual({
      matched: [],
      undetermined: [0, 1],
      invalid: false,
      timedOut: false,
      unavailable: true,
    });
    expect(createWorker).toHaveBeenCalledTimes(1);
  });

  test('すでに worker を使えない runner では、worker を作らずに unknown', async () => {
    const { workers, createWorker } = replies((request) =>
      request.descriptions.length === 0 ? rowsDone(request) : 'crash',
    );
    const runner = createRegexRunner({ createWorker });
    expect(done(await settle(runner.evaluate('p', ['a']))).unavailable).toBe(true);
    expect(await settleCheck(runner.check('q'))).toBe('unknown');
    expect(createWorker).toHaveBeenCalledTimes(1);
    expect(workers[0]!.requests.map((r) => r.pattern)).toEqual(['p']);
  });

  test('取り消すと worker を止めて aborted。取消し済みなら worker を作らずに aborted', async () => {
    const controller = new AbortController();
    const { workers, createWorker } = replies(() => 'silent');
    const runner = createRegexRunner({ createWorker, signal: controller.signal });
    const pending = runner.check('p');
    await vi.advanceTimersByTimeAsync(100);
    controller.abort();
    expect(await pending).toBe('aborted');
    expect(workers[0]!.terminated).toBe(true);
    expect(await runner.check('q')).toBe('aborted');
    expect(createWorker).toHaveBeenCalledTimes(1);
  });

  test('createWorker や postMessage が投げても reject せずに unknown', async () => {
    const throwing = createRegexRunner({
      createWorker: () => {
        throw new Error('boom');
      },
    });
    await expect(settleCheck(throwing.check('p'))).resolves.toBe('unknown');
    const { workers, createWorker } = replies(() => 'throw');
    const posting = createRegexRunner({ createWorker });
    await expect(settleCheck(posting.check('p'))).resolves.toBe('unknown');
    expect(workers[0]!.terminated).toBe(true);
  });

  test('見張りのタイマーを仕掛けられないときも reject せずに unknown', async () => {
    const { workers, createWorker } = factory({ matches: hit });
    const runner = createRegexRunner({
      createWorker,
      setTimeout: () => {
        throw new Error('no timers');
      },
    });
    await expect(settleCheck(runner.check('p'))).resolves.toBe('unknown');
    expect(workers[0]!.terminated).toBe(true);
  });
});

describe('(j) 不一致に時間がかかった行（JavaScriptCore の打ち切りなど）', () => {
  test('その行だけを判定できなかったことにし、worker は止めずに次の行から続ける', async () => {
    const { workers, createWorker } = factory({
      matches: hit,
      coarseEvery: 2,
      slow: (d) => d === 'SLOW',
    });
    const runner = createRegexRunner({ createWorker });
    const result = done(await settle(runner.evaluate('p', ['a0', 'b1', 'a2', 'SLOW', 'a4', 'b5'])));
    expect(result).toEqual({
      matched: [0, 2, 4],
      undetermined: [3],
      invalid: false,
      timedOut: true,
      unavailable: false,
    });
    expect(createWorker).toHaveBeenCalledTimes(1);
    expect(workers[0]!.requests.map((r) => [r.startIndex, r.mode])).toEqual([
      [0, 'coarse'],
      [4, 'coarse'],
    ]);
    expect(workers[0]!.terminated).toBe(false);
  });

  test('1 回目と 2 回目の合計が制限時間を越えても、それぞれが収まれば worker を止めずに slow として扱う', async () => {
    const { workers, createWorker } = factory({
      matches: hit,
      slow: (d) => d === 'SLOW',
      delay: (d) => (d === 'SLOW' ? 700 : 0),
      rerunMs: 700,
    });
    const runner = createRegexRunner({ createWorker, timeoutMs: 1000 });
    const result = done(await settle(runner.evaluate('p', ['a0', 'SLOW', 'a2'])));
    expect(result).toEqual({
      matched: [0, 2],
      undetermined: [1],
      invalid: false,
      timedOut: true,
      unavailable: false,
    });
    expect(createWorker).toHaveBeenCalledTimes(1);
    expect(workers[0]!.terminated).toBe(false);
    expect(workers[0]!.requests.map((r) => [r.startIndex, r.mode])).toEqual([
      [0, 'coarse'],
      [2, 'coarse'],
    ]);
  });

  test('2 回目の前の報告が無ければ（旧実装）、同じ行が制限時間を越えて worker を止める', async () => {
    const { workers, createWorker } = factory({
      matches: hit,
      slow: (d) => d === 'SLOW',
      delay: (d) => (d === 'SLOW' ? 700 : 0),
      rerunMs: 700,
      rearmBeforeRerun: false,
    });
    const runner = createRegexRunner({ createWorker, timeoutMs: 1000 });
    await settle(runner.evaluate('p', ['a0', 'SLOW', 'a2']));
    expect(workers[0]!.terminated).toBe(true);
  });

  test('すでに報告した位置の空の報告が届いても、一致を重ねて数えず、報告済みの位置も戻らない', async () => {
    const { createWorker } = factory({
      matches: hit,
      coarseEvery: 2,
      slow: (d) => d === 'SLOW',
    });
    const runner = createRegexRunner({ createWorker });
    const result = done(await settle(runner.evaluate('p', ['a0', 'a1', 'SLOW', 'a3'])));
    expect(result).toEqual({
      matched: [0, 1, 3],
      undetermined: [2],
      invalid: false,
      timedOut: true,
      unavailable: false,
    });
  });

  test('2 回目で打ち切り、残りの行も判定できなかったことにする', async () => {
    const { createWorker } = factory({ matches: hit, slow: (d) => d.startsWith('SLOW') });
    const runner = createRegexRunner({ createWorker });
    const result = done(
      await settle(runner.evaluate('p', ['a0', 'SLOW1', 'a2', 'SLOW3', 'a4', 'a5'])),
    );
    expect(result).toEqual({
      matched: [0, 2],
      undetermined: [1, 3, 4, 5],
      invalid: false,
      timedOut: true,
      unavailable: false,
    });
  });

  test('途絶えた行と時間のかかった不一致は合わせて数える', async () => {
    const { createWorker } = factory({
      matches: hit,
      slow: (d) => d === 'SLOW',
      delay: (d) => (d === 'HANG' ? Number.POSITIVE_INFINITY : 0),
    });
    const runner = createRegexRunner({ createWorker });
    const result = done(await settle(runner.evaluate('p', ['HANG', 'a1', 'SLOW', 'a3'])));
    expect(result).toEqual({
      matched: [1],
      undetermined: [0, 2, 3],
      invalid: false,
      timedOut: true,
      unavailable: false,
    });
  });

  test('上限を 3 にすれば 3 回目まで続ける', async () => {
    const { createWorker } = factory({ matches: hit, slow: (d) => d.startsWith('SLOW') });
    const runner = createRegexRunner({ createWorker, maxTimeoutsPerRule: 3 });
    const result = done(
      await settle(runner.evaluate('p', ['SLOW0', 'a1', 'SLOW2', 'a3', 'SLOW4', 'a5'])),
    );
    expect(result.matched).toEqual([1, 3]);
    expect(result.undetermined).toEqual([0, 2, 4, 5]);
  });
});

describe('(k) worker の起動を待つ', () => {
  test('ready が届くまで要求を送らず、1 行の制限時間を越えて起動しても途絶えたことにしない', async () => {
    const { workers, createWorker } = factory({ matches: hit, readyAfter: 4000 });
    const runner = createRegexRunner({ createWorker, timeoutMs: 1500, startupTimeoutMs: 10_000 });
    let resolved: RegexRuleResult | null = null;
    void runner.evaluate('p', ['a0', 'b1']).then((r) => {
      resolved = r;
    });
    await vi.advanceTimersByTimeAsync(3999);
    expect(workers[0]!.requests).toEqual([]);
    expect(resolved).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(workers[0]!.requests).toHaveLength(1);
    await vi.runAllTimersAsync();
    expect(done(resolved!)).toEqual({
      matched: [0],
      undetermined: [],
      invalid: false,
      timedOut: false,
      unavailable: false,
    });
    expect(createWorker).toHaveBeenCalledTimes(1);
  });

  test('起動を待つのは新しい worker の最初だけ', async () => {
    const { workers, createWorker } = factory({ matches: hit, readyAfter: 4000 });
    const runner = createRegexRunner({ createWorker, timeoutMs: 1500 });
    await settle(runner.evaluate('p', ['a0']));
    let second: RegexRuleResult | null = null;
    void runner.evaluate('q', ['a1']).then((r) => {
      second = r;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(workers[0]!.requests).toHaveLength(2);
    expect(done(second!).matched).toEqual([0]);
  });

  test('check も起動を待ってから送り、1 行の制限時間を越えても unknown にしない', async () => {
    const { workers, createWorker } = factory({ matches: hit, readyAfter: 4000 });
    const runner = createRegexRunner({ createWorker, timeoutMs: 1500 });
    let answer: string | null = null;
    void runner.check('p').then((a) => {
      answer = a;
    });
    await vi.advanceTimersByTimeAsync(3999);
    expect(workers[0]!.requests).toEqual([]);
    expect(answer).toBeNull();
    await vi.runAllTimersAsync();
    expect(answer).toBe('valid');
    expect(workers[0]!.terminated).toBe(false);
  });

  test('起動の枠を過ぎても ready が来なければ、worker を使えないものとして扱う', async () => {
    const { workers, createWorker } = factory({
      matches: hit,
      readyAfter: Number.POSITIVE_INFINITY,
    });
    const runner = createRegexRunner({ createWorker, timeoutMs: 1500, startupTimeoutMs: 10_000 });
    let resolved: RegexRuleResult | null = null;
    void runner.evaluate('p', ['a0', 'b1', 'a2']).then((r) => {
      resolved = r;
    });
    await vi.advanceTimersByTimeAsync(9999);
    expect(resolved).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(done(resolved!)).toEqual({
      matched: [],
      undetermined: [0, 1, 2],
      invalid: false,
      timedOut: false,
      unavailable: true,
    });
    expect(workers[0]!.requests).toEqual([]);
    expect(workers[0]!.terminated).toBe(true);
    expect(done(await settle(runner.evaluate('q', ['a']))).unavailable).toBe(true);
    expect(await settleCheck(runner.check('q'))).toBe('unknown');
    expect(createWorker).toHaveBeenCalledTimes(1);
  });

  test('check で起動の枠を過ぎたら unknown、以後の evaluate は worker を作らない', async () => {
    const { workers, createWorker } = factory({
      matches: hit,
      readyAfter: Number.POSITIVE_INFINITY,
    });
    const runner = createRegexRunner({ createWorker });
    expect(await settleCheck(runner.check('p'))).toBe('unknown');
    expect(workers[0]!.terminated).toBe(true);
    expect(done(await settle(runner.evaluate('q', ['a', 'b'])))).toEqual({
      matched: [],
      undetermined: [0, 1],
      invalid: false,
      timedOut: false,
      unavailable: true,
    });
    expect(createWorker).toHaveBeenCalledTimes(1);
  });

  test('起動を待っている間に取り消せば aborted', async () => {
    const controller = new AbortController();
    const { workers, createWorker } = factory({
      matches: hit,
      readyAfter: Number.POSITIVE_INFINITY,
    });
    const runner = createRegexRunner({ createWorker, signal: controller.signal });
    const pending = runner.evaluate('p', ['a']);
    await vi.advanceTimersByTimeAsync(100);
    controller.abort();
    expect(await pending).toEqual({ kind: 'aborted' });
    expect(workers[0]!.terminated).toBe(true);
  });
});

describe('(l) タイマー操作が投げたとき', () => {
  // 待ちが終わらない（旧実装の固まり方）ときも、テストが止まらず失敗として出るようにする。
  async function settled<T>(promise: Promise<T>): Promise<T | 'pending'> {
    let value: T | 'pending' = 'pending';
    void promise.then((v) => {
      value = v;
    });
    await vi.runAllTimersAsync();
    return value;
  }

  const clearThrows = () => {
    throw new Error('clear boom');
  };
  // 起動のタイマーを止める 1 回目は通し、結果を受け取って片付けるときの clearTimeout から投げる。
  const clearThrowsInFinish = () => {
    let calls = 0;
    return (handle: unknown) => {
      calls += 1;
      if (calls > 1) {
        throw new Error('clear boom');
      }
      globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>);
    };
  };

  test('clearTimeout が投げても evaluate は解決し、取消しの監視と worker の handler を外す', async () => {
    const controller = new AbortController();
    const removed = vi.spyOn(controller.signal, 'removeEventListener');
    const { workers, createWorker } = replies(rowsDone);
    const runner = createRegexRunner({
      createWorker,
      signal: controller.signal,
      clearTimeout: clearThrowsInFinish(),
    });
    const result = await settled(runner.evaluate('p', ['a0', 'b1', 'a2']));
    expect(result).not.toBe('pending');
    expect(done(result as RegexRuleResult).matched).toEqual([0, 2]);
    expect(removed).toHaveBeenCalledWith('abort', expect.any(Function));
    expect(workers[0]!.onmessage).toBeNull();
    expect(workers[0]!.onerror).toBeNull();
    expect(workers[0]!.onmessageerror).toBeNull();
  });

  test('clearTimeout が投げても check は解決し、取消しの監視と worker の handler を外す', async () => {
    const controller = new AbortController();
    const removed = vi.spyOn(controller.signal, 'removeEventListener');
    const { workers, createWorker } = replies(rowsDone);
    const runner = createRegexRunner({
      createWorker,
      signal: controller.signal,
      clearTimeout: clearThrowsInFinish(),
    });
    expect(await settled(runner.check('p'))).toBe('valid');
    expect(removed).toHaveBeenCalledWith('abort', expect.any(Function));
    expect(workers[0]!.onmessage).toBeNull();
  });

  test('clearTimeout がいつでも投げるときも、evaluate と check は解決して後始末を終える', async () => {
    const controller = new AbortController();
    const removed = vi.spyOn(controller.signal, 'removeEventListener');
    const { workers, createWorker } = replies(rowsDone);
    const runner = createRegexRunner({
      createWorker,
      signal: controller.signal,
      clearTimeout: clearThrows,
    });
    const result = await settled(runner.evaluate('p', ['a0', 'b1']));
    expect(result).not.toBe('pending');
    expect(await settled(runner.check('p'))).toBe('unknown');
    expect(removed).toHaveBeenCalledWith('abort', expect.any(Function));
    expect(workers.every((w) => w.onmessage === null)).toBe(true);
  });

  test('途中経過の後にタイマーを仕掛け直せなければ、worker を使えないものとして解決する', async () => {
    let calls = 0;
    const { workers, createWorker } = replies((request) =>
      request.descriptions.length > 0
        ? { type: 'progress', ruleIndex: request.ruleIndex, lastCompletedIndex: 0, matched: [0] }
        : 'silent',
    );
    const runner = createRegexRunner({
      createWorker,
      setTimeout: (callback, ms) => {
        calls += 1;
        if (calls >= 3) {
          throw new Error('no timers');
        }
        return globalThis.setTimeout(callback, ms);
      },
    });
    const result = await settled(runner.evaluate('p', ['a0', 'b1', 'a2']));
    expect(result).not.toBe('pending');
    expect(done(result as RegexRuleResult)).toEqual({
      matched: [0],
      undetermined: [1, 2],
      invalid: false,
      timedOut: false,
      unavailable: true,
    });
    expect(calls).toBe(3);
    expect(workers[0]!.terminated).toBe(true);
    expect(workers[0]!.onmessage).toBeNull();
  });
});
