import { liveQuery, type Subscription } from 'dexie';
import { db } from '../db/db';
import { BUILTIN_DEFINITIONS } from '../parsers';
import {
  resolveFormats,
  unusableRows,
  type ResolvedFormat,
  type UnusableRow,
} from '../parsers/_declarative/resolve';
// 取込に使える CSV 形式の一覧。csvFormats 表と設定を liveQuery で購読し、組み込みと合わせて並べる。
// stored は設定に関わらず、保存された形式を使える状態で解決したもの（名前の重なりの確認用）。
// unusable は読めない・定義に問題がある行で、取込には使われないが件数の上限には数えられる。
// 取込の下書きは onChange で変化を受け取る（$effect の中で $state を書かないため）。
class CsvFormatsStore {
  available = $state.raw<ResolvedFormat[]>(resolveFormats(BUILTIN_DEFINITIONS, [], false));
  stored = $state.raw<ResolvedFormat[]>(resolveFormats(BUILTIN_DEFINITIONS, [], true));
  unusable = $state.raw<UnusableRow[]>([]);
  enabled = $state(false);
  error = $state<string | null>(null);

  private readonly listeners = new Set<() => void>();
  private readonly ready: Promise<void>;
  private markReady: () => void = () => {};
  private readonly subscription: Subscription;

  constructor() {
    this.ready = new Promise((resolve) => {
      this.markReady = resolve;
    });
    this.subscription = liveQuery(async () => {
      const rows = await db.csvFormats.toArray();
      const setting = await db.settings.get('customCsvFormatsEnabled');
      return { rows, enabled: setting?.value === true };
    }).subscribe({
      next: ({ rows, enabled }) => {
        this.available = resolveFormats(BUILTIN_DEFINITIONS, rows, enabled);
        this.stored = resolveFormats(BUILTIN_DEFINITIONS, rows, true);
        this.unusable = unusableRows(rows);
        this.enabled = enabled;
        this.error = null;
        this.markReady();
        this.notify();
      },
      error: (e: unknown) => {
        this.error = e instanceof Error ? e.message : String(e);
        this.markReady();
        this.notify();
      },
    });
  }

  find(name: string): ResolvedFormat | undefined {
    return this.available.find((f) => f.parser.name === name);
  }
  // 最初の結果かエラーが届くまで待つ。それまでの available は組み込みだけ。
  whenReady(): Promise<void> {
    return this.ready;
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  dispose(): void {
    this.subscription.unsubscribe();
    this.listeners.clear();
  }

  private notify(): void {
    for (const listener of [...this.listeners]) {
      listener();
    }
  }
}

export type { CsvFormatsStore };

export function createCsvFormatsStore(): CsvFormatsStore {
  return new CsvFormatsStore();
}

export const csvFormats = createCsvFormatsStore();
