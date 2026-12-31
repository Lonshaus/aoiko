// 保存済みの設定を読み終えるまで、その値を出したり保存したりする欄は操作できない。
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { db } from '../db/db';
import { stashRestoreNotice } from '../lib/restore-notice';
import { m } from '../paraglide/messages';
import { backup } from '../stores/backup.svelte';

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
let scrolled = 0;
const MOUNT_SENTINEL = 'ZZZ9';
const CONTAINER_TITLES = [
  m.settings_basic_title,
  m.settings_consumption_tax_title,
  m.settings_filer_title,
  m.settings_carryover_title,
  m.settings_asset_title,
  m.settings_llm_title,
  m.settings_accountant_export_title,
  m.settings_home_office_title,
];

function heading(title: string): HTMLElement {
  const el = [...container!.querySelectorAll('h3')].find(
    (h) => (h.textContent ?? '').trim() === title,
  );
  if (!el) {
    throw new Error(`見出しが無い: ${title}`);
  }
  return el;
}

function button(label: string): HTMLButtonElement {
  const el = [...container!.querySelectorAll('button')].find(
    (b) => (b.textContent ?? '').trim() === label,
  );
  if (!el) {
    throw new Error(`ボタンが無い: ${label}`);
  }
  return el;
}

function isInert(el: Element): boolean {
  for (let node: Element | null = el; node !== null; node = node.parentElement) {
    if ((node as HTMLElement).inert === true) {
      return true;
    }
  }
  return false;
}

function containersInert(): boolean[] {
  return CONTAINER_TITLES.map((title) => isInert(heading(title())));
}

function hold(key: string): () => void {
  let release!: () => void;
  gate.hold.set(
    key,
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  return release;
}

function render(): void {
  container = document.createElement('div');
  document.body.appendChild(container);
  instance = mount(Settings, { target: container, props: {} });
  flushSync();
}

const loaded = () => (container!.textContent ?? '').includes(MOUNT_SENTINEL);

beforeEach(async () => {
  await db.delete();
  await db.open();
  originalScrollIntoView = Element.prototype.scrollIntoView;
  scrolled = 0;
  Element.prototype.scrollIntoView = () => {
    scrolled++;
  };
  await db.settings.put({
    key: 'homeOfficeAccountRatios',
    value: { [MOUNT_SENTINEL]: '0.30' },
    updatedAt: Date.now(),
  });
});

afterEach(async () => {
  vi.useRealTimers();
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
  gate.hold.clear();
  gate.fail.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await db.delete();
});

describe('設定の読み込み中の操作', () => {
  test('最後の値を読むまで 8 つの欄は操作できず、読み終えると操作できる', async () => {
    vi.spyOn(backup, 'canRead', 'get').mockReturnValue(true);
    const { adapterKind, status } = backup;
    const release = hold('homeOfficeAccountRatios');
    render();
    try {
      await waitFor(() => backup.status !== 'initializing');
      backup.adapterKind = 'fsa';
      backup.status = 'idle';
      flushSync();
      await new Promise((r) => setTimeout(r, 50));

      expect(containersInert()).toEqual(CONTAINER_TITLES.map(() => true));
      expect(isInert(button(m.settings_restore_folder()))).toBe(false);
      expect(isInert(heading(m.settings_restore_title()))).toBe(false);
      expect(isInert(heading(m.settings_data_title()))).toBe(false);
      expect(isInert(button(m.backup_panel_action_backup_now()))).toBe(false);
      expect(isInert(button(m.backup_panel_action_change_folder()))).toBe(false);

      release();
      await waitFor(loaded);
      await waitFor(() => containersInert().every((v) => !v));
    } finally {
      backup.adapterKind = adapterKind;
      backup.status = status;
    }
  });

  test('読み込みに失敗したら欄は操作できないまま理由を出し、復元の結果と移動は行う', async () => {
    gate.fail.add('currentYear');
    stashRestoreNotice({ tables: 2, rows: 5, missingBlobCount: 0 });
    render();

    await waitFor(() => container!.querySelector('[role="alert"]') !== null);
    expect(container!.querySelector('[role="alert"]')!.textContent).toContain(
      m.settings_load_failed(),
    );
    expect(containersInert()).toEqual(CONTAINER_TITLES.map(() => true));
    await waitFor(() => scrolled === 1);
    expect(container!.textContent).toContain(m.settings_restore_success({ tables: 2, rows: 5 }));
  });

  test('応答の無い AI への問い合わせは、制限時間で打ち切って操作できるようにする', async () => {
    const ask = vi.fn(() => new Promise<number>(() => {}));
    vi.stubGlobal('window', Object.assign(window, { __aoikoNative: { appleAiAvailability: ask } }));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    render();
    await waitFor(() => ask.mock.calls.length > 0);
    await vi.advanceTimersByTimeAsync(2000);
    expect(containersInert()).toEqual(CONTAINER_TITLES.map(() => true));

    await vi.advanceTimersByTimeAsync(1100);
    await waitFor(loaded);
    await waitFor(() => containersInert().every((v) => !v));
  });
});
