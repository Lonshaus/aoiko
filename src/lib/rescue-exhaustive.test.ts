// 起動・写し・全データ削除・「写しを使わずに始める」を、本物の関数のまま状態を変えながらたどる。
// どの手順でも止まりうるし、どの手順の間にも別の接続が記帳しうる。
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { prepareStart, startWithoutCopy, type StartResult } from './rescue-boot';
import { clearAllData } from './rescue-clear';
import { newCopySession, writeCopy } from './rescue-copy';
import { checksumOf } from './rescue-database';
import {
  DAY_MS,
  MARKER_KEY,
  REPLACE_KEY,
  connectRaw,
  defineOn,
  deleteLedger,
  done,
  installBrowser,
  openRaw,
  result,
  shortenWaits,
  uninstallBrowser,
  type FakeBrowser,
} from './rescue.test-helper';

vi.mock('../db/db', () => ({
  db: {
    delete: async () => {
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.deleteDatabase('aoiko');
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
      });
    },
    open: async () => {},
  },
}));

const MAX_ENTRIES = 2;
const MAX_DEPTH = 8;
const VERSION = 150;

type Database = null | 'shell' | { ledger: string | null; entries: string[]; bump: number };

interface State {
  marker: string | null;
  files: Record<string, string> | null;
  database: Database;
  replaceMark: string | null;
  // 確かめたときの仕訳。入れ替えで消えてよいのはこれだけ。
  confirmed: string[];
  app: 'off' | 'running' | 'stopped' | 'button';
  damaged: boolean;
  changed: boolean;
  survived: boolean;
  gap: boolean;
  next: number;
  deleted: string[];
  waived: boolean;
}

const INITIAL: State = {
  marker: null,
  files: null,
  database: null,
  replaceMark: null,
  confirmed: [],
  app: 'off',
  damaged: false,
  changed: false,
  survived: false,
  gap: false,
  next: 0,
  deleted: [],
  waived: false,
};

let browser: FakeBrowser;
let steps = 0;
let stopAt = -1;
let insertAt = -1;
let crashed: (() => void) | null = null;
let dead = false;
let bypass = false;
let inserting: Promise<void> = Promise.resolve();
let inserted: string[] = [];
let nextEntry = 0;

const never = () => new Promise<never>(() => {});

function entryRow(id: string) {
  return { id, year: 2026 };
}

async function insertEntry(): Promise<void> {
  const id = `e${nextEntry}`;
  const raw = await openRaw();
  if (raw === null) {
    return;
  }
  try {
    const transaction = raw.transaction('journalEntries', 'readwrite');
    transaction.objectStore('journalEntries').put(entryRow(id));
    await done(transaction);
    inserted.push(id);
  } catch {
    // 閉じさせられた接続や、表の無いデータベースには書けない。
  } finally {
    raw.close();
  }
}
// false を返した後は、ブラウザが止まったものとして何も起こさない。
function step(): boolean {
  if (dead) {
    return false;
  }
  const at = steps++;
  if (at === stopAt) {
    dead = true;
    crashed?.();
    return false;
  }
  if (at === insertAt) {
    bypass = true;
    inserting = insertEntry();
    bypass = false;
  }
  return true;
}

beforeEach(() => {
  browser = installBrowser();
  shortenWaits();
  browser.opfs.gate = async (_operation, path) => {
    // 記録を進めるためのファイルは中身を持たないので、止まる箇所として数えない。
    if (path.startsWith('rescue-pad-')) {
      return;
    }
    if (!step()) {
      return never();
    }
    await inserting;
  };
  for (const name of ['open', 'deleteDatabase'] as const) {
    const real = indexedDB[name].bind(indexedDB) as (...args: unknown[]) => IDBOpenDBRequest;
    vi.spyOn(indexedDB, name).mockImplementation(((...args: unknown[]) =>
      bypass || step() ? real(...args) : {}) as never);
  }
  const real = localStorage;
  const guard =
    (name: 'setItem' | 'removeItem') =>
    (...args: [string, string]) => {
      if (bypass || step()) {
        real[name](...args);
      }
    };
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => real.getItem(key),
    setItem: guard('setItem'),
    removeItem: guard('removeItem'),
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  uninstallBrowser();
  await deleteLedger();
});

