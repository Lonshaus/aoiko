import { encode, type BlobNode } from './rescue-codec';
// Dexie を通さずに帳簿のデータベースを扱う。起動の前に使うことと、行を変換せずに写すことのため。
const DATABASE = 'aoiko';
const SETTINGS = 'settings';
const LEDGER_KEY = 'rescueLedgerId';
// 同意や設定だけなら帳簿は空とみなす。
const IGNORED_WHEN_EMPTY: ReadonlySet<string> = new Set(['accounts', SETTINGS]);
const BATCH_SIZE = 1000;

export interface IndexDefinition {
  name: string;
  keyPath: string | string[];
  unique: boolean;
  multiEntry: boolean;
}
export interface StoreDefinition {
  name: string;
  keyPath: string | string[] | null;
  autoIncrement: boolean;
  indexes: IndexDefinition[];
}
// keys はキーを行の中に持たない表だけが使う。
export interface RowBatch {
  rows: unknown[];
  keys: IDBValidKey[] | null;
}
export interface DatabaseContents {
  version: number;
  stores: (StoreDefinition & { batches: RowBatch[] })[];
}

export function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB'));
  });
}

export function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB'));
  });
}

export function storeNames(db: IDBDatabase): string[] {
  return [...db.objectStoreNames].sort();
}

export function describeStore(store: IDBObjectStore): StoreDefinition {
  return {
    name: store.name,
    keyPath: store.keyPath,
    autoIncrement: store.autoIncrement,
    indexes: [...store.indexNames].sort().map((name) => {
      const { keyPath, unique, multiEntry } = store.index(name);
      return { name, keyPath, unique, multiEntry };
    }),
  };
}
// トランザクションは要求の途切れで終わるので、onBatch は同期の処理だけにする。
export async function readRows(
  store: IDBObjectStore,
  onBatch: (rows: unknown[], keys: IDBValidKey[]) => void,
): Promise<void> {
  let range: IDBKeyRange | undefined;
  for (;;) {
    const [rows, keys] = await Promise.all([
      requestResult(store.getAll(range, BATCH_SIZE)),
      requestResult(store.getAllKeys(range, BATCH_SIZE)),
    ]);
    const last = keys.at(-1);
    if (last === undefined) {
      return;
    }
    onBatch(rows, keys);
    if (keys.length < BATCH_SIZE) {
      return;
    }
    range = IDBKeyRange.lowerBound(last, true);
  }
}

export async function readLedgerId(transaction: IDBTransaction): Promise<string | null> {
  const row: unknown = await requestResult(transaction.objectStore(SETTINGS).get(LEDGER_KEY));
  const value = (row as { value?: unknown } | undefined)?.value;
  return typeof value === 'string' && value !== '' ? value : null;
}

export async function ledgerIdOf(db: IDBDatabase): Promise<string | null> {
  return readLedgerId(db.transaction(SETTINGS));
}

export async function writeLedgerId(db: IDBDatabase, value: string): Promise<void> {
  const transaction = db.transaction(SETTINGS, 'readwrite');
  const done = transactionDone(transaction);
  transaction.objectStore(SETTINGS).put({ key: LEDGER_KEY, value, updatedAt: Date.now() });
  await done;
}

async function hasNoEntries(transaction: IDBTransaction): Promise<boolean> {
  for (const name of transaction.objectStoreNames) {
    if (
      !IGNORED_WHEN_EMPTY.has(name) &&
      (await requestResult(transaction.objectStore(name).count())) > 0
    ) {
      return false;
    }
  }
  return true;
}

export type Probe =
  | { state: 'missing' }
  | { state: 'shell'; version: number }
  | { state: 'present'; version: number; ledger: string | null; empty: boolean }
  | { state: 'error'; error: unknown };

