// 写しのテストで使う、OPFS・Web Locks・IndexedDB の代わりと、ページの開閉のまねごと。
import { Blob as NodeBlob, File as NodeFile } from 'node:buffer';
import { vi } from 'vitest';
import { db } from '../db/db';
import { ACCOUNTS_2026 } from '../tax-schema/2026';
import { newCopySession, writeCopy, type CopyOutcome } from './rescue-copy';
import type { Marker } from './rescue-marker';

export const MARKER_KEY = 'aoiko:rescue-marker';
export const REPLACE_KEY = 'aoiko:rescue-replace';
export const DAY_MS = 24 * 60 * 60 * 1000;

export type FileOperation = 'folder' | 'open' | 'list' | 'read' | 'write' | 'commit' | 'remove';
export type Gate = (operation: FileOperation, path: string) => Promise<void> | void;

interface FolderNode {
  files: Map<string, Uint8Array<ArrayBuffer>>;
  folders: Map<string, FolderNode>;
}

function emptyFolder(): FolderNode {
  return { files: new Map(), folders: new Map() };
}

function notFound(): DOMException {
  return new DOMException('not found', 'NotFoundError');
}

export function notReadable(): DOMException {
  return new DOMException('not readable', 'NotReadableError');
}
// 書き込みは close で一度に置き換わる。途中で止めれば、前の中身と書きかけのファイルが残る。
export class FakeOpfs {
  root = emptyFolder();
  gate: Gate = () => {};
  refuses = false;
  // 成功したと答えながら、違う中身を残す書き込み。
  corrupts: (path: string) => boolean = () => false;

  async getDirectory(): Promise<FileSystemDirectoryHandle> {
    if (this.refuses) {
      throw new DOMException('refused', 'SecurityError');
    }
    return this.folderHandle(this.root, '') as unknown as FileSystemDirectoryHandle;
  }

  private folderHandle(node: FolderNode, path: string) {
    const at = (name: string) => (path === '' ? name : `${path}/${name}`);
    return {
      kind: 'directory' as const,
      getDirectoryHandle: async (name: string, options?: { create?: boolean }) => {
        await this.gate('folder', at(name));
        let next = node.folders.get(name);
        if (next === undefined) {
          if (options?.create !== true) {
            throw notFound();
          }
          next = emptyFolder();
          node.folders.set(name, next);
        }
        return this.folderHandle(next, at(name));
      },
      getFileHandle: async (name: string, options?: { create?: boolean }) => {
        await this.gate('open', at(name));
        if (!node.files.has(name)) {
          if (options?.create !== true) {
            throw notFound();
          }
          node.files.set(name, new Uint8Array(0));
        }
        return this.fileHandle(node, name, at(name));
      },
      removeEntry: async (name: string, options?: { recursive?: boolean }) => {
        await this.gate('remove', at(name));
        if (node.folders.has(name) && options?.recursive === true) {
          node.folders.delete(name);
        } else if (!node.files.delete(name)) {
          throw notFound();
        }
      },
      entries: () => this.entries(node, path),
    };
  }

  private async *entries(node: FolderNode, path: string) {
    await this.gate('list', path);
    for (const name of [...node.files.keys()]) {
      yield [name, { kind: 'file' }] as const;
    }
    for (const name of [...node.folders.keys()]) {
      yield [name, { kind: 'directory' }] as const;
    }
  }

  private fileHandle(node: FolderNode, name: string, path: string) {
    return {
      kind: 'file' as const,
      getFile: async () => {
        const bytes = node.files.get(name);
        if (bytes === undefined) {
          throw notFound();
        }
        return {
          size: bytes.length,
          arrayBuffer: async () => {
            await this.gate('read', path);
            return bytes.slice().buffer;
          },
        };
      },
      createWritable: async () => {
        await this.gate('write', path);
        let pending = new Uint8Array(0);
        // ブラウザは、残っている書きかけのファイルを避けて空いた名前を付ける。
        let swap = `${name}.crswap`;
        for (let i = 1; node.files.has(swap); i++) {
          swap = `${name}.${i}.crswap`;
        }
        node.files.set(swap, pending);
        return {
          write: async (bytes: Uint8Array<ArrayBuffer>) => {
            pending = bytes.slice();
            node.files.set(swap, pending);
          },
          close: async () => {
            await this.gate('commit', path);
            node.files.delete(swap);
            node.files.set(name, this.corrupts(path) ? new Uint8Array([0]) : pending);
          },
          abort: async () => {
            node.files.delete(swap);
          },
        };
      },
    };
  }

