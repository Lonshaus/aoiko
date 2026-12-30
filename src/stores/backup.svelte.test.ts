// 書き出し中に来た保存が捨てられると「どのバックアップにも入らない変更」が
// 生まれる（#316）。backup() は private フィールドへ直接アダプタを差し込む以外に
// 注入口が無いため、ledger.svelte.test.ts と同じくシングルトンをキャストして駆動する。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { db } from '../db/db';
import { backup as backupManager } from './backup.svelte';
import { getSetting, setSetting } from '../lib/settings';
import * as saveFileModule from '../lib/save-file';
import { sha256Hex } from '../lib/sha256';
import { m } from '../paraglide/messages';
import type { BackupAdapter } from '../backup/types';
import type { SaveFileResult } from '../lib/save-file';
import { Blob as NodeBlob } from 'node:buffer';
import { parseBackupZip } from '../backup/archive';
import { parseSnapshot } from '../backup/content-store';
import { restoreFromJson } from '../domain/restore';
import { PAYLOAD_VERSION } from '../backup';

interface Pending {
  resolve: () => void;
  reject: (e: unknown) => void;
}

class FakeAdapter implements BackupAdapter {
  readonly name = 'fake';
  calls = 0;
  pending: Pending[] = [];
  failNext = false;

  isAvailable(): Promise<boolean> {
    return Promise.resolve(true);
  }
  isReady(): Promise<boolean> {
    return Promise.resolve(true);
  }
  ensurePermission(): Promise<boolean> {
    return Promise.resolve(true);
  }
  configure(): Promise<void> {
    return Promise.resolve();
  }
  paths: string[] = [];
  backup(_stream: ReadableStream<Uint8Array>, fileName: string): Promise<{ fileName: string }> {
    this.calls++;
    this.paths.push(fileName);
    const shouldFail = this.failNext;
    this.failNext = false;
    return new Promise((resolve, reject) => {
      this.pending.push({
        resolve: () => {
          if (shouldFail) {
            reject(new Error('書き込み失敗'));
          } else {
            resolve({ fileName });
          }
        },
        reject,
      });
    });
  }
  // 保存先にある物の一覧。古い世代の整理・全削除の対象選びを見るために持つ。
  stored = new Set<string>();
  list(subdir?: string): Promise<string[]> {
    const prefix = subdir === undefined ? '' : `${subdir}/`;
    return Promise.resolve(
      [...this.stored]
        .filter((p) => p.startsWith(prefix) && !p.slice(prefix.length).includes('/'))
        .map((p) => p.slice(prefix.length)),
    );
  }
  // 読み出しの回数と、返ってこない状態を作れるようにする。クラウド同期フォルダが
  // 端末から中身を追い出したファイルは、オフラインで読むと例外も返らないまま返らない。
  reads = 0;
  hangReads = false;
  read(_path: string): Promise<Uint8Array<ArrayBuffer> | null> {
    this.reads++;
    if (this.hangReads) {
      return new Promise<never>(() => {});
    }
    return Promise.resolve(null);
  }
  remove(path: string): Promise<void> {
    this.stored.delete(path);
    return Promise.resolve();
  }
  // 進行中の1件を完了させる
  settleOne(): void {
    this.pending.shift()?.resolve();
  }
}

type Injectable = {
  adapter: BackupAdapter | null;
  status: string;
  adapterKind: string;
  sweepInFlight: boolean;
  sweepDeadlineMs: number;
};
// backup() は adapter.backup() に届くまでに設定読込と payload 組み立てを挟むため、
// マイクロタスク1回では足りない。実際に呼ばれるまで待つ。
async function waitForCalls(expected: number): Promise<void> {
  for (let i = 0; i < 200 && fake.calls < expected; i++) {
    await new Promise((r) => setTimeout(r, 0));
  }
}

let fake: FakeAdapter;

beforeEach(async () => {
  await db.delete();
  await db.open();
  fake = new FakeAdapter();
  const injectable = backupManager as unknown as Injectable;
  injectable.adapter = fake;
  injectable.status = 'idle';
  injectable.adapterKind = 'none';
  injectable.sweepInFlight = false;
  injectable.sweepDeadlineMs = 30;
  backupManager.lastDownloadAt = null;
  backupManager.lastError = '';
});

afterEach(async () => {
  await db.delete();
  vi.restoreAllMocks();
});

