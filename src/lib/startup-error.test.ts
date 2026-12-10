import Dexie from 'dexie';
import { beforeEach, describe, expect, it } from 'vitest';
import { renderStartupError } from './startup-error';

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
