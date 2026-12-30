import { isNotFoundError, listFileNames } from '../backup/fs-handle';
import { RescueError } from './rescue-codec';
import { sha256Hex } from './sha256';
// 写しの置き場所。「無い」「壊れている」「読めない」を分けて返し、読めないことを理由に消したり置き換えたりしない。
const FOLDER = 'rescue';
const PHOTO_FOLDER = 'photos';
const MANIFEST = 'manifest.json';
const DATA_FILE = /^data-(\d+)\.json$/;
const PHOTO_FILE = /^[0-9a-f]{64}$/;
const PAD_NAME = 'rescue-pad-'.padEnd(200, '0');
const PAD_COUNT = 40;

export type Read<T> = { state: 'found'; value: T } | { state: 'absent' } | { state: 'unreadable' };

export interface Manifest {
  n: number;
  id: string;
  ledger: string;
  dataHash: string;
  counts: Record<string, number>;
  photos: string[];
  leftOut: string[];
  time: number;
}
// 'unsupported' と 'refused' は、フォルダではなく保存領域そのものが使えない場合。
export type FolderRead =
  Read<FileSystemDirectoryHandle> | { state: 'unsupported' } | { state: 'refused' };

function failedRead(e: unknown): { state: 'absent' } | { state: 'unreadable' } {
  return isNotFoundError(e) ? { state: 'absent' } : { state: 'unreadable' };
}

async function openRoot(): Promise<
  { state: 'found'; value: FileSystemDirectoryHandle } | { state: 'unsupported' | 'refused' }
> {
  if (typeof navigator.storage?.getDirectory !== 'function') {
    return { state: 'unsupported' };
  }
  try {
    return { state: 'found', value: await navigator.storage.getDirectory() };
  } catch {
    return { state: 'refused' };
  }
}

export async function openRescueFolder(): Promise<FolderRead> {
  const root = await openRoot();
  if (root.state !== 'found') {
    return root;
  }
  try {
    return { state: 'found', value: await root.value.getDirectoryHandle(FOLDER) };
  } catch (e) {
    return failedRead(e);
  }
}

export async function createRescueFolder(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(FOLDER, { create: true });
}

// 強制終了で壊れたディレクトリの記録の近くに書いたファイルは、次の起動で消えることがある。
// 写しを別の区画に書くため、先に記録を進める。
export async function padDirectoryLog(): Promise<void> {
  const root = await navigator.storage.getDirectory();
  for (let i = 0; i < PAD_COUNT; i++) {
    await root.getFileHandle(PAD_NAME, { create: true });
    await root.removeEntry(PAD_NAME);
  }
}

export type FolderDeletion = 'done' | 'refused' | 'failed';

export async function deleteRescueFolder(): Promise<FolderDeletion> {
  const root = await openRoot();
  if (root.state !== 'found') {
    return root.state === 'unsupported' ? 'done' : 'refused';
  }
  try {
    await root.value.removeEntry(FOLDER, { recursive: true });
    return 'done';
  } catch (e) {
    return isNotFoundError(e) ? 'done' : 'failed';
  }
}

async function readFile(
  folder: FileSystemDirectoryHandle,
  name: string,
): Promise<Read<Uint8Array<ArrayBuffer>>> {
  try {
    const file = await (await folder.getFileHandle(name)).getFile();
    return { state: 'found', value: new Uint8Array(await file.arrayBuffer()) };
  } catch (e) {
    return failedRead(e);
  }
}

async function writeFile(
  folder: FileSystemDirectoryHandle,
  name: string,
  bytes: Uint8Array<ArrayBuffer>,
): Promise<void> {
  const handle = await folder.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  try {
    await writable.write(bytes);
  } catch (e) {
    await writable.abort().catch(() => {});
    throw e;
  }
  await writable.close();
}

async function verifyFile(
  folder: FileSystemDirectoryHandle,
  name: string,
  hash: string,
): Promise<void> {
  const written = await readFile(folder, name);
  if (written.state !== 'found' || (await sha256Hex(written.value)) !== hash) {
    throw new RescueError('verify');
  }
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function parseManifest(bytes: Uint8Array): Manifest | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return null;
  }
  const { n, id, ledger, dataHash, counts, photos, leftOut, time } = parsed as Partial<
    Record<keyof Manifest, unknown>
  >;
  if (
    !Number.isSafeInteger(n) ||
    (n as number) < 1 ||
    typeof id !== 'string' ||
    typeof ledger !== 'string' ||
    ledger === '' ||
    typeof dataHash !== 'string' ||
    typeof counts !== 'object' ||
    counts === null ||
    !Object.values(counts).every((count) => Number.isInteger(count)) ||
    !isStringList(photos) ||
    !isStringList(leftOut) ||
    typeof time !== 'number' ||
    !Number.isFinite(time)
  ) {
    return null;
  }
  return {
    n: n as number,
    id,
    ledger,
    dataHash,
    counts: counts as Record<string, number>,
    photos: photos.filter((name) => PHOTO_FILE.test(name)),
    leftOut,
    time,
  };
}

