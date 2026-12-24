import { describe, expect, test } from 'vitest';
import {
  formatBytes,
  formatBytesOverLimit,
  MAX_BACKUP_BYTES,
  MAX_CSV_BYTES,
  MAX_IMAGE_BYTES,
} from './file-limit';

describe('formatBytes', () => {
  test('B / KB / MB の境界', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(15 * 1024 * 1024)).toBe('15.0 MB');
  });
});

describe('formatBytesOverLimit', () => {
  const MB = 1024 * 1024;

  test('小数 1 桁で違えば formatBytes と同じ表示', () => {
    expect(formatBytesOverLimit(20 * MB, MAX_IMAGE_BYTES)).toEqual({
      size: formatBytes(20 * MB),
      limit: formatBytes(MAX_IMAGE_BYTES),
    });
    expect(formatBytesOverLimit(20 * MB, MAX_IMAGE_BYTES)).toEqual({
      size: '20.0 MB',
      limit: '15.0 MB',
    });
  });

  test('小数 2 桁目で初めて違うなら 2 桁で出す', () => {
    const size = Math.ceil(10.04 * MB);
    expect(formatBytes(size)).toBe(formatBytes(10 * MB));
    expect(formatBytesOverLimit(size, 10 * MB)).toEqual({ size: '10.04 MB', limit: '10.00 MB' });
  });

  test('小数 3 桁目で初めて違うなら 3 桁で出す', () => {
    const size = Math.ceil(10.004 * MB);
    expect(formatBytesOverLimit(size, 10 * MB)).toEqual({
      size: '10.004 MB',
      limit: '10.000 MB',
    });
  });

  test('3 桁でも同じならバイト数を「,」区切りで出す', () => {
    expect(formatBytesOverLimit(MAX_CSV_BYTES + 1, MAX_CSV_BYTES)).toEqual({
      size: '52,428,801 B',
      limit: '52,428,800 B',
    });
    expect(formatBytesOverLimit(1025 * 1024 + 1, 1025 * 1024)).toEqual({
      size: '1,049,601 B',
      limit: '1,049,600 B',
    });
  });

  test('KB の範囲でも同じ規則', () => {
    expect(formatBytesOverLimit(2049, 2048)).toEqual({ size: '2.001 KB', limit: '2.000 KB' });
  });
});

describe('上限値の関係', () => {
  test('画像 < CSV < バックアップ', () => {
    expect(MAX_IMAGE_BYTES).toBeLessThan(MAX_CSV_BYTES);
    expect(MAX_CSV_BYTES).toBeLessThan(MAX_BACKUP_BYTES);
  });
});
