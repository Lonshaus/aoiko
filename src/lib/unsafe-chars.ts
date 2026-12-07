// 表示を崩す制御文字と双方向の制御文字。
export const UNSAFE_CHARS = /[\p{Cc}‎‏‪-‮⁦-⁩]/gu;
// UNSAFE_CHARS は g 付きで test() の結果が lastIndex に左右されるため、判定には g 無しの複製を使う。
const UNSAFE_CHAR_TEST = new RegExp(UNSAFE_CHARS.source, 'u');

export function hasUnsafeChars(s: string): boolean {
  return UNSAFE_CHAR_TEST.test(s);
}
