import { describe, expect, test, vi } from 'vitest';
import { db } from './db';
import { setSetting } from './lib/settings';
import { ledger } from './stores/ledger.svelte';

const { mountMock } = vi.hoisted(() => ({ mountMock: vi.fn() }));

vi.mock('svelte', async (importOriginal) => ({
  ...(await importOriginal<typeof import('svelte')>()),
  mount: mountMock,
}));
vi.mock('./App.svelte', () => ({ default: {} }));
// 購読から値が一度も届かない状態で、マウント時点の年を確かめる
vi.mock('dexie', async (importOriginal) => ({
  ...(await importOriginal<typeof import('dexie')>()),
  liveQuery: () => ({ subscribe: () => ({ unsubscribe: () => {} }) }),
}));

describe('起動', () => {
  test('保存されている処理年度が、App をマウントする時点で ledger に入っている', async () => {
    await db.delete();
    await db.open();
    await setSetting('currentYear', 2030);
    let yearAtMount: number | undefined;
    mountMock.mockImplementation(() => {
      yearAtMount = ledger.currentYear;
    });

    await import('./main');

    expect(mountMock).toHaveBeenCalledTimes(1);
    expect(yearAtMount).toBe(2030);
    await db.delete();
  });
});
