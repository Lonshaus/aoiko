import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderRescueError, renderStartupError } from './startup-error';

describe('renderStartupError', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="app"></div>';
  });

  it('日本語・英語・繁体中国語の見出しを #app に表示する', () => {
    renderStartupError(new Error('boom'));
    const text = document.getElementById('app')?.textContent ?? '';
    expect(text).toContain('aoiko を起動できませんでした');
    expect(text).toContain('aoiko failed to start');
    expect(text).toContain('aoiko 無法啟動');
    expect(text).toContain('boom');
  });

  it('詳細の < > & を取り除く', () => {
    renderStartupError(new Error('a<b>c&d'));
    const text = document.getElementById('app')?.textContent ?? '';
    expect(text).toContain('abcd');
    expect(document.getElementById('app')?.querySelector('b')).toBeNull();
  });

  const CHUNK_LOAD_ERRORS = [
    [
      'Chromium',
      'Failed to fetch dynamically imported module: https://aoiko.example/assets/main.js',
    ],
    ['Firefox', 'error loading dynamically imported module: https://aoiko.example/assets/main.js'],
    ['WebKit', 'Importing a module script failed.'],
  ] as const;
  const RELOAD = {
    ja: 'アプリの一部を読み込めませんでした',
    en: 'Could not load part of the app',
    zh: '無法載入應用程式的一部分',
  };
  const STORAGE = {
    ja: 'ブラウザのストレージ（IndexedDB）にアクセスできませんでした',
    en: 'Could not access browser storage (IndexedDB)',
    zh: '無法存取瀏覽器儲存空間（IndexedDB）',
  };

  function rendered(e: unknown): string {
    renderStartupError(e);
    return document.getElementById('app')?.textContent ?? '';
  }

  it.each(CHUNK_LOAD_ERRORS)(
    '%s のモジュール読み込み失敗は、再読み込みの案内を 3 言語で出す',
    (_engine, message) => {
      const text = rendered(new TypeError(message));
      for (const phrase of Object.values(RELOAD)) {
        expect(text).toContain(phrase);
      }
      for (const phrase of Object.values(STORAGE)) {
        expect(text).not.toContain(phrase);
      }
      expect(text).toContain('aoiko を起動できませんでした');
      expect(text).toContain('aoiko failed to start');
      expect(text).toContain('aoiko 無法啟動');
    },
  );

  it.each([
    [
      'SecurityError の DOMException',
      new DOMException('The operation is insecure.', 'SecurityError'),
    ],
    ['Dexie の open エラー', new Dexie.OpenFailedError('Database open failed')],
    [
      '素性の分からない TypeError',
      new TypeError("Cannot read properties of undefined (reading 'x')"),
    ],
    ['文字列で投げられたもの', 'boom'],
  ])('%s は IndexedDB の案内のまま', (_label, error) => {
    const text = rendered(error);
    for (const phrase of Object.values(STORAGE)) {
      expect(text).toContain(phrase);
    }
    for (const phrase of Object.values(RELOAD)) {
      expect(text).not.toContain(phrase);
    }
  });

  it('モジュール読み込み失敗でも詳細の < > & を取り除く', () => {
    const text = rendered(new TypeError('Failed to fetch dynamically imported module: a<b>&c'));
    expect(text).toContain('abc');
    expect(document.getElementById('app')?.querySelector('b')).toBeNull();
  });

  it('#app が無ければ何もしない', () => {
    document.body.innerHTML = '';
    expect(() => renderStartupError(new Error('x'))).not.toThrow();
  });
});

describe('renderRescueError', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="app"></div>';
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const app = () => document.getElementById('app')!;
  const labels = () => [...app().querySelectorAll('button')].map((b) => b.textContent);
  const LABELS = ['写しを使わずに始める', 'Start without the copy', '不使用副本直接開始'];

  it('写しが残っているときは、空きを増やして再読み込みする案内を 3 言語で出す', () => {
    renderRescueError(false, null);
    for (const phrase of [
      '写しは残っています。端末の空き容量を増やしてから',
      'Free up space on your device, then reload the page.',
      '請騰出裝置的儲存空間後，重新載入頁面，並且不要清除網站資料。',
    ]) {
      expect(app().textContent).toContain(phrase);
    }
    expect(labels()).toEqual([]);
  });

  it('壊れているときは、復元の案内とボタンを 3 言語で出す', () => {
    renderRescueError(true, async () => {});
    for (const phrase of ['写しが壊れています', 'the copy is damaged', '副本已損壞']) {
      expect(app().textContent).toContain(phrase);
    }
    expect(app().textContent).not.toContain('写しは残っています');
    expect(labels()).toEqual(LABELS);
  });

  it('戻すのに失敗しただけなら、残っている案内のままボタンを出す', () => {
    renderRescueError(false, async () => {});
    expect(app().textContent).toContain('写しは残っています');
    expect(labels()).toEqual(LABELS);
  });

  it.each([
    [0, '写しを削除して始めます。削除した写しは元に戻せません。'],
    [1, 'The copy is deleted. It cannot be brought back.'],
    [2, '將刪除副本後開始。刪除的副本無法復原。'],
  ])('ボタン %i は同じ言語で確かめ、同意したときだけ始める', (index, question) => {
    const start = vi.fn(async () => {});
    const confirm = vi.fn(() => false);
    vi.stubGlobal('confirm', confirm);
    renderRescueError(true, start);
    const button = app().querySelectorAll('button')[index]!;
    button.click();
    expect(confirm).toHaveBeenCalledWith(question);
    expect(start).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    button.click();
    expect(start).toHaveBeenCalledOnce();
  });
});

describe('ストレージの案内', () => {
  it('最初に、空きを増やして再読み込みすることを勧める', () => {
    document.body.innerHTML = '<div id="app"></div>';
    renderStartupError(new Error('x'));
    expect([...document.querySelectorAll('ul li:first-child')].map((li) => li.textContent)).toEqual(
      [
        '端末の空き容量を増やしてから、ページを再読み込みする',
        'Freeing up space on your device, then reloading the page',
        '騰出裝置的儲存空間後，重新載入頁面',
      ],
    );
  });
});
