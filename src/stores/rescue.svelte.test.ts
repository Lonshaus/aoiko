// 画面を開いたままのページが写しを取り始め、取り続け、やめること。ページごとにモジュールを読み直す。
import { forceCloseDatabase } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  MARKER_KEY,
  REPLACE_KEY,
  SET_MARKER,
  createLedger,
  deleteLedger,
  dump,
  entry,
  entryIds,
  installBrowser,
  marker,
  openPage,
  putRaw,
  setMarker,
  setting,
  takeCopy,
  uninstallBrowser,
  until,
  type FakeBrowser,
  type Page,
} from '../lib/rescue.test-helper';

vi.setConfig({ testTimeout: 30_000 });

let browser: FakeBrowser;
let pages: { page: Page; stop: () => void }[] = [];

beforeEach(async () => {
  browser = installBrowser();
  await createLedger({ journalEntries: [entry('e1')] });
});

afterEach(async () => {
  vi.useRealTimers();
  for (const { page, stop } of pages) {
    stop();
    page.close();
  }
  pages = [];
  vi.restoreAllMocks();
  uninstallBrowser();
  localStorage.removeItem(MARK_KEY);
  await deleteLedger();
});

async function open(beforeCopies = () => {}) {
  const page = openPage();
  const { prepareStart } = await import('../lib/rescue-boot');
  const { db } = await import('../db/db');
  const { rescue } = await import('./rescue.svelte');
  const start = await prepareStart();
  await db.open();
  beforeCopies();
  rescue.start();
  pages.push({
    page,
    stop: () => {
      (rescue as unknown as { writer: { stop: () => void } | null }).writer?.stop();
      db.close();
    },
  });
  return { db, rescue, start };
}

const n = () => (browser.opfs.manifest()?.n as number | undefined) ?? 0;
const copied = () => browser.opfs.manifest()?.counts as Record<string, number> | undefined;
const MARK_KEY = 'aoiko:ledger-exists';
const mark = () => localStorage.getItem(MARK_KEY);
// 最初の件数が届くまで待つ。
const settled = () => new Promise((resolve) => setTimeout(resolve, 100));
const markerEvent = () =>
  window.dispatchEvent(new StorageEvent('storage', { key: MARKER_KEY, newValue: 'x' }));

