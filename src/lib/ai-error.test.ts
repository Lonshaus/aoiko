import Dexie from 'dexie';
import { describe, expect, test } from 'vitest';
import { describeLlmError, LlmError } from '../domain/llm';
import { m } from '../paraglide/messages';
import { describeAiError, isUserAbort } from './ai-error';
import { closedError, fullError } from './storage-error.test-helper';

const llm = () => new LlmError('denied', undefined, 401);

describe('AI の処理の失敗', () => {
  test.each<[string, () => unknown, () => string, boolean]>([
    ['容量不足', fullError, () => m.common_storage_full(), false],
    ['接続の切断', closedError, () => m.common_storage_closed(), false],
    [
      'Dexie の AbortError',
      () => new Dexie.AbortError('Transaction aborted'),
      () => m.common_storage_write_failed(),
      false,
    ],
    ['利用者の取消し', () => new DOMException('stopped', 'AbortError'), () => 'stopped', true],
    [
      '提供元の QuotaExceededError',
      () => new DOMException('input too large', 'QuotaExceededError'),
      () => 'input too large',
      false,
    ],
    [
      'status のある LlmError',
      llm,
      () => m.llm_error_auth({ status: 401, detail: 'denied' }),
      false,
    ],
  ])('%s', (_name, make, message, userAbort) => {
    expect(describeAiError(make())).toBe(message());
    expect(isUserAbort(make())).toBe(userAbort);
  });

  test('データベースでない失敗は describeLlmError と同じ文言になる', () => {
    expect(describeAiError(llm())).toBe(describeLlmError(llm()));
  });
});
