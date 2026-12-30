import { describeLlmError, isAbortError } from '../domain/llm';
import { describeStorageError, isDatabaseError } from './storage-error';
// AI の処理の try にはデータベースの操作も入るため、失敗の出どころで文言を分ける。
export function describeAiError(e: unknown): string {
  return isDatabaseError(e) ? describeStorageError(e) : describeLlmError(e);
}
// Dexie の AbortError は利用者の取消しではない。
export function isUserAbort(e: unknown): boolean {
  return isAbortError(e) && !isDatabaseError(e);
}
