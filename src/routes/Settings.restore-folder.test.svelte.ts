// 保存先フォルダから読んだ後は、ほかの日時のバックアップを一覧から選び直せる。
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type { FolderRestoreSource } from '../backup';
import { db } from '../db/db';
import { m } from '../paraglide/messages';
import { backup } from '../stores/backup.svelte';

const { default: Settings } = await import('./Settings.svelte');

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('waitFor タイムアウト');
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

let container: HTMLElement | undefined;
let instance: Record<string, unknown> | undefined;
let originalScrollIntoView: typeof Element.prototype.scrollIntoView | undefined;
// onMount の読み込みが終わるまで待つための目印（Settings.restore-scroll と同じ）。
const MOUNT_SENTINEL = 'ZZZ9';
const NEWEST = '2026-08-09T120000Z.json';
const OLDER = '2026-08-08T093000Z.json';
const OLDEST = '2026-08-07T000000Z.json';

function entries(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    id: `e${i}`,
    date: '2026-05-01',
    year: 2026,
    description: 'x',
    status: 'confirmed',
    source: 'manual',
    createdAt: 1,
    confirmedAt: 1,
  }));
}

function source(name: string, count: number): FolderRestoreSource {
  return {
    payload: {
      version: 1,
      exportedAt: '2026-08-09T12:00:00.000Z',
      tables: { journalEntries: entries(count) },
    },
    attachmentBlobs: new Map(),
    snapshotName: name,
    skippedSnapshots: 0,
    corruptAttachmentCount: 0,
    notDownloadedCount: 0,
    snapshotNames: [NEWEST, OLDER, OLDEST],
  };
}

function select(): HTMLSelectElement | null {
  return container!.querySelector<HTMLSelectElement>('select[name="restoreSnapshot"]');
}

function button(label: string): HTMLButtonElement | undefined {
  return [...container!.querySelectorAll('button')].find(
    (b) => (b.textContent ?? '').trim() === label,
  );
}

function has(text: string): boolean {
  return (container!.textContent ?? '').includes(text);
}

