import { describe, expect, it } from 'vitest';
import { isOpaqueError, isResizeObserverNotice } from './opaque-error';

describe('isOpaqueError', () => {
  it('伏せられたクロスオリジン例外だけを外す', () => {
    // ある環境のブラウザが共有シートで投げる形（#459）。
    expect(isOpaqueError(new ErrorEvent('error', { message: 'Script error.', filename: '' }))).toBe(
      true,
    );
    expect(isOpaqueError(new ErrorEvent('error', { message: '', filename: '' }))).toBe(true);
  });

  it('素の例外は残す', () => {
    expect(
      isOpaqueError(
        new ErrorEvent('error', {
          message: 'x is not a function',
          filename: 'https://example.test/app.js',
          lineno: 12,
        }),
      ),
    ).toBe(false);
    // filename があれば内容が伏せられていない。message が同じ文面でも拾う。
    expect(
      isOpaqueError(
        new ErrorEvent('error', {
          message: 'Script error.',
          filename: 'https://example.test/a.js',
        }),
      ),
    ).toBe(false);
  });

  it('unhandledrejection は ErrorEvent ではないので常に拾う', () => {
    expect(isOpaqueError(new Event('unhandledrejection'))).toBe(false);
  });
});

describe('isResizeObserverNotice', () => {
  const MESSAGES = [
    'ResizeObserver loop completed with undelivered notifications.',
    'ResizeObserver loop limit exceeded',
  ];

  it('ResizeObserver の知らせだけを外す', () => {
    for (const message of MESSAGES) {
      for (const filename of ['', 'https://example.test/']) {
        for (const error of [null, undefined]) {
          const event = new ErrorEvent('error', { message, filename, error });
          expect(isResizeObserverNotice(event)).toBe(true);
        }
      }
    }
  });

  it('例外が付いた error と別の文面は残す', () => {
    for (const message of MESSAGES) {
      const event = new ErrorEvent('error', { message, error: new Error(message) });
      expect(isResizeObserverNotice(event)).toBe(false);
    }
    expect(
      isResizeObserverNotice(new ErrorEvent('error', { message: 'x is not a function' })),
    ).toBe(false);
    expect(isResizeObserverNotice(new Event('unhandledrejection'))).toBe(false);
  });
});
