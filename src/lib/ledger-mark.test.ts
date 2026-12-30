import { afterEach, describe, expect, test, vi } from 'vitest';
import { hasLedgerMark, removeLedgerMark, setLedgerMark } from './ledger-mark';

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.removeItem('aoiko:ledger-exists');
});

describe('帳簿があったことの印', () => {
  test('付けて、消せる', () => {
    expect(hasLedgerMark()).toBe(false);
    setLedgerMark();
    expect(hasLedgerMark()).toBe(true);
    expect(localStorage.getItem('aoiko:ledger-exists')).toBe('1');
    removeLedgerMark();
    expect(hasLedgerMark()).toBe(false);
  });

  test('localStorage を使えなくても投げず、印は無い扱いにする', () => {
    const refused = () => {
      throw new DOMException('refused', 'SecurityError');
    };
    vi.stubGlobal('localStorage', { getItem: refused, setItem: refused, removeItem: refused });
    expect(() => setLedgerMark()).not.toThrow();
    expect(() => removeLedgerMark()).not.toThrow();
    expect(hasLedgerMark()).toBe(false);
  });
});
