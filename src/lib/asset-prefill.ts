import { normalizeSearchText } from '../domain/item-search';
import { wordById } from '../domain/simple-entry';
// ホームから設定画面の固定資産欄へ、どの登録待ちの項目を埋めるかを渡す。値は項目の行から読む
const KEY = 'aoiko:asset-prefill';

export function stashAssetPrefill(pendingId: string): void {
  try {
    sessionStorage.setItem(KEY, pendingId);
  } catch {
    // 渡せなくても設定画面の欄は開ける
  }
}
// 取り出したら消す
export function takeAssetPrefill(): string | null {
  try {
    const id = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    return id === null || id === '' ? null : id;
  } catch {
    return null;
  }
}
// 買った物の名前から耐用年数の初期値を決める。自転車は 2 年（原動機付自転車は別の区分）、ほかは 4 年
export function initialUsefulLife(name: string, accountCode: string): number {
  const text = normalizeSearchText(name);
  const words = Object.values(wordById('bicycle')?.words ?? {}).flat();
  const bicycle = words.some((w) => text.includes(normalizeSearchText(w)));
  return accountCode === '1514' && bicycle && !text.includes('原動機') ? 2 : 4;
}
