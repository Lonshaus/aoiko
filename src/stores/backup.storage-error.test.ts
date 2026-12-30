// バックアップの操作が失敗したときに出す文言。
import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { SNAPSHOT_DIR } from '../backup';
import type { BackupAdapter } from '../backup/types';
import { db } from '../db/db';
import * as saveFileModule from '../lib/save-file';
import { setSetting } from '../lib/settings';
import { closedError, fullError } from '../lib/storage-error.test-helper';
import { m } from '../paraglide/messages';
import { backup } from './backup.svelte';

type Injectable = {
  adapter: BackupAdapter | null;
  status: string;
  adapterKind: string;
  sweepInFlight: boolean;
  subs: { unsubscribe: () => void }[];
  debounceTimer: ReturnType<typeof setTimeout> | null;
};
const injectable = backup as unknown as Injectable;

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });
let adapter: BackupAdapter;

function fakeAdapter(): BackupAdapter {
  return {
    name: 'fake',
    isAvailable: async () => true,
    isReady: async () => true,
    ensurePermission: async () => true,
    configure: async () => {},
    backup: async (_stream, path) => ({ fileName: path }),
    list: async () => [],
    read: async () => null,
    remove: async () => {},
  };
}

function failGet(key: string, error: unknown): void {
  const get = db.settings.get.bind(db.settings);
  vi.spyOn(db.settings, 'get').mockImplementation(((k: string) =>
    k === key ? Promise.reject(error) : get(k as never)) as never);
}

function failPut(key: string, error: unknown): void {
  const put = db.settings.put.bind(db.settings);
  vi.spyOn(db.settings, 'put').mockImplementation(((row: { key: string }) =>
    row.key === key ? Promise.reject(error) : put(row as never)) as never);
}

function stopWatching(): void {
  for (const sub of injectable.subs) {
    sub.unsubscribe();
  }
  injectable.subs = [];
  if (injectable.debounceTimer !== null) {
    clearTimeout(injectable.debounceTimer);
    injectable.debounceTimer = null;
  }
}

beforeEach(async () => {
  await db.delete();
  await db.open();
  adapter = fakeAdapter();
  injectable.adapter = adapter;
  injectable.status = 'idle';
  injectable.adapterKind = 'fsa';
  injectable.sweepInFlight = false;
  backup.lastError = '';
});

afterEach(async () => {
  stopWatching();
  vi.restoreAllMocks();
  await db.delete();
});

const places: [string, (error: unknown) => Promise<void>][] = [
  [
    'configure',
    async (error) => {
      adapter.configure = () => Promise.reject(error);
      await backup.configure();
    },
  ],
  [
    'grantPermission',
    async (error) => {
      adapter.ensurePermission = () => Promise.reject(error);
      await backup.grantPermission();
    },
  ],
  [
    'pruneOldBackups',
    async (error) => {
      failGet('backupRetentionCount', error);
      await backup.backup();
    },
  ],
  [
    'sweepBlobs の設定の読み取り',
    async (error) => {
      failGet('blobRetentionDays', error);
      await backup.backup();
    },
  ],
  [
    'sweepBlobs の掃除の記録',
    async (error) => {
      await setSetting('blobRetentionDays', 30);
      failPut('lastBlobSweepAt', error);
      await backup.backup();
    },
  ],
  [
    'downloadBackup',
    async (error) => {
      vi.spyOn(saveFileModule, 'saveFile').mockResolvedValue('saved');
      failPut('lastDownloadAt', error);
      await backup.downloadBackup();
    },
  ],
];

const fileFull = () => new DOMException('ファイルの容量不足', 'QuotaExceededError');
const CLEANUPS = ['pruneOldBackups', 'sweepBlobs の設定の読み取り', 'sweepBlobs の掃除の記録'];

describe.each(places)('%s の失敗', (name, run) => {
  test('データベースの容量不足は容量不足の文言になる', async () => {
    await run(fullError());
    expect(backup.lastError).toBe(m.common_storage_full());
  });

  test('データベースの接続の切断は接続の文言になる', async () => {
    await run(closedError());
    expect(backup.lastError).toBe(m.common_storage_closed());
  });

  test('データベース以外の失敗は、整理の失敗と分かる文言か、元の文言になる', async () => {
    await run(new Error('アプリの例外'));
    expect(backup.lastError).toBe(
      CLEANUPS.includes(name) ? m.backup_cleanup_failed() : 'アプリの例外',
    );
  });

  test('ファイルの保存先の容量不足に、この端末の写真を消す案内は出さない', async () => {
    await run(fileFull());
    const expected = CLEANUPS.includes(name)
      ? m.backup_cleanup_failed()
      : name === 'downloadBackup'
        ? m.backup_target_full()
        : 'ファイルの容量不足';
    expect(backup.lastError).toBe(expected);
  });
});

test('古いスナップショットを消せなくても、バックアップは保存できたと伝える', async () => {
  await setSetting('backupRetentionCount', 7);
  adapter.backup = async (_stream, path) => {
    if (path.startsWith(SNAPSHOT_DIR)) {
      adapter.list = async () => {
        throw new DOMException('x', 'NoModificationAllowedError');
      };
    }
    return { fileName: path };
  };
  await backup.backup();
  expect(backup.status).toBe('idle');
  expect(backup.lastError).toBe(m.backup_cleanup_failed());
});

test('安全確認で保存を止められたら、その理由を出す', async () => {
  vi.spyOn(saveFileModule, 'saveFile').mockRejectedValue(
    new DOMException('Blocked by Safe Browsing.', 'AbortError'),
  );
  await backup.downloadBackup();
  expect(backup.lastError).toBe('Blocked by Safe Browsing.');
});
// 購読へは DatabaseClosedError と AbortError が届かないので、開けなかった形で確かめる。
describe('変更の監視の失敗', () => {
  test.each<[string, () => Error, () => string]>([
    [
      '接続の切断（中身は容量不足）',
      () => new Dexie.OpenFailedError(new DOMException('full', 'QuotaExceededError')),
      () => m.common_storage_closed(),
    ],
    ['アプリ自身の例外', () => new Error('アプリの例外'), () => 'アプリの例外'],
  ])('%s', async (_name, make, message) => {
    vi.spyOn(db.settings, 'bulkGet').mockRejectedValue(make());
    backup.watchChanges();
    await vi.waitFor(() => expect(backup.lastError).toBe(message()), { timeout: 20_000 });
    expect(backup.status).toBe('error');
  });
});
