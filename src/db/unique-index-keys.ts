import { cmp, type Collection, type IndexableType } from 'dexie';
// 環境によっては、重複を除くカーソル（uniqueKeys）が 0 件のとき UnknownError で失敗する。
// 通常のカーソルで並び順のまま取り、隣り合う同じキーを畳む。
export async function uniqueIndexKeys<T, TKey>(
  collection: Collection<T, TKey>,
): Promise<IndexableType[]> {
  const keys = await collection.keys();
  return keys.filter((key, i) => {
    const prev = keys[i - 1];
    return prev === undefined || cmp(key, prev) !== 0;
  });
}
