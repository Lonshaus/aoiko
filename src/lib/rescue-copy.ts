import {
  API_KEY_SETTING_KEYS,
  SETTINGS_TABLE,
  type DEVICE_ONLY_SETTING_KEYS,
} from '../backup/parts';
import { newId } from './id';
import { RescueError, decode, encode, type BlobNode, type RescueErrorCode } from './rescue-codec';
import {
  describeStore,
  ledgerIdOf,
  readLedgerId,
  readRows,
  storeNames,
  writeLedgerId,
  type DatabaseContents,
  type StoreDefinition,
} from './rescue-database';
import {
  createRescueFolder,
  deleteUnused,
  hasPhoto,
  nextDataNumber,
  padDirectoryLog,
  openRescueFolder,
  readData,
  readManifest,
  readPhoto,
  writeData,
  writeManifest,
  writePhoto,
  type Manifest,
} from './rescue-files';
import { isSet, readMarker } from './rescue-marker';
import { sha256Hex } from './sha256';
// 保存先の参照は写しても使えず、API キーは写しに広げないため、どちらも名指しで外す。
const LEFT_OUT_SETTINGS: ReadonlySet<unknown> = new Set([
  ...API_KEY_SETTING_KEYS,
  ...(['backupFolderHandle', 'nativeBackupFolder'] satisfies Partial<
    typeof DEVICE_ONLY_SETTING_KEYS
  >[number][]),
]);
const MAX_DATA_BYTES = 512 * 1024 * 1024;
const NEWLINE = 0x0a;

interface PhotoHash {
  store: string;
  key: IDBValidKey;
  size: number;
  hash: string;
}
// 1 つのページが続けて取る写しの間だけ持ち越す内容。
export interface CopySession {
  id: string | null;
  finished: boolean;
  // 同じ写真を写しのたびに読み直さないための控え。変わった行の分は呼び出し側が消す。
  photoHashes: Map<string, PhotoHash>;
  // このページで中身まで確かめた写真のファイル。
  storedPhotos: Set<string>;
}

export function newCopySession(): CopySession {
  return { id: null, finished: false, photoHashes: new Map(), storedPhotos: new Set() };
}

export type CopyOutcome =
  | { state: 'copied'; manifest: Manifest; unreadPhotos: number }
  | { state: 'other'; manifest: Manifest }
  | { state: 'stopped' }
  | { state: 'blocked'; code: RescueErrorCode | 'database' | 'write' };

interface Batch {
  store: number;
  rows: unknown[];
  keys?: unknown[];
}

interface PendingPhoto {
  blob: Blob;
  node: BlobNode;
  store: string;
  key: IDBValidKey;
  // 同じ行の何枚目か。
  position: number;
  // 行に書いてあるハッシュ。写真を読めないときだけ使う。
  sha256: unknown;
}

interface Snapshot {
  ledger: string | null;
  // 写真を含む行は、ファイル名になるハッシュが決まるまで文字列にできない。
  parts: (Uint8Array<ArrayBuffer> | Batch)[];
  photos: PendingPhoto[];
  counts: Record<string, number>;
  leftOut: string[];
  time: number;
}

function toLine(value: unknown): Uint8Array<ArrayBuffer> {
  try {
    return new TextEncoder().encode(`${JSON.stringify(value)}\n`);
  } catch {
    throw new RescueError('too-large');
  }
}

function hasValue(row: unknown): boolean {
  const { value } = row as { value?: unknown };
  return value !== undefined && value !== null && value !== '';
}

async function readSnapshot(db: IDBDatabase): Promise<Snapshot> {
  const names = storeNames(db);
  const transaction = db.transaction(names);
  const stores = names.map((name) => describeStore(transaction.objectStore(name)));
  const snapshot: Snapshot = {
    ledger: await readLedgerId(transaction),
    parts: [toLine({ version: db.version, stores })],
    photos: [],
    counts: {},
    leftOut: [],
    time: Date.now(),
  };
  const { parts, photos, counts, leftOut } = snapshot;
  for (const [index, { name, keyPath }] of stores.entries()) {
    counts[name] = 0;
    await readRows(transaction.objectStore(name), (rows, keys) => {
      const batch: Batch = { store: index, rows: [] };
      const batchKeys: unknown[] = [];
      const photosBefore = photos.length;
      rows.forEach((row, i) => {
        const key = keys[i]!;
        if (name === SETTINGS_TABLE && LEFT_OUT_SETTINGS.has(key)) {
          if (hasValue(row)) {
            leftOut.push(String(key));
          }
          return;
        }
        let position = 0;
        batch.rows.push(
          encode(row, {
            blob: (blob, node) => {
              const { sha256 } = row as { sha256?: unknown };
              photos.push({ blob, node, store: name, key, position: position++, sha256 });
            },
          }),
        );
        if (keyPath === null) {
          batchKeys.push(encode(key, { blob: () => {} }));
        }
      });
      if (keyPath === null) {
        batch.keys = batchKeys;
      }
      counts[name]! += batch.rows.length;
      if (batch.rows.length > 0) {
        parts.push(photos.length === photosBefore ? toLine(batch) : batch);
      }
    });
  }
  return snapshot;
}

