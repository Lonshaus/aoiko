import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { db } from '../db/db';
import { newCopySession, readCopyContents, writeCopy, type CopySession } from './rescue-copy';
import { createDatabase } from './rescue-database';
import { openRescueFolder, readManifest, type Manifest } from './rescue-files';
import {
  SET_MARKER,
  connectRaw,
  createLedger,
  deleteLedger,
  dump,
  entry,
  installBrowser,
  marker,
  notReadable,
  openRaw,
  putRaw,
  setMarker,
  setting,
  takeCopy,
  uninstallBrowser,
  type FakeOpfs,
  type FileOperation,
} from './rescue.test-helper';

let opfs: FakeOpfs;

beforeEach(async () => {
  ({ opfs } = installBrowser());
  setMarker(SET_MARKER);
  await createLedger();
});

afterEach(async () => {
  vi.restoreAllMocks();
  uninstallBrowser();
  await deleteLedger();
});

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const photo = (...bytes: number[]) => new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' });

async function readBack() {
  const folder = await openRescueFolder();
  if (folder.state !== 'found') {
    throw new Error(folder.state);
  }
  const manifest = await readManifest(folder.value);
  if (manifest.state !== 'found') {
    throw new Error(manifest.state);
  }
  return readCopyContents(folder.value, manifest.value, (read) => read());
}

async function putBack(): Promise<number> {
  const copy = await readBack();
  if (copy.state !== 'good') {
    throw new Error(copy.state);
  }
  await deleteLedger();
  expect(await createDatabase(copy.contents)).toBe('created');
  return copy.lostPhotos;
}
// Blob は中身を比べられる形に開く。
async function open(value: unknown): Promise<unknown> {
  if (value instanceof Blob) {
    return { type: value.type, bytes: [...new Uint8Array(await value.arrayBuffer())] };
  }
  if (Array.isArray(value)) {
    return Promise.all(value.map(open));
  }
  if (Object.prototype.toString.call(value) === '[object Object]') {
    const entries = await Promise.all(
      Object.entries(value as object).map(async ([k, v]) => [k, await open(v)] as const),
    );
    return new Map(entries);
  }
  return value;
}

async function definitions() {
  const raw = (await openRaw())!;
  const transaction = raw.transaction([...raw.objectStoreNames]);
  const stores = [...raw.objectStoreNames].map((name) => {
    const store = transaction.objectStore(name);
    const indexes = [...store.indexNames].map((index) => {
      const { keyPath, unique, multiEntry } = store.index(index);
      return { index, keyPath, unique, multiEntry };
    });
    return { name, keyPath: store.keyPath, autoIncrement: store.autoIncrement, indexes };
  });
  raw.close();
  return stores;
}