describe('開いているページが写しを取り始める', () => {
  test('目印が無ければ何もしない', async () => {
    const { rescue } = await open();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(rescue.copying).toBe('none');
    expect(browser.opfs.rescueFolder()).toBeUndefined();
    expect(browser.locks.isHeld('aoiko-open')).toBe(false);
  });

  test('自分の接続をブラウザが閉じたら、再読み込みなしで写す', async () => {
    const { db, rescue } = await open();
    forceCloseDatabase(db.backendDB() as never);
    await until(() => rescue.copying === 'active');
    expect(copied()).toMatchObject({ journalEntries: 1 });
    expect(browser.opfs.manifest()!.id).toBe((marker() as { id: string }).id);
    expect(browser.locks.isHeld('aoiko-open')).toBe(true);
  });

  test('ブラウザが接続を閉じてから 2 秒は、ページが隠れても保存領域に触れない', async () => {
    const { db, rescue } = await open();
    const touched = vi.spyOn(navigator.storage, 'getDirectory');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    forceCloseDatabase(db.backendDB() as never);
    await vi.advanceTimersByTimeAsync(1000);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(990);
    expect(touched).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    await until(() => rescue.copying === 'active');
  });

  test('満杯の間に開けなくても、空きができればアプリは再読み込みなしで記帳でき、写しも取る', async () => {
    const { db, rescue } = await open();
    await settled();
    const spy = vi.spyOn(indexedDB, 'open').mockImplementation(() => {
      throw new DOMException('full', 'UnknownError');
    });
    forceCloseDatabase(db.backendDB() as never);
    await until(() => rescue.copying === 'blocked');
    spy.mockRestore();
    await db.journalEntries.put(entry('e2') as never);
    await until(() => rescue.copying === 'active');
    expect(copied()).toMatchObject({ journalEntries: 2 });
  });

  test('一度開けた接続は、写しの後も閉じずに使い続ける', async () => {
    setMarker(SET_MARKER);
    const opened = vi.spyOn(indexedDB, 'open');
    const { db, rescue } = await open();
    await until(() => rescue.copying === 'active');
    const before = opened.mock.calls.length;
    await db.journalEntries.put(entry('e2') as never);
    await until(() => n() === 2);
    expect(opened).toHaveBeenCalledTimes(before);
  });

  test('アプリの接続が無い間に、写しの接続をブラウザが閉じても、目印を数え直す', async () => {
    setMarker({ ...SET_MARKER, starts: 2, seen: 'x' });
    const { db, rescue } = await open();
    await until(() => rescue.copying === 'active');
    const { writer } = rescue as unknown as { writer: { connection: IDBDatabase | null } };
    db.close();
    forceCloseDatabase(writer.connection as never);
    await until(() => writer.connection === null);
    const after = marker() as { since: number };
    expect(after).toEqual({ id: 'm1', since: after.since, starts: 0 });
    expect(after.since).toBeGreaterThan(SET_MARKER.since);
  });

  test('ほかのページが目印を書いたら写し、開いているページとして数えられる', async () => {
    const { rescue } = await open();
    setMarker(SET_MARKER);
    markerEvent();
    await until(() => rescue.copying === 'active');
    expect(n()).toBe(1);
    expect(browser.locks.isHeld('aoiko-open')).toBe(true);
    setMarker({ ...SET_MARKER, closedAt: Date.now() - 61_000 });
    await open();
    expect(marker()).not.toHaveProperty('seen');
  });

  test('最初の写しに失敗しても、次の変更でやり直す', async () => {
    setMarker(SET_MARKER);
    browser.opfs.gate = (operation) => {
      if (operation === 'write') {
        throw new DOMException('full', 'QuotaExceededError');
      }
    };
    const { db, rescue } = await open();
    await until(() => rescue.copying === 'blocked');
    expect(n()).toBe(0);
    browser.opfs.gate = () => {};
    await db.journalEntries.put(entry('e2') as never);
    await until(() => rescue.copying === 'active');
    expect(copied()).toMatchObject({ journalEntries: 2 });
  });

  test.each<[string, () => void]>([
    ['が無ければ', () => Object.assign(navigator, { locks: undefined })],
    [
      'を使わせてもらえなければ',
      () => {
        browser.locks.request = async () => {
          throw new DOMException('x', 'SecurityError');
        };
      },
    ],
  ])('Web Locks %s、写せないことを知らせ、残っているファイルにも触れない', async (_name, apply) => {
    setMarker(SET_MARKER);
    browser.opfs.setFiles({ 'data-1.json.crswap': 'AAAA' });
    apply();
    const { rescue } = await open();
    await until(() => rescue.copying === 'blocked');
    expect(browser.opfs.files()).toEqual({ 'data-1.json.crswap': 'AAAA' });
  });
});

