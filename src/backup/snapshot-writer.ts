import {
  ATTACHMENT_DIR,
  SNAPSHOT_DIR,
  attachmentPath,
  buildSnapshot,
  expiredSnapshots,
  snapshotFileName,
  type SnapshotAttachmentRef,
} from './content-store';
import type { BackupAdapter, BackupPayload } from './types';
// 同期フォルダへ「個別のファイル」で書き出す側。zip を作り直さず、変わった分だけ書く。

export interface AttachmentSource {
  id: string;
  sha256: string;
  bytes: number;
  // 写真を読めなかったときは null。
  data: Uint8Array | null;
}

export interface LooseBackupResult {
  snapshotPath: string;
  blobsWritten: number;
  blobsSkipped: number;
  // 読めず、保存先にも無いため参照を外した写真の id。
  unreadable: string[];
}

function streamOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}
/**
 * blob を先に、スナップショットを最後に書く。
 *
 * 順序に意味があるのは「揃っている確率を上げる」ためだけで、正しさを担保しているのは
 * コンテンツアドレス方式そのもの。同期ツールが上げる順序は制御できないので、復元側は参照する blob が
 * 全て揃っているスナップショットを選ぶ（content-store.ts の missingBlobs）。
 *
 * 既に保存先にある blob は書き直さない。SHA-256 が同じなら中身も同じで、書き直しても
 * 同期の帯域を食うだけ。これが zip をやめて得られるもの。
 */
export async function writeLooseBackup(
  adapter: BackupAdapter,
  payload: BackupPayload,
  attachments: AsyncIterable<AttachmentSource>,
): Promise<LooseBackupResult> {
  const present = new Set(await adapter.list(ATTACHMENT_DIR));
  const refs: SnapshotAttachmentRef[] = [];
  let blobsWritten = 0;
  let blobsSkipped = 0;
  // 中身が無い写真は、同じ実体が後から書かれることもあるので、最後に判定する。
  const withoutData: AttachmentSource[] = [];
  const addRef = ({ id, sha256, bytes }: AttachmentSource) => refs.push({ id, sha256, bytes });

  for await (const attachment of attachments) {
    // 空の実体を本来の写真のハッシュで置くと、その写真を二度と書けなくなる。
    if (attachment.data === null || attachment.data.byteLength === 0) {
      withoutData.push(attachment);
      continue;
    }
    // 参照は毎回積む。同じ写真を複数の仕訳へ貼っていれば ref は複数、実体は 1 つ。
    addRef(attachment);
    if (present.has(attachment.sha256)) {
      blobsSkipped++;
      continue;
    }
    await adapter.backup(streamOf(attachment.data), attachmentPath(attachment.sha256));
    // 同じ実体がこの 1 回の中で 2 度出てきても書くのは 1 度。
    present.add(attachment.sha256);
    blobsWritten++;
  }
  const unreadable: string[] = [];
  for (const attachment of withoutData) {
    // 実体の無い参照があると、このスナップショットごと復元の対象から外れる。
    if (present.has(attachment.sha256)) {
      addRef(attachment);
      blobsSkipped++;
    } else if (attachment.data === null) {
      unreadable.push(attachment.id);
    }
  }

  const snapshot = buildSnapshot(payload, refs);
  const snapshotPath = `${SNAPSHOT_DIR}/${snapshotFileName(payload.exportedAt)}`;
  await adapter.backup(streamOf(new TextEncoder().encode(JSON.stringify(snapshot))), snapshotPath);
  return { snapshotPath, blobsWritten, blobsSkipped, unreadable };
}
/**
 * 古いスナップショットを消す。blob には触らない。
 *
 * コンテンツアドレス方式なので、消したスナップショットが参照していた blob も他が参照している限り
 * 生きている必要がある。参照されなくなった blob の削除は既定で行わない（決定 3）。
 */
export async function pruneSnapshots(
  adapter: BackupAdapter,
  retentionCount: number,
): Promise<string[]> {
  const expired = expiredSnapshots(await adapter.list(SNAPSHOT_DIR), retentionCount);
  for (const fileName of expired) {
    await adapter.remove(`${SNAPSHOT_DIR}/${fileName}`);
  }
  return expired;
}
