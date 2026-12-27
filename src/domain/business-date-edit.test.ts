import { describe, expect, it } from 'vitest';
import {
  changedBusinessDateYears,
  draftBusinessDateSources,
  retiredBusinessDates,
} from './business-date-edit';
import { selectEffectiveBusinessDates, type BusinessDateSources } from './depreciation';

function sources(
  values: { start?: unknown; close?: unknown; entries?: string[] } = {},
): BusinessDateSources {
  return {
    ...(values.start !== undefined ? { settingStart: { value: values.start, valid: true } } : {}),
    ...(values.close !== undefined ? { settingClose: { value: values.close, valid: true } } : {}),
    openingStartByYear: new Map((values.entries ?? []).map((d) => [Number(d.slice(0, 4)), d])),
    invalidOpeningDates: [],
  };
}

function change(before: BusinessDateSources, values: { start?: string; close?: string }) {
  return [
    selectEffectiveBusinessDates(before),
    selectEffectiveBusinessDates(draftBusinessDateSources(before, values)),
  ] as const;
}

describe('draftBusinessDateSources', () => {
  it('undefined はそのまま、空文字列は無し、値は置き換える', () => {
    const before = sources({ start: '2026-04-01', close: '2026-12-31' });
    expect(draftBusinessDateSources(before, {})).toEqual(before);
    const cleared = draftBusinessDateSources(before, { start: '', close: '' });
    expect(cleared.settingStart).toBeUndefined();
    expect(cleared.settingClose).toBeUndefined();
    expect(draftBusinessDateSources(before, { start: '2026-05-01' }).settingStart).toEqual({
      value: '2026-05-01',
      valid: true,
    });
    expect(draftBusinessDateSources(before, { close: '2026-02-30' }).settingClose).toEqual({
      value: '2026-02-30',
      valid: false,
    });
  });
});

describe('changedBusinessDateYears', () => {
  it('計算に使う日付が変わる年だけを返す', () => {
    const covered = sources({ start: '2026-01-01', entries: ['2026-07-01'] });
    expect(changedBusinessDateYears(...change(covered, { start: '2026-05-01' }))).toEqual([]);
    const plain = sources({ start: '2026-01-01' });
    expect(changedBusinessDateYears(...change(plain, { start: '2027-02-01' }))).toEqual([
      2026, 2027,
    ]);
    expect(changedBusinessDateYears(...change(plain, { close: '2028-03-31' }))).toEqual([2028]);
  });
});

describe('retiredBusinessDates', () => {
  it('設定値の開業日を別の年にすると、前の値が使われなくなる', () => {
    const before = sources({ start: '2026-04-01' });
    expect(retiredBusinessDates(...change(before, { start: '2027-04-01' }))).toEqual({
      start: '2026-04-01',
    });
    expect(retiredBusinessDates(...change(before, { start: '2026-05-01' }))).toEqual({});
  });

  it('開業仕訳のある年の設定値は使われていないので返さない', () => {
    const before = sources({ start: '2026-04-01', entries: ['2026-07-01'] });
    expect(retiredBusinessDates(...change(before, { start: '' }))).toEqual({});
  });

  it('廃業日は、消すか別の年にしたときだけ返し、同じ年の移動は返さない', () => {
    const before = sources({ close: '2026-03-31' });
    expect(retiredBusinessDates(...change(before, { close: '' }))).toEqual({
      close: '2026-03-31',
    });
    expect(retiredBusinessDates(...change(before, { close: '2027-03-31' }))).toEqual({
      close: '2026-03-31',
    });
    expect(retiredBusinessDates(...change(before, { close: '2026-12-31' }))).toEqual({});
  });
});