describe('写しを取る間隔', () => {
  async function openCopying() {
    setMarker(SET_MARKER);
    const opened = await open();
    await until(() => opened.rescue.copying === 'active');
    // 最初の写しで付けた帳簿の印や起動の後始末が落ち着いてから数える。
    const base = n();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    return { ...opened, base };
  }

  test('変更が 0.1 秒途切れてから写す', async () => {
    const { db, base } = await openCopying();
    await db.journalEntries.put(entry('e2') as never);
    await vi.advanceTimersByTimeAsync(99);
    expect(n()).toBe(base);
    await vi.advanceTimersByTimeAsync(1);
    await until(() => n() === base + 1);
    expect(copied()).toMatchObject({ journalEntries: 2 });
  });

  test('変更が続いても、5 秒のうちに写す', async () => {
    const { db, base } = await openCopying();
    for (let i = 0; i < 55; i++) {
      await db.journalEntries.put(entry(`n${i}`) as never);
      await vi.advanceTimersByTimeAsync(90);
      expect(n()).toBe(base);
    }
    await db.journalEntries.put(entry('n55') as never);
    await vi.advanceTimersByTimeAsync(50);
    await until(() => n() === base + 1);
  });

  test('ページが隠れたらすぐに写す', async () => {
    const { base } = await openCopying();
    await putRaw({ journalEntries: [entry('hidden')] });
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    await until(() => n() === base + 1);
    expect(copied()).toMatchObject({ journalEntries: 2 });
  });

  test('写している間の変更は、その後の写しに入る', async () => {
    const { db, base } = await openCopying();
    let release = () => {};
    browser.opfs.gate = (operation) =>
      operation === 'write' ? new Promise((resolve) => (release = resolve)) : undefined;
    await db.journalEntries.put(entry('e2') as never);
    await vi.advanceTimersByTimeAsync(1000);
    const held = release;
    await until(() => release !== held);
    await db.journalEntries.put(entry('e3') as never);
    browser.opfs.gate = () => {};
    release();
    await until(() => n() === base + 1);
    expect(copied()).toMatchObject({ journalEntries: 2 });
    await until(async () => {
      await vi.advanceTimersByTimeAsync(1000);
      return n() === base + 2;
    });
    expect(copied()).toMatchObject({ journalEntries: 3 });
  });
});

test('ほかのタブの変更も写す', async () => {
  setMarker(SET_MARKER);
  const first = await open();
  await until(() => first.rescue.copying === 'active');
  const second = await open();
  (second.rescue as unknown as { writer: { stop: () => void } }).writer.stop();
  const before = n();
  await second.db.journalEntries.put(entry('other-tab') as never);
  await until(() => n() > before && copied()?.journalEntries === 2);
});

test('同じ id で差し替えた写真も、中身を読み直して写す', async () => {
  const photo = (byte: number) => new Blob([new Uint8Array([byte])], { type: 'image/png' });
  await putRaw({ attachments: [{ id: 'a', entryId: 'e1', blob: photo(1) }] });
  setMarker(SET_MARKER);
  const { db } = await open();
  await until(() => n() === 1);
  const before = browser.opfs.manifest()!.photos;
  await db.attachments.put({ id: 'a', entryId: 'e1', blob: photo(2) } as never);
  await until(() => n() === 2);
  expect(browser.opfs.manifest()!.photos).not.toEqual(before);
  const stored = () =>
    Object.keys(browser.opfs.files()).filter((name) => name.startsWith('photos'));
  await until(() => stored().length === 1);
});

test('読めない写真が増えたら枚数を持ち、閉じた知らせをもう一度出す', async () => {
  setMarker(SET_MARKER);
  const { db, rescue } = await open();
  await until(() => rescue.copying === 'active');
  await settled();
  expect(rescue.unreadPhotos).toBe(0);
  rescue.activeClosed = true;
  const read = Blob.prototype.arrayBuffer;
  vi.spyOn(Blob.prototype, 'arrayBuffer').mockImplementation(function (this: Blob) {
    return this.size === 3
      ? Promise.reject(new DOMException('x', 'NotReadableError'))
      : read.call(this);
  });
  await db.attachments.put({
    id: 'a',
    entryId: 'e1',
    blob: new Blob([new Uint8Array(3)]),
  } as never);
  await until(() => rescue.unreadPhotos === 1);
  expect(rescue.activeClosed).toBe(false);

  rescue.activeClosed = true;
  const taken = n();
  await db.journalEntries.put(entry('e2') as never);
  await until(() => n() > taken);
  await settled();
  expect(rescue.activeClosed).toBe(true);
});

