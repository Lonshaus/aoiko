import { beforeAll, describe, expect, test } from 'vitest';
import { sha256Hex } from '../lib/sha256';
import { ATTACHMENT_DIR, SNAPSHOT_DIR, buildSnapshot } from './content-store';
import { readLatestSnapshot, readSnapshotByName } from './snapshot-reader';
import { writeLooseBackup, type AttachmentSource } from './snapshot-writer';
import type { BackupAdapter, BackupPayload } from './types';
// 実際の保存先の代わり。read の回数も見たいので数える。
// hangPaths に載せたパスは iCloud の dataless ファイルを模して永久に解決しない Promise を返す。
function fakeAdapter() {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const reads: string[] = [];
  const hangPaths = new Set<string>();
  const adapter: BackupAdapter = {
    name: 'fake',
    isAvailable: async () => true,
    isReady: async () => true,
    ensurePermission: async () => true,
    configure: async () => {},
    async backup(stream, path) {
      const parts: Uint8Array<ArrayBuffer>[] = [];
      for await (const chunk of stream as unknown as AsyncIterable<Uint8Array<ArrayBuffer>>) {
        parts.push(chunk);
      }
      const joined = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
      let offset = 0;
      for (const part of parts) {
        joined.set(part, offset);
        offset += part.byteLength;
      }
      files.set(path, joined);
      return { fileName: path };
    },
    async list(subdir) {
      const prefix = subdir === undefined ? '' : `${subdir}/`;
      return [...files.keys()]
        .filter((p) => p.startsWith(prefix) && !p.slice(prefix.length).includes('/'))
        .map((p) => p.slice(prefix.length));
    },
    read(path) {
      reads.push(path);
      if (hangPaths.has(path)) {
        return new Promise(() => {});
      }
      return Promise.resolve(files.get(path) ?? null);
    },
    async remove(path) {
      files.delete(path);
    },
  };
  return { adapter, files, reads, hangPaths };
}

function putText(files: Map<string, Uint8Array<ArrayBuffer>>, path: string, text: string): void {
  files.set(path, new TextEncoder().encode(text));
}

function putSnapshot(
  files: Map<string, Uint8Array<ArrayBuffer>>,
  exportedAt: string,
  attachments: { id: string; sha256: string; bytes: number }[],
  journalEntries: unknown[] = [{ id: 'e1' }],
): string {
  const name = `${exportedAt.slice(0, 10)}T${exportedAt.slice(11, 19).replace(/:/g, '')}Z.json`;
  const payload: BackupPayload = {
    version: 1,
    exportedAt,
    tables: { journalEntries },
  };
  putText(files, `${SNAPSHOT_DIR}/${name}`, JSON.stringify(buildSnapshot(payload, attachments)));
  return name;
}

const RED = new Uint8Array([1, 2, 3]);
const BLUE = new Uint8Array([4, 5, 6, 7]);
let redSha = '';
let blueSha = '';

beforeAll(async () => {
  redSha = await sha256Hex(RED);
  blueSha = await sha256Hex(BLUE);
});