  rescueFolder(): FolderNode | undefined {
    return this.root.folders.get('rescue');
  }
  // 比べやすいよう、rescue/ の中を「パス → 中身」にする。
  files(): Record<string, string> {
    const result: Record<string, string> = {};
    const walk = (node: FolderNode, prefix: string) => {
      for (const [name, bytes] of node.files) {
        result[prefix + name] = Buffer.from(bytes).toString('base64');
      }
      for (const [name, next] of node.folders) {
        walk(next, `${prefix}${name}/`);
      }
    };
    const folder = this.rescueFolder();
    if (folder !== undefined) {
      walk(folder, '');
    }
    return result;
  }

  setFiles(files: Record<string, string> | null): void {
    this.root.folders.delete('rescue');
    if (files === null) {
      return;
    }
    const folder = emptyFolder();
    this.root.folders.set('rescue', folder);
    for (const [path, data] of Object.entries(files)) {
      const segments = path.split('/');
      const name = segments.pop()!;
      let node = folder;
      for (const segment of segments) {
        const next = node.folders.get(segment) ?? emptyFolder();
        node.folders.set(segment, next);
        node = next;
      }
      node.files.set(name, new Uint8Array(Buffer.from(data, 'base64')));
    }
  }

  manifest(): Record<string, unknown> | null {
    const bytes = this.rescueFolder()?.files.get('manifest.json');
    if (bytes === undefined) {
      return null;
    }
    try {
      return JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
    } catch {
      return null;
    }
  }

  writeManifest(change: Record<string, unknown>): void {
    const text = JSON.stringify({ ...this.manifest(), ...change });
    this.rescueFolder()!.files.set('manifest.json', new TextEncoder().encode(text));
  }
}

interface LockEntry {
  name: string;
  shared: boolean;
  held: boolean;
  grant: () => void;
}

export class FakeLocks {
  private entries: LockEntry[] = [];

  request = (name: string, second: unknown, third?: unknown): Promise<unknown> => {
    const options = (typeof second === 'function' ? {} : second) as LockOptions;
    const act = (typeof second === 'function' ? second : third) as () => unknown;
    return new Promise((resolve, reject) => {
      const entry: LockEntry = {
        name,
        shared: options.mode === 'shared',
        held: false,
        grant: () => {
          entry.held = true;
          Promise.resolve()
            .then(act)
            .then(resolve, reject)
            .finally(() => this.drop(entry));
        },
      };
      options.signal?.addEventListener('abort', () => {
        if (!entry.held) {
          this.drop(entry);
          reject(new DOMException('aborted', 'AbortError'));
        }
      });
      this.entries.push(entry);
      this.grantNext();
    });
  };

  query = async () => ({
    held: this.entries.filter((e) => e.held).map(({ name }) => ({ name })),
    pending: this.entries.filter((e) => !e.held).map(({ name }) => ({ name })),
  });

  isHeld(name: string): boolean {
    return this.entries.some((entry) => entry.name === name && entry.held);
  }
  // 閉じたページの分も含めて手放す。
  releaseAll(): void {
    this.entries = [];
  }

  private drop(entry: LockEntry): void {
    this.entries = this.entries.filter((other) => other !== entry);
    this.grantNext();
  }

  private grantNext(): void {
    for (const entry of this.entries) {
      if (entry.held) {
        continue;
      }
      const before = this.entries.slice(0, this.entries.indexOf(entry));
      const conflict = before.some((o) => o.name === entry.name && !(o.shared && entry.shared));
      if (!conflict) {
        entry.grant();
      }
    }
  }
}

export interface FakeBrowser {
  opfs: FakeOpfs;
  locks: FakeLocks;
}

export function defineOn(target: object, name: string, value: unknown): void {
  Object.defineProperty(target, name, { configurable: true, writable: true, value });
}

export function installBrowser(): FakeBrowser {
  const opfs = new FakeOpfs();
  const locks = new FakeLocks();
  defineOn(navigator, 'storage', { getDirectory: () => opfs.getDirectory() });
  defineOn(navigator, 'locks', locks);
  defineOn(navigator, 'userAgent', 'Mozilla/5.0 Chrome/159.0.0.0 Safari/537.36');
  // structuredClone は Node の Blob しか写せない。
  vi.stubGlobal('Blob', NodeBlob);
  vi.stubGlobal('File', NodeFile);
  localStorage.removeItem(MARKER_KEY);
  sessionStorage.clear();
  return { opfs, locks };
}

