import Dexie from 'dexie';
import { afterEach, describe, expect, test } from 'vitest';
import { m } from '../paraglide/messages';
import { setLocale } from '../paraglide/runtime';
import {
  describeDatabaseCause,
  describeFileError,
  describeStorageError,
  isDecimalError,
  isQuotaExceededError,
} from './storage-error';
import { closedError, fullError } from './storage-error.test-helper';

describe('isQuotaExceededError', () => {
  test('標準の QuotaExceededError を検知する', () => {
    expect(isQuotaExceededError(new DOMException('full', 'QuotaExceededError'))).toBe(true);
  });

  test('Firefox の NS_ERROR_DOM_QUOTA_REACHED も検知する', () => {
    expect(isQuotaExceededError(new DOMException('full', 'NS_ERROR_DOM_QUOTA_REACHED'))).toBe(true);
  });

  test('無関係な DOMException や Error は false', () => {
    expect(isQuotaExceededError(new DOMException('aborted', 'AbortError'))).toBe(false);
    expect(isQuotaExceededError(new Error('boom'))).toBe(false);
    expect(isQuotaExceededError('boom')).toBe(false);
  });
});

describe('describeStorageError', () => {
  test('容量不足は利用者向けメッセージに変換する', () => {
    const message = describeStorageError(new DOMException('full', 'QuotaExceededError'));
    expect(message).not.toMatch(/QuotaExceededError/);
    expect(message.length).toBeGreaterThan(0);
  });

  test('それ以外の Error は message をそのまま返す', () => {
    expect(describeStorageError(new Error('network down'))).toBe('network down');
  });

  test('Error でない値は文字列化して返す', () => {
    expect(describeStorageError('plain string')).toBe('plain string');
  });
});

describe('describeStorageError の書き込み失敗と読めない金額', () => {
  test('[DecimalError] で始まる例外は原文を出さず、読めない金額の案内にする', () => {
    const message = describeStorageError(new Error('[DecimalError] Invalid argument: abc'));
    expect(message).toBe(m.common_stored_amount_error());
    expect(message).not.toMatch(/DecimalError|abc/);
  });

  test('null と undefined は null と表示せず、書き込み失敗の案内にする', () => {
    for (const e of [null, undefined]) {
      const message = describeStorageError(e);
      expect(message).toBe(m.common_storage_write_failed());
      expect(message).not.toBe('null');
    }
  });

  test.each([
    'ConstraintError',
    'AbortError',
    'BulkError',
    'TransactionInactiveError',
    'InvalidStateError',
    'UnknownError',
  ])('名前が %s の DOMException は原文を出さず、書き込み失敗の案内にする', (name) => {
    const message = describeStorageError(new DOMException('原文 bulkAdd', name));
    expect(message).toBe(m.common_storage_write_failed());
    expect(message).not.toContain(name);
    expect(message).not.toContain('bulkAdd');
  });

  test('Dexie の BulkError と AbortError も書き込み失敗の案内にする', () => {
    const bulk = new Dexie.BulkError('journalLines.bulkAdd(): 1 of 2 operations failed', []);
    expect(describeStorageError(bulk)).toBe(m.common_storage_write_failed());
    expect(describeStorageError(new Dexie.AbortError('Transaction aborted'))).toBe(
      m.common_storage_write_failed(),
    );
  });

  test('容量不足とその他のエラーはこれまでどおり', () => {
    expect(describeStorageError(new DOMException('full', 'QuotaExceededError'))).toBe(
      m.common_storage_full(),
    );
    expect(describeStorageError(new DOMException('参照できません', 'NotFoundError'))).toBe(
      '参照できません',
    );
    expect(describeStorageError(new TypeError('x is not a function'))).toBe('x is not a function');
    expect(describeStorageError('plain')).toBe('plain');
  });

  test('isDecimalError は [DecimalError] で始まる Error だけを真とする', () => {
    expect(isDecimalError(new Error('[DecimalError] Invalid argument: x'))).toBe(true);
    expect(isDecimalError(new Error('他のエラー [DecimalError]'))).toBe(false);
    expect(isDecimalError('[DecimalError] x')).toBe(false);
  });
});
const quota = () => new DOMException('full', 'QuotaExceededError');

describe('包まれた容量不足', () => {
  test.each<[string, () => unknown]>([
    ['Dexie の QuotaExceededError', () => new Dexie.QuotaExceededError(quota())],
    ['AbortError の inner', fullError],
    ['BulkError の failures', () => new Dexie.BulkError('bulkAdd', { 0: quota() })],
    ['ModifyError の failures', () => new Dexie.ModifyError('modify', [quota()])],
    [
      'AbortError の中の BulkError',
      () => new Dexie.AbortError(new Dexie.BulkError('bulkAdd', { 0: quota() })),
    ],
    [
      'AbortError の中の ModifyError',
      () => new Dexie.AbortError(new Dexie.ModifyError('modify', [quota()])),
    ],
    ['cause', () => new Error('outer', { cause: quota() })],
  ])('%s は容量不足の文言になる', (_name, make) => {
    const error = make();
    expect(isQuotaExceededError(error)).toBe(true);
    expect(describeStorageError(error)).toBe(m.common_storage_full());
  });

  test('互いを指し合う例外でも終わる', () => {
    const first = new Error('first') as Error & { inner?: unknown };
    const second = new Error('second', { cause: first });
    first.inner = second;
    expect(isQuotaExceededError(first)).toBe(false);
    expect(describeStorageError(first)).toBe('first');
  });
});

