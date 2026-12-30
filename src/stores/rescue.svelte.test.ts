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

  test('満杯の間に開けなくても、空きができればアプリは再読み込みなしで記帳でき、写しも取る', async () => {
    const { db, rescue } = await open();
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

  test('変更が 1 秒途切れてから写す', async () => {
    const { db, base } = await openCopying();
    await db.journalEntries.put(entry('e2') as never);
    await vi.advanceTimersByTimeAsync(999);
    expect(n()).toBe(base);
    await vi.advanceTimersByTimeAsync(1);
    await until(() => n() === base + 1);
    expect(copied()).toMatchObject({ journalEntries: 2 });
  });

  test('変更が続いても、5 秒のうちに写す', async () => {
    const { db, base } = await openCopying();
    for (let i = 0; i < 5; i++) {
      await db.journalEntries.put(entry(`n${i}`) as never);
      await vi.advanceTimersByTimeAsync(900);
      expect(n()).toBe(base);
    }
    await db.journalEntries.put(entry('n5') as never);
    await vi.advanceTimersByTimeAsync(500);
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
    browser.opfs.gate = () => {
      total++;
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
        browser.opfs.gate = () => {
          if (step++ === at) {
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