async function outside<T>(act: () => Promise<T>): Promise<T> {
  bypass = true;
  try {
    return await act();
  } finally {
    bypass = false;
  }
}

async function createSchema(): Promise<IDBDatabase> {
  const request = indexedDB.open('aoiko', VERSION);
  request.onupgradeneeded = () => {
    request.result.createObjectStore('journalEntries', { keyPath: 'id' });
    request.result.createObjectStore('settings', { keyPath: 'key' });
  };
  return result(request);
}

async function writeDatabase(database: Database): Promise<void> {
  await deleteLedger();
  if (database === null) {
    return;
  }
  if (database === 'shell') {
    (await result(indexedDB.open('aoiko', VERSION + 1))).close();
    return;
  }
  const raw = await createSchema();
  const transaction = raw.transaction(['journalEntries', 'settings'], 'readwrite');
  for (const id of database.entries) {
    transaction.objectStore('journalEntries').put(entryRow(id));
  }
  const settings = transaction.objectStore('settings');
  settings.put({ key: 'bump', value: database.bump });
  if (database.ledger !== null) {
    settings.put({ key: 'rescueLedgerId', value: database.ledger });
  }
  await done(transaction);
  raw.close();
}

async function readDatabase(): Promise<Database> {
  const raw = await openRaw();
  if (raw === null) {
    return null;
  }
  try {
    if (raw.objectStoreNames.length === 0) {
      return 'shell';
    }
    const transaction = raw.transaction(['journalEntries', 'settings']);
    const [entries, settings] = await Promise.all([
      result(transaction.objectStore('journalEntries').getAllKeys()),
      result(transaction.objectStore('settings').getAll()),
    ]);
    const value = (key: string) =>
      (settings as { key: string; value: unknown }[]).find((row) => row.key === key)?.value;
    return {
      ledger: (value('rescueLedgerId') as string | undefined) ?? null,
      entries: entries as string[],
      bump: (value('bump') as number | undefined) ?? 0,
    };
  } finally {
    raw.close();
  }
}

interface Copy {
  id: string;
  ledger: string;
  hash: string;
  entries: string[];
  bump: number;
  good: boolean;
}

const decodeFile = (data: string) => Buffer.from(data, 'base64').toString();

function readCopy(files: State['files']): Copy | null {
  const manifest = files?.['manifest.json'];
  if (files === null || manifest === undefined || manifest === '') {
    return null;
  }
  const { n, id, ledger, dataHash } = JSON.parse(decodeFile(manifest)) as Record<string, string>;
  const data = decodeFile(files[`data-${n}.json`] ?? '');
  const good = data !== '' && !data.startsWith('壊れた');
  const rows = good
    ? data
        .trim()
        .split('\n')
        .slice(1)
        .flatMap((line) => (JSON.parse(line) as { rows: Record<string, unknown>[] }).rows)
    : [];
  return {
    id: id!,
    ledger: ledger!,
    hash: dataHash!,
    entries: rows.filter((row) => row.year === 2026).map((row) => row.id as string),
    bump: (rows.find((row) => row.key === 'bump')?.value as number | undefined) ?? 0,
    good,
  };
}

