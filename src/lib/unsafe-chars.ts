// 表示を崩す制御文字と双方向の制御文字。
export const UNSAFE_CHARS = /[\p{Cc}‎‏‪-‮⁦-⁩]/gu;
// UNSAFE_CHARS は g 付きで test() の結果が lastIndex に左右されるため、判定には g 無しの複製を使う。
const UNSAFE_CHAR_TEST = new RegExp(UNSAFE_CHARS.source, 'u');

export function hasUnsafeChars(s: string): boolean {
  return UNSAFE_CHAR_TEST.test(s);
}
// 画面に出すときだけ使う。U+061C を UNSAFE_CHARS に入れると保存済みの CSV 形式が検証で弾かれるようになるため、別に持つ。
export const DISPLAY_UNSAFE_CHARS = /[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069\u061c]/gu;
const DISPLAY_UNSAFE_CHAR_TEST = new RegExp(DISPLAY_UNSAFE_CHARS.source, 'u');

export function hasDisplayUnsafeChars(s: string): boolean {
  return DISPLAY_UNSAFE_CHAR_TEST.test(s);
}

export function replaceDisplayUnsafeChars(s: string): string {
  return s.replace(DISPLAY_UNSAFE_CHARS, '\ufffd');
}
