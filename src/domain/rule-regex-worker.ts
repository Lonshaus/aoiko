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
  scope.postMessage(
    result.kind === 'invalid'
      ? { type: 'invalid', ruleIndex }
      : { type: 'done', ruleIndex, matched: result.matched },
  );
};
