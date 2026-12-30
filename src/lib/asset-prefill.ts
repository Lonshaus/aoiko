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