describe('別の帳簿の写しが残っているとき', () => {
  beforeEach(async () => {
    setMarker(SET_MARKER);
    await takeCopy();
    await createLedger({ journalEntries: [entry('now'), entry('now2')] });
  });

  test('知らせるだけで、いまの帳簿は写さない', async () => {
    const files = browser.opfs.files();
    const { db, rescue } = await open();
    expect(rescue.other).toMatchObject({ entries: 1, reason: null });
    await db.journalEntries.put(entry('more') as never);
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(browser.opfs.files()).toEqual(files);
    expect(rescue.copying).toBe('none');
    expect(rescue.other).not.toBeNull();
  });

  test('写しを削除すると、いまの帳簿を写し始める', async () => {
    const { rescue } = await open();
    expect(await rescue.deleteOther()).toBe(true);
    expect(rescue.other).toBeNull();
    await until(() => rescue.copying === 'active');
    expect(copied()).toMatchObject({ journalEntries: 2 });
  });

  test('目印が無ければ、写しを削除しても写し始めない', async () => {
    setMarker(null);
    const { rescue } = await open();
    expect(await rescue.deleteOther()).toBe(true);
    expect(browser.opfs.rescueFolder()).toBeUndefined();
    expect(rescue.copying).toBe('none');
  });

  test('通知を出した後に別のタブがいまの帳簿を写していたら、消さない', async () => {
    const { rescue } = await open();
    browser.opfs.setFiles(null);
    await takeCopy();
    const files = browser.opfs.files();
    expect(await rescue.deleteOther()).toBe(true);
    expect(browser.opfs.files()['manifest.json']).toBeDefined();
    expect(Object.keys(browser.opfs.files())).toContain(Object.keys(files)[0]);
  });

  test('消せなければ、通知も写しも残す', async () => {
    const { rescue } = await open();
    browser.opfs.gate = (operation) => {
      if (operation === 'remove') {
        throw new DOMException('x', 'NoModificationAllowedError');
      }
    };
    expect(await rescue.deleteOther()).toBe(false);
    expect(rescue.other).not.toBeNull();
    expect(browser.opfs.manifest()).not.toBeNull();
  });

  test('入れ替えの印は、確認の後の再読み込みでページが消えるときだけ書く', async () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    const { rescue } = await open();
    await rescue.replaceWithCopy();
    expect(reload).toHaveBeenCalledOnce();
    expect(sessionStorage.getItem(REPLACE_KEY)).toBeNull();
    window.dispatchEvent(new Event('pagehide'));
    expect(sessionStorage.getItem(REPLACE_KEY)).toBeTypeOf('string');
  });

  test('ページに残ると選ばれたら、後の再読み込みでも印を書かない', async () => {
    vi.stubGlobal('location', { ...window.location, reload: () => {} });
    const { rescue } = await open();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await rescue.replaceWithCopy();
    await vi.advanceTimersByTimeAsync(3000);
    vi.useRealTimers();
    window.dispatchEvent(new Event('pagehide'));
    expect(sessionStorage.getItem(REPLACE_KEY)).toBeNull();
    expect(await entryIds()).toEqual(['now', 'now2']);
  });

  test('確認から再読み込みまで通しで入れ替わる', async () => {
    vi.stubGlobal('location', { ...window.location, reload: () => {} });
    const { rescue, db } = await open();
    await rescue.replaceWithCopy();
    db.close();
    pages.pop()!.page.close();
    const { start, rescue: next } = await open();
    expect(start).toMatchObject({ go: true, notice: { kind: 'restored' } });
    expect(next.restored).toMatchObject({ entries: 1 });
    expect(await entryIds()).toEqual(['e1']);
  });
});