describe('readLatestSnapshot', () => {
  test('スナップショットが無ければ null', async () => {
    const { adapter } = fakeAdapter();
    expect(await readLatestSnapshot(adapter)).toBeNull();
  });

  test('一番新しいバージョンを読み、証憑は id → 実体で返す', async () => {
    const { adapter, files } = fakeAdapter();
    files.set(`${ATTACHMENT_DIR}/${redSha}`, RED);
    putSnapshot(files, '2026-08-08T12:00:00.000Z', []);
    const newest = putSnapshot(files, '2026-08-09T12:00:00.000Z', [
      { id: 'att1', sha256: redSha, bytes: 3 },
    ]);

    const found = await readLatestSnapshot(adapter);

    expect(found?.snapshotName).toBe(newest);
    expect(found?.payload.version).toBe(1);
    expect(found?.payload.exportedAt).toBe('2026-08-09T12:00:00.000Z');
    expect(found?.payload.tables).toEqual({ journalEntries: [{ id: 'e1' }] });
    expect([...(found?.attachmentBlobs.keys() ?? [])]).toEqual(['att1']);
    expect(new Uint8Array(await found!.attachmentBlobs.get('att1')!.arrayBuffer())).toEqual(RED);
  });

  test('同じ写真を指す参照が複数あっても、実体を読むのは 1 回', async () => {
    const { adapter, files, reads } = fakeAdapter();
    files.set(`${ATTACHMENT_DIR}/${redSha}`, RED);
    putSnapshot(files, '2026-08-09T12:00:00.000Z', [
      { id: 'att1', sha256: redSha, bytes: 3 },
      { id: 'att2', sha256: redSha, bytes: 3 },
    ]);

    const found = await readLatestSnapshot(adapter);

    expect([...(found?.attachmentBlobs.keys() ?? [])]).toEqual(['att1', 'att2']);
    expect(reads.filter((p) => p === `${ATTACHMENT_DIR}/${redSha}`)).toHaveLength(1);
  });
  // 同期ツールがスナップショットを blob より先に運んでくると起きる。
  test('参照先が欠けているバージョンは飛ばして、1 つ前の揃っているバージョンを使う', async () => {
    const { adapter, files } = fakeAdapter();
    files.set(`${ATTACHMENT_DIR}/${redSha}`, RED);
    const older = putSnapshot(files, '2026-08-08T12:00:00.000Z', [
      { id: 'att1', sha256: redSha, bytes: 3 },
    ]);
    putSnapshot(files, '2026-08-09T12:00:00.000Z', [
      { id: 'att1', sha256: redSha, bytes: 3 },
      { id: 'att2', sha256: blueSha, bytes: 4 },
    ]);

    const found = await readLatestSnapshot(adapter);

    expect(found?.snapshotName).toBe(older);
    expect(found?.skippedSnapshots).toBe(1);
  });

  test('壊れた JSON のバージョンも飛ばす', async () => {
    const { adapter, files } = fakeAdapter();
    const older = putSnapshot(files, '2026-08-08T12:00:00.000Z', []);
    putText(files, `${SNAPSHOT_DIR}/2026-08-09T120000Z.json`, '{ broken');

    const found = await readLatestSnapshot(adapter);

    expect(found?.snapshotName).toBe(older);
    expect(found?.skippedSnapshots).toBe(1);
  });

  test('使えるバージョンが 1 つも無ければ null', async () => {
    const { adapter, files } = fakeAdapter();
    putSnapshot(files, '2026-08-09T12:00:00.000Z', [{ id: 'att1', sha256: redSha, bytes: 3 }]);
    expect(await readLatestSnapshot(adapter)).toBeNull();
  });
  // 中身が名前の SHA-256 と合わない＝同期が途中で切れた半端なファイル。コンテンツアドレス方式の効き目。
  test('名前と中身が合わない写真は捨て、帳簿は復元できる形で返す', async () => {
    const { adapter, files } = fakeAdapter();
    files.set(`${ATTACHMENT_DIR}/${redSha}`, BLUE);
    putSnapshot(files, '2026-08-09T12:00:00.000Z', [{ id: 'att1', sha256: redSha, bytes: 3 }]);

    const found = await readLatestSnapshot(adapter);

    expect(found?.corruptAttachmentCount).toBe(1);
    expect(found?.attachmentBlobs.size).toBe(0);
    expect(found?.payload.tables).toEqual({ journalEntries: [{ id: 'e1' }] });
  });
  // iCloud Drive の dataless ファイルはオフラインで読むと例外も errno も返らず止まる（実測）。
  test('実体の読みがタイムアウトなら notDownloadedCount に数え、corruptAttachmentCount には数えない', async () => {
    const { adapter, files, hangPaths } = fakeAdapter();
    files.set(`${ATTACHMENT_DIR}/${redSha}`, RED);
    hangPaths.add(`${ATTACHMENT_DIR}/${redSha}`);
    putSnapshot(files, '2026-08-09T12:00:00.000Z', [{ id: 'att1', sha256: redSha, bytes: 3 }]);

    const found = await readLatestSnapshot(adapter, { readDeadlineMs: 20 });

    expect(found?.notDownloadedCount).toBe(1);
    expect(found?.corruptAttachmentCount).toBe(0);
    expect(found?.attachmentBlobs.size).toBe(0);
    expect(found?.payload.tables).toEqual({ journalEntries: [{ id: 'e1' }] });
  });
  // 時限は 1 件ごとなので、諦める仕組みが無いと未ダウンロードの枚数 × 30 秒だけ待つ。
  // 400 枚なら 3 時間を超え、「遅い」ではなく「終わらない」になる。
  test('タイムアウトが続いたら残りは読まずに畳む', async () => {
    const { adapter, files, reads, hangPaths } = fakeAdapter();
    const shas = Array.from({ length: 10 }, (_, i) => String(i).repeat(64));
    for (const sha of shas) {
      files.set(`${ATTACHMENT_DIR}/${sha}`, RED);
      hangPaths.add(`${ATTACHMENT_DIR}/${sha}`);
    }
    putSnapshot(
      files,
      '2026-08-09T12:00:00.000Z',
      shas.map((sha, i) => ({ id: `att${i}`, sha256: sha, bytes: 3 })),
    );

    const found = await readLatestSnapshot(adapter, { readDeadlineMs: 20 });
    // 諦めた後の分も「未ダウンロード」として数える。数が合わないと利用者に嘘をつく。
    expect(found?.notDownloadedCount).toBe(10);
    expect(reads.filter((p) => p.startsWith(ATTACHMENT_DIR))).toHaveLength(3);
  });
  // 1 枚だけ重い写真で復元全体を諦めてしまわないこと。
  test('間に成功が挟まれば数え直す', async () => {
    const { adapter, files, reads, hangPaths } = fakeAdapter();
    const slow = ['1'.repeat(64), '2'.repeat(64), '4'.repeat(64), '5'.repeat(64)];
    for (const sha of slow) {
      files.set(`${ATTACHMENT_DIR}/${sha}`, RED);
      hangPaths.add(`${ATTACHMENT_DIR}/${sha}`);
    }
    files.set(`${ATTACHMENT_DIR}/${redSha}`, RED);
    const order = [slow[0], slow[1], redSha, slow[2], slow[3]] as string[];
    putSnapshot(
      files,
      '2026-08-09T12:00:00.000Z',
      order.map((sha, i) => ({ id: `att${i}`, sha256: sha, bytes: 3 })),
    );

    const found = await readLatestSnapshot(adapter, { readDeadlineMs: 20 });

    expect(found?.notDownloadedCount).toBe(4);
    expect(found?.attachmentBlobs.size).toBe(1);
    expect(reads.filter((p) => p.startsWith(ATTACHMENT_DIR))).toHaveLength(5);
  });

  test('スナップショット本体の読みがタイムアウトなら飛ばして、1 つ前のバージョンを使う', async () => {
    const { adapter, files, hangPaths } = fakeAdapter();
    const older = putSnapshot(files, '2026-08-08T12:00:00.000Z', []);
    const newest = putSnapshot(files, '2026-08-09T12:00:00.000Z', []);
    hangPaths.add(`${SNAPSHOT_DIR}/${newest}`);

    const found = await readLatestSnapshot(adapter, { readDeadlineMs: 20 });

    expect(found?.snapshotName).toBe(older);
    expect(found?.skippedSnapshots).toBe(1);
  });

  test('onProgress は単調に進み、最後は (total, total)', async () => {
    const { adapter, files } = fakeAdapter();
    files.set(`${ATTACHMENT_DIR}/${redSha}`, RED);
    files.set(`${ATTACHMENT_DIR}/${blueSha}`, BLUE);
    putSnapshot(files, '2026-08-09T12:00:00.000Z', [
      { id: 'att1', sha256: redSha, bytes: 3 },
      { id: 'att2', sha256: blueSha, bytes: 4 },
    ]);
    const calls: [number, number][] = [];

    await readLatestSnapshot(adapter, { onProgress: (done, total) => calls.push([done, total]) });

    expect(calls.length).toBeGreaterThanOrEqual(1);
    expect(calls.every(([, total]) => total === 2)).toBe(true);
    expect(calls.map(([done]) => done)).toEqual(
      [...calls.map(([done]) => done)].sort((a, b) => a - b),
    );
    expect(calls.at(-1)).toEqual([2, 2]);
  });

  test('タイムアウトの sha256 を 2 つの証憑 id が参照していても、実体読みは 1 回だけ', async () => {
    const { adapter, files, hangPaths, reads } = fakeAdapter();
    files.set(`${ATTACHMENT_DIR}/${redSha}`, RED);
    hangPaths.add(`${ATTACHMENT_DIR}/${redSha}`);
    putSnapshot(files, '2026-08-09T12:00:00.000Z', [
      { id: 'att1', sha256: redSha, bytes: 3 },
      { id: 'att2', sha256: redSha, bytes: 3 },
    ]);

    const found = await readLatestSnapshot(adapter, { readDeadlineMs: 20 });

    expect(found?.notDownloadedCount).toBe(2);
    expect(reads.filter((p) => p === `${ATTACHMENT_DIR}/${redSha}`)).toHaveLength(1);
  });
});
// 書いたものが読み戻せなければ、バックアップは無いのと同じ。
describe('writeLooseBackup → readLatestSnapshot', () => {
  test('書き出した帳簿と写真がそのまま戻る', async () => {
    const { adapter } = fakeAdapter();
    const payload: BackupPayload = {
      version: 1,
      exportedAt: '2026-08-09T12:00:00.000Z',
      tables: { journalEntries: [{ id: 'e1', date: '2026-08-09' }], vendors: [] },
    };
    async function* sources(): AsyncGenerator<AttachmentSource> {
      yield { id: 'att1', sha256: redSha, bytes: RED.byteLength, data: RED };
      yield { id: 'att2', sha256: blueSha, bytes: BLUE.byteLength, data: BLUE };
      yield { id: 'att3', sha256: redSha, bytes: RED.byteLength, data: RED };
    }
    await writeLooseBackup(adapter, payload, sources());

    const found = await readLatestSnapshot(adapter);

    expect(found?.payload).toEqual(payload);
    expect(found?.corruptAttachmentCount).toBe(0);
    expect(new Uint8Array(await found!.attachmentBlobs.get('att1')!.arrayBuffer())).toEqual(RED);
    expect(new Uint8Array(await found!.attachmentBlobs.get('att2')!.arrayBuffer())).toEqual(BLUE);
    expect(new Uint8Array(await found!.attachmentBlobs.get('att3')!.arrayBuffer())).toEqual(RED);
  });
});

