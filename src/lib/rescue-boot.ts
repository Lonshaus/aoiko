import { readCopyContents, type CopyContents } from './rescue-copy';
import {
  createDatabase,
  deleteShell,
  probeDatabase,
  replaceConfirmedDatabase,
  replaceEmptyDatabase,
  type DatabaseContents,
  type Probe,
  type Replacement,
} from './rescue-database';
import {
  deleteRescueFolder,
  openRescueFolder,
  readManifest,
  type Manifest,
  type ManifestRead,
  type Read,
} from './rescue-files';
import { tryRescueLock } from './rescue-lock';
import {
  holdOpenLock,
  isAnotherPageOpen,
  isCleared,
  isSet,
  newMarker,
  readMarker,
  removeMarker,
  takeClosedAt,
  takeReplaceMark,
  watchMarker,
  writeMarker,
  type Marker,
} from './rescue-marker';
import { countStart, decideStart, type OtherReason, type StartFacts } from './rescue-start';

const LOCK_WAIT_MS = 10_000;
const TRIES = 5;
const TRY_AGAIN_MS = 200;

export type StartNotice =
  | { kind: 'restored'; time: number; entries: number; lostPhotos: number; leftOut: boolean }
  | { kind: 'other'; time: number; entries: number; reason: OtherReason | null };

export type StartResult =
  | { go: true; notice: StartNotice | null }
  | { go: false; failure: 'database'; error: unknown }
  | { go: false; failure: 'rescue'; broken: boolean; button: boolean };

const GO: StartResult = { go: true, notice: null };

async function untilReadable<T extends { state: string }>(
  read: () => Promise<T>,
  failed = 'unreadable',
): Promise<T> {
  let result = await read();
  for (let i = 1; i < TRIES && result.state === failed; i++) {
    await new Promise((resolve) => setTimeout(resolve, TRY_AGAIN_MS));
    result = await read();
  }
  return result;
}
// 目印があるのに保存領域ごと使えないのは、写しが無いのではなく読めないだけかもしれない。
async function readFolder(marker: Marker | null): Promise<Read<FileSystemDirectoryHandle>> {
  const folder = await openRescueFolder();
  if (folder.state === 'unsupported' || folder.state === 'refused') {
    return { state: marker === null ? 'absent' : 'unreadable' };
  }
  return folder;
}

function databaseFact(probe: Probe, manifest: Manifest | null): StartFacts['database'] {
  if (probe.state !== 'present') {
    return probe.state;
  }
  if (manifest !== null && probe.ledger === manifest.ledger) {
    return 'same';
  }
  return probe.empty ? 'empty' : 'other';
}

function markerFact(marker: Marker | null): Pick<StartFacts, 'marker' | 'marked'> {
  if (isCleared(marker)) {
    return { marker: 'cleared', marked: marker.marked };
  }
  return { marker: marker === null ? 'none' : 'set', marked: false };
}

function otherNotice(manifest: Manifest, reason: OtherReason | null): StartResult {
  const { time, counts } = manifest;
  return { go: true, notice: { kind: 'other', time, entries: counts.journalEntries ?? 0, reason } };
}

async function replaceWith(
  contents: DatabaseContents,
  probe: Probe,
  database: StartFacts['database'],
  replaceMark: string | null,
): Promise<Replacement> {
  if (probe.state !== 'present') {
    return createDatabase(contents);
  }
  return database === 'other'
    ? replaceConfirmedDatabase(probe.version, replaceMark ?? '', contents)
    : replaceEmptyDatabase(probe.version, contents);
}

async function putBack(
  { contents, lostPhotos }: Extract<CopyContents, { state: 'good' }>,
  manifest: Manifest,
  replace: () => Promise<Replacement>,
): Promise<StartResult> {
  const replaced = await replace();
  if (replaced === 'refused') {
    return otherNotice(manifest, null);
  }
  if (replaced !== 'created') {
    return { go: false, failure: 'rescue', broken: false, button: replaced === 'failed' };
  }
  writeMarker(newMarker());
  const { time, counts, leftOut } = manifest;
  return {
    go: true,
    notice: {
      kind: 'restored',
      time,
      entries: counts.journalEntries ?? 0,
      lostPhotos,
      leftOut: leftOut.length > 0,
    },
  };
}

async function finishClear(marker: 'new' | 'remove'): Promise<void> {
  if ((await deleteRescueFolder()) !== 'done') {
    return;
  }
  if (marker === 'new') {
    writeMarker(newMarker());
  } else {
    removeMarker();
  }
}