describe('写して戻すと、行も定義も元のまま', () => {
  test('すべての表と、アプリが読めない値', async () => {
    const line = { id: 'l1', entryId: 'e1', side: 'debit', accountCode: '1010' };
    const rows: Record<string, unknown[]> = {
      journalEntries: [entry('e1'), { ...entry('e2'), memo: undefined }],
      journalLines: [
        { ...line, amount: 'abc', amountIndexed: 'abc' },
        { ...line, id: 'l2', amount: '1e3', amountIndexed: '1e3', taxRate: Number.NaN },
        { ...line, id: 'l3', entryId: '無い仕訳', amount: '1', amountIndexed: '1' },
      ],
      csvFormats: [
        { id: 'custom-1', definition: { kind: '未対応の種類' }, createdAt: 1, updatedAt: 1 },
        { id: 'custom-2', definition: null },
      ],
      settings: [setting('知らない設定', { a: [1] }), setting('currentYear', 2026)],
      attachments: [
        { id: 'a1', entryId: 'e1', blob: photo(1, 2), sha256: 'ずれた値' },
        { id: 'a2', entryId: 'e1', blob: photo(3), sha256: '同じ値' },
        { id: 'a3', entryId: 'e2', blob: photo(4), sha256: '同じ値' },
        { id: 'a4', entryId: 'e2', blob: new Blob(['x'], { type: 'image/x-odd; a=b' }) },
      ],
      vendors: [
        JSON.parse('{"id":"v1","__proto__":{"x":1}}'),
        { id: 'v2', $: 'undefined', hash: 'x' },
      ],
      subAccounts: [{ id: 's1' }],
      fixedAssets: [{ id: 'f1', acquisitionCost: '1' }],
      parserRules: [{ id: 'p1' }],
      importBatches: [{ id: 'i1' }],
      reportSnapshots: [{ id: 'r1', year: 2026, type: 'pl', status: 'filed' }],
      personalDeductions: [{ year: 2026 }],
      inventoryItems: [{ id: 'n1', name: '品' }],
      budgets: [{ year: 2026, month: 1 }],
      arApEntries: [{ id: 'x1' }],
      invoices: [{ id: 'y1' }],
      stamps: [{ id: 't1', at: '2026-01-01' }],
      frequentItems: [{ id: 'q1', name: '名' }],
      pendingItems: [{ id: 'w1', createdAt: 1 }],
    };
    expect(Object.keys({ ...rows, accounts: [] }).sort()).toEqual(
      db.tables.map((table) => table.name).sort(),
    );
    await putRaw(rows);
    expect(await takeCopy()).toMatchObject({ state: 'copied' });
    const before = await dump();
    const schema = await definitions();
    expect(await putBack()).toBe(0);
    const after = await dump();
    expect(after!.version).toBe(before!.version);
    expect(await definitions()).toEqual(schema);
    expect(await open(after!.stores)).toStrictEqual(await open(before!.stores));
    await db.open();
    expect(await db.journalEntries.count()).toBe(2);
    db.close();
  });

  test('1,000 行を超える表も、すべての行が主キーの順に入る', async () => {
    const many = Array.from({ length: 2001 }, (_, i) => entry(`e${String(i).padStart(4, '0')}`));
    await putRaw({ journalEntries: many });
    await takeCopy();
    expect(opfs.manifest()).toMatchObject({ counts: { journalEntries: 2001 } });
    await putBack();
    expect((await dump())!.stores.journalEntries).toEqual(many);
  });

  test('同じ中身なら、データのハッシュも同じになる', async () => {
    await takeCopy();
    const first = opfs.manifest()!;
    await takeCopy();
    const second = opfs.manifest()!;
    expect(second.n).toBe((first.n as number) + 1);
    expect(second.dataHash).toBe(first.dataHash);
  });

  test('写真のファイル名は、行の sha256 ではなく実際の中身のハッシュ', async () => {
    await putRaw({
      attachments: [{ id: 'a', entryId: 'e', blob: photo(9), sha256: 'f'.repeat(64) }],
    });
    await takeCopy();
    const name = sha256(new Uint8Array([9]));
    expect(opfs.manifest()!.photos).toEqual([name]);
    expect(Object.keys(opfs.files())).toContain(`photos/${name}`);
  });
});

describe('写しに入れないもの', () => {
  test('API キーと保存先はどのファイルにも無く、値があったものだけを目録に書く', async () => {
    await putRaw({
      settings: [
        setting('geminiApiKey', 'SECRET-GEMINI'),
        setting('openaiApiKey', ''),
        setting('backupFolderHandle', { name: 'SECRET-HANDLE' }),
        setting('nativeBackupFolder', { token: 'SECRET-TOKEN', name: 'x' }),
        setting('openaiBaseUrl', 'http://localhost:1/v1'),
      ],
    });
    await takeCopy();
    const text = Object.values(opfs.files())
      .map((data) => Buffer.from(data, 'base64').toString())
      .join('\n');
    expect(text).not.toContain('SECRET');
    expect(text).toContain('http://localhost:1/v1');
    expect(opfs.manifest()!.leftOut).toEqual([
      'backupFolderHandle',
      'geminiApiKey',
      'nativeBackupFolder',
    ]);
    const settings = (await dump())!.stores.settings!.length;
    expect(opfs.manifest()!.counts).toMatchObject({ settings: settings - 4 });
  });

  test('表せない型があれば写しは失敗し、前の写しが残る', async () => {
    await takeCopy();
    const files = opfs.files();
    await putRaw({ vendors: [{ id: 'v', memo: '秘密', aliases: new Map() }] });
    expect(await takeCopy()).toEqual({ state: 'blocked', code: 'unsupported-value' });
    expect(opfs.files()).toEqual(files);
  });
});