export type ManifestRead = Read<Manifest> | { state: 'invalid' };

export async function readManifest(folder: FileSystemDirectoryHandle): Promise<ManifestRead> {
  const read = await readFile(folder, MANIFEST);
  if (read.state !== 'found') {
    return read;
  }
  const manifest = parseManifest(read.value);
  return manifest === null ? { state: 'invalid' } : { state: 'found', value: manifest };
}
// 中身がハッシュと合わないものは 'invalid'。
export async function readData(
  folder: FileSystemDirectoryHandle,
  manifest: Manifest,
): Promise<Read<Uint8Array<ArrayBuffer>> | { state: 'invalid' }> {
  const read = await readFile(folder, `data-${manifest.n}.json`);
  if (read.state === 'found' && (await sha256Hex(read.value)) !== manifest.dataHash) {
    return { state: 'invalid' };
  }
  return read;
}

async function openPhotoFolder(
  folder: FileSystemDirectoryHandle,
): Promise<Read<FileSystemDirectoryHandle>> {
  try {
    return { state: 'found', value: await folder.getDirectoryHandle(PHOTO_FOLDER) };
  } catch (e) {
    return failedRead(e);
  }
}

export async function readPhoto(
  folder: FileSystemDirectoryHandle,
  hash: string,
): Promise<Read<Uint8Array<ArrayBuffer>> | { state: 'invalid' }> {
  const photos = await openPhotoFolder(folder);
  if (photos.state !== 'found') {
    return photos;
  }
  const read = await readFile(photos.value, hash);
  if (read.state === 'found' && (await sha256Hex(read.value)) !== hash) {
    return { state: 'invalid' };
  }
  return read;
}
// 中身まで確かめ済みの写真は、置いてあって大きさが合うことだけを見る。
export async function hasPhoto(
  folder: FileSystemDirectoryHandle,
  hash: string,
  size: number,
): Promise<boolean> {
  try {
    const photos = await folder.getDirectoryHandle(PHOTO_FOLDER);
    const file = await (await photos.getFileHandle(hash)).getFile();
    return file.size === size;
  } catch {
    return false;
  }
}

export async function writePhoto(
  folder: FileSystemDirectoryHandle,
  hash: string,
  bytes: Uint8Array<ArrayBuffer>,
): Promise<void> {
  const photos = await folder.getDirectoryHandle(PHOTO_FOLDER, { create: true });
  await writeFile(photos, hash, bytes);
  await verifyFile(photos, hash, hash);
}
// 途中で止まった写しのファイルと同じ番号を使うと、有効な写しのデータを上書きしかねない。
export async function nextDataNumber(
  folder: FileSystemDirectoryHandle,
  current: number,
): Promise<number> {
  const numbers = (await listFileNames(folder)).map((name) => Number(DATA_FILE.exec(name)?.[1]));
  return Math.max(current, ...numbers.filter((n) => Number.isSafeInteger(n))) + 1;
}

export async function writeData(
  folder: FileSystemDirectoryHandle,
  n: number,
  bytes: Uint8Array<ArrayBuffer>,
): Promise<string> {
  const hash = await sha256Hex(bytes);
  const name = `data-${n}.json`;
  await writeFile(folder, name, bytes);
  await verifyFile(folder, name, hash);
  return hash;
}
// 置き換えた目録を確かめられなければ前の目録へ戻す。前の写しのファイルは、まだどれも消していない。
export async function writeManifest(
  folder: FileSystemDirectoryHandle,
  manifest: Manifest,
): Promise<void> {
  const before = await readFile(folder, MANIFEST);
  if (before.state === 'unreadable') {
    throw new RescueError('unreadable');
  }
  const bytes = new TextEncoder().encode(JSON.stringify(manifest));
  await writeFile(folder, MANIFEST, bytes);
  try {
    await verifyFile(folder, MANIFEST, await sha256Hex(bytes));
  } catch (e) {
    if (before.state === 'found') {
      await writeFile(folder, MANIFEST, before.value).catch(() => {});
    }
    throw e;
  }
}
// 1 つ消せなくても残りは消す。残しても写しは有効なので失敗にせず、次の写しのときにまた消す。
async function deleteOthers(
  folder: FileSystemDirectoryHandle,
  needed: ReadonlySet<string>,
): Promise<void> {
  const names = await listFileNames(folder).catch(() => []);
  for (const name of names) {
    if (!needed.has(name)) {
      await folder.removeEntry(name).catch(() => {});
    }
  }
}
// 新しい目録を確かめた後に、aoiko-rescue のロックを持ったまま呼ぶ。
// 途中で止まった書き込みはブラウザが付けた名前のファイルも残すので、名前の形では選ばない。
export async function deleteUnused(
  folder: FileSystemDirectoryHandle,
  manifest: Manifest,
): Promise<void> {
  await deleteOthers(folder, new Set([MANIFEST, `data-${manifest.n}.json`]));
  const photos = await openPhotoFolder(folder);
  if (photos.state === 'found') {
    await deleteOthers(photos.value, new Set(manifest.photos));
  }
}
