// 正規表現ルールを worker で評価し、応答が途絶えたら止めて作り直す。このモジュールでは正規表現を一切実行しない。
export type RegexWorkerRequest = {
  ruleIndex: number;
  pattern: string;
  descriptions: readonly string[];
  startIndex: number;
  mode: 'coarse' | 'exact';
};

export type RegexWorkerMessage =
  | { type: 'ready' }
  | { type: 'progress'; ruleIndex: number; lastCompletedIndex: number; matched: number[] }
  | { type: 'done'; ruleIndex: number; matched: number[] }
  | { type: 'slow'; ruleIndex: number; index: number }
  | { type: 'invalid'; ruleIndex: number };

export interface RegexWorkerLike {
  onmessage: ((event: MessageEvent<RegexWorkerMessage>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
  postMessage(message: RegexWorkerRequest): void;
  terminate(): void;
}

export type RegexRuleResult =
  | { kind: 'aborted' }
  | {
      kind: 'done';
      matched: Set<number>;
      undetermined: Set<number>;
      invalid: boolean;
      timedOut: boolean;
      unavailable: boolean;
    };

export interface RegexRunnerOptions {
  createWorker: () => RegexWorkerLike;
  setTimeout?: (callback: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
  timeoutMs?: number;
  startupTimeoutMs?: number;
  maxTimeoutsPerRule?: number;
  signal?: AbortSignal;
}

export type RegexCheckResult = 'valid' | 'invalid' | 'unknown' | 'aborted';

export interface RegexRunner {
  evaluate(pattern: string, descriptions: readonly string[]): Promise<RegexRuleResult>;
  check(pattern: string): Promise<RegexCheckResult>;
  dispose(): void;
}

type RunEnd = 'done' | 'invalid' | 'slow' | 'timeout' | 'startup-timeout' | 'crash' | 'aborted';

export function createRegexRunner(options: RegexRunnerOptions): RegexRunner {
  const { createWorker, signal } = options;
  const timeoutMs = options.timeoutMs ?? 1500;
  const startupTimeoutMs = options.startupTimeoutMs ?? 10_000;
  const maxTimeoutsPerRule = options.maxTimeoutsPerRule ?? 2;
  const schedule = options.setTimeout ?? ((callback, ms) => globalThis.setTimeout(callback, ms));
  const unschedule =
    options.clearTimeout ??
    ((handle) => globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>));
  let worker: RegexWorkerLike | null = null;
  let workerReady = false;
  let unavailable = false;
  let sequence = 0;

  function detach(target: RegexWorkerLike): void {
    target.onmessage = null;
    target.onerror = null;
    target.onmessageerror = null;
  }
  // 止めた worker の終了は待たない（WebKit では照合が終わるまで残ることがある）。
  function discardWorker(): void {
    if (worker !== null) {
      detach(worker);
      worker.terminate();
      worker = null;
    }
  }

  function run(
    target: RegexWorkerLike,
    request: RegexWorkerRequest,
    onProgress: (lastCompletedIndex: number, matched: number[]) => void,
  ): Promise<RunEnd> {
    return new Promise((resolve) => {
      let settled = false;
      let timer: unknown = null;
      const finish = (end: RunEnd) => {
        if (settled) {
          return;
        }
        settled = true;
        // タイマーを止められなくても、handler の取り外しと解決は必ず行う。
        try {
          if (timer !== null) {
            unschedule(timer);
          }
        } catch {
          // 残ったタイマーは settled で何もしない
        }
        detach(target);
        signal?.removeEventListener('abort', onAbort);
        resolve(end);
      };
      const arm = (ms: number, end: RunEnd) => {
        if (timer !== null) {
          unschedule(timer);
        }
        timer = schedule(() => finish(end), ms);
      };
      const safeArm = (ms: number, end: RunEnd) => {
        try {
          arm(ms, end);
        } catch {
          finish('crash');
        }
      };
      const send = () => {
        try {
          arm(timeoutMs, 'timeout');
          target.postMessage(request);
        } catch {
          finish('crash');
        }
      };
      const onAbort = () => finish('aborted');
      target.onmessage = (event) => {
        const message = event.data;
        if (settled) {
          return;
        }
        if (message.type === 'ready') {
          if (!workerReady) {
            workerReady = true;
            send();
          }
          return;
        }
        if (message.ruleIndex !== request.ruleIndex) {
          return;
        }
        if (message.type === 'progress') {
          onProgress(message.lastCompletedIndex, message.matched);
          safeArm(timeoutMs, 'timeout');
        } else if (message.type === 'done') {
          onProgress(-1, message.matched);
          finish('done');
        } else if (message.type === 'slow') {
          onProgress(message.index - 1, []);
          finish('slow');
        } else {
          finish('invalid');
        }
      };
      target.onerror = () => finish('crash');
      target.onmessageerror = () => finish('crash');
      signal?.addEventListener('abort', onAbort);
      // 起動の待ち時間は 1 行の照合時間とは別の制限時間で監視し、起動してから要求を送る。
      if (workerReady) {
        send();
      } else {
        safeArm(startupTimeoutMs, 'startup-timeout');
      }
    });
  }

  function newWorker(): RegexWorkerLike {
    const created = createWorker();
    workerReady = false;
    return created;
  }

  async function evaluate(
    pattern: string,
    descriptions: readonly string[],
  ): Promise<RegexRuleResult> {
    const total = descriptions.length;
    const matched = new Set<number>();
    const undetermined = new Set<number>();
    let timedOut = false;
    const markFrom = (from: number) => {
      for (let i = from; i < total; i++) {
        undetermined.add(i);
      }
    };
    const result = (invalid: boolean): RegexRuleResult => ({
      kind: 'done',
      matched,
      undetermined,
      invalid,
      timedOut,
      unavailable,
    });
    if (unavailable) {
      markFrom(0);
      return result(false);
    }
    let start = 0;
    let mode: 'coarse' | 'exact' = 'coarse';
    let counted = 0;
    while (start < total) {
      if (signal?.aborted) {
        discardWorker();
        return { kind: 'aborted' };
      }
      if (worker === null) {
        try {
          worker = newWorker();
        } catch {
          unavailable = true;
          markFrom(start);
          return result(false);
        }
      }
      let reported = start - 1;
      sequence += 1;
      const end = await run(
        worker,
        { ruleIndex: sequence, pattern, descriptions, startIndex: start, mode },
        (lastCompletedIndex, hits) => {
          reported = Math.max(reported, lastCompletedIndex);
          for (const i of hits) {
            matched.add(i);
          }
        },
      );
      if (end === 'done') {
        return result(false);
      }
      if (end === 'invalid') {
        return result(true);
      }
      // 時間のかかった不一致は止まった行が分かっているので、worker はそのまま使い、途絶えたときと同じに数える。
      if (end !== 'slow') {
        discardWorker();
        if (end === 'aborted') {
          return { kind: 'aborted' };
        }
        if (end === 'crash' || end === 'startup-timeout') {
          unavailable = true;
          markFrom(reported + 1);
          return result(false);
        }
        // 粗い報告では止まった行を絞れないので、1 行ずつ報告させてやり直す（数えない）。
        if (mode === 'coarse') {
          start = reported + 1;
          mode = 'exact';
          continue;
        }
      }
      if (reported + 1 >= total) {
        return result(false);
      }
      undetermined.add(reported + 1);
      counted += 1;
      timedOut = true;
      if (counted >= maxTimeoutsPerRule) {
        markFrom(reported + 2);
        return result(false);
      }
      start = reported + 2;
      mode = 'coarse';
    }
    return result(false);
  }
  // 行を渡さずにパターンが正しいかだけを worker に確かめさせる。分からなければ 'unknown' とし、reject しない。
  async function check(pattern: string): Promise<RegexCheckResult> {
    if (unavailable) {
      return 'unknown';
    }
    if (signal?.aborted) {
      discardWorker();
      return 'aborted';
    }
    try {
      if (worker === null) {
        try {
          worker = newWorker();
        } catch {
          unavailable = true;
          return 'unknown';
        }
      }
      sequence += 1;
      const end = await run(
        worker,
        { ruleIndex: sequence, pattern, descriptions: [], startIndex: 0, mode: 'exact' },
        () => {},
      );
      if (end === 'done') {
        return 'valid';
      }
      if (end === 'invalid') {
        return 'invalid';
      }
      discardWorker();
      if (end === 'aborted') {
        return 'aborted';
      }
      if (end === 'crash' || end === 'startup-timeout') {
        unavailable = true;
      }
      return 'unknown';
    } catch {
      discardWorker();
      return 'unknown';
    }
  }

  return { evaluate, check, dispose: discardWorker };
}