describe('どの帳簿の写しか', () => {
  const ledgerOf = async () =>
    ((await dump())!.stores.settings as { key: string; value: unknown }[]).find(
      (row) => row.key === 'rescueLedgerId',
    )?.value;

  test('最初の写しで帳簿の印を作り、目録にも同じ値を書く', async () => {
    await takeCopy();
    expect(await ledgerOf()).toBeTypeOf('string');
    expect(opfs.manifest()!.ledger).toBe(await ledgerOf());
    expect(opfs.manifest()!.id).toBe('m1');
  });

  test.each([
    ['印が無い', []],
    ['別の印', [setting('rescueLedgerId', 'other')]],
  ])('有効な写しがあるとき、帳簿に%sなら何も変えない', async (_name, settings) => {
    await takeCopy();
    const files = opfs.files();
    await createLedger();
    await putRaw({ journalEntries: [entry('new')], settings });
    const before = await dump();
    expect(await takeCopy()).toMatchObject({ state: 'other' });
    expect(opfs.files()).toEqual(files);
    expect(await dump()).toEqual(before);
  });

  test('目録が壊れていれば写しは無いものとし、いまの印で写し直す', async () => {
    await takeCopy();
    const ledger = await ledgerOf();
    opfs.rescueFolder()!.files.set('manifest.json', new TextEncoder().encode('{'));
    expect(await takeCopy()).toMatchObject({ state: 'copied' });
    expect(await ledgerOf()).toBe(ledger);
  });
});

describe('写しをやめるとき', () => {
  test.each([
    ['目印が無い', null],
    ['全データ削除の途中', { cleared: true, marked: true }],
    ['目印の id が変わった', { id: 'm2', since: 1, starts: 0 }],
  ] as const)('%s', async (_name, next) => {
    const session = newCopySession();
    await takeCopy(session);
    const files = opfs.files();
    setMarker(next);
    await putRaw({ journalEntries: [entry('later')] });
    expect(await takeCopy(session)).toEqual({ state: 'stopped' });
    expect(opfs.files()).toEqual(files);
  });

  test('一度写した後にフォルダが消えていれば、作り直さない', async () => {
    const session = newCopySession();
    await takeCopy(session);
    opfs.setFiles(null);
    expect(await takeCopy(session)).toEqual({ state: 'stopped' });
    expect(opfs.rescueFolder()).toBeUndefined();
  });
});
// 写しの途中で起きる操作を数え、1 つずつ失敗させる・止める。
async function countOperations(session: () => CopySession): Promise<number> {
  let count = 0;
  opfs.gate = () => {
    count++;
  };
  await takeCopy(session());
  opfs.gate = () => {};
  return count;
}

async function prepareTwoVersions(): Promise<void> {
  await putRaw({
    journalEntries: [entry('old')],
    attachments: [{ id: 'a1', entryId: 'old', blob: photo(1) }],
  });
  await takeCopy();
  await putRaw({
    journalEntries: [entry('new')],
    attachments: [{ id: 'a1', entryId: 'new', blob: photo(2) }],
  });
}

async function copiedEntries(): Promise<unknown[]> {
  const copy = await readBack();
  if (copy.state !== 'good') {
    throw new Error(copy.state);
  }
  expect(copy.lostPhotos).toBe(0);
  const store = copy.contents.stores.find(({ name }) => name === 'journalEntries')!;
  return store.batches.flatMap(({ rows }) => rows.map((row) => (row as { id: string }).id));
}

