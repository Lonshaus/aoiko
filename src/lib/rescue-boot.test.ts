import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { db } from '../db/db';
import type { StartResult } from './rescue-boot';
import { newCopySession } from './rescue-copy';
import {
  DAY_MS,
  REPLACE_KEY,
  SET_MARKER,
  createLedger,
  createShell,
  deleteLedger,
  dump,
  entry,
  entryIds,
  installBrowser,
  marker,
  notReadable,
  openPage,
  openRaw,
  putRaw,
  setMarker,
  setting,
  shortenWaits,
  takeCopy,
  uninstallBrowser,
  type FakeBrowser,
  type FileOperation,
  type Page,
} from './rescue.test-helper';

let browser: FakeBrowser;
let page: Page | null = null;

const photo = (...bytes: number[]) => new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' });
const OK: StartResult = { go: true, notice: null };

beforeEach(async () => {
  browser = installBrowser();
  shortenWaits();
  setMarker(SET_MARKER);
  await createLedger({
    journalEntries: [entry('e1'), entry('e2')],
    attachments: [{ id: 'a1', entryId: 'e1', blob: photo(1, 2) }],
  });
  await takeCopy();
});

afterEach(async () => {
  page?.close();
  page = null;
  vi.restoreAllMocks();
  uninstallBrowser();
  await deleteLedger();
});

async function start(): Promise<StartResult> {
  page?.close();
  browser.locks.releaseAll();
  page = openPage();
  return (await import('./rescue-boot')).prepareStart();
}

async function checksum(): Promise<string> {
  const { checksumOf } = await import('./rescue-database');
  const raw = (await openRaw())!;
  const sum = await checksumOf(raw.transaction([...raw.objectStoreNames]));
  raw.close();
  return sum;
}

type DatabaseState = 'missing' | 'shell' | 'empty' | 'same' | 'other';

async function becomes(state: DatabaseState): Promise<void> {
  if (state === 'missing') {
    await deleteLedger();
  } else if (state === 'shell') {
    await createShell();
  } else if (state === 'empty') {
    await createLedger();
  } else if (state === 'other') {
    await createLedger({ journalEntries: [entry('other')] });
  }
}

function breakData(): void {
  browser.opfs.rescueFolder()!.files.set('data-1.json', new Uint8Array([1]));
}

function failReading(part: string): void {
  browser.opfs.gate = (operation: FileOperation, path: string) => {
    if (path.includes(part) && ['folder', 'open', 'read'].includes(operation)) {
      throw notReadable();
    }
  };
}

function failDatabase(): void {
  vi.spyOn(indexedDB, 'open').mockImplementation(() => {
    throw new DOMException('壊れた', 'UnknownError');
  });
}

const RESTORED = { kind: 'restored', entries: 2, lostPhotos: 0, leftOut: false };
const OTHER = { kind: 'other', entries: 2, reason: null };

async function expectPutBack(): Promise<void> {
  expect(await entryIds()).toEqual(['e1', 'e2']);
  const [row] = (await dump())!.stores.attachments as { blob: Blob }[];
  expect([...new Uint8Array(await row!.blob.arrayBuffer())]).toEqual([1, 2]);
  expect(row!.blob.type).toBe('image/jpeg');
}

