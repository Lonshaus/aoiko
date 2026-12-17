// テスト専用：書き換えた正規表現を元の式と突き合わせるための、短いランダムな文字列。
// 種を固定して、落ちたときに同じ入力で再現できるようにする。アプリのコードからは import しない。
export const DIFFERENTIAL_COUNT = 20_000;
const MAX_LENGTH = 40;

export function randomStrings(alphabet: readonly string[], seed: number): string[] {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out: string[] = [];
  while (out.length < DIFFERENTIAL_COUNT) {
    const target = Math.floor(next() * (MAX_LENGTH + 1));
    let s = '';
    while (s.length < target) {
      s += alphabet[Math.floor(next() * alphabet.length)]!;
    }
    out.push(s.slice(0, MAX_LENGTH));
  }
  return out;
}
// 毎回新しい lastIndex で使えるよう、g 付きの式は複製して渡す。
export function fresh(re: RegExp): RegExp {
  return new RegExp(re.source, re.flags);
}
// 書き換え後の式の所要時間。照合の手間が入力の長さの 2 乗以上に膨らむ形がないかを確かめる。
export function elapsedMs(run: () => unknown): number {
  const start = performance.now();
  run();
  return performance.now() - start;
}
export const TIME_LIMIT_MS = 500;
