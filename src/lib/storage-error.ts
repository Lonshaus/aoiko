import Dexie from 'dexie';
import { m } from '../paraglide/messages';
// 歴史的に NS_ERROR_DOM_QUOTA_REACHED を使うブラウザがある（現行仕様は QuotaExceededError）。
const QUOTA_ERROR_NAMES = new Set(['QuotaExceededError', 'NS_ERROR_DOM_QUOTA_REACHED']);
// Dexie は元の例外を inner や failures に包むので、中までたどる。
export function isQuotaExceededError(e: unknown): boolean {
  const pending: unknown[] = [e];
  const seen = new Set<object>();
  while (pending.length > 0) {
    const current = pending.pop();
    if (typeof current !== 'object' || current === null || seen.has(current)) {
      continue;
    }
    seen.add(current);
    const { name, inner, cause, failures } = current as {
      name?: unknown;
      inner?: unknown;
      cause?: unknown;
      failures?: unknown;
    };
    if (typeof name === 'string' && QUOTA_ERROR_NAMES.has(name)) {
      return true;
    }
    pending.push(inner, cause);
    if (Array.isArray(failures)) {
      for (const failure of failures) {
        pending.push(failure);
      }
    }
  }
  return false;
}
// 中の AbortError は切断以外でも現れるので、外側の名前だけを見る。
export function isDatabaseClosedError(e: unknown): boolean {
  const name = (e as { name?: unknown } | null | undefined)?.name;
  return name === 'DatabaseClosedError' || name === 'OpenFailedError';
}
export function isDatabaseError(e: unknown): boolean {
  return e instanceof Dexie.DexieError;
}
// 原因が分かるデータベースの失敗だけ文言を返す。呼び出し元は null のとき自分の文言を出す。
export function describeDatabaseCause(e: unknown): string | null {
  if (!isDatabaseError(e)) {
    return null;
  }
  if (isDatabaseClosedError(e)) {
    return m.common_storage_closed();
  }
  return isQuotaExceededError(e) ? m.common_storage_full() : null;
}
export function isDecimalError(e: unknown): boolean {
  return e instanceof Error && e.message.startsWith('[DecimalError]');
}
const DATABASE_WRITE_ERROR_NAMES = new Set([
  'ConstraintError',
  'AbortError',
  'BulkError',
  'DataError',
  'TransactionInactiveError',
  'InvalidStateError',
  'UnknownError',
]);
// IndexedDB / OPFS の生例外をそのまま出さず、利用者向けの文言に変換する。
// 容量不足・接続の切断・読めない保存済みの金額・データベースの失敗以外は、message をそのまま表示する。
export function describeStorageError(e: unknown): string {
  // 切れた後の失敗は容量不足を内側に持つことがある。空きを増やした後も要るのは再読み込みなので、先に見る。
  if (isDatabaseClosedError(e)) {
    return m.common_storage_closed();
  }
  if (isQuotaExceededError(e)) {
    return m.common_storage_full();
  }
  const name = (e as { name?: unknown } | null | undefined)?.name;
  if (isDatabaseError(e) || (typeof name === 'string' && DATABASE_WRITE_ERROR_NAMES.has(name))) {
    return m.common_storage_write_failed();
  }
  return describeOwnMessage(e);
}

function describeOwnMessage(e: unknown): string {
  if (e === null || e === undefined) {
    return m.common_storage_write_failed();
  }
  if (isDecimalError(e)) {
    return m.common_stored_amount_error();
  }
  return e instanceof Error ? e.message : String(e);
}
// データベースのほかにファイルも扱う処理で使う。ファイルの失敗に、帳簿の保存先向けの文言を出さない。
export function describeFileError(e: unknown): string {
  return isDatabaseError(e) ? describeStorageError(e) : describeOwnMessage(e);
}
