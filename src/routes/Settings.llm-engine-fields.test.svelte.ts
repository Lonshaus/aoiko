// エンジンごとに出す入力欄を切り替えているので、Gemini 選択時だけ鍵欄が出るかを見る。
// select の change イベント経由の再現は happy-dom が `:checked` 疑似セレクタを
// 実装していないため使えない（bind:value の内部実装が依存する）。DB に保存済みの
// エンジンを読み込ませる経路で確かめる。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { mount, unmount } from 'svelte';
import { db } from '../db/db';
import { setSetting } from '../lib/settings';
import { m } from '../paraglide/messages';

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
// onMount の直列読み込みが終わる前に afterEach の db.delete() が走ると DatabaseClosedError が未処理で残るため、最後に読む設定に目印を仕込んで表示まで待つ。
const MOUNT_SENTINEL = 'ZZZ9';

async function renderSettings(): Promise<HTMLElement> {
  await db.settings.put({
    key: 'homeOfficeAccountRatios',
    value: { [MOUNT_SENTINEL]: '0.30' },
    updatedAt: Date.now(),
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  instance = mount(Settings, { target: container, props: {} });
  const el = container;
  await waitFor(() => el.querySelector('option[value="gemini"]') !== null);
  await waitFor(() => (el.textContent ?? '').includes(MOUNT_SENTINEL));
  return el;
}

function findGeminiKeyInput(el: HTMLElement): HTMLInputElement | null {
  return el.querySelector('input[placeholder="AIza..."]');
}

beforeEach(async () => {
  await db.delete();
  await db.open();
});

afterEach(async () => {
  if (instance !== undefined) {
    unmount(instance);
    instance = undefined;
  }
  if (container !== undefined) {
    container.remove();
    container = undefined;
  }
  await db.delete();
});

describe('LLM 連動: エンジンごとの入力欄の出し分け', () => {
  test('gemini 選択時: Gemini API キー欄が出る', async () => {
    const el = await renderSettings();
    expect(findGeminiKeyInput(el)).not.toBeNull();
  });

  test('openai-compatible 選択時: Gemini API キー欄は出ない', async () => {
    await setSetting('aiEngine', 'openai-compatible');
    const el = await renderSettings();
    await waitFor(() => findGeminiKeyInput(el) === null);
    expect(findGeminiKeyInput(el)).toBeNull();
  });
});

describe('LLM 連動: 選択肢の無い値が保存に残っている場合', () => {
  test('disabled の選択肢として生値を出す', async () => {
    await setSetting('aiEngine', 'tesseract' as never);
    const el = await renderSettings();
    await waitFor(() => el.querySelector('option[value="tesseract"]') !== null);
    const option = el.querySelector<HTMLOptionElement>('option[value="tesseract"]');
    expect(option).not.toBeNull();
    expect(option?.disabled).toBe(true);
  });

  test('選び直さずに保存しても disabled の選択肢は残り、select は空欄にならない', async () => {
    await setSetting('aiEngine', 'tesseract' as never);
    const el = await renderSettings();
    await waitFor(() => el.querySelector('option[value="tesseract"]') !== null);
    const section = Array.from(el.querySelectorAll('section')).find((s) =>
      (s.textContent ?? '').includes('AI 機能'),
    );
    if (section === undefined) {
      throw new Error('AI 機能セクションが見つからない');
    }
    const saveButton = Array.from(section.querySelectorAll('button')).find((b) =>
      (b.textContent ?? '').includes('保存'),
    );
    if (saveButton === undefined) {
      throw new Error('保存ボタンが見つからない');
    }
    saveButton.click();
    await waitFor(() => (el.textContent ?? '').includes('保存しました'));
    const select = section.querySelector('select') as HTMLSelectElement;
    expect(section.querySelector('option[value="tesseract"]')).not.toBeNull();
    expect(select.value).toBe('tesseract');
  });
});

describe('送信前確認の省略', () => {
  test('「AI に候補を聞く」の省略は、ほかの機能とは別の設定になる', async () => {
    const el = await renderSettings();
    const box = (label: string) =>
      Array.from(el.querySelectorAll('label'))
        .find((l) => l.textContent?.trim() === label)
        ?.querySelector<HTMLInputElement>('input[type="checkbox"]');
    const suggest = box(m.settings_basic_skip_suggest_send_confirm())!;
    expect(suggest.checked).toBe(false);
    suggest.click();
    await waitFor(() => suggest.checked);
    await vi.waitFor(async () =>
      expect((await db.settings.get('skipSuggestSendConfirm'))?.value).toBe(true),
    );
    expect(await db.settings.get('skipExternalSendConfirm')).toBeUndefined();
    expect(box(m.settings_basic_skip_external_send_confirm())!.checked).toBe(false);
  });
});
