import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../db/db';
import { getSetting, setSetting } from '../lib/settings';
import { saveBusinessDateSettings, type BusinessDateWrite } from './business-date-settings';

beforeEach(async () => {
  await db.delete();
  await db.open();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete();
});

function write(value: string | undefined, expected: unknown): BusinessDateWrite {
  return { value, expected };
}

async function stored(): Promise<unknown[]> {
  return [await getSetting('businessStartDate'), await getSetting('businessCloseDate')];
}

describe('saveBusinessDateSettings', () => {
  it('値を書き、書く前の値を返す', async () => {
    const result = await saveBusinessDateSettings({
      start: write('2026-04-01', undefined),
      close: write('2026-12-31', undefined),
    });
    expect(result).toEqual({ conflicts: [], stored: { start: undefined, close: undefined } });
    expect(await stored()).toEqual(['2026-04-01', '2026-12-31']);
  });

  it('空文字列は消し、undefined は書かない', async () => {
    await setSetting('businessStartDate', '2026-04-01');
    await setSetting('businessCloseDate', '2026-12-31');
    await saveBusinessDateSettings({
      start: write('', '2026-04-01'),
      close: write(undefined, '2026-12-31'),
    });
    expect(await stored()).toEqual([undefined, '2026-12-31']);
  });

  it.each([
    [['start'], '2026-01-01', '2026-12-31'],
    [['close'], '2026-04-01', '2026-01-31'],
    [['start', 'close'], '2026-01-01', '2026-01-31'],
  ])('%j が食い違えばどちらも書かない', async (conflicts, start, close) => {
    await setSetting('businessStartDate', '2026-04-01');
    await setSetting('businessCloseDate', '2026-12-31');
    const result = await saveBusinessDateSettings({
      start: write('2026-05-01', start),
      close: write('', close),
    });
    expect(result.conflicts).toEqual(conflicts);
    expect(await stored()).toEqual(['2026-04-01', '2026-12-31']);
  });

  it('2 つ目の書き込みが失敗したら 1 つ目も取り消す', async () => {
    await setSetting('businessStartDate', '2026-04-01');
    await setSetting('businessCloseDate', '2026-12-31');
    const original = db.settings.put.bind(db.settings);
    vi.spyOn(db.settings, 'put').mockImplementation(((
      row: Parameters<typeof original>[0],
      key?: Parameters<typeof original>[1],
    ) =>
      row.key === 'businessCloseDate'
        ? Promise.reject(new Error('書き込み失敗（試験）'))
        : original(row, key)) as typeof original);
    await expect(
      saveBusinessDateSettings({
        start: write('2026-05-01', '2026-04-01'),
        close: write('2026-11-30', '2026-12-31'),
      }),
    ).rejects.toThrow('書き込み失敗（試験）');
    expect(await stored()).toEqual(['2026-04-01', '2026-12-31']);
  });
});