describe('途中で止まったとき', () => {
  test('どの操作で止まっても、古い写しか新しい写しのどちらかが有効', async () => {
    await prepareTwoVersions();
    const files = opfs.files();
    const total = await countOperations(newCopySession);
    expect(total).toBeGreaterThan(15);
    const seen = new Set<number>();
    for (let stop = 0; stop < total; stop++) {
      opfs.setFiles(files);
      let step = 0;
      await new Promise<void>((resolve) => {
        opfs.gate = () => {
          if (step++ >= stop) {
            resolve();
            return new Promise(() => {});
          }
        };
        void takeCopy();
      });
      opfs.gate = () => {};
      const entries = await copiedEntries();
      expect([['old'], ['new', 'old']]).toContainEqual(entries);
      seen.add(entries.length);
      expect(await takeCopy()).toMatchObject({ state: 'copied' });
      expect(await copiedEntries()).toEqual(['new', 'old']);
      const { n, photos } = opfs.manifest() as unknown as Manifest;
      expect(Object.keys(opfs.files()).sort()).toEqual(
        [`data-${n}.json`, 'manifest.json', ...photos.map((name) => `photos/${name}`)].sort(),
      );
    }
    expect(seen).toEqual(new Set([1, 2]));
  });

  test('どの操作が失敗しても、前の写しの目録とファイルはそのまま残る', async () => {
    await prepareTwoVersions();
    const files = opfs.files();
    const total = await countOperations(newCopySession);
    for (let fail = 0; fail < total; fail++) {
      opfs.setFiles(files);
      let step = 0;
      opfs.gate = () => {
        if (step++ === fail) {
          throw new DOMException('full', 'QuotaExceededError');
        }
      };
      const outcome = await takeCopy();
      opfs.gate = () => {};
      if (outcome.state === 'copied') {
        expect(await copiedEntries()).toEqual(['new', 'old']);
      } else {
        expect(outcome.state).toBe('blocked');
        expect(opfs.files()).toMatchObject(files);
      }
    }
  });
});

test.each(['photos/', 'data-2.json', 'manifest.json'])(
  '書いた %s の中身が違っていれば、前の写しを残す',
  async (part) => {
    await prepareTwoVersions();
    const files = opfs.files();
    let left = 1;
    opfs.corrupts = (path) => path.includes(part) && left-- > 0;
    expect(await takeCopy()).toEqual({ state: 'blocked', code: 'verify' });
    expect(opfs.files()).toMatchObject(files);
    expect(await copiedEntries()).toEqual(['old']);
  },
);

describe('途中で止まった写しの残り', () => {
  const HASH = 'a'.repeat(64);
  const LEFTOVERS = [
    'data-1.json.crswap',
    'data-9.json.1.crswap',
    'data-9.json',
    'manifest.json.crswap',
    `photos/${HASH}`,
    `photos/${HASH}.crswap`,
  ];

  async function leave(): Promise<void> {
    await prepareTwoVersions();
    opfs.setFiles({
      ...opfs.files(),
      ...Object.fromEntries(LEFTOVERS.map((path) => [path, 'AAAA'])),
    });
  }

  function expectNeededFiles(): void {
    const { n, photos } = opfs.manifest() as unknown as Manifest;
    expect(photos).toHaveLength(1);
    const files = Object.keys(opfs.files());
    for (const path of ['manifest.json', `data-${n}.json`, `photos/${photos[0]}`]) {
      expect(files).toContain(path);
    }
  }

  test.each(LEFTOVERS)('%s は次の写しの後に消え、要るファイルは残る', async (path) => {
    await leave();
    expect(await takeCopy()).toMatchObject({ state: 'copied' });
    expect(Object.keys(opfs.files())).not.toContain(path);
    expectNeededFiles();
    expect(await copiedEntries()).toEqual(['new', 'old']);
  });

  test.each(LEFTOVERS)('%s を消せなくても写しは成功し、ほかの残りは消える', async (path) => {
    await leave();
    opfs.gate = (operation, at) => {
      if (operation === 'remove' && at === `rescue/${path}`) {
        throw new DOMException('x', 'NoModificationAllowedError');
      }
    };
    expect(await takeCopy()).toMatchObject({ state: 'copied' });
    const files = Object.keys(opfs.files());
    expect(LEFTOVERS.filter((left) => files.includes(left))).toEqual([path]);
    expectNeededFiles();
    opfs.gate = () => {};
    await takeCopy();
    expect(Object.keys(opfs.files())).not.toContain(path);
  });

  test('一覧を読めなくても写しは成功する', async () => {
    await leave();
    let committed = false;
    opfs.gate = (operation, path) => {
      committed ||= operation === 'commit' && path === 'rescue/manifest.json';
      if (committed && operation === 'list') {
        throw notReadable();
      }
    };
    expect(await takeCopy()).toMatchObject({ state: 'copied' });
    expect(await copiedEntries()).toEqual(['new', 'old']);
  });

  test('新しい写しが失敗したときは、残りにも前の写しにも触れない', async () => {
    await leave();
    const files = opfs.files();
    opfs.corrupts = (path) => path === 'rescue/manifest.json';
    expect(await takeCopy()).toMatchObject({ state: 'blocked' });
    expect(Object.keys(opfs.files())).toEqual(expect.arrayContaining(Object.keys(files)));
  });
});

