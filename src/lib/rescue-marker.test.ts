import { forceCloseDatabase } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { db } from '../db/db';
import {
  readMarker,
  takeClosedAt,
  takeReplaceMark,
  watchMarker,
  writeMarker,
} from './rescue-marker';
import {
  MARKER_KEY,
  defineOn,
  installBrowser,
  marker,
  setMarker,
  uninstallBrowser,
  until,
  type FakeBrowser,
} from './rescue.test-helper';

let browser: FakeBrowser;

beforeEach(async () => {
  browser = installBrowser();
  await db.delete();
  await db.open();
});

afterEach(async () => {
  vi.restoreAllMocks();
  uninstallBrowser();
  await db.delete();
});

// 終わっていない取引があると、閉じるのはその後になる。
async function closeByBrowser(): Promise<void> {
  forceCloseDatabase(db.backendDB() as never);
  await until(() => !db.isOpen());
}

describe('ブラウザがデータベースを閉じたことの記録', () => {
  test('最初に開いた接続でも、開き直した接続でも書く', async () => {
    await closeByBrowser();
    expect(marker()).toMatchObject({ starts: 0 });
    setMarker(null);
    await db.settings.count();
    await closeByBrowser();
    expect(marker()).toMatchObject({ starts: 0 });
  });

  test('db.close() と db.delete() では書かない', async () => {
    db.close();
    await db.open();
    await db.delete();
    expect(marker()).toBeNull();
  });

  test('ほかの接続がバージョンを上げて閉じさせても書かない', async () => {
    const request = indexedDB.open('aoiko', 100_000);
    await new Promise<void>((resolve) => {
      request.onsuccess = () => resolve();
    });
    request.result.close();
    expect(db.isOpen()).toBe(false);
    expect(marker()).toBeNull();
  });

  test('開くのに失敗しても書かない', async () => {
    db.close();
    vi.spyOn(indexedDB, 'open').mockImplementation(() => {
      throw new DOMException('x', 'UnknownError');
    });
    await expect(db.open()).rejects.toThrow();
    expect(marker()).toBeNull();
  });

  test('対象のエンジンでなければ書かない', async () => {
    defineOn(navigator, 'userAgent', 'Mozilla/5.0 Version/26.0 Safari/605.1.15');
    await closeByBrowser();
    expect(marker()).toBeNull();
  });

  test('もう目印があれば、id を残して数え直す', async () => {
    setMarker({ id: 'm1', since: 5, starts: 2, seen: 'x' });
    const before = Date.now();
    await closeByBrowser();
    const after = marker() as { id: string; since: number };
    expect(after).toEqual({ id: 'm1', since: after.since, starts: 0 });
    expect(after.since).toBeGreaterThanOrEqual(before);
  });

  test('全データ削除の途中なら、その印を残して前に目印があったことだけを書く', async () => {
    setMarker({ cleared: true, marked: false });
    await closeByBrowser();
    expect(marker()).toEqual({ cleared: true, marked: true });
  });

  test('目印がある間は、ページが開いていることを示すロックを持つ', async () => {
    vi.resetModules();
    const { noteDatabaseClosed } = await import('./rescue-marker');
    expect(browser.locks.isHeld('aoiko-open')).toBe(false);
    noteDatabaseClosed();
    expect(browser.locks.isHeld('aoiko-open')).toBe(true);
  });
});

describe('目印の読み取り', () => {
  test.each([
    ['JSON でない', '{'],
    ['オブジェクトでない', '1'],
    ['null', 'null'],
    ['id が無い', '{"since":1,"starts":0}'],
    ['id が空', '{"id":"","since":1,"starts":0}'],
    ['since が数でない', '{"id":"a","since":"1","starts":0}'],
    ['starts が負', '{"id":"a","since":1,"starts":-1}'],
  ])('壊れた値（%s）は目印なし', (_name, raw) => {
    localStorage.setItem(MARKER_KEY, raw);
    expect(readMarker()).toBeNull();
  });

  test('localStorage を使えなければ目印なしで、書けなくても例外にしない', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new DOMException('x', 'SecurityError');
      },
      setItem: () => {
        throw new DOMException('x', 'SecurityError');
      },
      removeItem: () => {},
    });
    expect(readMarker()).toBeNull();
    expect(writeMarker({ id: 'a', since: 1, starts: 0 })).toBe(false);
    expect(takeClosedAt()).toBeNull();
  });
});

describe('ページを閉じた時刻と、入れ替えの印', () => {
  test('ページが隠れると時刻を書き、次の起動で一度だけ取り出す', () => {
    watchMarker();
    setMarker({ id: 'a', since: 1, starts: 0 });
    window.dispatchEvent(new Event('pagehide'));
    expect(takeClosedAt()).toBeTypeOf('number');
    expect(marker()).toEqual({ id: 'a', since: 1, starts: 0 });
    expect(takeClosedAt()).toBeNull();
  });

  test('目印が無ければ、ページが隠れても何も書かない', () => {
    watchMarker();
    window.dispatchEvent(new Event('pagehide'));
    expect(localStorage.getItem(MARKER_KEY)).toBeNull();
  });

  test('入れ替えの印は一度読むと消える', () => {
    sessionStorage.setItem('aoiko:rescue-replace', 'sum');
    expect(takeReplaceMark()).toBe('sum');
    expect(takeReplaceMark()).toBeNull();
  });
});