describe('2 つのページ', () => {
  test('写しの途中で別のページが全データを消して始め直しても、写しも帳簿も残らない', async () => {
    setMarker(SET_MARKER);
    let total = 0;
    // 記録を進めるためのファイルは中身を持たないので、止める箇所として数えない。
    const counts = (path: string) => !path.startsWith('rescue-pad-');
    browser.opfs.gate = (_operation, path) => {
      total += counts(path) ? 1 : 0;
    };
    await takeCopy();
    expect(total).toBeGreaterThan(5);
    for (let at = 0; at < total; at++) {
      browser.opfs.gate = () => {};
      browser.opfs.setFiles(null);
      browser.locks.releaseAll();
      setMarker(SET_MARKER);
      await createLedger({ journalEntries: [entry('e1')] });
      let step = 0;
      let release = () => {};
      let pause = () => {};
      const paused = new Promise<void>((resolve) => {
        pause = resolve;
      });
      const writer = await open(() => {
        browser.opfs.gate = (_operation, path) => {
          if (counts(path) && step++ === at) {
            pause();
            return new Promise((go) => (release = go));
          }
        };
      });
      await paused;
      vi.stubGlobal('location', { ...window.location, reload: () => {} });
      const clearer = openPage();
      const { clearAllData } = await import('../lib/rescue-clear');
      const cleared = clearAllData({ clearStoredBackups: async () => {}, onfailure: () => {} });
      await new Promise((resolve) => setImmediate(resolve));
      release();
      expect(await cleared).toBe(true);
      clearer.close();
      browser.locks.releaseAll();
      const restarted = openPage();
      const { prepareStart } = await import('../lib/rescue-boot');
      expect(await prepareStart()).toEqual({ go: true, notice: null });
      document.dispatchEvent(new Event('visibilitychange'));
      await new Promise((resolve) => setTimeout(resolve, 5));
      restarted.close();
      expect(browser.opfs.rescueFolder()).toBeUndefined();
      expect(marker()).toBeNull();
      expect(await dump()).toBeNull();
      writer.db.close();
      pages.pop()!.stop();
    }
  });

  test('書いている途中のファイルは、別のページの写しに消されない', async () => {
    setMarker(SET_MARKER);
    let release = () => {};
    const paused = new Promise<void>((resolve) => {
      browser.opfs.gate = (operation) => {
        if (operation === 'commit') {
          resolve();
          return new Promise((go) => (release = go));
        }
      };
    });
    await open();
    await paused;
    browser.opfs.gate = () => {};
    setMarker(null);
    await open(() => setMarker(SET_MARKER));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(Object.keys(browser.opfs.files())).toContain('data-1.json.crswap');
    expect(n()).toBe(0);
    release();
    await until(() => n() === 2);
    await until(() => Object.keys(browser.opfs.files()).length === 2);
  });

  test('2 つのページの写しは混ざらない', async () => {
    setMarker(SET_MARKER);
    const commits: string[] = [];
    browser.opfs.gate = async (operation, path) => {
      if (operation === 'commit') {
        commits.push(path.replace('rescue/', ''));
      }
      await new Promise((resolve) => setImmediate(resolve));
    };
    await open();
    await open();
    await until(() => n() === 2);
    expect(commits.slice(0, 4)).toEqual([
      'data-1.json',
      'manifest.json',
      'data-2.json',
      'manifest.json',
    ]);
    await until(() => Object.keys(browser.opfs.files()).length === 2);
    expect(Object.keys(browser.opfs.files()).sort()).toEqual(['data-2.json', 'manifest.json']);
  });
});