test('読む間にデータベースが作り直されていたら、前の写しを置き換えない', async () => {
  await takeCopy();
  const files = opfs.files();
  const connect = async () => {
    const raw = await connectRaw();
    const { transaction } = raw;
    let reads = 0;
    // 帳簿の印を確かめる取引と行を読む取引の間に、別の帳簿へ替わった状態を作る。
    raw.transaction = function (this: IDBDatabase, ...args: Parameters<typeof transaction>) {
      const opened = transaction.apply(this, args);
      if (reads++ === 1) {
        const store = opened.objectStore.bind(opened);
        opened.objectStore = (name) => {
          const found = store(name);
          if (name === 'settings') {
            found.get = () => found.count() as IDBRequest<unknown>;
          }
          return found;
        };
      }
      return opened;
    };
    return raw;
  };
  expect(await writeCopy(newCopySession(), connect)).toEqual({ state: 'blocked', code: 'changed' });
  expect(opfs.files()).toEqual(files);
});

describe('読めないファイルがあるとき', () => {
  const failReading = (part: string) => {
    opfs.gate = (operation: FileOperation, path: string) => {
      if (path.includes(part) && ['folder', 'open', 'read'].includes(operation)) {
        throw notReadable();
      }
    };
  };

  test.each([
    ['フォルダ', 'rescue'],
    ['目録', 'manifest.json'],
  ])('%sを読めなければ何も変えず、印の無い帳簿に印も付けない', async (_name, part) => {
    await takeCopy();
    await createLedger();
    const files = opfs.files();
    const before = await dump();
    failReading(part);
    expect(await takeCopy()).toEqual({ state: 'blocked', code: 'unreadable' });
    expect(opfs.files()).toEqual(files);
    expect(await dump()).toEqual(before);
  });

  test.each([
    ['データ', 'data-1.json'],
    ['写真', 'photos/'],
  ])('同じ帳簿の古い%sを読めなくても、新しい写しを作れる', async (_name, part) => {
    await prepareTwoVersions();
    let written = false;
    opfs.gate = (operation, path) => {
      written ||= operation === 'commit' && path.includes(part);
      if (!written && path.includes(part) && operation === 'read') {
        throw notReadable();
      }
    };
    expect(await takeCopy()).toMatchObject({ state: 'copied' });
    opfs.gate = () => {};
    expect(await copiedEntries()).toEqual(['new', 'old']);
  });
});

test('写しの間は、同じ行の写真を読み直さない', async () => {
  await putRaw({ attachments: [{ id: 'a1', entryId: 'e', blob: photo(1) }] });
  const session = newCopySession();
  await takeCopy(session);
  const reads: string[] = [];
  opfs.gate = (operation, path) => {
    if (operation === 'read') {
      reads.push(path);
    }
  };
  await takeCopy(session);
  expect(reads.some((path) => path.includes('photos/'))).toBe(false);
  expect(opfs.manifest()!.photos).toHaveLength(1);
  expect(marker()).toEqual(SET_MARKER);
  (await connectRaw()).close();
});

describe('写しの前のディレクトリの記録', () => {
  test('毎回、最初の書き込みより先に進める', async () => {
    const session = newCopySession();
    for (let i = 0; i < 2; i++) {
      const calls: [FileOperation, string][] = [];
      opfs.gate = (operation, path) => {
        calls.push([operation, path]);
      };
      expect(await takeCopy(session)).toMatchObject({ state: 'copied' });
      const padded = calls.flatMap(([, path], at) => (path.startsWith('rescue-pad-') ? [at] : []));
      const firstWrite = calls.findIndex(([operation]) => operation === 'write');
      expect(padded).toHaveLength(80);
      expect(padded.at(-1)!).toBeLessThan(firstWrite);
    }
  });

  test('進められなければ写さず、前の写しは有効なまま', async () => {
    await prepareTwoVersions();
    const files = opfs.files();
    opfs.gate = (_operation, path) => {
      if (path.startsWith('rescue-pad-')) {
        throw new DOMException('full', 'QuotaExceededError');
      }
    };
    expect(await takeCopy()).toEqual({ state: 'blocked', code: 'write' });
    opfs.gate = () => {};
    expect(opfs.files()).toEqual(files);
    expect(await copiedEntries()).toEqual(['old']);
  });
});

