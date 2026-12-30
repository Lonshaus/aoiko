import { newId } from './id';
// 帳簿の写しを取る必要があるかの目印。データベース自体が消えることに備えるので、IndexedDB の外に置く。
const MARKER_KEY = 'aoiko:rescue-marker';
const REPLACE_KEY = 'aoiko:rescue-replace';
const OPEN_LOCK = 'aoiko-open';

export interface SetMarker {
  id: string;
  since: number;
  starts: number;
  seen?: string;
  closedAt?: number;
}
export interface ClearedMarker {
  cleared: true;
  marked: boolean;
}
export type Marker = SetMarker | ClearedMarker;

export function isCleared(marker: Marker | null): marker is ClearedMarker {
  return marker !== null && 'cleared' in marker;
}

export function isSet(marker: Marker | null): marker is SetMarker {
  return marker !== null && !('cleared' in marker);
}

function parseMarker(raw: string): Marker | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return null;
  }
  const { cleared, marked, id, since, starts, seen, closedAt } = parsed as Record<string, unknown>;
  if (cleared === true) {
    return { cleared: true, marked: marked === true };
  }
  if (
    typeof id !== 'string' ||
    id === '' ||
    typeof since !== 'number' ||
    !Number.isFinite(since) ||
    typeof starts !== 'number' ||
    !Number.isInteger(starts) ||
    starts < 0
  ) {
    return null;
  }
  const marker: SetMarker = { id, since, starts };
  if (typeof seen === 'string') {
    marker.seen = seen;
  }
  if (typeof closedAt === 'number' && Number.isFinite(closedAt)) {
    marker.closedAt = closedAt;
  }
  return marker;
}

export function readMarker(): Marker | null {
  try {
    const raw = localStorage.getItem(MARKER_KEY);
    return raw === null ? null : parseMarker(raw);
  } catch {
    return null;
  }
}

export function writeMarker(marker: Marker): boolean {
  try {
    localStorage.setItem(MARKER_KEY, JSON.stringify(marker));
    return true;
  } catch {
    return false;
  }
}

export function removeMarker(): void {
  try {
    localStorage.removeItem(MARKER_KEY);
  } catch {
    // 使えない環境では、そもそも目印が無い。
  }
}

export function newMarker(): SetMarker {
  return { id: newId(), since: Date.now(), starts: 0 };
}

const listeners = new Set<() => void>();
// このページかほかのページが目印を書いたときに呼ばれる。
export function onMarker(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function markerAppeared(): void {
  if (!isSet(readMarker())) {
    return;
  }
  holdOpenLock();
  for (const listener of [...listeners]) {
    listener();
  }
}
// ほかのエンジンは別の理由でも接続を閉じるので、帳簿が失われると確かめたエンジンだけを対象にする。
export function noteDatabaseClosed(): void {
  if (!navigator.userAgent.includes('Chrome/')) {
    return;
  }
  const current = readMarker();
  if (isCleared(current)) {
    writeMarker({ cleared: true, marked: true });
    return;
  }
  const { id } = current ?? newMarker();
  writeMarker({ id, since: Date.now(), starts: 0 });
  markerAppeared();
}

function onPageHide(): void {
  const marker = readMarker();
  if (isSet(marker)) {
    writeMarker({ ...marker, closedAt: Date.now() });
  }
}
// 残しておくと、次に閉じた時刻が書かれなかったときに古い時刻で数えてしまう。
export function takeClosedAt(): number | null {
  const marker = readMarker();
  if (!isSet(marker) || marker.closedAt === undefined) {
    return null;
  }
  const { closedAt, ...rest } = marker;
  writeMarker(rest);
  return closedAt;
}

export function watchMarker(): void {
  window.addEventListener('pagehide', onPageHide);
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) {
      takeClosedAt();
    }
  });
  window.addEventListener('storage', (event) => {
    if (event.key === MARKER_KEY || event.key === null) {
      markerAppeared();
    }
  });
}

let openLockHeld = false;
// ページが閉じるまで手放さない。ほかのページは、これでこのページが開いていると分かる。
export function holdOpenLock(): void {
  if (openLockHeld || navigator.locks === undefined) {
    return;
  }
  openLockHeld = true;
  navigator.locks
    .request(OPEN_LOCK, { mode: 'shared' }, () => new Promise<never>(() => {}))
    .catch(() => {
      openLockHeld = false;
    });
}
// 確かめられないときは、開いているものとして扱う。
export async function isAnotherPageOpen(): Promise<boolean> {
  try {
    const { held } = await navigator.locks.query();
    return (held ?? []).some((lock) => lock.name === OPEN_LOCK);
  } catch {
    return true;
  }
}
// 写しに入れ替えると確かめた時点の、帳簿の中身のチェックサム。
export function writeReplaceMark(checksum: string): void {
  try {
    sessionStorage.setItem(REPLACE_KEY, checksum);
  } catch {
    // 渡せなければ入れ替わらず、いまの帳簿のまま開く。
  }
}

export function takeReplaceMark(): string | null {
  try {
    const mark = sessionStorage.getItem(REPLACE_KEY);
    if (mark !== null) {
      sessionStorage.removeItem(REPLACE_KEY);
    }
    return mark;
  } catch {
    return null;
  }
}
