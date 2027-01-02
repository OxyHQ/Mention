import { describe, expect, it } from 'bun:test';
import {
  formatFairBaseUnits,
  isTipAmount,
  parseFairAmount,
  TIP_MAX_FAIR_BASE_UNITS,
  TIP_MIN_FAIR_BASE_UNITS,
  TIP_PRESET_FAIR_AMOUNTS,
} from '../src/tips';

describe('parseFairAmount', () => {
  it('reads whole and decimal FAIR exactly, with a dot or a comma', () => {
    expect(parseFairAmount('5')).toEqual({ ok: true, baseUnits: 500_000_000 });
    expect(parseFairAmount(' 2.5 ')).toEqual({ ok: true, baseUnits: 250_000_000 });
    expect(parseFairAmount('0,25')).toEqual({ ok: true, baseUnits: 25_000_000 });
    expect(parseFairAmount('0.01')).toEqual({
      ok: true,
      baseUnits: TIP_MIN_FAIR_BASE_UNITS,
    });
  });

  it('never goes through a float, so 0.1 + 0.2 style sums cannot round a tip', () => {
    expect(parseFairAmount('0.30000001')).toEqual({ ok: true, baseUnits: 30_000_001 });
    expect(parseFairAmount('1.23456789')).toEqual({ ok: true, baseUnits: 123_456_789 });
  });

  it('refuses what is not an amount, and says why', () => {
    expect(parseFairAmount('')).toEqual({ ok: false, reason: 'empty' });
    expect(parseFairAmount('  ')).toEqual({ ok: false, reason: 'empty' });
    for (const bad of ['-1', '+1', '1e3', '1.2.3', 'abc', '.5', '1 FAIR', '٣']) {
      expect(parseFairAmount(bad)).toEqual({ ok: false, reason: 'format' });
    }
    expect(parseFairAmount('1.123456789')).toEqual({ ok: false, reason: 'precision' });
    expect(parseFairAmount('0')).toEqual({ ok: false, reason: 'too_small' });
    expect(parseFairAmount('0.009')).toEqual({ ok: false, reason: 'too_small' });
    expect(parseFairAmount('10000.00000001')).toEqual({ ok: false, reason: 'too_large' });
    expect(parseFairAmount('99999999999999')).toEqual({ ok: false, reason: 'too_large' });
  });

  it('accepts the bounds of the range', () => {
    expect(parseFairAmount('0.01')).toMatchObject({ ok: true });
    expect(parseFairAmount('10000')).toEqual({ ok: true, baseUnits: TIP_MAX_FAIR_BASE_UNITS });
  });

  it('offers presets that are all valid tips', () => {
    for (const preset of TIP_PRESET_FAIR_AMOUNTS) {
      expect(parseFairAmount(String(preset)).ok).toBe(true);
    }
  });
});

describe('isTipAmount', () => {
  it('takes only integer base units inside the range', () => {
    expect(isTipAmount(TIP_MIN_FAIR_BASE_UNITS)).toBe(true);
    expect(isTipAmount(TIP_MAX_FAIR_BASE_UNITS)).toBe(true);
    for (const bad of [
      TIP_MIN_FAIR_BASE_UNITS - 1,
      TIP_MAX_FAIR_BASE_UNITS + 1,
      1.5,
      Number.NaN,
      '500000000',
      null,
      undefined,
    ]) {
      expect(isTipAmount(bad)).toBe(false);
    }
  });
});

describe('formatFairBaseUnits', () => {
  it('prints plain decimal text without trailing zeros', () => {
    expect(formatFairBaseUnits(250_000_000)).toBe('2.5');
    expect(formatFairBaseUnits(500_000_000)).toBe('5');
    expect(formatFairBaseUnits(1_000_000)).toBe('0.01');
    expect(formatFairBaseUnits(123_456_789)).toBe('1.23456789');
  });
});