function parseMarker(raw: string | null) {
  return raw === null
    ? null
    : (JSON.parse(raw) as {
        id?: string;
        starts?: number;
        seen?: string;
        cleared?: true;
        marked?: boolean;
      });
}
// 乱数や時刻は、ほかの値と同じかどうかだけを見る。
function keyOf(state: State): string {
  const copy = readCopy(state.files);
  const marker = parseMarker(state.marker);
  const { database } = state;
  const same = (a: unknown, b: unknown) => (a === undefined || a === null ? 0 : a === b ? 1 : 2);
  return JSON.stringify([
    marker?.cleared === true
      ? ['cleared', marker.marked]
      : marker && [
          Math.min(3, marker.starts!),
          same(marker.seen, copy?.hash),
          same(marker.id, copy?.id),
        ],
    state.files === null ? null : (copy ?? 'none') && [copy?.entries, copy?.bump, copy?.good],
    database === null || database === 'shell'
      ? database
      : [same(database.ledger, copy?.ledger), database.entries, database.bump],
    state.replaceMark !== null && state.confirmed,
    state.app,
    state.damaged,
    state.changed,
    state.survived,
    state.gap,
    state.next,
    state.deleted,
    state.waived,
  ]);
}

function held(state: State): string[] {
  const { database } = state;
  const copy = readCopy(state.files);
  return [
    ...(database !== null && database !== 'shell' ? database.entries : []),
    ...(copy?.good === true ? copy.entries : []),
  ];
}

const isLedger = (database: Database): database is Exclude<Database, null | 'shell'> =>
  database !== null && database !== 'shell';

const isOther = (state: State) => {
  const copy = readCopy(state.files);
  return copy !== null && isLedger(state.database) && state.database.ledger !== copy.ledger;
};

interface Run {
  state: State;
  steps: number;
  value: unknown;
}

async function run(
  before: State,
  act: () => Promise<unknown>,
  { stop = -1, insert = -1 } = {},
): Promise<Run> {
  dead = true;
  browser.locks.releaseAll();
  await outside(async () => {
    browser.opfs.setFiles(before.files);
    await writeDatabase(before.database);
    localStorage.removeItem(MARKER_KEY);
    if (before.marker !== null) {
      const marker = JSON.parse(before.marker) as object;
      const timed =
        'cleared' in marker
          ? marker
          : {
              ...marker,
              since: Date.now() - 8 * DAY_MS,
              ...(before.gap ? { closedAt: Date.now() - 61_000 } : {}),
            };
      localStorage.setItem(MARKER_KEY, JSON.stringify(timed));
    }
    sessionStorage.removeItem(REPLACE_KEY);
    if (before.replaceMark !== null) {
      sessionStorage.setItem(REPLACE_KEY, before.replaceMark);
    }
  });
  steps = 0;
  stopAt = stop;
  insertAt = insert;
  inserted = [];
  inserting = Promise.resolve();
  nextEntry = before.next;
  dead = false;
  let value: unknown = 'crashed';
  await Promise.race([
    new Promise<void>((resolve) => {
      crashed = resolve;
    }),
    act().then((v) => {
      value = v;
    }),
  ]);
  const count = steps;
  dead = true;
  await inserting;
  const marker = localStorage.getItem(MARKER_KEY);
  const files = browser.opfs.rescueFolder() === undefined ? null : browser.opfs.files();
  const replaceMark = sessionStorage.getItem(REPLACE_KEY);
  const database = await outside(readDatabase);
  const state: State = {
    ...before,
    marker,
    files,
    database,
    replaceMark,
    app: 'off',
    next: before.next + inserted.length,
    changed: before.changed || inserted.length > 0,
  };
  if (database === null || (before.database !== null && !isLedger(before.database))) {
    state.damaged = false;
  }
  return { state, steps: count, value };
}

function check(before: State, after: State, allowed: string[], path: string): void {
  const now = new Set(held(after));
  const lost = [...held(before), ...inserted].filter(
    (id) => !now.has(id) && !allowed.includes(id) && !before.deleted.includes(id),
  );
  if (lost.length > 0) {
    throw new Error(`記帳した仕訳が失われた ${lost.join()}\n${path}`);
  }
  if (
    isLedger(after.database) &&
    after.database.entries.some((id) => before.deleted.includes(id))
  ) {
    throw new Error(`消した仕訳が戻った\n${path}`);
  }
}

async function runStart(): Promise<StartResult> {
  return prepareStart();
}

