import { afterEach, describe, expect, test } from 'vitest';
import { analysisToastStack } from './analysis-toast.svelte';

afterEach(() => {
  analysisToastStack.height = 0;
  analysisToastStack.isShown = null;
});

describe('analysisToastStack.offset', () => {
  test('部品が無い環境では 0', () => {
    analysisToastStack.height = 70;
    expect(analysisToastStack.offset).toBe(0);
  });

  test('通知がある間は高さを返す', () => {
    analysisToastStack.height = 70;
    analysisToastStack.isShown = () => true;
    expect(analysisToastStack.offset).toBe(70);
  });

  test('通知が消えた後は高さが残っていても 0', () => {
    analysisToastStack.height = 70;
    analysisToastStack.isShown = () => false;
    expect(analysisToastStack.offset).toBe(0);
  });
});
