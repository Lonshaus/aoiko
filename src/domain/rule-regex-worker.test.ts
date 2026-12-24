import { afterEach, describe, expect, test, vi } from 'vitest';
import type { RegexWorkerMessage, RegexWorkerRequest } from './rule-regex-runner';
// worker のモジュールを偽の self で読み込み、送る知らせを確かめる。照合時間は performance.now を差し替えて決める。
type Scope = {
  onmessage: ((event: MessageEvent<RegexWorkerRequest>) => void) | null;
  postMessage: (message: RegexWorkerMessage) => void;
};

async function load(): Promise<{ scope: Scope; posted: RegexWorkerMessage[] }> {
  const posted: RegexWorkerMessage[] = [];
  const scope: Scope = { onmessage: null, postMessage: (message) => posted.push(message) };
  vi.stubGlobal('self', scope);
  vi.resetModules();
  await import('./rule-regex-worker');
  return { scope, posted };
}

function request(descriptions: string[]): MessageEvent<RegexWorkerRequest> {
  const data: RegexWorkerRequest = {
    ruleIndex: 7,
    pattern: '^a+$',
    descriptions,
    startIndex: 0,
    mode: 'exact',
  };
  return { data } as MessageEvent<RegexWorkerRequest>;
}
// performance.now が呼ばれるたびに step ms ずつ進める（1 行の照合時間がちょうど step ms になる）。
function clockStep(step: number): void {
  let clock = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => {
    clock += step;
    return clock;
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('rule-regex-worker', () => {
  test('読み込まれたら、要求を受け付ける前に ready を送る', async () => {
    const { scope, posted } = await load();
    expect(posted).toEqual([{ type: 'ready' }]);
    expect(scope.onmessage).not.toBeNull();
  });

  test('不一致に時間がかかった行は、2 回目の前に直前の位置を報告し直してから slow を送って止まる', async () => {
    const { scope, posted } = await load();
    clockStep(50);
    scope.onmessage?.(request(['aa', 'b', 'aaa']));
    expect(posted.slice(1)).toEqual([
      { type: 'progress', ruleIndex: 7, lastCompletedIndex: 0, matched: [0] },
      { type: 'progress', ruleIndex: 7, lastCompletedIndex: 0, matched: [] },
      { type: 'slow', ruleIndex: 7, index: 1 },
    ]);
  });

  test('時間がかからなければ従来どおり done', async () => {
    const { scope, posted } = await load();
    clockStep(1);
    scope.onmessage?.(request(['aa', 'b']));
    expect(posted.at(-1)).toEqual({ type: 'done', ruleIndex: 7, matched: [0] });
    expect(posted.some((p) => p.type === 'slow')).toBe(false);
  });
});