async function isStored(
  session: CopySession,
  folder: FileSystemDirectoryHandle,
  hash: string,
  size: number,
): Promise<boolean> {
  if (session.storedPhotos.has(hash)) {
    return hasPhoto(folder, hash, size);
  }
  return (await readPhoto(folder, hash)).state === 'found';
}

// 前の写しに同じ写真があれば使い続ける。あるのに読めないときは、消してしまわないよう写しを取らない。
async function storedEarlier(
  folder: FileSystemDirectoryHandle,
  sha256: unknown,
  size: number,
): Promise<string | null> {
  if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) {
    return null;
  }
  const photo = await readPhoto(folder, sha256);
  if (photo.state === 'unreadable') {
    throw new RescueError('unreadable');
  }
  return photo.state === 'found' && photo.value.length === size ? sha256 : null;
}

async function storePhotos(
  session: CopySession,
  folder: FileSystemDirectoryHandle,
  photos: PendingPhoto[],
): Promise<{ used: string[]; unread: number; failed: boolean }> {
  const used = new Set<string>();
  let unread = 0;
  let failed = false;
  for (const { blob, node, store, key, position, sha256 } of photos) {
    const slot = JSON.stringify([store, encode(key, { blob: () => {} }), position]);
    const known = session.photoHashes.get(slot);
    let hash = known !== undefined && known.size === blob.size ? known.hash : null;
    if (hash === null || !(used.has(hash) || (await isStored(session, folder, hash, blob.size)))) {
      const bytes = await blob.arrayBuffer().catch(() => null);
      if (bytes === null) {
        failed = true;
        hash = await storedEarlier(folder, sha256, blob.size);
        if (hash === null) {
          // ハッシュを空のままにすると、戻すときに写しに無い写真として数えられる。
          unread++;
          continue;
        }
      } else {
        // 行の sha256 は中身と食い違うことがあるので使わない。
        hash = await sha256Hex(new Uint8Array(bytes));
        if (!used.has(hash) && !(await isStored(session, folder, hash, bytes.byteLength))) {
          await writePhoto(folder, hash, new Uint8Array(bytes));
        }
      }
    }
    session.photoHashes.set(slot, { store, key, size: blob.size, hash });
    session.storedPhotos.add(hash);
    used.add(hash);
    node.hash = hash;
  }
  return { used: [...used].sort(), unread, failed };
}

function joinParts(parts: Snapshot['parts']): Uint8Array<ArrayBuffer> {
  const lines = parts.map((part) => (part instanceof Uint8Array ? part : toLine(part)));
  const total = lines.reduce((sum, line) => sum + line.length, 0);
  if (total > MAX_DATA_BYTES) {
    throw new RescueError('too-large');
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const line of lines) {
    bytes.set(line, offset);
    offset += line.length;
  }
  return bytes;
}