describe('読めない写真', () => {
  const failing = (size: number) => {
    const read = Blob.prototype.arrayBuffer;
    vi.spyOn(Blob.prototype, 'arrayBuffer').mockImplementation(function (this: Blob) {
      return this.size === size
        ? Promise.reject(new DOMException('x', 'NotReadableError'))
        : read.call(this);
    });
  };

  test('ほかはすべて写し、戻すと空の写真として数える', async () => {
    await putRaw({
      attachments: [
        { id: 'a1', entryId: 'e', blob: photo(1, 2, 3) },
        { id: 'a2', entryId: 'e', blob: photo(4) },
      ],
    });
    failing(3);
    expect(await takeCopy()).toMatchObject({ state: 'copied', unreadPhotos: 1 });
    expect(opfs.manifest()!.photos).toEqual([sha256(new Uint8Array([4]))]);
    vi.restoreAllMocks();
    expect(await putBack()).toBe(1);
  });

  test('前の写しに同じ写真があれば、消さずに使い続ける', async () => {
    const hash = sha256(new Uint8Array([1, 2, 3]));
    await putRaw({
      attachments: [{ id: 'a1', entryId: 'e', blob: photo(1, 2, 3), sha256: hash }],
    });
    await takeCopy();
    failing(3);
    expect(await takeCopy()).toMatchObject({ state: 'copied', unreadPhotos: 0 });
    vi.restoreAllMocks();
    expect(await putBack()).toBe(0);
  });

  test('前の写しの写真も読めないときは写しを取らず、何も消さない', async () => {
    const hash = sha256(new Uint8Array([1, 2, 3]));
    await putRaw({
      attachments: [{ id: 'a1', entryId: 'e', blob: photo(1, 2, 3), sha256: hash }],
    });
    await takeCopy();
    const before = opfs.files();
    failing(3);
    opfs.gate = (operation, path) => {
      if (operation === 'read' && path === `rescue/photos/${hash}`) {
        throw notReadable();
      }
    };
    expect(await takeCopy()).toEqual({ state: 'blocked', code: 'unreadable' });
    opfs.gate = () => {};
    expect(opfs.files()).toEqual(before);
  });

  test.each([
    ['ハッシュの形でない', 'photos/x'],
    ['大きさの違う写真を指す', sha256(new Uint8Array([4]))],
  ])('行の sha256 が%sときは、前の写しに無いものとして数える', async (_case, recorded) => {
    await putRaw({
      attachments: [
        { id: 'a1', entryId: 'e', blob: photo(1, 2, 3), sha256: recorded },
        { id: 'a2', entryId: 'e', blob: photo(4) },
      ],
    });
    await takeCopy();
    failing(3);
    // ブラウザは区切りを含む名前を開かせない。
    opfs.gate = (operation, path) => {
      if (operation === 'open' && path === 'rescue/photos/photos/x') {
        throw new TypeError('Name is not allowed');
      }
    };
    expect(await takeCopy()).toMatchObject({ state: 'copied', unreadPhotos: 1 });
    opfs.gate = () => {};
    vi.restoreAllMocks();
    expect(await putBack()).toBe(1);
  });

  test('接続が切れて読めないときは、前の写しを残す', async () => {
    await putRaw({ attachments: [{ id: 'a1', entryId: 'e', blob: photo(1, 2, 3) }] });
    await takeCopy();
    const before = opfs.files();
    let used: IDBDatabase | null = null;
    vi.spyOn(Blob.prototype, 'arrayBuffer').mockImplementation(() => {
      used!.close();
      return Promise.reject(new DOMException('x', 'NotReadableError'));
    });
    const outcome = await writeCopy(newCopySession(), async () => (used = await connectRaw()));
    expect(outcome.state).toBe('blocked');
    vi.restoreAllMocks();
    expect(opfs.files()['manifest.json']).toBe(before['manifest.json']);
    expect(await putBack()).toBe(0);
  });
});