function choose(name: string): void {
  const el = select()!;
  el.value = name;
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

function chooseFile(count: number): void {
  const input = container!.querySelector<HTMLInputElement>(
    'input[type="file"][accept*=".json"][accept*=".zip"]',
  )!;
  const body = {
    version: 1,
    exportedAt: '2026-10-04T00:00:00.000Z',
    tables: { journalEntries: entries(count) },
  };
  Object.defineProperty(input, 'files', {
    value: [new File([JSON.stringify(body)], 'backup.json', { type: 'application/json' })],
    configurable: true,
  });
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

async function readFolder(): Promise<void> {
  button(m.settings_restore_folder())!.click();
  await waitFor(() => button(m.settings_restore_apply()) !== undefined);
}

beforeEach(async () => {
  await db.delete();
  await db.open();
  originalScrollIntoView = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = () => {};
  vi.spyOn(backup, 'canRead', 'get').mockReturnValue(true);
  vi.spyOn(backup, 'readLatestSnapshot').mockResolvedValue(source(OLDER, 3));
  await db.settings.put({
    key: 'homeOfficeAccountRatios',
    value: { [MOUNT_SENTINEL]: '0.30' },
    updatedAt: Date.now(),
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  instance = mount(Settings, { target: container, props: {} });
  await waitFor(() => has(MOUNT_SENTINEL));
});

afterEach(async () => {
  if (instance !== undefined) {
    unmount(instance);
    instance = undefined;
  }
  container?.remove();
  container = undefined;
  if (originalScrollIntoView) {
    Element.prototype.scrollIntoView = originalScrollIntoView;
  } else {
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  }
  vi.restoreAllMocks();
  await db.delete();
});

describe('保存先フォルダの日時の一覧', () => {
  test('新しい順に日時で並び、読み込んだものが選ばれる', async () => {
    expect(select()).toBeNull();
    await readFolder();

    const options = [...select()!.options];
    expect(options.map((o) => o.value)).toEqual([NEWEST, OLDER, OLDEST]);
    expect(options.map((o) => (o.textContent ?? '').trim())).toEqual(
      ['2026-08-09T12:00:00Z', '2026-08-08T09:30:00Z', '2026-08-07T00:00:00Z'].map((iso) =>
        new Date(iso).toLocaleString('ja-JP'),
      ),
    );
    expect(select()!.value).toBe(OLDER);
    expect(select()!.closest('label')!.textContent).toContain(m.settings_restore_snapshot_label());
    expect(has(m.settings_restore_summary_entries({ count: 3 }))).toBe(true);
  });

  test('選び直すとそのバックアップを読み込む。読み込み中は選べない', async () => {
    let finish!: (value: FolderRestoreSource) => void;
    const read = vi.spyOn(backup, 'readSnapshotByName').mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await readFolder();

    choose(NEWEST);
    flushSync();
    expect(select()!.disabled).toBe(true);
    finish(source(NEWEST, 7));
    await waitFor(() => has(m.settings_restore_summary_entries({ count: 7 })));

    expect(read.mock.calls[0]![0]).toBe(NEWEST);
    expect(select()!.disabled).toBe(false);
    expect(select()!.value).toBe(NEWEST);
    expect(has(m.settings_restore_selected({ name: NEWEST }))).toBe(true);
  });

  test('読めないものを選ぶとエラーを出し、復元ボタンを出さず、一覧は残る', async () => {
    vi.spyOn(backup, 'readSnapshotByName').mockResolvedValue(null);
    await readFolder();

    choose(OLDEST);
    await waitFor(() => has(m.settings_restore_snapshot_unreadable()));

    expect(button(m.settings_restore_apply())).toBeUndefined();
    expect(select()!.value).toBe(OLDEST);
    expect(select()!.disabled).toBe(false);
  });

  test('ファイルを選ぶと一覧が消え、ファイルの仕訳の件数が出る', async () => {
    await readFolder();
    expect(select()).not.toBeNull();
    chooseFile(2);
    await waitFor(() => has(m.settings_restore_summary_entries({ count: 2 })));

    expect(select()).toBeNull();
  });

  test.each(['成功', '失敗'])(
    'フォルダを読んでいる間にファイルを選んだら、後から届く%sは画面に出さない',
    async (outcome) => {
      let settle!: () => void;
      vi.spyOn(backup, 'readLatestSnapshot').mockReturnValue(
        new Promise((resolve, reject) => {
          settle = () =>
            outcome === '成功' ? resolve(source(NEWEST, 7)) : reject(new Error('遅れた失敗'));
        }),
      );
      button(m.settings_restore_folder())!.click();
      chooseFile(2);
      await waitFor(() => has(m.settings_restore_summary_entries({ count: 2 })));
      settle();
      await new Promise((r) => setTimeout(r, 30));

      expect(has(m.settings_restore_selected({ name: 'backup.json' }))).toBe(true);
      expect(has(m.settings_restore_summary_entries({ count: 2 }))).toBe(true);
      expect(has('遅れた失敗')).toBe(false);
      expect(select()).toBeNull();
      expect(button(m.settings_restore_folder())!.disabled).toBe(false);
    },
  );

  test('ファイルを選んだら入力欄を空にし、同じファイルを選び直せるようにする', async () => {
    const input = container!.querySelector<HTMLInputElement>(
      'input[type="file"][accept*=".json"][accept*=".zip"]',
    )!;
    const cleared = vi.fn();
    Object.defineProperty(input, 'value', { set: cleared, get: () => '', configurable: true });
    chooseFile(2);
    await waitFor(() => has(m.settings_restore_summary_entries({ count: 2 })));

    expect(cleared).toHaveBeenCalledWith('');
  });

  test('後から届くファイルの失敗は、読み込んだフォルダの結果に重ねない', async () => {
    let fail!: () => void;
    const held = new Promise<string>((_, reject) => {
      fail = () => reject(new Error('遅れた失敗'));
    });
    vi.spyOn(File.prototype, 'text').mockReturnValue(held);
    chooseFile(2);
    await new Promise((r) => setTimeout(r, 30));
    await readFolder();
    fail();
    await new Promise((r) => setTimeout(r, 30));

    expect(has('遅れた失敗')).toBe(false);
    expect(has(m.settings_restore_selected({ name: OLDER }))).toBe(true);
  });

  test('ファイルを読んでいる間にフォルダを読んだら、フォルダのほうを出す', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const readText = File.prototype.text;
    vi.spyOn(File.prototype, 'text').mockImplementation(async function (this: File) {
      await held;
      return readText.call(this);
    });
    chooseFile(2);
    await new Promise((r) => setTimeout(r, 30));
    await readFolder();
    release();
    await new Promise((r) => setTimeout(r, 30));

    expect(has(m.settings_restore_selected({ name: OLDER }))).toBe(true);
    expect(has(m.settings_restore_summary_entries({ count: 3 }))).toBe(true);
  });

  test('キーボードで選び直しても、フォーカスは一覧に残る', async () => {
    vi.spyOn(backup, 'readSnapshotByName').mockImplementation(async (name) => {
      // ブラウザは無効にした要素からフォーカスを外すが、テスト環境は外さない。
      select()!.blur();
      return source(name, 7);
    });
    await readFolder();
    select()!.focus();

    choose(NEWEST);
    await waitFor(() => has(m.settings_restore_summary_entries({ count: 7 })));
    await waitFor(() => document.activeElement === select());
  });

  test('読み込み中にほかの欄へ移ったら、フォーカスを取り戻さない', async () => {
    const other = document.createElement('input');
    container!.appendChild(other);
    vi.spyOn(backup, 'readSnapshotByName').mockImplementation(async (name) => {
      other.focus();
      return source(name, 7);
    });
    await readFolder();
    select()!.focus();

    choose(NEWEST);
    await waitFor(() => has(m.settings_restore_summary_entries({ count: 7 })));
    await new Promise((r) => setTimeout(r, 30));

    expect(document.activeElement).toBe(other);
  });

  test('読み直して何も見付からなければ一覧が消える', async () => {
    await readFolder();
    expect(select()).not.toBeNull();
    vi.spyOn(backup, 'readLatestSnapshot').mockResolvedValue(null);

    button(m.settings_restore_folder())!.click();
    await waitFor(() => has(m.settings_restore_folder_empty()));

    expect(select()).toBeNull();
  });
});