async function openApp(state: State): Promise<State> {
  if (state.database !== null) {
    return state;
  }
  return { ...state, database: { ledger: null, entries: [], bump: 0 } };
}

async function afterStart({ state, value }: Run): Promise<State> {
  if (value === 'crashed') {
    return { ...state, gap: false };
  }
  const started = value as StartResult;
  if (started.go) {
    return { ...(await openApp(state)), app: 'running', gap: false };
  }
  const button = started.failure === 'rescue' && started.button;
  return { ...state, app: button ? 'button' : 'stopped', gap: false };
}

type Procedure = [name: string, act: () => Promise<unknown>];

function clearing(): Promise<unknown> {
  vi.stubGlobal('location', { reload: () => {} });
  return clearAllData({ clearStoredBackups: async () => {}, onfailure: () => {} });
}

function procedures(state: State): Procedure[] {
  switch (state.app) {
    case 'off':
      return [['起動', runStart]];
    case 'running':
      return [
        ['写し', () => writeCopy(newCopySession(), connectRaw)],
        ['全データ削除', clearing],
      ];
    case 'button':
      return [
        [
          '写しを使わずに始める',
          () => {
            vi.stubGlobal('location', { reload: () => {} });
            return startWithoutCopy();
          },
        ],
      ];
    default:
      return [];
  }
}

async function checksumFor(database: Database): Promise<string> {
  return outside(async () => {
    await writeDatabase(database);
    const raw = await connectRaw();
    const sum = await checksumOf(raw.transaction([...raw.objectStoreNames]));
    raw.close();
    return sum;
  });
}

async function events(state: State): Promise<[string, State][]> {
  const list: [string, State][] = [];
  const { database, app, next } = state;
  const marker = parseMarker(state.marker);
  const canAdd = next < MAX_ENTRIES;
  if (app === 'running' && isLedger(database)) {
    if (canAdd) {
      const entries = [...database.entries, `e${next}`];
      list.push([
        '記帳',
        { ...state, database: { ...database, entries }, next: next + 1, changed: true },
      ]);
    }
    const bump = 1 - database.bump;
    list.push(['設定の変更', { ...state, database: { ...database, bump }, changed: true }]);
    const written =
      marker?.cleared === true
        ? { cleared: true, marked: true }
        : { id: marker?.id ?? 'new-marker', since: 1, starts: 0 };
    list.push([
      '満杯で切断',
      { ...state, marker: JSON.stringify(written), damaged: true, survived: false },
    ]);
    if (isOther(state)) {
      const mark = await checksumFor(database);
      list.push([
        '入れ替えを確認',
        { ...state, replaceMark: mark, confirmed: database.entries, app: 'off' },
      ]);
    }
  }
  if (app !== 'off') {
    list.push(['閉じる', { ...state, app: 'off' }]);
    return list;
  }
  if (!state.gap) {
    if (state.damaged && state.changed && isLedger(database)) {
      list.push([
        '保存領域が閉じて帳簿が消える',
        { ...state, database: null, damaged: false, gap: true },
      ]);
      if (!state.survived) {
        list.push(['保存領域が閉じても帳簿は残る', { ...state, survived: true, gap: true }]);
      }
    } else {
      list.push(['保存領域が閉じる', { ...state, gap: true }]);
    }
  }
  if (database === null) {
    const created = { ledger: null, entries: [], bump: 0 };
    list.push(['以前のバージョンが作る', { ...state, database: created, changed: true }]);
  } else if (isLedger(database) && database.ledger === null && canAdd) {
    const entries = [...database.entries, `e${next}`];
    list.push([
      '以前のバージョンで記帳',
      { ...state, database: { ...database, entries }, next: next + 1, changed: true },
    ]);
  }
  if (marker !== null && marker.cleared !== true) {
    list.push(['目印が失われる', { ...state, marker: null, waived: true }]);
  }
  const copy = readCopy(state.files);
  if (copy?.good === true) {
    const files = Object.fromEntries(
      Object.entries(state.files!).map(([name, data]) => [
        name,
        name.startsWith('data-') ? Buffer.from('壊れた').toString('base64') : data,
      ]),
    );
    list.push(['データのファイルが壊れる', { ...state, files }]);
  }
  return list;
}
// 途中で止めも割り込みもしなければ、何度か始めるうちに必ず使えるようになる。
async function startsAgain(state: State, path: string): Promise<void> {
  let current: State = { ...state, app: 'off' };
  for (let i = 0; i < 4; i++) {
    current = await afterStart(await run(current, runStart));
    if (current.app === 'running') {
      await protects(state, current, path);
      return;
    }
    if (current.app === 'button') {
      current = (await run(current, procedures(current)[0]![1])).state;
    }
  }
  throw new Error(`始められない\n${path}`);
}
// 失われるおそれのある帳簿は、始めて写しを取れば、いまの中身の写しを持つ。
async function protects(before: State, running: State, path: string): Promise<void> {
  const atRisk =
    before.damaged && !before.waived && isLedger(before.database) && before.database.entries.length;
  if (!atRisk || isOther(running)) {
    return;
  }
  const { state } = await run(running, () => writeCopy(newCopySession(), connectRaw));
  const copy = readCopy(state.files);
  const entries = isLedger(state.database) ? state.database.entries : [];
  if (copy?.good !== true || JSON.stringify(copy.entries) !== JSON.stringify(entries)) {
    throw new Error(`写しの無い帳簿が残った\n${path}`);
  }
}