// 無ければ null。無いデータベースを作ってしまわない。
export function openExisting(): Promise<IDBDatabase | null> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE);
    let missing = false;
    request.onupgradeneeded = () => {
      missing = true;
      request.transaction!.abort();
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = (event) => {
      event.preventDefault();
      if (missing) {
        resolve(null);
      } else {
        reject(request.error ?? new Error('IndexedDB'));
      }
    };
  });
}

export async function probeDatabase(): Promise<Probe> {
  let db: IDBDatabase | null = null;
  try {
    db = await openExisting();
    if (db === null) {
      return { state: 'missing' };
    }
    const names = storeNames(db);
    const { version } = db;
    if (names.length === 0) {
      return { state: 'shell', version };
    }
    const transaction = db.transaction(names);
    const ledger = names.includes(SETTINGS) ? await readLedgerId(transaction) : null;
    return { state: 'present', version, ledger, empty: await hasNoEntries(transaction) };
  } catch (error) {
    return { state: 'error', error };
  } finally {
    db?.close();
  }
}
// 改ざんを防ぐためではなく、確かめた後に中身が変わったことに気付くためのもの。
class Checksum {
  private a = 0xdeadbeef;
  private b = 0x41c6ce57;
  private length = 0;

  add(text: string): void {
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      this.a = Math.imul(this.a ^ code, 0x9e3779b1);
      this.a ^= this.a >>> 15;
      this.b = Math.imul(this.b ^ code, 0x5f356495);
      this.b ^= this.b >>> 13;
    }
    this.length += text.length;
  }

  digest(): string {
    return [this.a >>> 0, this.b >>> 0, this.length].map((part) => part.toString(16)).join('-');
  }
}

function sizeOnly(value: Blob, node: BlobNode): void {
  node.size = value.size;
}

function describeOpaque(kind: string, value: object): unknown {
  const { name } = value as { name?: unknown };
  return { $: 'opaque', kind, name: typeof name === 'string' ? name : null };
}
// versionchange の中でも計算できるよう、写真は中身を読まずに大きさと種類だけを使う。
export async function checksumOf(transaction: IDBTransaction): Promise<string> {
  const checksum = new Checksum();
  const options = { blob: sizeOnly, opaque: describeOpaque };
  for (const name of [...transaction.objectStoreNames].sort()) {
    checksum.add(JSON.stringify([name]));
    await readRows(transaction.objectStore(name), (rows, keys) => {
      rows.forEach((row, i) => {
        checksum.add(JSON.stringify([encode(keys[i], options), encode(row, options)]));
      });
    });
  }
  return checksum.digest();
}

function requestDeletion(): Promise<boolean> {
  return new Promise((resolve) => {
    const request = indexedDB.deleteDatabase(DATABASE);
    request.onsuccess = () => resolve(true);
    request.onerror = (event) => {
      event.preventDefault();
      resolve(false);
    };
  });
}

export type Creation = 'created' | 'not-new' | 'failed';

function createStores(db: IDBDatabase, contents: DatabaseContents): void {
  for (const { name, keyPath, autoIncrement, indexes } of contents.stores) {
    const store = db.createObjectStore(name, { keyPath, autoIncrement });
    for (const index of indexes) {
      const { unique, multiEntry } = index;
      store.createIndex(index.name, index.keyPath, { unique, multiEntry });
    }
  }
}