export function uninstallBrowser(): void {
  for (const name of ['storage', 'locks', 'userAgent']) {
    Reflect.deleteProperty(navigator, name);
  }
  localStorage.removeItem(MARKER_KEY);
  sessionStorage.clear();
  vi.unstubAllGlobals();
}
// 待ち時間だけを縮める。待った回数や順番は変えない。
export function shortenWaits(): void {
  const { setTimeout: wait } = globalThis;
  vi.stubGlobal('setTimeout', ((act: () => void, ms = 0, ...rest: never[]) =>
    wait(act, ms >= 100 ? 1 : ms, ...rest)) as typeof setTimeout);
}

export function marker(): Marker | null {
  const raw = localStorage.getItem(MARKER_KEY);
  return raw === null ? null : (JSON.parse(raw) as Marker);
}

export function setMarker(value: Marker | null): void {
  if (value === null) {
    localStorage.removeItem(MARKER_KEY);
  } else {
    localStorage.setItem(MARKER_KEY, JSON.stringify(value));
  }
}

export const SET_MARKER = { id: 'm1', since: 1, starts: 0 } as const;

export function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function done(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
  });
}
// 無ければ null。無いことを確かめるだけで、作りはしない。
export function openRaw(): Promise<IDBDatabase | null> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('aoiko');
    let missing = false;
    request.onupgradeneeded = () => {
      missing = true;
      request.transaction!.abort();
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => (missing ? resolve(null) : reject(request.error));
  });
}

export async function deleteLedger(): Promise<void> {
  await result(indexedDB.deleteDatabase('aoiko'));
}

export async function createShell(version = 7): Promise<void> {
  await deleteLedger();
  const request = indexedDB.open('aoiko', version);
  (await result(request)).close();
}

export type Dump = { version: number; stores: Record<string, unknown[]> } | null;

export async function dump(): Promise<Dump> {
  const db = await openRaw();
  if (db === null) {
    return null;
  }
  const stores: Record<string, unknown[]> = {};
  const names = [...db.objectStoreNames];
  if (names.length > 0) {
    const transaction = db.transaction(names);
    for (const name of names) {
      stores[name] = await result(transaction.objectStore(name).getAll());
    }
  }
  db.close();
  return { version: db.version, stores };
}
// Dexie を通さずに書く、もう 1 つの接続。
export async function putRaw(rows: Record<string, unknown[]>): Promise<void> {
  const db = (await openRaw())!;
  const transaction = db.transaction(Object.keys(rows), 'readwrite');
  const finished = done(transaction);
  for (const [name, list] of Object.entries(rows)) {
    for (const row of list) {
      transaction.objectStore(name).put(row);
    }
  }
  await finished;
  db.close();
}

export function entry(id: string): { id: string; date: string; year: number } {
  return { id, date: '2026-06-30', year: 2026 };
}

export function setting(key: string, value: unknown) {
  return { key, value, updatedAt: 1 };
}

export async function entryIds(): Promise<string[] | null> {
  const contents = await dump();
  return contents === null
    ? null
    : (contents.stores.journalEntries ?? []).map((row) => (row as { id: string }).id);
}

// アプリと同じ定義の、行の無いデータベースを作る。
export async function createLedger(rows: Record<string, unknown[]> = {}): Promise<void> {
  await deleteLedger();
  await db.open();
  db.close();
  await putRaw({ accounts: ACCOUNT_ROWS, settings: [setting('disclaimerAcceptedAt', 1)], ...rows });
}

export async function connectRaw(): Promise<IDBDatabase> {
  return (await openRaw())!;
}
// いまの帳簿の写しを取る。
export async function takeCopy(session = newCopySession()): Promise<CopyOutcome> {
  return writeCopy(session, connectRaw);
}

export const ACCOUNT_ROWS = ACCOUNTS_2026.slice(0, 2);

export async function until(check: () => unknown, timeoutMs = 5000): Promise<void> {
  const start = performance.now();
  while (!(await check())) {
    if (performance.now() - start > timeoutMs) {
      throw new Error(`待ち切れない: ${check.toString()}`);
    }
    await new Promise((resolve) => setImmediate(resolve));
  }
}

// 開いているページのまねごと。モジュールを読み直すので、前のページの状態は残らない。
export interface Page {
  close: () => void;
}

const realAddEventListener = window.addEventListener;

export function openPage(): Page {
  vi.resetModules();
  const added: [string, EventListenerOrEventListenerObject][] = [];
  const add = realAddEventListener.bind(window);
  window.addEventListener = ((
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: AddEventListenerOptions,
  ) => {
    added.push([type, listener]);
    add(type, listener, options);
  }) as typeof window.addEventListener;
  return {
    close: () => {
      window.dispatchEvent(new Event('pagehide'));
      window.addEventListener = realAddEventListener;
      for (const [type, listener] of added) {
        window.removeEventListener(type, listener);
      }
    },
  };
}