function mockSaveFile(result: SaveFileResult): void {
  vi.spyOn(saveFileModule, 'saveFile').mockResolvedValue(result);
}

describe('backupManager.backup（保存先への書き方）', () => {
  // zip を作り直さず、変わった分だけ書く（#397）。ここが zip 名に戻ると、写真が増える
  // ほど毎回の同期量が膨らむ元の作りへ逆戻りする。
  test('自動保存はスナップショットとして書く', async () => {
    const p = backupManager.backup();
    await waitForCalls(1);
    fake.settleOne();
    await p;

    expect(fake.paths).toEqual([
      expect.stringMatching(/^snapshots\/\d{4}-\d{2}-\d{2}T\d{6}Z\.json$/),
    ]);
  });
});

describe('backupManager.backup（書込中に来た要求の追い掛け）', () => {
  test('writing 中に来た要求は完了後に1回だけ再実行される', async () => {
    const first = backupManager.backup();
    await waitForCalls(1);
    expect(fake.calls).toBe(1);

    await backupManager.backup(); // writing 中なので即 return（追い掛け予約のみ）
    expect(fake.calls).toBe(1);

    fake.settleOne();
    await waitForCalls(2);
    fake.settleOne();
    await first;
    expect(fake.calls).toBe(2);
  });

  test('書込中に何件来ても追い掛けは1回に合流する', async () => {
    const first = backupManager.backup();
    await waitForCalls(1);
    await backupManager.backup();
    await backupManager.backup();
    await backupManager.backup();
    expect(fake.calls).toBe(1);

    fake.settleOne();
    await waitForCalls(2);
    fake.settleOne();
    await first;
    expect(fake.calls).toBe(2);
  });

  test('失敗したら追い掛けない（失敗中のアダプタへ再突入しない）', async () => {
    fake.failNext = true;
    const first = backupManager.backup();
    await waitForCalls(1);
    await backupManager.backup();
    expect(fake.calls).toBe(1);

    fake.settleOne();
    await first;
    expect(fake.calls).toBe(1);
    expect(backupManager.status).toBe('error');
  });
});
// 参照されなくなった証憑の実体の掃除。消えると困るのは利用者の写真そのものなので、
// 「既定では走らない」と「毎回は走らない」を書き込み側から確かめる。
describe('backupManager.backup（実体の掃除の起動条件）', () => {
  async function runBackup(): Promise<void> {
    const p = backupManager.backup();
    await waitForCalls(1);
    fake.settleOne();
    await p;
  }

  test('既定（0 日）では走らない', async () => {
    await runBackup();
    expect(await getSetting('lastBlobSweepAt')).toBeUndefined();
  });

  test('日数を設定していれば走る', async () => {
    await setSetting('blobRetentionDays', 30);
    await runBackup();
    expect(await getSetting('lastBlobSweepAt')).toEqual(expect.any(Number));
  });

  test('前回から 1 日経っていなければ走らない', async () => {
    await setSetting('blobRetentionDays', 30);
    const stamped = Date.now() - 60_000;
    await setSetting('lastBlobSweepAt', stamped);
    await runBackup();
    expect(await getSetting('lastBlobSweepAt')).toBe(stamped);
  });

  test('前回から 1 日以上経っていれば走る', async () => {
    await setSetting('blobRetentionDays', 30);
    const stamped = Date.now() - 25 * 60 * 60 * 1000;
    await setSetting('lastBlobSweepAt', stamped);
    await runBackup();
    expect(await getSetting('lastBlobSweepAt')).not.toBe(stamped);
  });
});
// 掃除は backup() の中で status = 'writing' のまま await される。クラウドから追い出された
// スナップショットをオフラインで読むと返ってこないので、時限が無いと status が二度と
// 'idle' に戻らず、以降のバックアップが 1 件も走らなくなる（例外ではないので catch にも
// 掛からない）。利用者の帳簿が黙って保存されなくなるため、ここは落とせない。
describe('backupManager.backup（掃除が返ってこない場合）', () => {
  async function runBackup(): Promise<void> {
    const p = backupManager.backup();
    await waitForCalls(fake.calls + 1);
    fake.settleOne();
    await p;
  }

  beforeEach(async () => {
    await setSetting('blobRetentionDays', 30);
    fake.stored = new Set(['snapshots/2026-08-09T120000Z.json']);
    fake.hangReads = true;
  });

  test('status は idle に戻り、次のバックアップが走る', async () => {
    await runBackup();

    expect(fake.reads).toBeGreaterThan(0);
    expect(backupManager.status).toBe('idle');

    const before = fake.calls;
    await runBackup();
    expect(fake.calls).toBe(before + 1);
  });
  // 元の読み出しは止められないので、重ねると返らない処理が積み上がる。
  test('裏で走ったままの掃除がある間は次の掃除を始めない', async () => {
    await runBackup();
    const reads = fake.reads;

    await setSetting('lastBlobSweepAt', 0);
    await runBackup();

    expect(fake.reads).toBe(reads);
  });

  test('タイムアウトは利用者向けのエラーにしない', async () => {
    await runBackup();
    expect(backupManager.lastError).toBe('');
  });

  test('掃除が終わらなかった回は記録を進めない（次の機会に持ち越す）', async () => {
    await runBackup();
    expect(await getSetting('lastBlobSweepAt')).toBeUndefined();
  });
});
// 保存先の控えを削る方針はこの端末のもの。バックアップを復元しても、DB に一覧外の値が
// 残っていても、それで利用者のフォルダの控えを消させない。
describe('backupManager.backup（保持設定は一覧の値だけ・復元で持ち込まない）', () => {
  const SNAPSHOTS = Array.from(
    { length: 10 },
    (_, i) => `snapshots/2026-01-${String(i + 1).padStart(2, '0')}T120000Z.json`,
  );
  const BLOBS = ['a', 'b', 'c'].map((ch) => `attachments/${ch.repeat(64)}`);

  async function runBackup(): Promise<void> {
    const p = backupManager.backup();
    await waitForCalls(fake.calls + 1);
    fake.settleOne();
    await p;
  }

  beforeEach(() => {
    fake.stored = new Set([...SNAPSHOTS, ...BLOBS]);
    // どの実体も参照しない、読めるスナップショット。掃除が走れば実体は全部消える。
    const empty = new TextEncoder().encode(
      JSON.stringify({
        format: 1,
        payloadVersion: PAYLOAD_VERSION,
        exportedAt: '2026-01-10T12:00:00.000Z',
        tables: {},
        attachments: [],
      }),
    );
    fake.read = () => Promise.resolve(empty.slice());
  });

  function restoreWith(retentionCount: unknown, retentionDays: unknown): Promise<unknown> {
    return restoreFromJson({
      version: PAYLOAD_VERSION,
      exportedAt: '2026-10-23T00:00:00.000Z',
      tables: {
        settings: [
          { key: 'backupRetentionCount', value: retentionCount, updatedAt: 1 },
          { key: 'blobRetentionDays', value: retentionDays, updatedAt: 1 },
        ],
      },
    });
  }

  test('（前提）この端末で 7 件・30 日を選んでいれば、古い控えと参照されない実体が消える', async () => {
    await setSetting('backupRetentionCount', 7);
    await setSetting('blobRetentionDays', 30);
    await runBackup();
    expect(SNAPSHOTS.filter((p) => !fake.stored.has(p))).toHaveLength(3);
    expect(BLOBS.filter((p) => !fake.stored.has(p))).toHaveLength(3);
  });

  test.each([
    [7, 1e-9],
    [1, 'x'],
  ])(
    '端末が 0 のまま、保持 %s・日数 %s のバックアップを復元しても何も消えない',
    async (count, days) => {
      await setSetting('backupRetentionCount', 0);
      await setSetting('blobRetentionDays', 0);
      await restoreWith(count, days);
      await runBackup();
      expect([...fake.stored].sort()).toEqual([...SNAPSHOTS, ...BLOBS].sort());
      expect(await getSetting('backupRetentionCount')).toBe(0);
      expect(await getSetting('blobRetentionDays')).toBe(0);
    },
  );

  test('端末に設定が無いまま復元しても、設定は無いままで何も消えない', async () => {
    await restoreWith(7, 30);
    await runBackup();
    expect([...fake.stored].sort()).toEqual([...SNAPSHOTS, ...BLOBS].sort());
    expect(await getSetting('backupRetentionCount')).toBeUndefined();
    expect(await getSetting('blobRetentionDays')).toBeUndefined();
  });

  test.each([
    [1, 1e-9],
    ['7', 'x'],
    [1e-9, '30'],
    [-1, -1],
  ])(
    'DB に一覧外の値（保持 %s・日数 %s）が残っていれば 0 として扱い何も消えない',
    async (count, days) => {
      await db.settings.bulkPut([
        { key: 'backupRetentionCount', value: count, updatedAt: 1 },
        { key: 'blobRetentionDays', value: days, updatedAt: 1 },
      ]);
      await runBackup();
      expect([...fake.stored].sort()).toEqual([...SNAPSHOTS, ...BLOBS].sort());
    },
  );
});
// OPFS の控えは帳簿と証憑写真の完全な複製なのに、利用者はファイル管理アプリから見ることも
// 消すこともできない。ここに取りこぼしがあると、譲渡・廃棄した端末に帳簿が残る。
describe('backupManager.clearStoredBackups（OPFS の控えの全削除）', () => {
  test('個別のファイルも旧形式の zip も残さない', async () => {
    const injectable = backupManager as unknown as { adapterKind: string };
    injectable.adapterKind = 'opfs';
    fake.stored = new Set([
      'snapshots/2026-08-09T120000Z.json',
      `attachments/${'a'.repeat(64)}`,
      'aoiko-ledger-2026-07-01.zip',
      'aoiko-ledger-latest.zip',
    ]);

    await backupManager.clearStoredBackups();

    expect([...fake.stored]).toEqual([]);
  });

  test('利用者が選んだフォルダ（fsa / native）には手を出さない', async () => {
    const injectable = backupManager as unknown as { adapterKind: string };
    injectable.adapterKind = 'fsa';
    fake.stored = new Set(['snapshots/2026-08-09T120000Z.json']);

    await backupManager.clearStoredBackups();

    expect([...fake.stored]).toHaveLength(1);
  });
});