describe('帳簿が消えたことの通知', () => {
  test('仕訳があれば印を付ける（このバージョンに更新した利用者も同じ）', async () => {
    const { rescue } = await open();
    await until(() => mark() === '1');
    expect(rescue.lost).toBe(false);
  });

  test('新しい利用者には何も知らせず、最初の仕訳で印が付く', async () => {
    await createLedger();
    const { db, rescue } = await open();
    await settled();
    expect(rescue.lost).toBe(false);
    expect(mark()).toBeNull();
    await db.journalEntries.put(entry('e2') as never);
    await until(() => mark() === '1');
    expect(rescue.lost).toBe(false);
  });

  test('印があるのに仕訳が無ければ知らせ、閉じるまで次の起動でも知らせる', async () => {
    localStorage.setItem(MARK_KEY, '1');
    await createLedger();
    const first = await open();
    await until(() => first.rescue.lost);
    const second = await open();
    await until(() => second.rescue.lost);
    second.rescue.closeLost();
    expect(second.rescue.lost).toBe(false);
    expect(mark()).toBeNull();
    await settled();
    expect(second.rescue.lost).toBe(false);
    const third = await open();
    await settled();
    expect(third.rescue.lost).toBe(false);
  });

  test('閉じる前に記帳していたら、閉じたときに印を付け直す', async () => {
    localStorage.setItem(MARK_KEY, '1');
    await createLedger();
    const { db, rescue } = await open();
    await until(() => rescue.lost);
    await db.journalEntries.put(entry('e2') as never);
    await settled();
    expect(rescue.lost).toBe(true);
    rescue.closeLost();
    await until(() => mark() === '1');
    expect(rescue.lost).toBe(false);
  });

  test('写しから戻した起動では知らせない', async () => {
    setMarker(SET_MARKER);
    await takeCopy();
    await deleteLedger();
    localStorage.setItem(MARK_KEY, '1');
    const { rescue } = await open();
    await settled();
    expect(rescue.restored).toMatchObject({ entries: 1 });
    expect(rescue.lost).toBe(false);
  });

  test('仕訳の無い写しから戻したときも、重ねて知らせず、次の起動でも知らせない', async () => {
    await createLedger();
    setMarker(SET_MARKER);
    await takeCopy();
    await deleteLedger();
    localStorage.setItem(MARK_KEY, '1');
    const first = await open();
    await settled();
    expect(first.rescue.restored).toMatchObject({ entries: 0 });
    expect(first.rescue.lost).toBe(false);
    first.db.close();
    browser.locks.releaseAll();
    const next = await open();
    await settled();
    expect(next.rescue.lost).toBe(false);
  });

  test('別の帳簿の写しを知らせるときは、重ねて知らせない', async () => {
    setMarker(SET_MARKER);
    await takeCopy();
    await createLedger({
      settings: [setting('rescueLedgerId', 'another')],
      vendors: [{ id: 'v', name: 'x' }],
    });
    localStorage.setItem(MARK_KEY, '1');
    const { rescue } = await open();
    await settled();
    expect(rescue.other).not.toBeNull();
    expect(rescue.lost).toBe(false);
  });

  test('全データを削除すると印も消え、知らせない', async () => {
    vi.stubGlobal('location', { ...window.location, reload: () => {} });
    const first = await open();
    await until(() => mark() === '1');
    const { clearAllData } = await import('../lib/rescue-clear');
    expect(await clearAllData({ clearStoredBackups: async () => {}, onfailure: () => {} })).toBe(
      true,
    );
    expect(mark()).toBeNull();
    first.db.close();
    browser.locks.releaseAll();
    await createLedger();
    const next = await open();
    await settled();
    expect(next.rescue.lost).toBe(false);
  });

  test('localStorage を使えなければ、知らせず、起動は続く', async () => {
    await createLedger();
    const real = localStorage;
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => {
        if (key === MARK_KEY) {
          throw new DOMException('refused', 'SecurityError');
        }
        return real.getItem(key);
      },
      setItem: () => {
        throw new DOMException('refused', 'SecurityError');
      },
      removeItem: () => {
        throw new DOMException('refused', 'SecurityError');
      },
    });
    const { db, rescue } = await open();
    await db.journalEntries.put(entry('e2') as never);
    await settled();
    expect(rescue.lost).toBe(false);
    rescue.closeLost();
    await settled();
    expect(rescue.lost).toBe(false);
    // 後始末が localStorage を使うので、先に戻す。
    vi.unstubAllGlobals();
  });
});
