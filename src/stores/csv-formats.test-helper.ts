// テスト専用：csv-formats.svelte の代わりに vi.mock で差し込む、外から状態を変えられる一覧。
// アプリのコードからは import しない。
import { createSubscriber } from 'svelte/reactivity';
import type { FormatOrigin, ResolvedFormat, UnusableRow } from '../parsers/_declarative/resolve';
import type { CsvParser } from '../parsers/types';

export interface FakeCsvFormatsState {
  available: ResolvedFormat[];
  stored: ResolvedFormat[];
  unusable: UnusableRow[];
  enabled: boolean;
  error: string | null;
}

export function formatEntry(
  parser: CsvParser,
  origin: FormatOrigin = 'builtin',
  recordId: string | null = null,
  updatedAt = 0,
): ResolvedFormat {
  return { parser, origin, recordId, updatedAt };
}

export function builtinEntries(parsers: readonly CsvParser[]): ResolvedFormat[] {
  return parsers.map((p) => formatEntry(p));
}

export class FakeCsvFormatsStore {
  private readonly initial: FakeCsvFormatsState;
  private state: FakeCsvFormatsState;
  private readonly listeners = new Set<() => void>();
  private update: () => void = () => {};
  private readonly subscribe = createSubscriber((update) => {
    this.update = update;
    return () => {
      this.update = () => {};
    };
  });

  constructor(parsers: readonly CsvParser[]) {
    const available = builtinEntries(parsers);
    this.initial = { available, stored: available, unusable: [], enabled: false, error: null };
    this.state = { ...this.initial };
  }

  get available(): ResolvedFormat[] {
    this.subscribe();
    return this.state.available;
  }

  get stored(): ResolvedFormat[] {
    this.subscribe();
    return this.state.stored;
  }

  get unusable(): UnusableRow[] {
    this.subscribe();
    return this.state.unusable;
  }

  get enabled(): boolean {
    this.subscribe();
    return this.state.enabled;
  }

  get error(): string | null {
    this.subscribe();
    return this.state.error;
  }

  find(name: string): ResolvedFormat | undefined {
    return this.available.find((f) => f.parser.name === name);
  }

  whenReady(): Promise<void> {
    return Promise.resolve();
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  // 本物の liveQuery の next と同じく、状態を更新してから登録された関数を呼ぶ。
  emit(next: Partial<FakeCsvFormatsState>): void {
    this.state = { ...this.state, ...next };
    this.update();
    for (const listener of [...this.listeners]) {
      listener();
    }
  }
  // テストの後片付け用。登録された関数は呼ばない。
  reset(): void {
    this.state = { ...this.initial };
    this.update();
  }
}
