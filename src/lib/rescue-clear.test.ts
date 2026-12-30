// 全データ削除。保存先の種類・失敗した段階・前の目印の有無ごとに、後の状態を確かめる。
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { BackupAdapter } from '../backup/types';
import {
  SET_MARKER,
  createLedger,
  deleteLedger,
  dump,
  entry,
  entryIds,
  installBrowser,
  marker,
  openPage,
  setMarker,
  shortenWaits,
  uninstallBrowser,
  until,
  type FakeBrowser,
  type Page,
} from './rescue.test-helper';

vi.setConfig({ testTimeout: 30_000 });

let browser: FakeBrowser;
let page: Page;
let reload: ReturnType<typeof vi.fn>;
let stored: string[];

type Kind = 'fsa' | 'opfs' | 'native' | 'none';

async function load(kind: Kind) {
  page = openPage();
  const { db } = await import('../db/db');
  const { rescue } = await import('../stores/rescue.svelte');
  const { backup } = await import('../stores/backup.svelte');
  const { clearAllData } = await import('./rescue-clear');
  await until(() => backup.status !== 'initializing');
  stored = ['a.json'];
  const adapter = {
    name: kind,
    list: async (folder?: string) => (folder === 'snapshots' ? stored : []),
    remove: async () => {
      stored = [];
    },
  } as unknown as BackupAdapter;
  Object.assign(backup, { adapter: kind === 'none' ? null : adapter, adapterKind: kind });
  await db.open();
  rescue.start();
  const clear = () =>
    clearAllData({
      clearStoredBackups: () => backup.clearStoredBackups(),
      onfailure: (failure) => rescue.clearFailed(failure),
    });
  return { db, rescue, adapter, clear };
}

type Loaded = Awaited<ReturnType<typeof load>>;

beforeEach(async () => {
  browser = installBrowser();
  shortenWaits();
  reload = vi.fn();
  vi.stubGlobal('location', { ...window.location, reload });
  await createLedger({ journalEntries: [entry('e1')] });
});

afterEach(async () => {
  page.close();
  vi.restoreAllMocks();
  uninstallBrowser();
  await deleteLedger();
});

describe.each(['fsa', 'opfs', 'native', 'none'] as const)('保存先が %s', (kind) => {
  test.each([
    ['目印なし', null, false],
    ['目印あり', SET_MARKER, true],
  ] as const)('%sから、帳簿も写しも消して再読み込みする', async (_name, before, marked) => {
    setMarker(before);
    const { rescue, clear } = await load(kind);
    if (marked) {
      await until(() => rescue.copying === 'active');
    }
    expect(await clear()).toBe(true);
    expect(reload).toHaveBeenCalledOnce();
    expect(await dump()).toBeNull();
    expect(browser.opfs.rescueFolder()).toBeUndefined();
    expect(marker()).toEqual({ cleared: true, marked });
    expect(stored).toEqual(kind === 'opfs' ? [] : ['a.json']);
    expect(browser.locks.isHeld('aoiko-rescue')).toBe(true);
    page.close();
    browser.locks.releaseAll();
    page = openPage();
    const { prepareStart } = await import('./rescue-boot');
    expect(await prepareStart()).toEqual({ go: true, notice: null });
    expect(marker()).toBeNull();
    expect(await dump()).toBeNull();
  });
});

type Failure = [name: string, apply: (loaded: Loaded) => () => void];

const failures: Failure[] = [
  [
    'ロック',
    () => {
      let release = () => {};
      void browser.locks.request(
        'aoiko-rescue',
        () => new Promise<void>((resolve) => (release = resolve)),
      );
      return () => release();
    },
  ],
  [
    'フォルダ',
    () => {
      browser.opfs.gate = (operation, path) => {
        if (operation === 'remove' && path === 'rescue') {
          throw new DOMException('x', 'NoModificationAllowedError');
        }
      };
      return () => {
        browser.opfs.gate = () => {};
      };
    },
  ],
  [
    '保存済みのバックアップ',
    ({ adapter }) => {
      const { remove } = adapter;
      adapter.remove = async () => {
        throw new DOMException('x', 'NoModificationAllowedError');
      };
      return () => {
        adapter.remove = remove;
      };
    },
  ],
  [
    'データベース',
    () => {
      const spy = vi.spyOn(indexedDB, 'deleteDatabase').mockImplementation(() => {
        const request = { error: new DOMException('x', 'UnknownError') } as IDBOpenDBRequest;
        setImmediate(() => {
          const event = { target: request, preventDefault: () => {}, stopPropagation: () => {} };
          request.onerror?.(event as unknown as Event);
        });
        return request;
      });
      return () => spy.mockRestore();
    },
  ],
];