async function countThisStart(manifest: Manifest, closedAt: number | null): Promise<void> {
  const marker = readMarker();
  if (!isSet(marker)) {
    return;
  }
  const counted = countStart(marker, {
    now: Date.now(),
    closedAt,
    anotherPage: await isAnotherPageOpen(),
    dataHash: manifest.dataHash,
  });
  if (counted.end && (await deleteRescueFolder()) === 'done') {
    removeMarker();
  } else if (counted.marker !== marker) {
    writeMarker(counted.marker);
  }
}

async function act(
  lock: boolean,
  replaceMark: string | null,
  closedAt: number | null,
): Promise<StartResult> {
  // ロックを待つ間にほかのページが変えたかもしれないので、読み直す。
  const marker = readMarker();
  const folder = await untilReadable(() => readFolder(marker));
  const read: ManifestRead =
    folder.state === 'found' ? await untilReadable(() => readManifest(folder.value)) : folder;
  const manifest = read.state === 'found' ? read.value : null;
  let probe = await untilReadable(probeDatabase, 'error');
  if (lock && probe.state === 'shell') {
    probe = (await deleteShell(probe.version))
      ? { state: 'missing' }
      : { state: 'error', error: new Error('IndexedDB') };
  }
  const facts: StartFacts = {
    ...markerFact(marker),
    lock,
    database: databaseFact(probe, manifest),
    copy: manifest !== null ? 'valid' : read.state === 'unreadable' ? 'unreadable' : 'none',
    contents: 'unread',
    replace: replaceMark !== null,
  };
  let action = decideStart(facts);
  let contents: CopyContents | null = null;
  if (action.do === 'read-contents' && manifest !== null && folder.state === 'found') {
    contents = await readCopyContents(folder.value, manifest, untilReadable);
    action = decideStart({ ...facts, contents: contents.state });
  }
  switch (action.do) {
    case 'finish-clear':
      await finishClear(action.marker);
      return GO;
    case 'delete-folder':
      await deleteRescueFolder();
      return GO;
    case 'new-marker':
      writeMarker(newMarker());
      return GO;
    case 'count':
      if (manifest !== null) {
        await countThisStart(manifest, closedAt);
      }
      return GO;
    case 'start-other':
      return manifest === null ? GO : otherNotice(manifest, action.reason);
    case 'database-error':
      return {
        go: false,
        failure: 'database',
        error: probe.state === 'error' ? probe.error : new Error('IndexedDB'),
      };
    case 'rescue-error':
      return { go: false, failure: 'rescue', broken: action.broken, button: action.button };
    case 'put-back':
      if (contents?.state === 'good' && manifest !== null) {
        return putBack(contents, manifest, () =>
          replaceWith(contents.contents, probe, facts.database, replaceMark),
        );
      }
      return GO;
    default:
      return GO;
  }
}

let startNotice: StartNotice | null = null;

export function takeStartNotice(): StartNotice | null {
  const notice = startNotice;
  startNotice = null;
  return notice;
}
// アプリがデータベースを開く前に呼ぶ。目印も写しも無い普通の起動では、何も書かずロックも取らない。
export async function prepareStart(): Promise<StartResult> {
  const replaceMark = takeReplaceMark();
  const closedAt = takeClosedAt();
  const marker = readMarker();
  watchMarker();
  if (marker === null && (await readFolder(marker)).state === 'absent') {
    return GO;
  }
  const locked = await tryRescueLock(LOCK_WAIT_MS, () => act(true, replaceMark, closedAt));
  const result = locked.had ? locked.value : await act(false, replaceMark, closedAt);
  if (readMarker() !== null) {
    holdOpenLock();
  }
  startNotice = result.go ? result.notice : null;
  return result;
}
// 写しを使わずに始めると確かめた後に呼ぶ。
export async function startWithoutCopy(): Promise<void> {
  await tryRescueLock(LOCK_WAIT_MS, async () => {
    let probe = await untilReadable(probeDatabase, 'error');
    if (probe.state === 'shell') {
      if (!(await deleteShell(probe.version))) {
        return;
      }
      probe = { state: 'missing' };
    }
    if ((await deleteRescueFolder()) !== 'done') {
      return;
    }
    if (probe.state === 'missing') {
      removeMarker();
    } else {
      writeMarker(newMarker());
    }
  });
  location.reload();
}
