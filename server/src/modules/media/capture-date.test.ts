import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseCaptureDate, parseOffset } from './capture-date.ts';

const NOW = Date.UTC(2026, 11, 18);
const iso = (raw: string, offset?: string) =>
  parseCaptureDate(raw, { now: NOW, ...(offset ? { offset } : {}) })?.toISOString() ?? null;

describe('parseCaptureDate', () => {
  it('parses MP4 / MOV creation_time (UTC)', () => {
    assert.equal(iso('2021-06-15T08:30:00.000000Z'), '2021-06-15T08:30:00.000Z');
    assert.equal(iso('2021-06-15 08:30:00'), new Date(2021, 5, 15, 8, 30).toISOString());
  });

  it('parses Apple creationdate with an offset', () => {
    assert.equal(iso('2023-05-01T10:20:30+0530'), '2023-05-01T04:50:30.000Z');
    assert.equal(iso('2023-05-01T10:20:30-07:00'), '2023-05-01T17:20:30.000Z');
  });

  it('parses EXIF dates as local time, or with OffsetTimeOriginal', () => {
    assert.equal(iso('2019:07:04 12:34:56'), new Date(2019, 6, 4, 12, 34, 56).toISOString());
    assert.equal(iso('2019:07:04 12:34:56', '+05:30'), '2019-07-04T07:04:56.000Z');
    assert.equal(iso('2019:07:04 12:34:56', 'garbage'), new Date(2019, 6, 4, 12, 34, 56).toISOString());
  });

  it('keeps milliseconds and accepts date-only values', () => {
    assert.equal(iso('2020-01-02T03:04:05.678Z'), '2020-01-02T03:04:05.678Z');
    assert.equal(iso('2020-01-02'), new Date(2020, 0, 2).toISOString());
  });

  it('rejects placeholders, impossible and future dates', () => {
    for (const bad of [
      '0000:00:00 00:00:00',
      '1904-01-01T00:00:00.000000Z',
      '1970-01-01T00:00:00Z',
      '2021-02-30T00:00:00Z',
      '2021-13-01T00:00:00Z',
      '2021-01-01T25:00:00Z',
      '2021-01-01T00:00:00+9900',
      '2030-01-01T00:00:00Z',
      'yesterday',
      '',
      '2021-06-15T08:30:00Zjunk',
    ]) {
      assert.equal(iso(bad), null, bad);
    }
    assert.equal(parseCaptureDate(42 as unknown as string), null);
  });
});

describe('parseOffset', () => {
  it('parses offsets in minutes east of UTC', () => {
    assert.equal(parseOffset('Z'), 0);
    assert.equal(parseOffset('+05:30'), 330);
    assert.equal(parseOffset('-0800'), -480);
    assert.equal(parseOffset('+02'), 120);
    assert.equal(parseOffset('+15:00'), null);
    assert.equal(parseOffset('nope'), null);
  });
});