test('止まっても割り込まれても、記帳した仕訳は失われず、消したものは戻らず、必ず始められる', async () => {
  const seen = new Set([keyOf(INITIAL)]);
  let frontier: { state: State; path: string }[] = [{ state: INITIAL, path: '' }];
  let runs = 0;
  for (let depth = 0; depth < MAX_DEPTH; depth++) {
    const following: typeof frontier = [];
    const visit = (state: State, path: string) => {
      const key = keyOf(state);
      if (!seen.has(key)) {
        seen.add(key);
        following.push({ state, path });
      }
    };
    for (const { state, path } of frontier) {
      await startsAgain(state, path);
      for (const [name, next] of await events(state)) {
        visit(next, `${path}\n${name}`);
      }
      for (const [name, act] of procedures(state)) {
        const isClear = name === '全データ削除';
        const starting = name === '起動';
        const wasClearing = parseMarker(state.marker)?.cleared === true;
        const allowed = [
          ...(starting && state.replaceMark !== null ? state.confirmed : []),
          // 全データ削除を確かめた後なので、写しにだけ残っていた分は消えてよい。
          ...(starting && wasClearing ? (readCopy(state.files)?.entries ?? []) : []),
        ];
        const erased = [...held(state), ...state.deleted];
        const give = async (options: { stop?: number; insert?: number }, label: string) => {
          const done = await run(state, act, options);
          runs++;
          const cleared = isClear && done.value === true;
          const dropped =
            name === '写しを使わずに始める' || isClear ? [...erased, ...inserted] : allowed;
          const after = starting
            ? await afterStart(done)
            : { ...done.state, app: name === '写し' ? ('running' as const) : ('off' as const) };
          if (cleared) {
            after.deleted = [...new Set([...state.deleted, ...erased, ...inserted])];
          }
          const where = `${path}\n${name}（${label}）`;
          check(state, after, dropped, where);
          visit(after, where);
          return done.steps;
        };
        const total = await give({}, '最後まで');
        for (let at = 0; at < total; at++) {
          await give({ stop: at }, `${at} で停止`);
          if (state.next < MAX_ENTRIES) {
            await give({ insert: at }, `${at} で割り込み`);
          }
        }
      }
    }
    frontier = following;
  }
  // 途中でたどれなくなっていないこと。
  expect(seen.size).toBeGreaterThan(1000);
  expect(runs).toBeGreaterThan(10_000);
}, 600_000);
