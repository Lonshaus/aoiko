import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { db } from '../db/db';
import { getSetting, setSetting } from '../lib/settings';
import { setLocale } from '../paraglide/runtime';
import { backup } from '../stores/backup.svelte';
import { m } from '../paraglide/messages';

const gate = vi.hoisted(() => ({
  hold: new Map<string, Promise<void>>(),
  fail: new Set<string>(),
}));

vi.mock('../lib/settings', async (importOriginal) => {
  const original = await importOriginal<typeof import('../lib/settings')>();
  return {
    ...original,
    getSetting: async (key: Parameters<typeof original.getSetting>[0]) => {
      await gate.hold.get(key);
      if (gate.fail.has(key)) {
        throw new Error('read failed');
      }
      return original.getSetting(key);
    },
  };
});

const { default: BackupPanel } = await import('./BackupPanel.svelte');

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

function input(name: string): HTMLInputElement | null {
  return document.body.querySelector<HTMLInputElement>(`input[name="${name}"]`);
}

function dialog(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('[role="alertdialog"]');
}

function buttonIn(root: ParentNode, label: string): HTMLButtonElement | undefined {
  return [...root.querySelectorAll('button')].find((b) => (b.textContent ?? '').trim() === label);
}

beforeEach(async () => {
  setLocale('ja', { reload: false });
  await db.delete();
  await db.open();
  container = document.createElement('div');
  document.body.appendChild(container);
});

afterEach(async () => {
  if (instance !== undefined) {
    unmount(instance);
    instance = undefined;
  }
  container?.remove();
  container = undefined;
  gate.hold.clear();
  gate.fail.clear();
  await db.delete();
});