describe.each(failures)('%sで失敗したとき', (name, apply) => {
  async function fails(before: typeof SET_MARKER | null) {
    setMarker(before);
    // OPFS の保存先だけが、保存済みのバックアップを消す段階を持つ。
    const loaded = await load('opfs');
    if (before !== null) {
      await until(() => loaded.rescue.copying === 'active');
    } else {
      browser.opfs.setFiles({ 'data-1.json': '' });
    }
    const repair = apply(loaded);
    expect(await loaded.clear()).toBe(false);
    expect(reload).not.toHaveBeenCalled();
    expect(stored).toEqual(name === 'データベース' ? [] : ['a.json']);
    return { ...loaded, repair };
  }

  async function canWork({ db }: Loaded): Promise<void> {
    expect(await db.journalEntries.count()).toBe(1);
    await db.journalEntries.put(entry('e2') as never);
    expect(await entryIds()).toEqual(['e1', 'e2']);
  }

  async function secondAttempt({ clear }: Loaded): Promise<void> {
    expect(await clear()).toBe(true);
    expect(await dump()).toBeNull();
    expect(browser.opfs.rescueFolder()).toBeUndefined();
  }

  test('前に目印があれば、同じページで新しい目印の写しを取り直す', async () => {
    const loaded = await fails(SET_MARKER);
    const after = marker() as { id: string };
    expect(after.id === 'm1').toBe(name === 'ロック');
    if (name === 'ロック') {
      loaded.repair();
    }
    await until(() => browser.opfs.manifest()?.id === after.id);
    await canWork(loaded);
    await until(
      () => (browser.opfs.manifest()?.counts as Record<string, number>).journalEntries === 2,
    );
    expect(loaded.rescue.copying).toBe('active');
    await until(() => !browser.locks.isHeld('aoiko-rescue'));
    loaded.repair();
    await secondAttempt(loaded);
  });

  test('前に目印が無ければ、目印も写しも作らない', async () => {
    const loaded = await fails(null);
    expect(marker()).toBeNull();
    if (name !== 'ロック') {
      expect(browser.locks.isHeld('aoiko-rescue')).toBe(false);
    }
    await canWork(loaded);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(marker()).toBeNull();
    expect(browser.opfs.manifest()).toBeNull();
    loaded.repair();
    await secondAttempt(loaded);
  });
});

test('データベースを開き直せなければ知らせ、開けるようになれば写す', async () => {
  setMarker(SET_MARKER);
  const { rescue, clear, db } = await load('fsa');
  await until(() => rescue.copying === 'active');
  const repair = failures[3]![1](undefined as never);
  const open = vi.spyOn(indexedDB, 'open').mockImplementation(() => {
    throw new DOMException('x', 'UnknownError');
  });
  expect(await clear()).toBe(false);
  expect(rescue.copying).toBe('blocked');
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(rescue.copying).toBe('blocked');
  repair();
  open.mockRestore();
  await until(() => rescue.copying === 'active');
  expect(await db.journalEntries.count()).toBe(1);
  expect(browser.opfs.manifest()!.id).toBe((marker() as { id: string }).id);
});

describe('使えない機能がある環境でも、帳簿を消せる', () => {
  test.each<[string, () => void]>([
    ['Web Locks が無い', () => Object.assign(navigator, { locks: undefined })],
    [
      'Web Locks を使わせてもらえない',
      () => {
        browser.locks.request = async () => {
          throw new DOMException('x', 'SecurityError');
        };
      },
    ],
    ['OPFS が無い', () => Object.assign(navigator, { storage: {} })],
    ['OPFS を使わせてもらえない', () => Object.assign(browser.opfs, { refuses: true })],
    [
      'localStorage が例外を出す',
      () => {
        const refuse = () => {
          throw new DOMException('x', 'SecurityError');
        };
        vi.stubGlobal('localStorage', { getItem: refuse, setItem: refuse, removeItem: refuse });
      },
    ],
  ])('%s', async (_name, apply) => {
    const { clear } = await load('fsa');
    apply();
    expect(await clear()).toBe(true);
    expect(reload).toHaveBeenCalledOnce();
    expect(await dump()).toBeNull();
    vi.unstubAllGlobals();
  });
});

test('削除済みの印が残っていたら、前に目印があったことを引き継ぐ', async () => {
  setMarker({ cleared: true, marked: true });
  const { clear } = await load('fsa');
  expect(await clear()).toBe(true);
  expect(marker()).toEqual({ cleared: true, marked: true });
});

test('印を書けなければ、古い目印を消す', async () => {
  setMarker(SET_MARKER);
  const { rescue, clear } = await load('fsa');
  await until(() => rescue.copying === 'active');
  const real = localStorage;
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => real.getItem(key),
    setItem: () => {
      throw new DOMException('full', 'QuotaExceededError');
    },
    removeItem: (key: string) => real.removeItem(key),
  });
  expect(await clear()).toBe(true);
  expect(marker()).toBeNull();
});
