import { describe, expect, test } from 'vitest';
import { initialUsefulLife } from './asset-prefill';

describe('耐用年数の初期値', () => {
  test.each([
    ['自転車', '1514', 2],
    ['電動アシスト自転車 青', '1514', 2],
    ['Bicycle', '1514', 2],
    ['腳踏車', '1514', 2],
    ['自行車', '1514', 2],
    ['原動機付自転車', '1514', 4],
    ['軽自動車', '1514', 4],
    ['自転車置き場', '1510', 4],
    ['', '1514', 4],
  ])('%s（科目 %s）は %i 年', (name, account, years) => {
    expect(initialUsefulLife(name, account)).toBe(years);
  });
});