describe('BackupPanel の区分の選択', () => {
  beforeEach(async () => {
    await db.settings.put({
      key: 'backupParts',
      value: ['books', 'business', 'filer'],
      updatedAt: 1,
    });
    instance = mount(BackupPanel, { target: container!, props: {} });
    await waitFor(() => input('backup-parts-filer')?.checked === true);
  });

  test('旧の 2 つの切替は画面に無い', () => {
    const text = container!.textContent ?? '';
    expect(text).not.toContain('バックアップに API キーを含める');
    expect(text).not.toContain('申告者情報（利用者識別番号・氏名・住所・税務署）を含める');
    expect(text).toContain('バックアップに含める項目');
  });

  test('API キーを選ぶと backupParts に入る', async () => {
    input('backup-parts-apiKeys')!.click();
    await waitFor(() => input('backup-parts-apiKeys')!.checked);
    let saved: unknown;
    for (let i = 0; i < 100 && !Array.isArray(saved); i++) {
      const value = await getSetting('backupParts');
      saved = value?.includes('apiKeys') ? value : undefined;
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(saved).toEqual(['books', 'business', 'apiKeys', 'filer']);
  });

  test('帳簿データは外せない', () => {
    const books = input('backup-parts-books')!;
    expect(books.checked).toBe(true);
    expect(books.disabled).toBe(true);
  });

  test('書き出しの対話は backupParts から始まり、すべて外すと「書き出す」を押せない', async () => {
    buttonIn(container!, 'バックアップを書き出す')!.click();
    await waitFor(() => dialog() !== null && input('export-parts-books') !== null);
    const checked = [...dialog()!.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
      .filter((i) => i.checked)
      .map((i) => i.name);
    expect(checked).toEqual(['export-parts-books', 'export-parts-business', 'export-parts-filer']);
    const proceed = buttonIn(dialog()!, '書き出す')!;
    expect(proceed.disabled).toBe(false);
    for (const id of ['books', 'business', 'filer']) {
      input(`export-parts-${id}`)!.click();
      flushSync();
    }
    await waitFor(() => proceed.disabled);
    expect(input('export-parts-attachments')!.disabled).toBe(true);
    expect(await getSetting('backupParts')).toEqual(['books', 'business', 'filer']);
  });
});

describe('保持の設定の読み込み', () => {
  async function mountPanel(): Promise<{ count: HTMLSelectElement; days: HTMLSelectElement }> {
    instance = mount(BackupPanel, { target: container!, props: {} });
    flushSync();
    await waitFor(() => container!.querySelector('#backup-retention-count') !== null);
    await new Promise((resolve) => setTimeout(resolve, 30));
    flushSync();
    return {
      count: container!.querySelector<HTMLSelectElement>('#backup-retention-count')!,
      days: container!.querySelector<HTMLSelectElement>('#blob-retention-days')!,
    };
  }
  // 型付きの setSetting を通さず、復元や旧バージョンが残した想定外の値を直接置く。
  async function putRaw(key: string, value: unknown): Promise<void> {
    await db.settings.put({ key, value, updatedAt: Date.now() });
  }

  test('選択肢にある値はそのまま表示する', async () => {
    await setSetting('backupRetentionCount', 30);
    await setSetting('blobRetentionDays', 180);
    const { count, days } = await mountPanel();
    expect(count.value).toBe('30');
    expect(days.value).toBe('180');
  });

  test('未設定なら 0 を表示する', async () => {
    const { count, days } = await mountPanel();
    expect(count.value).toBe('0');
    expect(days.value).toBe('0');
  });

  test.each([
    ['選択肢に無い数値', 14, 60],
    ['数字の文字列', '30', '90'],
    ['数値でない値', null, { days: 30 }],
  ])('%s が残っていれば 0 を表示する', async (_name, countValue, daysValue) => {
    await putRaw('backupRetentionCount', countValue);
    await putRaw('blobRetentionDays', daysValue);
    const { count, days } = await mountPanel();
    expect(count.value).toBe('0');
    expect(days.value).toBe('0');
  });
});

describe('書き出しのボタンの色', () => {
  test('書き出しが古いときの「バックアップを書き出す」は、重ねても赤い塗りのままになる', async () => {
    instance = mount(BackupPanel, { target: container!, props: {} });
    await waitFor(() => backup.status !== 'initializing');
    // 設定の読み込みが残ったまま後始末で DB を閉じないように待つ。
    await new Promise((resolve) => setTimeout(resolve, 30));
    const { adapterKind, status, lastDownloadAt } = backup;
    try {
      backup.adapterKind = 'none';
      backup.status = 'unsupported';
      backup.lastDownloadAt = null;
      flushSync();
      const button = buttonIn(container!, 'バックアップを書き出す')!;
      expect(button.classList.contains('hover:bg-destructive/90')).toBe(true);
      expect(button.classList.contains('hover:bg-accent')).toBe(false);
      backup.lastDownloadAt = Date.now();
      flushSync();
      expect(button.classList.contains('hover:bg-destructive/90')).toBe(false);
      expect(button.classList.contains('hover:bg-accent')).toBe(true);
    } finally {
      backup.adapterKind = adapterKind;
      backup.status = status;
      backup.lastDownloadAt = lastDownloadAt;
    }
  });
});

describe('読み込み中の操作', () => {
  function isInert(el: Element): boolean {
    for (let node: Element | null = el; node !== null; node = node.parentElement) {
      if ((node as HTMLElement).inert === true) {
        return true;
      }
    }
    return false;
  }

  function controls(): boolean[] {
    return [
      input('backup-parts-books')!,
      container!.querySelector('#backup-retention-count')!,
      container!.querySelector('#blob-retention-days')!,
      buttonIn(container!, m.backup_panel_action_download_json())!,
    ].map(isInert);
  }

  test('3 つめの値を読むまで区分・保持の設定・書き出しは操作できない', async () => {
    let release!: () => void;
    gate.hold.set(
      'blobRetentionDays',
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    await setSetting('backupRetentionCount', 30);
    instance = mount(BackupPanel, { target: container!, props: {} });
    flushSync();
    await waitFor(
      () => container!.querySelector<HTMLSelectElement>('#backup-retention-count')!.value === '30',
    );
    expect(controls()).toEqual([true, true, true, true]);

    release();
    await waitFor(() => controls().every((v) => !v));
  });

  test('読み込みに失敗したら操作できないまま理由を出す', async () => {
    gate.fail.add('backupRetentionCount');
    instance = mount(BackupPanel, { target: container!, props: {} });

    await waitFor(() => container!.querySelector('[role="alert"]') !== null);
    expect(container!.querySelector('[role="alert"]')!.textContent).toContain(
      m.settings_load_failed(),
    );
    expect(controls()).toEqual([true, true, true, true]);
  });
});