describe('普通の起動（目印も写しも無い）', () => {
  beforeEach(() => {
    setMarker(null);
    browser.opfs.setFiles(null);
  });

  test('何も書かず、ロックも取らず、データベースも開かない', async () => {
    const operations: string[] = [];
    browser.opfs.gate = (operation, path) => {
      operations.push(`${operation} ${path}`);
    };
    const open = vi.spyOn(indexedDB, 'open');
    const request = vi.spyOn(browser.locks, 'request');
    const write = vi.fn();
    const storage = { getItem: () => null, setItem: write, removeItem: write };
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('sessionStorage', storage);
    expect(await start()).toEqual(OK);
    expect(operations).toEqual(['folder rescue']);
    expect(open).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  test.each<[string, () => void]>([
    ['OPFS が無い', () => Object.assign(navigator, { storage: {} })],
    ['OPFS を使わせてもらえない', () => Object.assign(browser.opfs, { refuses: true })],
    ['Web Locks が無い', () => Object.assign(navigator, { locks: undefined })],
    [
      'localStorage と sessionStorage が例外を出す',
      () => {
        const refuse = () => {
          throw new DOMException('x', 'SecurityError');
        };
        const storage = { getItem: refuse, setItem: refuse, removeItem: refuse, clear: () => {} };
        vi.stubGlobal('localStorage', storage);
        vi.stubGlobal('sessionStorage', storage);
      },
    ],
  ])('%s環境でも始まる', async (_name, apply) => {
    apply();
    expect(await start()).toEqual(OK);
    vi.unstubAllGlobals();
  });
});

describe('全データ削除の後', () => {
  test('データベースが無ければ、写しも目印も消す', async () => {
    setMarker({ cleared: true, marked: true });
    await becomes('missing');
    expect(await start()).toEqual(OK);
    expect(browser.opfs.rescueFolder()).toBeUndefined();
    expect(marker()).toBeNull();
    expect(await dump()).toBeNull();
  });

  test('表の無いデータベースは消し、無いものとして扱う', async () => {
    setMarker({ cleared: true, marked: true });
    await becomes('shell');
    expect(await start()).toEqual(OK);
    expect(marker()).toBeNull();
    expect(await dump()).toBeNull();
  });

  test.each([
    [true, { starts: 0 }],
    [false, null],
  ])('帳簿が残っていて、前に目印が %s だったとき', async (marked, expected) => {
    setMarker({ cleared: true, marked });
    expect(await start()).toEqual(OK);
    expect(browser.opfs.rescueFolder()).toBeUndefined();
    expect(await entryIds()).toEqual(['e1', 'e2']);
    if (expected === null) {
      expect(marker()).toBeNull();
    } else {
      expect(marker()).toMatchObject(expected);
    }
  });

  test('データベースがエラーでも、残っているものとして新しい目印を書く', async () => {
    setMarker({ cleared: true, marked: true });
    failDatabase();
    expect(await start()).toEqual(OK);
    expect(marker()).toMatchObject({ starts: 0 });
  });

  test.each<[string, () => void]>([
    [
      'フォルダを消せない',
      () => {
        browser.opfs.gate = (operation) => {
          if (operation === 'remove') {
            throw new DOMException('x', 'NoModificationAllowedError');
          }
        };
      },
    ],
    ['OPFS を使わせてもらえない', () => Object.assign(browser.opfs, { refuses: true })],
  ])('%sなら、削除済みの印を残し、写しは戻さない', async (_name, apply) => {
    setMarker({ cleared: true, marked: true });
    await becomes('missing');
    apply();
    expect(await start()).toEqual(OK);
    expect(marker()).toEqual({ cleared: true, marked: true });
    expect(await dump()).toBeNull();
    browser.opfs.gate = () => {};
    browser.opfs.refuses = false;
    expect(await start()).toEqual(OK);
    expect(browser.opfs.rescueFolder()).toBeUndefined();
    expect(await dump()).toBeNull();
  });
});

describe.each([
  ['目印なし', null],
  ['目印あり', SET_MARKER],
] as const)('%s', (_name, set) => {
  beforeEach(() => {
    setMarker(set);
  });

  test('目録の無いフォルダは、目印が無いときだけ消す', async () => {
    browser.opfs.rescueFolder()!.files.delete('manifest.json');
    expect(await start()).toEqual(OK);
    expect(browser.opfs.rescueFolder() === undefined).toBe(set === null);
    expect(marker()).toEqual(set);
    expect(await entryIds()).toEqual(['e1', 'e2']);
  });

  test('同じ帳簿なら、写しに触れずに始める', async () => {
    const files = browser.opfs.files();
    expect(await start()).toEqual(OK);
    expect(browser.opfs.files()).toEqual(files);
    expect(marker()).toMatchObject({ starts: 0 });
    expect(marker()).toEqual(set ?? { ...marker(), starts: 0 });
  });

  test('データベースがエラーなら、いままでの起動エラーで止まる', async () => {
    const files = browser.opfs.files();
    failDatabase();
    expect(await start()).toMatchObject({ go: false, failure: 'database' });
    expect(browser.opfs.files()).toEqual(files);
    expect(marker()).toEqual(set);
  });

  test.each(['missing', 'empty', 'shell'] as const)('%s なら写しから戻す', async (state) => {
    await becomes(state);
    const files = browser.opfs.files();
    expect(await start()).toEqual({ go: true, notice: { ...RESTORED, time: expect.any(Number) } });
    await expectPutBack();
    expect(browser.opfs.files()).toEqual(files);
    const written = marker() as { id: string };
    expect(written).toEqual({ id: written.id, since: expect.any(Number), starts: 0 });
    expect(written.id).not.toBe('m1');
    expect(await start()).toEqual(OK);
  });

  test.each(['missing', 'empty', 'shell'] as const)(
    '%s で中身が壊れていれば、ボタンのある起動エラーで止まる',
    async (state) => {
      await becomes(state);
      breakData();
      const files = browser.opfs.files();
      expect(await start()).toEqual({ go: false, failure: 'rescue', broken: true, button: true });
      expect(browser.opfs.files()).toEqual(files);
      expect(marker()).toEqual(set);
    },
  );

  test.each(
    (['missing', 'empty', 'shell'] as const).flatMap((state) =>
      ['data-1.json', 'photos'].map((part) => [state, part] as const),
    ),
  )(
    '%s で %s を読めなければ、ボタンの無い起動エラー。読めるようになれば戻す',
    async (state, part) => {
      await becomes(state);
      const files = browser.opfs.files();
      failReading(part);
      expect(await start()).toEqual({ go: false, failure: 'rescue', broken: false, button: false });
      expect(browser.opfs.files()).toEqual(files);
      expect(marker()).toEqual(set);
      browser.opfs.gate = () => {};
      expect(await start()).toMatchObject({ go: true, notice: RESTORED });
      await expectPutBack();
    },
  );

  test('別の帳簿なら、何も変えずに知らせる', async () => {
    await becomes('other');
    const files = browser.opfs.files();
    expect(await start()).toEqual({ go: true, notice: { ...OTHER, time: expect.any(Number) } });
    expect(browser.opfs.files()).toEqual(files);
    expect(await entryIds()).toEqual(['other']);
    expect(marker()).toEqual(set);
  });

  describe.each(['rescue', 'manifest.json'])('%s を読めないとき', (part) => {
    test.each(['missing', 'empty', 'shell', 'same', 'other'] as const)(
      '%s でも始まり、写しも帳簿も変えず、読めるようになれば表のとおりに動く',
      async (state) => {
        await becomes(state);
        const files = browser.opfs.files();
        const before = await dump();
        failReading(part);
        expect(await start()).toEqual(OK);
        expect(await dump()).toEqual(state === 'shell' ? null : before);
        await db.open();
        await db.settings.put(setting('currentYear', 2026) as never);
        db.close();
        if (set !== null) {
          expect(await takeCopy()).toEqual({ state: 'blocked', code: 'unreadable' });
        }
        const settings = (await dump())!.stores.settings as { key: string }[];
        expect(settings.some(({ key }) => key === 'rescueLedgerId')).toBe(state === 'same');
        expect(browser.opfs.files()).toEqual(files);
        browser.opfs.gate = () => {};
        const next = await start();
        if (state === 'same') {
          expect(next).toEqual(OK);
        } else if (state === 'other') {
          expect(next).toMatchObject({ go: true, notice: OTHER });
        } else {
          expect(next).toMatchObject({ go: true, notice: RESTORED });
          await expectPutBack();
        }
      },
    );

    test('その間に記帳された帳簿は、別の帳簿として残す', async () => {
      await becomes('missing');
      failReading(part);
      await start();
      await createLedger({ journalEntries: [entry('meanwhile')] });
      browser.opfs.gate = () => {};
      expect(await start()).toMatchObject({ go: true, notice: OTHER });
      expect(await entryIds()).toEqual(['meanwhile']);
    });
  });

  test.each(['data-1.json', 'photos'])(
    '同じ帳簿で %s を読めなくても始まり、起動は写しを変えない',
    async (part) => {
      const files = browser.opfs.files();
      failReading(part);
      expect(await start()).toEqual(OK);
      expect(browser.opfs.files()).toEqual(files);
    },
  );
});

test('消えた・壊れた写真は空の写真として戻し、件数を知らせる', async () => {
  await putRaw({ attachments: [{ id: 'a2', entryId: 'e2', blob: photo(3) }] });
  await takeCopy();
  const { files } = browser.opfs.rescueFolder()!.folders.get('photos')!;
  const [first, second] = [...files.keys()];
  files.delete(first!);
  files.set(second!, new Uint8Array([9]));
  await becomes('missing');
  expect(await start()).toMatchObject({ go: true, notice: { kind: 'restored', lostPhotos: 2 } });
  const rows = (await dump())!.stores.attachments as { blob: Blob }[];
  expect(rows.map(({ blob }) => [blob.size, blob.type])).toEqual([
    [0, 'image/jpeg'],
    [0, 'image/jpeg'],
  ]);
});

test('写しに入れなかった設定があれば、戻したときに知らせる', async () => {
  await putRaw({ settings: [setting('geminiApiKey', 'k')] });
  await takeCopy();
  await becomes('missing');
  expect(await start()).toMatchObject({ notice: { kind: 'restored', leftOut: true } });
});

describe('ロックを取れないとき', () => {
  async function startWithoutLock(): Promise<StartResult> {
    page?.close();
    browser.locks.releaseAll();
    void browser.locks.request('aoiko-rescue', () => new Promise(() => {}));
    page = openPage();
    return (await import('./rescue-boot')).prepareStart();
  }

  test.each(['missing', 'empty', 'shell'] as const)(
    '%s ならボタンの無い起動エラーで止まり、何も変えない',
    async (state) => {
      await becomes(state);
      const files = browser.opfs.files();
      const before = await dump();
      expect(await startWithoutLock()).toEqual({
        go: false,
        failure: 'rescue',
        broken: false,
        button: false,
      });
      expect(browser.opfs.files()).toEqual(files);
      expect(await dump()).toEqual(before);
      expect(marker()).toEqual(SET_MARKER);
    },
  );

  test('データベースがエラーでも同じ', async () => {
    failDatabase();
    expect(await startWithoutLock()).toMatchObject({ go: false, failure: 'rescue', button: false });
  });

  test.each(['same', 'other'] as const)('%s ならそのまま始める', async (state) => {
    await becomes(state);
    const before = await dump();
    expect(await startWithoutLock()).toEqual(OK);
    expect(await dump()).toEqual(before);
    expect(marker()).toEqual(SET_MARKER);
  });

  test('全データ削除の途中なら、印も写しも変えずに始める', async () => {
    setMarker({ cleared: true, marked: true });
    const files = browser.opfs.files();
    expect(await startWithoutLock()).toEqual(OK);
    expect(marker()).toEqual({ cleared: true, marked: true });
    expect(browser.opfs.files()).toEqual(files);
  });

  test('入れ替えの印があっても、いまの帳簿のまま知らせ、印は消える', async () => {
    await becomes('other');
    sessionStorage.setItem(REPLACE_KEY, await checksum());
    expect(await startWithoutLock()).toMatchObject({
      go: true,
      notice: { ...OTHER, reason: 'unreadable' },
    });
    expect(await entryIds()).toEqual(['other']);
    expect(sessionStorage.getItem(REPLACE_KEY)).toBeNull();
  });
});

describe('写しへの入れ替え', () => {
  beforeEach(async () => {
    await becomes('other');
    sessionStorage.setItem(REPLACE_KEY, await checksum());
  });

  test('確かめたときのままなら入れ替える', async () => {
    expect(await start()).toMatchObject({ go: true, notice: RESTORED });
    await expectPutBack();
    expect(sessionStorage.getItem(REPLACE_KEY)).toBeNull();
  });

  test.each<[string, Record<string, unknown[]>]>([
    ['仕訳が増えた', { journalEntries: [entry('later')] }],
    ['行がその場で変わった', { journalEntries: [{ ...entry('other'), description: '変えた' }] }],
    ['仕訳以外の行が変わった', { personalDeductions: [{ year: 2026, medical: '1' }] }],
    ['写真の大きさが変わった', { attachments: [{ id: 'n', blob: photo(1, 2, 3) }] }],
  ])('%sなら入れ替えず、次の起動でも残っている', async (_name, rows) => {
    await putRaw(rows);
    const before = await dump();
    expect(await start()).toMatchObject({ go: true, notice: OTHER });
    expect(await dump()).toEqual(before);
    expect(sessionStorage.getItem(REPLACE_KEY)).toBeNull();
    await putRaw({ journalEntries: [entry('after')] });
    expect(await start()).toMatchObject({ go: true, notice: OTHER });
    expect(await entryIds()).toContain('after');
  });

  test.each<[string, () => void, string | null]>([
    ['目録を読めない', () => failReading('manifest.json'), null],
    ['データを読めない', () => failReading('data-1.json'), 'unreadable'],
    ['写真を読めない', () => failReading('photos'), 'unreadable'],
    ['データが壊れている', () => breakData(), 'broken'],
  ])('%sなら、いまの帳簿も写しも変えず、次の起動でも同じ', async (_name, apply, reason) => {
    const before = await dump();
    apply();
    const files = browser.opfs.files();
    const notice = reason === null ? null : { ...OTHER, time: expect.any(Number), reason };
    expect(await start()).toEqual({ go: true, notice });
    expect(await dump()).toEqual(before);
    expect(browser.opfs.files()).toEqual(files);
    expect(sessionStorage.getItem(REPLACE_KEY)).toBeNull();
    browser.opfs.gate = () => {};
    expect(await start()).toMatchObject({ go: true, notice: OTHER });
    expect(await dump()).toEqual(before);
  });
});

test('空と確かめた後に別の接続が記帳していれば、消さずに知らせる', async () => {
  await becomes('empty');
  let inserted = false;
  browser.opfs.gate = async (operation, path) => {
    if (!inserted && operation === 'read' && path.includes('data-1.json')) {
      inserted = true;
      await putRaw({ journalEntries: [entry('second')] });
    }
  };
  expect(await start()).toMatchObject({ go: true, notice: OTHER });
  expect(inserted).toBe(true);
  expect(await entryIds()).toEqual(['second']);
});

describe('作り直せなかったとき', () => {
  test.each(['missing', 'empty'] as const)('%s ならボタンのある起動エラー', async (state) => {
    await becomes(state);
    const files = browser.opfs.files();
    vi.spyOn(IDBDatabase.prototype, 'createObjectStore').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    expect(await start()).toEqual({ go: false, failure: 'rescue', broken: false, button: true });
    expect(browser.opfs.files()).toEqual(files);
    vi.restoreAllMocks();
    expect(await start()).toMatchObject({ go: true, notice: RESTORED });
    await expectPutBack();
  });

  test('空にする取引を確定できなくても、次の起動で戻る', async () => {
    await becomes('empty');
    vi.spyOn(IDBDatabase.prototype, 'deleteObjectStore').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    expect(await start()).toEqual({ go: false, failure: 'rescue', broken: false, button: true });
    vi.restoreAllMocks();
    expect(await start()).toMatchObject({ go: true, notice: RESTORED });
    await expectPutBack();
  });

  test('空にする取引が確定できずに中止されても、次の起動までに帳簿が戻る', async () => {
    await becomes('empty');
    const remove = IDBDatabase.prototype.deleteObjectStore;
    let aborted = false;
    vi.spyOn(IDBDatabase.prototype, 'deleteObjectStore').mockImplementation(function (
      this: IDBDatabase,
      name: string,
    ) {
      remove.call(this, name);
      if (this.objectStoreNames.length === 0) {
        const { transactions } = (
          this as unknown as { _rawDatabase: { transactions: IDBTransaction[] } }
        )._rawDatabase;
        queueMicrotask(() => {
          transactions.at(-1)!.abort();
          aborted = true;
        });
      }
    });
    await start();
    expect(aborted).toBe(true);
    vi.restoreAllMocks();
    expect(await start()).toMatchObject({ go: true });
    await expectPutBack();
  });

  test('作る間にほかの接続が先に作っていれば、ボタンの無い起動エラー', async () => {
    await becomes('missing');
    browser.opfs.gate = async (operation, path) => {
      if (operation === 'read' && path.includes('photos/')) {
        browser.opfs.gate = () => {};
        await createLedger();
      }
    };
    expect(await start()).toEqual({ go: false, failure: 'rescue', broken: false, button: false });
    expect(await start()).toMatchObject({ go: true, notice: RESTORED });
  });
});

test('作る間に古いバージョンのデータベースができていれば、触れずにボタンの無い起動エラーで止まる', async () => {
  await becomes('missing');
  browser.opfs.gate = async (operation, path) => {
    if (operation === 'read' && path.includes('photos/')) {
      browser.opfs.gate = () => {};
      await createShell();
    }
  };
  expect(await start()).toEqual({ go: false, failure: 'rescue', broken: false, button: false });
  expect(await dump()).toEqual({ version: 7, stores: {} });
});

test('表が無いと確かめた後に別の接続が表を作って記帳していれば、消さない', async () => {
  await becomes('shell');
  const real = indexedDB.open.bind(indexedDB);
  let filled = false;
  vi.spyOn(indexedDB, 'open').mockImplementation((name, version) => {
    if (version === 8 && !filled) {
      filled = true;
      // 消す側の要求より先に、消して作り直す要求を並べる。
      indexedDB.deleteDatabase(name);
      const request = real(name, 5);
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore('journalEntries', { keyPath: 'id' });
        store.put(entry('second'));
      };
      request.onsuccess = () => request.result.close();
    }
    return version === undefined ? real(name) : real(name, version);
  });
  expect(await start()).toMatchObject({ go: false, failure: 'database' });
  expect(filled).toBe(true);
  vi.restoreAllMocks();
  expect(await entryIds()).toEqual(['second']);
  expect(browser.opfs.manifest()).not.toBeNull();
});

test('古いバージョンのデータベースの写しは、戻した後にアプリが新しくする', async () => {
  await deleteLedger();
  const request = indexedDB.open('aoiko', 130);
  request.onupgradeneeded = () => {
    const entries = request.result.createObjectStore('journalEntries', { keyPath: 'id' });
    entries.createIndex('date', 'date');
    request.result.createObjectStore('settings', { keyPath: 'key' });
  };
  await new Promise<void>((resolve) => {
    request.onsuccess = () => resolve();
  });
  request.result.close();
  await putRaw({ journalEntries: [entry('old')] });
  browser.opfs.setFiles(null);
  await takeCopy();
  await becomes('missing');
  expect(await start()).toMatchObject({ go: true, notice: { kind: 'restored', entries: 1 } });
  expect((await dump())!.version).toBe(130);
  await db.open();
  expect(await db.journalEntries.toArray()).toEqual([entry('old')]);
  expect(await db.pendingItems.count()).toBe(0);
  db.close();
});

describe('写しを使わずに始める', () => {
  async function startWithout(): Promise<void> {
    const reload = vi.fn();
    vi.stubGlobal('location', { reload });
    await (await import('./rescue-boot')).startWithoutCopy();
    expect(reload).toHaveBeenCalledOnce();
  }

  test.each([
    ['missing', false],
    ['shell', false],
    ['empty', true],
  ] as const)('壊れた写しで %s のとき、写しを消して始まる', async (state, marked) => {
    await becomes(state);
    breakData();
    expect(await start()).toMatchObject({ go: false, button: true });
    await startWithout();
    expect(browser.opfs.rescueFolder()).toBeUndefined();
    expect(marker() === null).toBe(!marked);
    expect(await start()).toEqual(OK);
    await db.open();
    await db.journalEntries.put(entry('restored') as never);
    db.close();
    expect(await entryIds()).toEqual(['restored']);
  });

  test('写しを消せなければ、目印も残す', async () => {
    await becomes('missing');
    breakData();
    browser.opfs.gate = (operation) => {
      if (operation === 'remove') {
        throw notReadable();
      }
    };
    await startWithout();
    expect(marker()).toEqual(SET_MARKER);
    expect(browser.opfs.rescueFolder()).toBeDefined();
  });
});

describe('写しの終わり', () => {
  const ago = (ms: number) => Date.now() - ms;
  const hash = () => browser.opfs.manifest()!.dataHash as string;

  async function change(id: string): Promise<void> {
    await putRaw({ journalEntries: [entry(id)] });
    await takeCopy();
  }

  function closedFor(ms: number, days = 8): void {
    const { closedAt: _old, ...rest } = marker() as typeof SET_MARKER & { closedAt?: number };
    setMarker({ ...rest, since: ago(days * DAY_MS), closedAt: ago(ms) });
  }
  // ページを閉じると時刻が書かれるので、閉じた後に狙った時刻へ直す。
  async function restart(ms: number, days?: number): Promise<void> {
    page?.close();
    page = null;
    browser.locks.releaseAll();
    closedFor(ms, days);
    await start();
  }

  test('最初の起動で中身を覚え、変更のあった 3 回の後に終わる', async () => {
    await restart(61_000);
    expect(marker()).toMatchObject({ seen: hash(), starts: 0 });
    for (const [i, id] of ['x', 'y', 'z'].entries()) {
      expect(browser.opfs.rescueFolder()).toBeDefined();
      expect(marker()).toMatchObject({ starts: i });
      await change(id);
      await restart(61_000);
    }
    expect(browser.opfs.rescueFolder()).toBeUndefined();
    expect(marker()).toBeNull();
    expect(await entryIds()).toEqual(['e1', 'e2', 'x', 'y', 'z']);
  });

  test('7 日たつまでは終わらない', async () => {
    await restart(61_000, 1);
    for (const id of ['x', 'y', 'z', 'w']) {
      await change(id);
      await restart(61_000, 6.9);
    }
    expect(marker()).toMatchObject({ starts: 4 });
    expect(browser.opfs.rescueFolder()).toBeDefined();
    await restart(61_000, 7.1);
    expect(marker()).toBeNull();
  });

  test('60 秒たたずに開き直した起動は数えない', async () => {
    await restart(50_000);
    expect(marker()).not.toHaveProperty('seen');
  });

  test('閉じた時刻が無ければ数えない', async () => {
    expect(await start()).toEqual(OK);
    expect(marker()).toEqual(SET_MARKER);
  });

  test('ほかのページが開いていれば数えない', async () => {
    closedFor(61_000);
    page = openPage();
    void browser.locks.request('aoiko-open', { mode: 'shared' }, () => new Promise(() => {}));
    await (await import('./rescue-boot')).prepareStart();
    expect(marker()).not.toHaveProperty('seen');
    expect(marker()).not.toHaveProperty('closedAt');
  });

  test('別の帳簿の写しでは数えない', async () => {
    await becomes('other');
    await restart(61_000);
    expect(marker()).not.toHaveProperty('seen');
  });

  test('目録を読めない起動では数えない', async () => {
    failReading('manifest.json');
    await restart(61_000);
    expect(marker()).not.toHaveProperty('seen');
  });

  test('写しを消せなければ、目印も残して次へ持ち越す', async () => {
    setMarker({ ...SET_MARKER, starts: 3 });
    browser.opfs.gate = (operation) => {
      if (operation === 'remove') {
        throw notReadable();
      }
    };
    await restart(61_000);
    expect(marker()).toMatchObject({ starts: 3 });
    browser.opfs.gate = () => {};
    await restart(61_000);
    expect(marker()).toBeNull();
  });

  test('起動の後は、開いていることを示すロックを持つ', async () => {
    await start();
    expect(browser.locks.isHeld('aoiko-open')).toBe(true);
  });
});

test('同意だけの空の帳簿でも、変更をまたいで 4 回始めて写しが残っているか戻っている', async () => {
  const session = newCopySession();
  await becomes('empty');
  for (let i = 0; i < 4; i++) {
    expect((await start()).go).toBe(true);
    expect(await entryIds()).toEqual(['e1', 'e2']);
    await putRaw({ settings: [setting('currentYear', 2020 + i)] });
    await takeCopy(session.id === null ? session : newCopySession());
    if (i === 1) {
      await becomes('empty');
    }
  }
  expect(browser.opfs.manifest()).not.toBeNull();
});
