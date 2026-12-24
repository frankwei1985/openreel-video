import { describe, expect, it } from 'vitest';
import { formatContentRange, parseRange } from './range';

describe('single-range parsing', () => {
  it('serves explicit, open-ended and suffix ranges', () => {
    expect(parseRange('bytes=0-99', 1000)).toEqual({ kind: 'ok', start: 0, end: 99, offset: 0, length: 100 });
    expect(parseRange('bytes=500-', 1000)).toEqual({ kind: 'ok', start: 500, end: 999, offset: 500, length: 500 });
    expect(parseRange('bytes=-100', 1000)).toEqual({ kind: 'ok', start: 900, end: 999, offset: 900, length: 100 });
  });

  it('clamps the end and a suffix longer than the object', () => {
    expect(parseRange('bytes=0-99999', 1000)).toMatchObject({ start: 0, end: 999, length: 1000 });
    expect(parseRange('bytes=-5000', 1000)).toMatchObject({ start: 0, end: 999, length: 1000 });
  });

  it('reports ranges outside the object as unsatisfiable', () => {
    expect(parseRange('bytes=1000-', 1000)).toEqual({ kind: 'unsatisfiable' });
    expect(parseRange('bytes=200-100', 1000)).toEqual({ kind: 'unsatisfiable' });
    expect(parseRange('bytes=-0', 1000)).toEqual({ kind: 'unsatisfiable' });
    expect(parseRange('bytes=0-', 0)).toEqual({ kind: 'unsatisfiable' });
  });

  it('falls back to the full body for missing, multi-range and unreadable headers', () => {
    expect(parseRange(undefined, 1000)).toEqual({ kind: 'none' });
    expect(parseRange('bytes=0-1,5-6', 1000)).toEqual({ kind: 'none' });
    expect(parseRange('items=0-1', 1000)).toEqual({ kind: 'none' });
    expect(parseRange('bytes=abc', 1000)).toEqual({ kind: 'none' });
  });

  it('formats Content-Range', () => {
    expect(formatContentRange(0, 99, 1000)).toBe('bytes 0-99/1000');
  });
});