describe('readLatestSnapshot（parts の受け渡し）', () => {
  function putRaw(
    files: Map<string, Uint8Array<ArrayBuffer>>,
    name: string,
    extra: Record<string, unknown>,
  ): void {
    putText(
      files,
      `${SNAPSHOT_DIR}/${name}`,
      JSON.stringify({
        format: 1,
        payloadVersion: 1,
        exportedAt: '2026-08-09T12:00:00.000Z',
        tables: { journalEntries: [] },
        attachments: [],
        ...extra,
      }),
    );
  }

  test('書き出した parts がそのまま戻る', async () => {
    const { adapter } = fakeAdapter();
    const payload: BackupPayload = {
      version: 2,
      exportedAt: '2026-08-09T12:00:00.000Z',
      parts: ['books', 'business'],
      tables: { journalEntries: [] },
    };
    async function* none(): AsyncGenerator<AttachmentSource> {}
    await writeLooseBackup(adapter, payload, none());
    const found = await readLatestSnapshot(adapter);
    expect(found?.payload).toEqual(payload);
  });

  test('parts の無い旧スナップショットは、parts の欄を持たない payload で返す', async () => {
    const { adapter, files } = fakeAdapter();
    putRaw(files, '2026-08-09T120000Z.json', {});
    const found = await readLatestSnapshot(adapter);
    expect(found).not.toBeNull();
    expect(Object.hasOwn(found!.payload, 'parts')).toBe(false);
  });

  test('parts が不正でも古いスナップショットへ落とさず、そのまま渡す', async () => {
    const { adapter, files } = fakeAdapter();
    putRaw(files, '2026-08-08T120000Z.json', { exportedAt: '2026-08-08T12:00:00.000Z' });
    putRaw(files, '2026-08-09T120000Z.json', { parts: 'x' });
    const found = await readLatestSnapshot(adapter);
    expect(found?.snapshotName).toBe('2026-08-09T120000Z.json');
    expect(found?.skippedSnapshots).toBe(0);
    expect(found?.payload.parts).toBe('x');
  });
});

