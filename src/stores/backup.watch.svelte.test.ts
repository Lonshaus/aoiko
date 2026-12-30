// 自動保存の対象が変わったときだけ書き出し、backup() 自身の書き込みでは繰り返さないこと。

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Subscription } from 'dexie';
import { afterEach, beforeEach, describe, expect, test, vi, type MockInstance } from 'vitest';
import {
  ATTACHMENT_TABLES,
  BACKUP_PART_SETTING_KEYS,
  BOOK_TABLES,
  DEVICE_ONLY_SETTING_KEYS,
  EXPORT_DEFAULT_PARTS,
} from '../backup/parts';
import type { BackupAdapter } from '../backup/types';
import { db, seedAndReconcileAccounts } from '../db';
import { initialProcessingYear } from '../lib/initial-processing-year';
import { setSetting } from '../lib/settings';
import { backup } from './backup.svelte';

type Injectable = {
  adapter: BackupAdapter | null;
  status: string;
  subs: Subscription[];
  debounceTimer: ReturnType<typeof setTimeout> | null;
};
const injectable = backup as unknown as Injectable;
// 購読の初回や「呼ばれないこと」は合図が無いので、時間で待つ。
const settle = (ms = 100) => new Promise((r) => setTimeout(r, ms));

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('waitFor タイムアウト');
    }
    await settle(10);
  }
}

function stopWatching(): void {
  for (const sub of injectable.subs) {
    sub.unsubscribe();
  }
  injectable.subs = [];
}

let schedule: MockInstance<() => void>;

async function watch(): Promise<void> {
  backup.watchChanges();
  await settle();
}

async function expectTrigger(write: () => unknown): Promise<void> {
  schedule.mockClear();
  await write();
  await waitFor(() => schedule.mock.calls.length > 0);
}

async function expectNoTrigger(write: () => unknown): Promise<void> {
  schedule.mockClear();
  await write();
  await settle();
  expect(schedule).not.toHaveBeenCalled();
}

function row(table: string): Record<string, unknown> {
  const { keyPath } = db.table(table).schema.primKey;
  return Object.fromEntries([keyPath].flat().map((key) => [key as string, 'x']));
}

const putSetting = (key: string, value: unknown = 'x') =>
  db.settings.put({ key, value, updatedAt: Date.now() } as never);

beforeEach(async () => {
  stopWatching();
  await Promise.all(db.tables.map((t) => t.clear()));
  schedule = vi.spyOn(backup, 'scheduleBackup').mockImplementation(() => {});
  injectable.status = 'idle';
  backup.lastError = '';
});

afterEach(() => {
  stopWatching();
  if (injectable.debounceTimer) {
    clearTimeout(injectable.debounceTimer);
  }
  injectable.adapter = null;
  vi.restoreAllMocks();
});

describe('watchChanges が書き出しを予約する変更', () => {
  test.each([...BOOK_TABLES, ...ATTACHMENT_TABLES])('%s への書き込み', async (table) => {
    await watch();

    await expectTrigger(() => db.table(table).add(row(table)));
  });

  test('よく使う項目の追加・その場の編集・削除', async () => {
    await watch();
    const item = { id: 'a', name: '家賃', accountCode: '5260', createdAt: 1, updatedAt: 1 };

    await expectTrigger(() => db.frequentItems.add(item));
    await expectTrigger(() => db.frequentItems.put({ ...item, name: '事務所の家賃' }));
    await expectTrigger(() => db.frequentItems.delete('a'));
  });

  test('業種の回答の保存と削除', async () => {
    await watch();

    await expectTrigger(() => setSetting('accountProfile', { industries: ['it'] }));
    await expectTrigger(() => db.settings.delete('accountProfile'));
  });

  const defaultKeys = EXPORT_DEFAULT_PARTS.flatMap((part) => [...BACKUP_PART_SETTING_KEYS[part]]);

  test.each(defaultKeys)('既定で含める設定 %s', async (key) => {
    await watch();

    await expectTrigger(() => putSetting(key));
  });

  test('API キーは、含める指定をしたときだけ', async () => {
    await watch();
    await expectNoTrigger(() => setSetting('geminiApiKey', 'a'));

    await putSetting('backupParts', ['books', 'apiKeys']);
    await settle();

    await expectTrigger(() => setSetting('geminiApiKey', 'b'));
  });

  test('証憑写真は、含めない指定では予約しない', async () => {
    await putSetting('backupParts', ['books']);
    await watch();

    await expectNoTrigger(() => db.table('attachments').add(row('attachments')));
  });
});

describe('watchChanges が予約しない変更', () => {
  test.each([...DEVICE_ONLY_SETTING_KEYS])('端末だけの設定 %s', async (key) => {
    await watch();

    await expectNoTrigger(() => putSetting(key));
  });

  test('含める項目の指定だけの変更', async () => {
    await watch();

    await expectNoTrigger(() => setSetting('backupParts', ['books', 'apiKeys', 'filer']));
  });

  test('購読の初回', async () => {
    await db.frequentItems.add(row('frequentItems') as never);

    await watch();

    expect(schedule).not.toHaveBeenCalled();
  });

  test('2 回呼んでも購読は増えない', async () => {
    await watch();
    const count = injectable.subs.length;
    await watch();
    expect(injectable.subs).toHaveLength(count);

    await db.vendors.add(row('vendors') as never);
    await settle();

    expect(schedule).toHaveBeenCalledTimes(1);
  });

  test('起動処理の書き込みは、その後に購読を始めれば予約しない', async () => {
    await seedAndReconcileAccounts();
    await setSetting('currentYear', initialProcessingYear(new Date()));

    await watch();

    expect(schedule).not.toHaveBeenCalled();
    expect(backup.lastError).toBe('');
  });
});

describe('書き出しまで通したとき', () => {
  test('よく使う項目 1 件の追加で backup() は 1 回だけ走る', async () => {
    schedule.mockRestore();
    const written: string[] = [];
    injectable.adapter = {
      name: 'fake',
      isAvailable: async () => true,
      isReady: async () => true,
      ensurePermission: async () => true,
      configure: async () => {},
      backup: async (_stream: unknown, fileName: string) => {
        written.push(fileName);
        return { fileName };
      },
      list: async () => [],
      read: async () => null,
      remove: async () => {},
    } as unknown as BackupAdapter;
    // 掃除の時刻も書かせて、backup() が書く設定をすべて通す
    await setSetting('blobRetentionDays', 30);
    const run = vi.spyOn(backup, 'backup');
    await watch();

    await db.frequentItems.add(row('frequentItems') as never);
    await waitFor(() => written.length > 0 && injectable.status === 'idle');
    await settle(2000);

    expect(run).toHaveBeenCalledTimes(1);
    expect(written).toHaveLength(1);
    expect(await db.settings.get('lastBackupAt')).toBeDefined();
    expect(await db.settings.get('lastBlobSweepAt')).toBeDefined();
  }, 15000);
});

describe('main.ts での呼び出し', () => {
  function watchesAfterStartupWrites(source: string): boolean {
    const lines = source.split('\n').map((line) => line.trim());
    const at = (start: string) => lines.findIndex((line) => line.startsWith(start));
    const written = at('await ensureAccountsForYears(');
    const watched = at('backup.watchChanges();');
    return written >= 0 && written < watched && watched < at('mount(App');
  }

  test('起動処理の書き込みの後、画面を出す前に backup.watchChanges() を呼ぶ', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/main.ts'), 'utf8');

    expect(watchesAfterStartupWrites(source)).toBe(true);
  });
});