async function putRows(transaction: IDBTransaction, contents: DatabaseContents): Promise<void> {
  for (const { name, batches } of contents.stores) {
    const store = transaction.objectStore(name);
    for (const { rows, keys } of batches) {
      let last: IDBRequest<IDBValidKey> | undefined;
      rows.forEach((row, i) => {
        last = keys === null ? store.put(row) : store.put(row, keys[i]);
      });
      if (last !== undefined) {
        await requestResult(last);
      }
    }
  }
}
// open は呼ばれた時点で出す。空にする取引の中から呼ぶと、ほかのタブの要求より先に並ぶ。
export function createDatabase(contents: DatabaseContents): Promise<Creation> {
  return new Promise((resolve) => {
    const request = indexedDB.open(DATABASE, contents.version);
    let creating = false;
    let existing = false;
    request.onupgradeneeded = (event) => {
      const transaction = request.transaction!;
      if (event.oldVersion !== 0) {
        existing = true;
        transaction.abort();
        return;
      }
      creating = true;
      const abort = () => {
        try {
          transaction.abort();
        } catch {
          // もう中止されている。
        }
      };
      try {
        createStores(request.result, contents);
        putRows(transaction, contents).catch(abort);
      } catch {
        abort();
      }
    };
    request.onsuccess = () => {
      request.result.close();
      resolve(creating ? 'created' : 'not-new');
    };
    request.onerror = (event) => {
      event.preventDefault();
      resolve(existing || request.error?.name === 'VersionError' ? 'not-new' : 'failed');
    };
  });
}

export type Replacement = Creation | 'refused';
// 許されるかの確認・空にすること・作り直しの予約を、ほかの接続が入れない 1 つの取引の中で行う。
function replaceDatabase(
  version: number,
  allowed: (transaction: IDBTransaction) => Promise<boolean>,
  next: () => Promise<Creation>,
): Promise<Replacement> {
  return new Promise((resolve) => {
    const request = indexedDB.open(DATABASE, version + 1);
    let outcome: Promise<Creation> | null = null;
    let refused = false;
    let missing = false;
    const settle = () => {
      if (outcome !== null) {
        void outcome.then(resolve);
      } else if (missing) {
        void next().then(resolve);
      } else {
        resolve(refused ? 'refused' : 'failed');
      }
    };
    request.onupgradeneeded = (event) => {
      const db = request.result;
      const transaction = request.transaction!;
      db.onversionchange = () => db.close();
      if (event.oldVersion === 0) {
        missing = true;
        transaction.abort();
        return;
      }
      const empty = async () => {
        if (!(await allowed(transaction))) {
          refused = true;
          transaction.abort();
          return;
        }
        for (const name of storeNames(db)) {
          db.deleteObjectStore(name);
        }
        void requestDeletion();
        outcome = next();
      };
      empty().catch(() => {
        try {
          transaction.abort();
        } catch {
          // もう中止されている。
        }
      });
    };
    request.onsuccess = () => {
      request.result.close();
      settle();
    };
    request.onerror = (event) => {
      event.preventDefault();
      // 確認の後にほかの接続がバージョンを上げた場合。
      refused ||= request.error?.name === 'VersionError';
      settle();
    };
  });
}

export function replaceEmptyDatabase(
  version: number,
  contents: DatabaseContents,
): Promise<Replacement> {
  return replaceDatabase(version, hasNoEntries, () => createDatabase(contents));
}

export function replaceConfirmedDatabase(
  version: number,
  checksum: string,
  contents: DatabaseContents,
): Promise<Replacement> {
  return replaceDatabase(
    version,
    async (transaction) => (await checksumOf(transaction)) === checksum,
    () => createDatabase(contents),
  );
}
// 表が 1 つも無いことを、消す取引の中でもう一度確かめる。
export function deleteShell(version: number): Promise<boolean> {
  return new Promise((resolve) => {
    const request = indexedDB.open(DATABASE, version + 1);
    let deleted: Promise<boolean> | null = null;
    let missing = false;
    const settle = () => {
      if (deleted === null) {
        resolve(missing);
      } else {
        void deleted.then(resolve);
      }
    };
    request.onupgradeneeded = (event) => {
      const db = request.result;
      db.onversionchange = () => db.close();
      missing = event.oldVersion === 0;
      if (!missing && db.objectStoreNames.length === 0) {
        deleted = requestDeletion();
      } else {
        request.transaction!.abort();
      }
    };
    request.onsuccess = () => {
      request.result.close();
      settle();
    };
    request.onerror = (event) => {
      event.preventDefault();
      settle();
    };
  });
}