describe('backupManager.downloadBackup（issue#390：保存できたかの確認）', () => {
  test('取消（cancelled）は刻まず、確認も不要', async () => {
    mockSaveFile('cancelled');
    const needsConfirm = await backupManager.downloadBackup();
    expect(needsConfirm).toBe(false);
    expect(backupManager.lastDownloadAt).toBeNull();
    expect(await getSetting('lastDownloadAt')).toBeUndefined();
  });

  test('picker 経由の成功（saved）は刻み、確認は不要', async () => {
    mockSaveFile('saved');
    const needsConfirm = await backupManager.downloadBackup();
    expect(needsConfirm).toBe(false);
    expect(backupManager.lastDownloadAt).not.toBeNull();
    expect(await getSetting('lastDownloadAt')).toBe(backupManager.lastDownloadAt);
  });

  test('unknown かつ警告が出ている状態なら、刻まず確認を要求する', async () => {
    const injectable = backupManager as unknown as { adapterKind: string };
    injectable.adapterKind = 'opfs'; // フォルダ自動保存が動いていない
    mockSaveFile('unknown');
    const needsConfirm = await backupManager.downloadBackup();
    expect(needsConfirm).toBe(true);
    expect(backupManager.lastDownloadAt).toBeNull();
    expect(await getSetting('lastDownloadAt')).toBeUndefined();
  });

  test('unknown でも警告が出ていなければ、黙って刻む', async () => {
    const injectable = backupManager as unknown as { adapterKind: string };
    injectable.adapterKind = 'fsa'; // フォルダ自動保存が動いている＝警告なし
    mockSaveFile('unknown');
    const needsConfirm = await backupManager.downloadBackup();
    expect(needsConfirm).toBe(false);
    expect(backupManager.lastDownloadAt).not.toBeNull();
    expect(await getSetting('lastDownloadAt')).toBe(backupManager.lastDownloadAt);
  });

  test('unknown かつ抑止設定済みなら、警告が出ていても黙って刻む', async () => {
    const injectable = backupManager as unknown as { adapterKind: string };
    injectable.adapterKind = 'opfs';
    await setSetting('skipDownloadSavedConfirm', true);
    mockSaveFile('unknown');
    const needsConfirm = await backupManager.downloadBackup();
    expect(needsConfirm).toBe(false);
    expect(backupManager.lastDownloadAt).not.toBeNull();
    expect(await getSetting('lastDownloadAt')).toBe(backupManager.lastDownloadAt);
  });

  test('confirmDownloadSaved は利用者の「保存できた」回答を刻む', async () => {
    await backupManager.confirmDownloadSaved();
    expect(backupManager.lastDownloadAt).not.toBeNull();
    expect(await getSetting('lastDownloadAt')).toBe(backupManager.lastDownloadAt);
  });
});
// 区分の選択。帳簿データを含まないファイルで「端末外のバックアップが無い」警告が
// 消えると、帳簿の控えが無いまま安心させてしまう。
describe('backupManager（区分の選択）', () => {
  // 書かれた中身を読み戻せるよう、すぐ完了して中身を覚える保存先。
  class RecordingAdapter extends FakeAdapter {
    files = new Map<string, Uint8Array>();
    override async backup(
      stream: ReadableStream<Uint8Array>,
      fileName: string,
    ): Promise<{ fileName: string }> {
      this.calls++;
      this.files.set(fileName, new Uint8Array(await new Response(stream).arrayBuffer()));
      return { fileName };
    }
  }

  let recording: RecordingAdapter;

  beforeEach(async () => {
    recording = new RecordingAdapter();
    (backupManager as unknown as Injectable).adapter = recording;
    await db.attachments.add({
      id: 'a1',
      entryId: 'e1',
      blob: new NodeBlob([new Uint8Array([1, 2, 3])]) as unknown as Blob,
      mimeType: 'image/png',
      fileName: 'a.png',
      createdAt: 1,
    });
  });

  function writtenSnapshot() {
    const [name] = [...recording.files.keys()].filter((p) => p.startsWith('snapshots/'));
    return parseSnapshot(new TextDecoder().decode(recording.files.get(name!)));
  }

  // 大きさが 3 の写真だけを読めなくする
  function breakPhoto() {
    const read = NodeBlob.prototype.arrayBuffer;
    return vi.spyOn(NodeBlob.prototype, 'arrayBuffer').mockImplementation(function (
      this: InstanceType<typeof NodeBlob>,
    ) {
      return this.size === 3
        ? Promise.reject(new DOMException('x', 'NotReadableError'))
        : read.call(this);
    });
  }
  const notice = (photos: string) => m.backup_photos_unreadable({ count: 1, photos });

  test('読めない写真があっても残りを保存し、エラーとは別にどの写真かを知らせる', async () => {
    await db.journalEntries.add({
      id: 'e1',
      date: '2026-05-01',
      year: 2026,
      description: '文房具',
      status: 'confirmed',
      source: 'manual',
      createdAt: 1,
      confirmedAt: 1,
    });
    const broken = breakPhoto();
    await backupManager.backup();
    broken.mockRestore();
    expect(backupManager.status).toBe('idle');
    expect(backupManager.lastError).toBe('');
    expect(backupManager.unreadablePhotos).toBe(notice('2026-05-01 文房具'));
    expect(writtenSnapshot()?.attachments).toEqual([]);

    await backupManager.backup();
    expect(backupManager.unreadablePhotos).toBe('');
  });

  test('書き出しでも、仕訳の無い写真はファイル名で知らせる', async () => {
    const saved = captureSavedZip('saved');
    const broken = breakPhoto();
    await backupManager.downloadBackup();
    broken.mockRestore();
    expect(backupManager.lastError).toBe('');
    expect(backupManager.unreadablePhotos).toBe(notice('a.png'));
    expect(backupManager.lastDownloadAt).not.toBeNull();
    expect((await parseBackupZip(new Blob([saved()!.slice()]))).attachmentBlobs.size).toBe(0);
  });

  test('空の写真は、保存先に同じハッシュがあるときだけ参照し、知らせには出さない', async () => {
    const real = new Uint8Array([9, 9]);
    const kept = 'a'.repeat(64);
    const lost = await sha256Hex(real);
    const empty = (id: string, sha256: string) => ({
      id,
      entryId: 'e1',
      blob: new NodeBlob([]) as unknown as Blob,
      mimeType: 'image/png',
      fileName: `${id}.png`,
      createdAt: 1,
      sha256,
    });
    await db.attachments.clear();
    await db.attachments.bulkAdd([empty('k', kept), empty('l', lost)]);
    const existing = new Uint8Array([7]);
    recording.files.set(`attachments/${kept}`, existing);
    vi.spyOn(recording, 'list').mockImplementation(async (subdir) =>
      [...recording.files.keys()]
        .filter((p) => p.startsWith(`${subdir}/`))
        .map((p) => p.slice(subdir!.length + 1)),
    );

    await backupManager.backup();

    expect(backupManager.unreadablePhotos).toBe('');
    expect(writtenSnapshot()?.attachments.map((ref) => ref.id)).toEqual(['k']);
    expect(recording.files.get(`attachments/${kept}`)).toBe(existing);
    expect(recording.files.has(`attachments/${lost}`)).toBe(false);

    await db.attachments.add({
      ...empty('n', lost),
      blob: new NodeBlob([real]) as unknown as Blob,
    });
    await backupManager.backup();
    expect(recording.files.get(`attachments/${lost}`)).toEqual(real);
  });

  test('backupParts に証憑写真が無ければ、自動バックアップは証憑を参照も保存もしない', async () => {
    await setSetting('backupParts', ['books', 'business', 'ai']);
    await backupManager.backup();
    const snapshot = writtenSnapshot();
    expect(snapshot?.attachments).toEqual([]);
    expect(snapshot?.payloadVersion).toBe(2);
    expect(snapshot?.parts).toEqual(['books', 'business', 'ai']);
    expect([...recording.files.keys()].filter((p) => p.startsWith('attachments/'))).toEqual([]);
  });

  test('backupParts が配列でなければ書き出しの既定で保存する', async () => {
    await db.settings.put({ key: 'backupParts', value: 'x', updatedAt: 1 });
    await backupManager.backup();
    const snapshot = writtenSnapshot();
    expect(snapshot?.payloadVersion).toBe(1);
    expect(snapshot?.parts).toEqual(['books', 'attachments', 'business', 'ai']);
    expect(snapshot?.attachments).toHaveLength(1);
  });

  function captureSavedZip(result: SaveFileResult): () => Uint8Array | null {
    let bytes: Uint8Array | null = null;
    vi.spyOn(saveFileModule, 'saveFile').mockImplementation(async (data) => {
      const resolved = typeof data === 'function' ? await data() : data;
      bytes = new Uint8Array(await new Response(resolved).arrayBuffer());
      return result;
    });
    return () => bytes;
  }

  test('帳簿データを含まない書き出しは payload.json だけの v2 で、時刻を刻まず確認もしない', async () => {
    const saved = captureSavedZip('saved');
    const needsConfirm = await backupManager.downloadBackup(new Set(['business']));
    expect(needsConfirm).toBe(false);
    expect(backupManager.lastDownloadAt).toBeNull();
    expect(await getSetting('lastDownloadAt')).toBeUndefined();
    const parsed = await parseBackupZip(new Blob([saved()!.slice()]));
    expect(parsed.payload.version).toBe(2);
    expect(parsed.payload.parts).toEqual(['business']);
    expect(parsed.attachmentBlobs.size).toBe(0);
  });

  test('帳簿データを含まない書き出しは、警告が出ていても保存の確認を求めない', async () => {
    (backupManager as unknown as { adapterKind: string }).adapterKind = 'opfs';
    mockSaveFile('unknown');
    const needsConfirm = await backupManager.downloadBackup(new Set(['business', 'ai']));
    expect(needsConfirm).toBe(false);
    expect(backupManager.lastDownloadAt).toBeNull();
  });

  test('帳簿データを含む書き出しは従来どおり時刻を刻む', async () => {
    const saved = captureSavedZip('saved');
    const needsConfirm = await backupManager.downloadBackup(new Set(['books', 'business']));
    expect(needsConfirm).toBe(false);
    expect(backupManager.lastDownloadAt).not.toBeNull();
    expect(await getSetting('lastDownloadAt')).toBe(backupManager.lastDownloadAt);
    const parsed = await parseBackupZip(new Blob([saved()!.slice()]));
    expect(parsed.payload.parts).toEqual(['books', 'business']);
    expect(parsed.attachmentBlobs.size).toBe(0);
  });
});

describe('backupManager.configure（保存先フォルダの選択）', () => {
  test('選択の取消（AbortError）はエラーにせず、状態も変えない', async () => {
    const injectable = backupManager as unknown as Injectable;
    injectable.adapterKind = 'fsa';
    vi.spyOn(fake, 'configure').mockRejectedValue(new DOMException('cancel', 'AbortError'));
    await backupManager.configure();
    expect(backupManager.lastError).toBe('');
    expect(injectable.status).toBe('idle');
    expect(fake.calls).toBe(0);
  });

  test('取消以外の失敗はエラーとして残す', async () => {
    const injectable = backupManager as unknown as Injectable;
    injectable.adapterKind = 'fsa';
    vi.spyOn(fake, 'configure').mockRejectedValue(new Error('権限がありません'));
    await backupManager.configure();
    expect(backupManager.lastError).toBe('権限がありません');
    expect(injectable.status).toBe('error');
  });
});