describe('仕訳のあるスナップショットを優先する', () => {
  // day が大きいほど新しい。
  function put(
    files: Map<string, Uint8Array<ArrayBuffer>>,
    day: number,
    entries: unknown[],
    attachments: { id: string; sha256: string; bytes: number }[] = [],
  ): string {
    return putSnapshot(
      files,
      `2026-08-${String(day).padStart(2, '0')}T12:00:00.000Z`,
      attachments,
      entries,
    );
  }
  const some = [{ id: 'e1' }];

  test('一番新しいものが空で、古いものに仕訳があれば古いほうを返す', async () => {
    const { adapter, files } = fakeAdapter();
    const older = put(files, 1, some);
    put(files, 2, []);

    const found = await readLatestSnapshot(adapter);

    expect(found?.snapshotName).toBe(older);
    expect(found?.skippedSnapshots).toBe(0);
  });

  test('新しい空のものがいくつ続いても、仕訳のあるものまで遡る', async () => {
    const { adapter, files } = fakeAdapter();
    const older = put(files, 1, some);
    for (const day of [2, 3, 4, 5]) {
      put(files, day, []);
    }

    expect((await readLatestSnapshot(adapter))?.snapshotName).toBe(older);
  });

  test('空のものしか無ければ一番新しいものを返す', async () => {
    const { adapter, files } = fakeAdapter();
    put(files, 1, []);
    const newest = put(files, 2, []);

    const found = await readLatestSnapshot(adapter);

    expect(found?.snapshotName).toBe(newest);
    expect(found?.payload.tables).toEqual({ journalEntries: [] });
  });

  test('一番新しいものに 1 件でもあればそれを返し、古いものは名前を指定して読める', async () => {
    const { adapter, files } = fakeAdapter();
    const older = put(files, 1, [{ id: 'e1' }, { id: 'e2' }]);
    const newest = put(files, 2, some);

    expect((await readLatestSnapshot(adapter))?.snapshotName).toBe(newest);
    const chosen = await readSnapshotByName(adapter, older);

    expect(chosen?.snapshotName).toBe(older);
    expect(chosen?.payload.tables).toEqual({ journalEntries: [{ id: 'e1' }, { id: 'e2' }] });
  });

  test('仕訳があっても写真が揃っていないものは飛ばす', async () => {
    const { adapter, files } = fakeAdapter();
    put(files, 1, some, [{ id: 'att1', sha256: redSha, bytes: 3 }]);
    const newest = put(files, 2, []);

    const found = await readLatestSnapshot(adapter);

    expect(found?.snapshotName).toBe(newest);
    expect(found?.skippedSnapshots).toBe(1);
  });

  test('空のものを確保した後、読めない時間切れが 3 回続いたら打ち切る', async () => {
    const { adapter, files, reads, hangPaths } = fakeAdapter();
    const names = Array.from({ length: 10 }, (_, i) => put(files, i + 1, some));
    for (const name of names) {
      hangPaths.add(`${SNAPSHOT_DIR}/${name}`);
    }
    const newest = put(files, 11, []);

    const found = await readLatestSnapshot(adapter, { readDeadlineMs: 20 });

    expect(found?.snapshotName).toBe(newest);
    expect(found?.snapshotNames).toEqual([newest, ...names.toReversed()]);
    expect(reads.filter((p) => p.startsWith(SNAPSHOT_DIR))).toHaveLength(4);
  });

  test('時間切れが 2 回なら、その先の仕訳のあるものまで読む', async () => {
    const { adapter, files, hangPaths } = fakeAdapter();
    const target = put(files, 1, some);
    for (const day of [2, 3]) {
      hangPaths.add(`${SNAPSHOT_DIR}/${put(files, day, some)}`);
    }
    put(files, 4, []);

    const found = await readLatestSnapshot(adapter, { readDeadlineMs: 20 });

    expect(found?.snapshotName).toBe(target);
  });

  test('空のものを確保した後は、読み取りに失敗する古いものを飛ばす', async () => {
    const { adapter, files } = fakeAdapter();
    putSnapshot(files, '2026-08-01T00:00:00.000Z', []);
    const broken = putSnapshot(files, '2026-08-02T00:00:00.000Z', []);
    putSnapshot(files, '2026-08-03T00:00:00.000Z', [], []);
    const read = adapter.read.bind(adapter);
    adapter.read = async (path) => {
      if (path.endsWith(broken)) {
        throw new DOMException('読めない', 'NotReadableError');
      }
      return read(path);
    };
    const found = await readLatestSnapshot(adapter);
    expect(found?.snapshotName).toBe('2026-08-01T000000Z.json');
    await expect(readSnapshotByName(adapter, broken)).rejects.toThrow('読めない');
  });

  test('一番新しいものの読み取りに失敗したら、古いものへ退かずに失敗を伝える', async () => {
    const { adapter, files } = fakeAdapter();
    putSnapshot(files, '2026-08-01T00:00:00.000Z', []);
    adapter.read = () => Promise.reject(new DOMException('読めない', 'NotReadableError'));
    await expect(readLatestSnapshot(adapter)).rejects.toThrow('読めない');
  });

  test('空のものを確保していなければ、時間切れが続いても最後まで探す', async () => {
    const { adapter, files, hangPaths } = fakeAdapter();
    const target = put(files, 1, some);
    for (const day of [2, 3, 4, 5]) {
      hangPaths.add(`${SNAPSHOT_DIR}/${put(files, day, some)}`);
    }

    const found = await readLatestSnapshot(adapter, { readDeadlineMs: 20 });

    expect(found?.snapshotName).toBe(target);
  });

  test('snapshotNames は新しい順の全件', async () => {
    const { adapter, files } = fakeAdapter();
    const a = put(files, 1, some);
    const b = put(files, 2, some);
    const c = put(files, 3, some);

    expect((await readLatestSnapshot(adapter))?.snapshotNames).toEqual([c, b, a]);
    expect((await readSnapshotByName(adapter, a))?.snapshotNames).toEqual([c, b, a]);
  });

  test('写真の実体は返すものの分だけ読む', async () => {
    const { adapter, files, reads } = fakeAdapter();
    files.set(`${ATTACHMENT_DIR}/${redSha}`, RED);
    files.set(`${ATTACHMENT_DIR}/${blueSha}`, BLUE);
    put(files, 1, some, [{ id: 'att1', sha256: redSha, bytes: 3 }]);
    put(files, 2, [], [{ id: 'att2', sha256: blueSha, bytes: 4 }]);

    const found = await readLatestSnapshot(adapter);

    expect([...(found?.attachmentBlobs.keys() ?? [])]).toEqual(['att1']);
    expect(reads.filter((p) => p.startsWith(ATTACHMENT_DIR))).toEqual([
      `${ATTACHMENT_DIR}/${redSha}`,
    ]);
  });
});

describe('readSnapshotByName', () => {
  test('無い・壊れている・時間切れは null', async () => {
    const { adapter, files, hangPaths } = fakeAdapter();
    const slow = putSnapshot(files, '2026-08-08T12:00:00.000Z', []);
    hangPaths.add(`${SNAPSHOT_DIR}/${slow}`);
    putText(files, `${SNAPSHOT_DIR}/2026-08-09T120000Z.json`, '{ broken');

    expect(await readSnapshotByName(adapter, '2026-08-01T120000Z.json')).toBeNull();
    expect(await readSnapshotByName(adapter, '2026-08-09T120000Z.json')).toBeNull();
    expect(await readSnapshotByName(adapter, slow, { readDeadlineMs: 20 })).toBeNull();
  });

  test('写真が欠けていても読み、欠けた数を返す', async () => {
    const { adapter, files } = fakeAdapter();
    const name = putSnapshot(files, '2026-08-09T12:00:00.000Z', [
      { id: 'att1', sha256: redSha, bytes: 3 },
    ]);

    const found = await readSnapshotByName(adapter, name);

    expect(found?.snapshotName).toBe(name);
    expect(found?.corruptAttachmentCount).toBe(1);
  });
});
