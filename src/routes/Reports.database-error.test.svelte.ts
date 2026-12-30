// .xtx の前の検査でデータベースを読めないときは、Dexie の文を画面に出さない。
import { mount, unmount } from 'svelte';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { db } from '../db/db';
import { toIndexable } from '../lib/decimal';
import { setSetting } from '../lib/settings';
import { closedError } from '../lib/storage-error.test-helper';
import { m } from '../paraglide/messages';
import { ACCOUNTS_2026 } from '../tax-schema/2026';
import Reports from './Reports.svelte';

let container: HTMLElement;
let instance: Record<string, unknown>;

beforeEach(async () => {
  await db.delete();
  await db.open();
  await db.accounts.bulkPut(ACCOUNTS_2026.map((a) => ({ ...a, year: 2026 })));
  await setSetting('currentYear', 2026);
  await setSetting('userRiyoshaId', '1234567890123456');
  await setSetting('userFilerName', '青色 太郎');
  await setSetting('userFilerZip', '1000001');
  await setSetting('userFilerAddress', '東京都千代田区1-1');
  await setSetting('userZeimushoCode', '01101');
  await setSetting('userZeimushoName', 'テスト税務署');
  await db.journalEntries.add({
    id: 'e',
    date: '2026-06-15',
    year: 2026,
    description: '売上',
    status: 'confirmed',
    source: 'manual',
    createdAt: 1,
    confirmedAt: 1,
  });
  await db.journalLines.bulkAdd(
    (['debit', 'credit'] as const).map((side) => ({
      id: side,
      entryId: 'e',
      side,
      accountCode: side === 'debit' ? '1130' : '4110',
      amount: '1100000',
      amountIndexed: toIndexable('1100000'),
      taxRate: side === 'credit' ? 0.1 : 0,
      taxIncluded: true,
      invoiceCompliant: false,
    })),
  );
  container = document.createElement('div');
  document.body.appendChild(container);
  instance = mount(Reports, { target: container, props: {} });
});

afterEach(async () => {
  unmount(instance);
  container.remove();
  vi.restoreAllMocks();
  await db.delete();
});

test(
  '開業日を読めないときは拒否になり、Dexie の文を画面に出さない',
  { timeout: 30_000 },
  async () => {
    const button = () =>
      Array.from(container.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === m.reports_xtx_download(),
      );
    await vi.waitFor(() => expect(button()).toBeDefined(), { timeout: 20_000 });
    const error = closedError();
    const get = db.settings.get.bind(db.settings);
    const spy = vi
      .spyOn(db.settings, 'get')
      .mockImplementation(((key: string) =>
        key === 'businessStartDate' ? Promise.reject(error) : get(key as never)) as never);
    const listeners = process.listeners('unhandledRejection');
    const rejected: unknown[] = [];
    process.removeAllListeners('unhandledRejection');
    process.on('unhandledRejection', (reason) => rejected.push(reason));
    try {
      button()!.click();
      await vi.waitFor(() => expect(spy).toHaveBeenCalledWith('businessStartDate'), {
        timeout: 5000,
      });
      await new Promise((r) => setTimeout(r, 100));
    } finally {
      process.removeAllListeners('unhandledRejection');
      for (const listener of listeners) {
        process.on('unhandledRejection', listener);
      }
    }
    expect(container.textContent).not.toContain('The connection was closed');
    expect(rejected).toContain(error);
  },
);
