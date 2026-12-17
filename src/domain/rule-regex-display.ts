import { replaceDisplayUnsafeChars } from '../lib/unsafe-chars';
// 取込画面の警告に出す正規表現ルールのパターンの見せ方。
export const PATTERN_DISPLAY_LENGTH = 40;
export const INVALID_PATTERN_LIST_LIMIT = 5;
// 長いパターンで警告が読みにくくならないよう、先頭 40 文字だけ見せる。
export function shortPattern(pattern: string): string {
  // 41 文字目があるかだけ分かればよいので、長いパターン全体は分けない（40 文字は UTF-16 で最大 80）。
  const head = Array.from(pattern.slice(0, PATTERN_DISPLAY_LENGTH * 2 + 1));
  return head.length > PATTERN_DISPLAY_LENGTH
    ? `${head.slice(0, PATTERN_DISPLAY_LENGTH).join('')}…`
    : pattern;
}

export function displayPattern(pattern: string): string {
  return replaceDisplayUnsafeChars(shortPattern(pattern));
}
// 表示用に置き換えた後の全文が同じパターンは 1 回だけ出し、件数が多くても先頭のいくつかと残りの件数だけにする。
export function invalidPatternList(patterns: readonly string[]): {
  shown: string[];
  more: number;
} {
  const unique = new Map<string, string>();
  for (const pattern of patterns) {
    const key = replaceDisplayUnsafeChars(pattern);
    if (!unique.has(key)) {
      unique.set(key, pattern);
    }
  }
  const first = [...unique.values()];
  return {
    shown: first.slice(0, INVALID_PATTERN_LIST_LIMIT).map(displayPattern),
    more: Math.max(0, first.length - INVALID_PATTERN_LIST_LIMIT),
  };
}
