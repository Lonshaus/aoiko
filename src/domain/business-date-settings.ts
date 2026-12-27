import { db } from '../db/db';
import { deleteSetting, getSetting, setSetting } from '../lib/settings';
import { sameStoredBusinessDate } from './stored-business-date';
import { markConfirmedWrite } from './year-lock';

export type BusinessDateField = 'start' | 'close';
export interface BusinessDateWrite {
  /** 書くときの値。空文字列は消す。書かない欄は undefined */
  value: string | undefined;
  /** 書く前にこの値と保存済みの値が同じであることを確かめる */
  expected: unknown;
}
export type BusinessDateWrites = Record<BusinessDateField, BusinessDateWrite>;
export interface BusinessDateWriteResult {
  conflicts: BusinessDateField[];
  stored: Record<BusinessDateField, unknown>;
}
// settings を含む取引の中から呼ぶ。どちらかがほかの画面で変わっていたら何も書かず、変わった欄を返す
export async function writeBusinessDateSettingsInTx(
  writes: BusinessDateWrites,
): Promise<BusinessDateWriteResult> {
  const stored = {
    start: await getSetting('businessStartDate'),
    close: await getSetting('businessCloseDate'),
  };
  const conflicts = (['start', 'close'] as const).filter(
    (f) => !sameStoredBusinessDate(stored[f], writes[f].expected),
  );
  if (conflicts.length > 0) {
    return { conflicts, stored };
  }
  const keys = { start: 'businessStartDate', close: 'businessCloseDate' } as const;
  for (const f of ['start', 'close'] as const) {
    const value = writes[f].value;
    if (value === undefined) {
      continue;
    }
    if (value === '') {
      await deleteSetting(keys[f]);
    } else {
      await setSetting(keys[f], value);
    }
  }
  return { conflicts: [], stored };
}
// 2 つの値は 1 つの取引で書く
export async function saveBusinessDateSettings(
  writes: BusinessDateWrites,
  options?: { allowedFiledYears?: readonly number[] },
): Promise<BusinessDateWriteResult> {
  return db.transaction('rw', db.settings, async () => {
    markConfirmedWrite(options);
    return writeBusinessDateSettingsInTx(writes);
  });
}
