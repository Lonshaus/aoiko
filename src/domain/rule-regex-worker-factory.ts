import RegexWorker from './rule-regex-worker?worker&inline';
import type { RegexWorkerLike } from './rule-regex-runner';
// blob の worker にして、配布物の別ファイルや Service Worker の precache を増やさない。
export function createRegexWorker(): RegexWorkerLike {
  return new RegexWorker();
}
