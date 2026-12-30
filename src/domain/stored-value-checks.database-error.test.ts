// .xtx の前の検査で、開業日を読めなかったときの扱い。
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { db } from '../db/db';
import { setSetting } from '../lib/settings';
import { closedError } from '../lib/storage-error.test-helper';
import { m } from '../paraglide/messages';
import { findInvalidStoredAmounts } from './stored-value-checks';

beforeEach(async () => {
  await db.delete();
  await db.open();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete();
});

test('開業日の読み取りの失敗は、読めない値の一覧にせず投げる', async () => {
  const error = closedError();
  const get = db.settings.get.bind(db.settings);
  const spy = vi
    .spyOn(db.settings, 'get')
    .mockImplementation(((key: string) =>
      key === 'businessStartDate' ? Promise.reject(error) : get(key as never)) as never);
  await expect(findInvalidStoredAmounts(2026, 'income')).rejects.toBe(error);
  expect(spy).toHaveBeenCalledWith('businessStartDate');
});

test('日付として読めない開業日は、これまでどおり一覧に出す', async () => {
  await setSetting('businessStartDate', '2026/07/01');
  expect(await findInvalidStoredAmounts(2026, 'income')).toEqual([
    m.business_date_invalid_setting_start({ value: '2026/07/01' }),
  ]);
});