describe('データベースとの接続の切断', () => {
  afterEach(() => {
    setLocale('ja', { reload: false });
  });

  const abort = () => new DOMException('The connection was closed.', 'AbortError');
  const shapes: [string, () => unknown][] = [
    ['DatabaseClosedError と AbortError', closedError],
    ['OpenFailedError と AbortError', () => new Dexie.OpenFailedError(abort())],
    ['inner の無い DatabaseClosedError', () => new Dexie.DatabaseClosedError()],
    ['inner の無い OpenFailedError', () => new Dexie.OpenFailedError()],
    ['容量不足を持つ DatabaseClosedError', () => new Dexie.DatabaseClosedError(quota())],
    ['容量不足を持つ OpenFailedError', () => new Dexie.OpenFailedError(quota())],
  ];

  test.each(shapes)('%s は接続の文言になる', (_name, make) => {
    expect(describeStorageError(make())).toBe(m.common_storage_closed());
  });

  test.each(['ja', 'zh-TW'] as const)('%s の文言に英語の例外の名前を出さない', (locale) => {
    setLocale(locale, { reload: false });
    for (const [, make] of shapes) {
      const message = describeStorageError(make());
      expect(message).toBe(m.common_storage_closed());
      expect(message).not.toMatch(/Error|Abort|Dexie|DatabaseClosed|connection/i);
    }
  });
});

describe('原因の分からないデータベースの失敗', () => {
  test.each<[string, () => unknown]>([
    ['AbortError の中の DataError', () => new Dexie.AbortError(new DOMException('x', 'DataError'))],
    [
      'BulkError の中の ConstraintError',
      () => new Dexie.BulkError('bulkAdd', { 0: new DOMException('x', 'ConstraintError') }),
    ],
    [
      'ModifyError の中の DataError',
      () => new Dexie.ModifyError('modify', [new DOMException('x', 'DataError')]),
    ],
    [
      'ModifyError の中の UnknownError',
      () => new Dexie.ModifyError('modify', [new DOMException('x', 'UnknownError')]),
    ],
    ['外側の DataError（DOMException）', () => new DOMException('x', 'DataError')],
    ['外側の DataError（Dexie）', () => new Dexie.DataError('x')],
  ])('%s は書き込み失敗の文言になる', (_name, make) => {
    expect(describeStorageError(make())).toBe(m.common_storage_write_failed());
  });

  test.each<[string, () => Error]>([
    ['普通の Error', () => new Error('boom')],
    [
      'inner が別の普通の Error',
      () => Object.assign(new Error('boom'), { inner: new Error('inner') }),
    ],
    ['cause が別の普通の Error', () => new Error('boom', { cause: new Error('cause') })],
  ])('%s は message をそのまま返す', (_name, make) => {
    expect(describeStorageError(make())).toBe('boom');
  });
});

describe('describeFileError', () => {
  test('データベースの失敗は describeStorageError と同じ文言になる', () => {
    expect(describeFileError(fullError())).toBe(m.common_storage_full());
    expect(describeFileError(closedError())).toBe(m.common_storage_closed());
    expect(describeFileError(new Dexie.ConstraintError('x'))).toBe(m.common_storage_write_failed());
  });

  test('ファイルの失敗は、帳簿の保存先の文言に替えず元の文言を出す', () => {
    for (const name of ['QuotaExceededError', 'AbortError', 'InvalidStateError', 'UnknownError']) {
      expect(describeFileError(new DOMException('ファイルの理由', name))).toBe('ファイルの理由');
    }
  });

  test('読めない金額と空の値の扱いは describeStorageError と同じ', () => {
    expect(describeFileError(new Error('[DecimalError] x'))).toBe(m.common_stored_amount_error());
    expect(describeFileError(null)).toBe(m.common_storage_write_failed());
    expect(describeFileError(undefined)).toBe(m.common_storage_write_failed());
  });
});

describe('describeDatabaseCause', () => {
  test('原因が分かる失敗は、その文言を返す', () => {
    expect(describeDatabaseCause(fullError())).toBe(m.common_storage_full());
    expect(describeDatabaseCause(closedError())).toBe(m.common_storage_closed());
    expect(describeDatabaseCause(new Dexie.DatabaseClosedError(quota()))).toBe(
      m.common_storage_closed(),
    );
  });

  test('原因の分からない失敗と、Dexie を通らない例外は null', () => {
    expect(describeDatabaseCause(new Dexie.ConstraintError('x'))).toBeNull();
    expect(describeDatabaseCause(quota())).toBeNull();
    expect(describeDatabaseCause(new Error('boom'))).toBeNull();
    expect(describeDatabaseCause(undefined)).toBeNull();
  });
});
