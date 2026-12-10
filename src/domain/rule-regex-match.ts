// 正規表現ルールの照合（worker 側で動かす）。主スレッドは報告された位置までを完了済みとして扱う。
export type RegexMode = 'coarse' | 'exact';

export type RegexMatchResult =
  { kind: 'invalid' } | { kind: 'done'; matched: number[] } | { kind: 'slow'; index: number };

export const COARSE_REPORT_INTERVAL_MS = 50;

export const SLOW_MATCH_MS = 50;

export type RegexMatcher = (re: RegExp, text: string) => boolean;

const defaultMatcher: RegexMatcher = (re, text) => re.test(text);
// 長い摘要で test() が投げても（スタック超過など）その行は不一致とし、次の行へ進む。従来の matchRule と同じ扱い。
function attempt(
  re: RegExp,
  text: string,
  matcher: RegexMatcher,
  now: () => number,
): { hit: boolean; ms: number } {
  const startedAt = now();
  let hit = false;
  try {
    hit = matcher(re, text);
  } catch {
    hit = false;
  }
  return { hit, ms: hit ? 0 : now() - startedAt };
}

export function evaluateRegexRule(
  pattern: string,
  descriptions: readonly string[],
  startIndex: number,
  mode: RegexMode,
  onProgress: (lastCompletedIndex: number, matched: number[]) => void,
  now: () => number,
  matcher: RegexMatcher = defaultMatcher,
): RegexMatchResult {
  let re: RegExp;
  try {
    re = new RegExp(pattern);
  } catch {
    return { kind: 'invalid' };
  }
  const matched: number[] = [];
  let pending: number[] = [];
  let lastReported = startIndex - 1;
  let lastReportAt = now();
  for (let i = startIndex; i < descriptions.length; i++) {
    const description = descriptions[i] ?? '';
    let { hit, ms } = attempt(re, description, matcher, now);
    // JavaScriptCore は長い照合を打ち切って不一致を返すため、時間のかかった不一致は判定できなかったものとする（一致はそのまま使う）。
    // タイマーの粒度が粗いと速い行も遅く見えるので、同じ行をもう一度測り、2 回とも遅いときだけ数える。
    if (!hit && ms >= SLOW_MATCH_MS) {
      // 主スレッドのタイマーは報告のたびに張り直される。2 回目にも持ち時間を渡すため、報告済みの位置でも直前までを報告し直す。
      onProgress(i - 1, pending);
      pending = [];
      lastReported = i - 1;
      lastReportAt = now();
      ({ hit, ms } = attempt(re, description, matcher, now));
      if (!hit && ms >= SLOW_MATCH_MS) {
        return { kind: 'slow', index: i };
      }
    }
    if (hit) {
      matched.push(i);
      pending.push(i);
    }
    if (mode === 'exact' || now() - lastReportAt >= COARSE_REPORT_INTERVAL_MS) {
      onProgress(i, pending);
      pending = [];
      lastReported = i;
      lastReportAt = now();
    }
  }
  const last = Math.max(descriptions.length - 1, startIndex - 1);
  if (lastReported !== last) {
    onProgress(last, pending);
  }
  return { kind: 'done', matched };
}
