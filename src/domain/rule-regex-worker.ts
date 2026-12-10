import { evaluateRegexRule } from './rule-regex-match';
import type { RegexWorkerMessage, RegexWorkerRequest } from './rule-regex-runner';

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<RegexWorkerRequest>) => void) | null;
  postMessage: (message: RegexWorkerMessage) => void;
};

scope.onmessage = (event) => {
  const { ruleIndex, pattern, descriptions, startIndex, mode } = event.data;
  const result = evaluateRegexRule(
    pattern,
    descriptions,
    startIndex,
    mode,
    (lastCompletedIndex, matched) =>
      scope.postMessage({ type: 'progress', ruleIndex, lastCompletedIndex, matched }),
    () => performance.now(),
  );
  if (result.kind === 'invalid') {
    scope.postMessage({ type: 'invalid', ruleIndex });
  } else if (result.kind === 'slow') {
    scope.postMessage({ type: 'slow', ruleIndex, index: result.index });
  } else {
    scope.postMessage({ type: 'done', ruleIndex, matched: result.matched });
  }
};
// 起動にかかった時間を 1 行の照合時間に数えないよう、受け付けられるようになったことを知らせる。
scope.postMessage({ type: 'ready' });
