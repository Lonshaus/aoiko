// アップロードファイルのサイズ上限。巨大なファイルでブラウザがフリーズ／OOM するのを防ぐ。
// フロントエンドのみの構成かつ全データがメモリに載るため、リモート攻撃ではなく自衛目的の上限。
export const MAX_IMAGE_BYTES = 15 * 1024 * 1024; // 領収書画像
export const MAX_CSV_BYTES = 50 * 1024 * 1024; // 取引明細 CSV
export const MAX_BACKUP_BYTES = 100 * 1024 * 1024; // 復元用 JSON（旧形式のみ。zip は payload.json のみメモリに載るため対象外）

function formatBytesWith(bytes: number, digits: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(digits)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(digits)} MB`;
}

export function formatBytes(bytes: number): string {
  return formatBytesWith(bytes, 1);
}
// 表示の言語に左右されないよう、3 桁区切りは常に「,」にする
function groupedBytes(bytes: number): string {
  return `${String(bytes).replace(/\B(?=(\d{3})+(?!\d))/g, ',')} B`;
}
// 上限をわずかに超えたファイルで、サイズと上限が同じ表示にならないようにする
export function formatBytesOverLimit(size: number, limit: number): { size: string; limit: string } {
  for (let digits = 1; digits <= 3; digits++) {
    const s = formatBytesWith(size, digits);
    const l = formatBytesWith(limit, digits);
    if (s !== l) {
      return { size: s, limit: l };
    }
  }
  return { size: groupedBytes(size), limit: groupedBytes(limit) };
}
