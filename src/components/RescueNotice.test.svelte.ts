import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { takeSettingsTarget } from '../lib/settings-target';
import { closedError } from '../lib/storage-error.test-helper';
import { m } from '../paraglide/messages';
import { rescue } from '../stores/rescue.svelte';
import RescueNotice from './RescueNotice.svelte';

const TIME = Date.UTC(2026, 11, 30, 3, 4, 5);
let target: HTMLElement;
let component: Record<string, unknown>;

beforeEach(() => {
  target = document.createElement('div');
  document.body.appendChild(target);
  component = mount(RescueNotice, { target });
});

afterEach(() => {
  unmount(component);
  target.remove();
  Object.assign(rescue, {
    copying: 'none',
    activeClosed: false,
    restored: null,
    other: null,
    lost: false,
    unreadPhotos: 0,
  });
  vi.restoreAllMocks();
});

function show(
  state: Partial<Pick<typeof rescue, 'copying' | 'restored' | 'other' | 'lost' | 'unreadPhotos'>>,
): void {
  Object.assign(rescue, state);
  flushSync();
}

const text = () => target.textContent ?? '';
const kinds = () =>
  [...target.querySelectorAll('[data-rescue]')].map((el) => el.getAttribute('data-rescue'));

function click(label: string, root: ParentNode = target): void {
  const found = [...root.querySelectorAll<HTMLElement>('button, a')].filter(
    (el) => el.textContent?.trim() === label,
  );
  found.at(-1)!.click();
  flushSync();
}

const time = () => new Date(TIME).toLocaleString('ja');
const restored = {
  kind: 'restored',
  time: TIME,
  entries: 3,
  lostPhotos: 0,
  leftOut: false,
} as const;
const other = { kind: 'other', time: TIME, entries: 7, reason: null } as const;
const dialog = () => document.querySelector('[role="alertdialog"]');

test('何も無ければ出さない', () => {
  expect(text().trim()).toBe('');
});

describe('写しを取っているとき', () => {
  test('知らせ、閉じられる', () => {
    show({ copying: 'active' });
    expect(text()).toContain(m.rescue_active());
    click(m.common_close());
    expect(kinds()).toEqual([]);
  });

  test('読めない写真があるときだけ、その枚数を知らせる', () => {
    const note = m.rescue_active_photos({ count: 2 });
    show({ copying: 'active' });
    expect(text()).not.toContain(m.rescue_active_photos({ count: 0 }));
    show({ unreadPhotos: 2 });
    expect(text()).toContain(note);
  });

  test('写せなくなったら、閉じた後でも出し、閉じるボタンは無い', () => {
    show({ copying: 'active' });
    click(m.common_close());
    show({ copying: 'blocked' });
    expect(text()).toContain(m.rescue_blocked());
    expect(text()).not.toContain(m.common_close());
    show({ copying: 'active' });
    expect(kinds()).toEqual([]);
  });

  test('バックアップの欄へ送る', () => {
    show({ copying: 'blocked' });
    click(m.backup_notice_action_operate());
    expect(takeSettingsTarget()).toBe('backup');
  });

  test('設定画面を開いているときは、その場でバックアップの欄へ送る', () => {
    const section = document.createElement('div');
    section.id = 'settings-backup';
    const scroll = vi.fn();
    section.scrollIntoView = scroll;
    document.body.appendChild(section);
    show({ copying: 'blocked' });
    click(m.backup_notice_action_operate());
    expect(scroll).toHaveBeenCalledOnce();
    expect(takeSettingsTarget()).toBeNull();
    section.remove();
  });
});

describe('写しから戻したとき', () => {
  test('時刻と件数を出し、閉じられる', () => {
    show({ restored, copying: 'active' });
    expect(kinds()).toEqual(['restored']);
    expect(text()).toContain(m.rescue_restored({ time: time(), count: 3 }));
    expect(text()).not.toContain(m.rescue_restored_settings());
    expect(text()).not.toContain('証憑写真');
    click(m.common_close());
    expect(kinds()).toEqual([]);
  });

  test('写しに無い設定と、戻せなかった写真は、あるときだけ知らせる', () => {
    show({ restored: { ...restored, lostPhotos: 2, leftOut: true } });
    expect(text()).toContain(m.rescue_restored_settings());
    expect(text()).toContain(m.rescue_restored_photos({ count: 2 }));
  });
});

describe('別の帳簿の写しがあるとき', () => {
  test.each([
    [null, null],
    ['broken', () => m.rescue_other_broken()],
    ['unreadable', () => m.rescue_other_unreadable()],
  ] as const)('理由 %s', (reason, message) => {
    show({ other: { ...other, reason } });
    expect(text()).toContain(m.rescue_other({ time: time(), count: 7 }));
    expect(text()).not.toContain(m.common_close());
    for (const each of [m.rescue_other_broken(), m.rescue_other_unreadable()]) {
      expect(text().includes(each)).toBe(each === message?.());
    }
  });

  test('入れ替えは、確かめた後にだけ行う', async () => {
    const replace = vi.spyOn(rescue, 'replaceWithCopy').mockResolvedValue();
    show({ other });
    click(m.rescue_other_put_back());
    expect(dialog()!.textContent).toContain(m.rescue_other_put_back_confirm());
    expect(replace).not.toHaveBeenCalled();
    click(m.rescue_other_put_back(), dialog()!);
    await vi.waitFor(() => expect(replace).toHaveBeenCalledOnce());
  });

  test('削除は、確かめた後にだけ行い、取り消せる', async () => {
    const remove = vi.spyOn(rescue, 'deleteOther').mockResolvedValue(true);
    show({ other });
    click(m.rescue_other_delete());
    expect(dialog()!.textContent).toContain(m.rescue_other_delete_confirm());
    click(m.common_cancel(), dialog()!);
    expect(remove).not.toHaveBeenCalled();
    click(m.rescue_other_delete());
    click(m.rescue_other_delete(), dialog()!);
    await vi.waitFor(() => expect(remove).toHaveBeenCalledOnce());
  });

  test('削除しきれなければ知らせる', async () => {
    vi.spyOn(rescue, 'deleteOther').mockResolvedValue(false);
    show({ other });
    click(m.rescue_other_delete());
    click(m.rescue_other_delete(), dialog()!);
    await vi.waitFor(() => expect(text()).toContain(m.settings_clear_failed()));
  });

  test('帳簿を読めずに入れ替えを始められなければ、理由を出す', async () => {
    vi.spyOn(rescue, 'replaceWithCopy').mockRejectedValue(closedError());
    show({ other });
    click(m.rescue_other_put_back());
    click(m.rescue_other_put_back(), dialog()!);
    await vi.waitFor(() => expect(text()).toContain(m.common_storage_closed()));
  });
});

test('帳簿が見つからないことを知らせ、閉じられる。出している間は写しの知らせを出さない', () => {
  const close = vi.spyOn(rescue, 'closeLost').mockImplementation(() => {
    rescue.lost = false;
  });
  show({ lost: true, copying: 'active' });
  expect(kinds()).toEqual(['lost']);
  expect(text()).toContain(m.rescue_lost());
  expect(text()).toContain(m.backup_notice_action_operate());
  click(m.common_close());
  expect(close).toHaveBeenCalledOnce();
  expect(kinds()).toEqual(['active']);
});