function blocked(code: Extract<CopyOutcome, { state: 'blocked' }>['code']): CopyOutcome {
  return { state: 'blocked', code };
}
// 写しを 1 回取る。呼び出し側が aoiko-rescue のロックを持っていること。
export async function writeCopy(
  session: CopySession,
  connect: () => Promise<IDBDatabase>,
): Promise<CopyOutcome> {
  const marker = readMarker();
  if (!isSet(marker) || (session.id !== null && session.id !== marker.id)) {
    return { state: 'stopped' };
  }
  session.id = marker.id;
  const opened = await openRescueFolder();
  if (opened.state === 'absent') {
    if (session.finished) {
      return { state: 'stopped' };
    }
  } else if (opened.state !== 'found') {
    return blocked('unreadable');
  }
  const current =
    opened.state === 'found' ? await readManifest(opened.value) : ({ state: 'absent' } as const);
  if (current.state === 'unreadable') {
    return blocked('unreadable');
  }
  let snapshot: Snapshot;
  let ledger: string | null;
  let db: IDBDatabase;
  try {
    db = await connect();
    ledger = await ledgerIdOf(db);
    if (current.state === 'found') {
      if (ledger !== current.value.ledger) {
        return { state: 'other', manifest: current.value };
      }
    } else if (ledger === null) {
      ledger = newId();
      await writeLedgerId(db, ledger);
    }
    snapshot = await readSnapshot(db);
  } catch (e) {
    return blocked(e instanceof RescueError ? e.code : 'database');
  }
  // 読む間にデータベースが作り直されていたら、有効な写しを置き換えてはいけない。
  if (snapshot.ledger !== ledger) {
    return blocked('changed');
  }
  try {
    await padDirectoryLog();
    const folder = opened.state === 'found' ? opened.value : await createRescueFolder();
    const n = await nextDataNumber(folder, current.state === 'found' ? current.value.n : 0);
    const { used: photos, unread, failed } = await storePhotos(session, folder, snapshot.photos);
    // 接続が切れて読めないだけの写真を無いものとして写すと、前の写しの写真まで消してしまう。
    if (failed && (await ledgerIdOf(db)) !== ledger) {
      return blocked('changed');
    }
    const dataHash = await writeData(folder, n, joinParts(snapshot.parts));
    const manifest: Manifest = {
      n,
      id: marker.id,
      ledger,
      dataHash,
      counts: snapshot.counts,
      photos,
      leftOut: snapshot.leftOut,
      time: snapshot.time,
    };
    await writeManifest(folder, manifest);
    await deleteUnused(folder, manifest);
    session.finished = true;
    session.storedPhotos = new Set(photos);
    return { state: 'copied', manifest, unreadPhotos: unread };
  } catch (e) {
    return blocked(e instanceof RescueError ? e.code : 'write');
  }
}

export type CopyContents =
  | { state: 'good'; contents: DatabaseContents; lostPhotos: number }
  | { state: 'broken' }
  | { state: 'unreadable' };

const LONGEST_BLOCK_MS = 50;
// 大きな帳簿でも画面を止めないよう、続けて働いた時間が長くなったら他の処理に譲る。
function breather(): () => Promise<void> {
  let since = performance.now();
  return async () => {
    if (performance.now() - since < LONGEST_BLOCK_MS) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve));
    since = performance.now();
  };
}

async function decodeData(
  bytes: Uint8Array<ArrayBuffer>,
  manifest: Manifest,
  toBlob: (node: BlobNode) => Blob,
): Promise<DatabaseContents> {
  const rest = breather();
  const decoder = new TextDecoder();
  let offset = 0;
  const nextLine = (): unknown => {
    const end = bytes.indexOf(NEWLINE, offset);
    if (end < 0) {
      throw new RescueError('broken');
    }
    const line = decoder.decode(bytes.subarray(offset, end));
    offset = end + 1;
    return JSON.parse(line);
  };
  const { version, stores } = nextLine() as { version: number; stores: StoreDefinition[] };
  const contents: DatabaseContents = {
    version,
    stores: stores.map((store) => ({ ...store, batches: [] })),
  };
  while (offset < bytes.length) {
    const { store, rows, keys } = nextLine() as Batch;
    contents.stores[store]!.batches.push({
      rows: rows.map((row) => decode(row, toBlob)),
      keys: keys === undefined ? null : keys.map((key) => decode(key, toBlob) as IDBValidKey),
    });
    await rest();
  }
  for (const { name, batches } of contents.stores) {
    if (batches.reduce((sum, { rows }) => sum + rows.length, 0) !== manifest.counts[name]) {
      throw new RescueError('broken');
    }
  }
  return contents;
}

export async function readCopyContents(
  folder: FileSystemDirectoryHandle,
  manifest: Manifest,
  untilReadable: <T extends { state: string }>(read: () => Promise<T>) => Promise<T>,
): Promise<CopyContents> {
  const data = await untilReadable(() => readData(folder, manifest));
  if (data.state !== 'found') {
    return { state: data.state === 'unreadable' ? 'unreadable' : 'broken' };
  }
  const photos = new Map<string, Blob>();
  for (const hash of manifest.photos) {
    const photo = await untilReadable(() => readPhoto(folder, hash));
    if (photo.state === 'unreadable') {
      return { state: 'unreadable' };
    }
    if (photo.state === 'found') {
      photos.set(hash, new Blob([photo.value]));
    }
  }
  let lostPhotos = 0;
  const toBlob = ({ hash, type, name, lastModified }: BlobNode): Blob => {
    const photo = photos.get(hash);
    if (photo === undefined) {
      lostPhotos++;
    }
    const parts = photo === undefined ? [] : [photo];
    return name === undefined
      ? new Blob(parts, { type })
      : new File(parts, name, { type, lastModified: lastModified ?? 0 });
  };
  try {
    return { state: 'good', contents: await decodeData(data.value, manifest, toBlob), lostPhotos };
  } catch {
    return { state: 'broken' };
  }
}
