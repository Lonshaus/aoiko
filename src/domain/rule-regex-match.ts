// 正規表現ルールの照合（worker 側で動かす）。主スレッドは報告された位置までを完了済みとして扱う。
export type RegexMode = 'coarse' | 'exact';

export type RegexMatchResult = { kind: 'invalid' } | { kind: 'done'; matched: number[] };

export const COARSE_REPORT_INTERVAL_MS = 50;

export type RegexMatcher = (re: RegExp, text: string) => boolean;

const defaultMatcher: RegexMatcher = (re, text) => re.test(text);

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
    let hit = false;
    // 長い摘要で test() が投げても（スタック超過など）その行は不一致とし、次の行へ進む。従来の matchRule と同じ扱い。
    try {
      hit = matcher(re, descriptions[i] ?? '');
    } catch {
      hit = false;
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
