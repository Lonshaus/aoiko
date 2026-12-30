import type { SetMarker } from './rescue-marker';
// 起動のときに何をするかを、集めた事実だけから決める。ほかの場所では判断しない。
export interface StartFacts {
  marker: 'none' | 'set' | 'cleared';
  // cleared の前に目印があったか。
  marked: boolean;
  lock: boolean;
  database: 'missing' | 'shell' | 'same' | 'empty' | 'other' | 'error';
  copy: 'none' | 'unreadable' | 'valid';
  contents: 'unread' | 'good' | 'broken' | 'unreadable';
  replace: boolean;
}

export type OtherReason = 'broken' | 'unreadable';

export type StartAction =
  | { do: 'start' }
  | { do: 'start-other'; reason: OtherReason | null }
  // 中身の状態を確かめてから、もう一度決める。
  | { do: 'read-contents' }
  | { do: 'finish-clear'; marker: 'new' | 'remove' }
  | { do: 'delete-folder' }
  | { do: 'new-marker' }
  // 数えられる起動かを見て、目印と写しを終わらせるかを決める。
  | { do: 'count' }
  | { do: 'put-back' }
  | { do: 'database-error' }
  | { do: 'rescue-error'; broken: boolean; button: boolean };

const START: StartAction = { do: 'start' };

function decideWithoutLock({ marker, database, copy, replace }: StartFacts): StartAction {
  if (marker !== 'cleared' && copy === 'valid') {
    if (database !== 'same' && database !== 'other') {
      return { do: 'rescue-error', broken: false, button: false };
    }
    if (replace && database === 'other') {
      return { do: 'start-other', reason: 'unreadable' };
    }
  }
  return START;
}

function decidePutBack(contents: StartFacts['contents']): StartAction {
  switch (contents) {
    case 'unread':
      return { do: 'read-contents' };
    case 'good':
      return { do: 'put-back' };
    case 'broken':
      return { do: 'rescue-error', broken: true, button: true };
    case 'unreadable':
      return { do: 'rescue-error', broken: false, button: false };
  }
}

function decideReplace(contents: StartFacts['contents']): StartAction {
  if (contents === 'broken' || contents === 'unreadable') {
    return { do: 'start-other', reason: contents };
  }
  return contents === 'good' ? { do: 'put-back' } : { do: 'read-contents' };
}

export function decideStart(facts: StartFacts): StartAction {
  const { marker, marked, lock, database, copy, contents, replace } = facts;
  if (!lock) {
    return decideWithoutLock(facts);
  }
  if (marker === 'cleared') {
    return { do: 'finish-clear', marker: marked && database !== 'missing' ? 'new' : 'remove' };
  }
  if (copy === 'none') {
    return marker === 'none' ? { do: 'delete-folder' } : START;
  }
  if (copy === 'unreadable') {
    return START;
  }
  switch (database) {
    case 'same':
      return { do: marker === 'none' ? 'new-marker' : 'count' };
    case 'error':
      return { do: 'database-error' };
    case 'other':
      return replace ? decideReplace(contents) : { do: 'start-other', reason: null };
    // ロックがあれば、表の無いデータベースは先に消してある。消せなかったものは 'error' で届く。
    case 'missing':
    case 'shell':
    case 'empty':
      return decidePutBack(contents);
  }
}

const CLOSED_FOR_MS = 60_000;
const STARTS_TO_END = 3;
const DAYS_TO_END_MS = 7 * 24 * 60 * 60 * 1000;

export interface CountFacts {
  now: number;
  closedAt: number | null;
  anotherPage: boolean;
  dataHash: string;
}
// ブラウザが保存領域を閉じたはずの起動だけを、帳簿に変更があったときに 1 回と数える。
export function countStart(
  marker: SetMarker,
  { now, closedAt, anotherPage, dataHash }: CountFacts,
): { marker: SetMarker; end: boolean } {
  if (anotherPage || closedAt === null || now - closedAt < CLOSED_FOR_MS) {
    return { marker, end: false };
  }
  const changed = marker.seen !== undefined && marker.seen !== dataHash;
  const counted = {
    ...marker,
    seen: dataHash,
    starts: marker.starts + (changed ? 1 : 0),
  };
  const end = counted.starts >= STARTS_TO_END && now - counted.since >= DAYS_TO_END_MS;
  return { marker: counted, end };
}
