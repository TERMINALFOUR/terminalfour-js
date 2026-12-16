import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { computeBackoff, parseRetryAfter } from '../src/retry.js';

const MAX_REALISTIC_ATTEMPT = 2000;
const LARGEST_EXACT_EXPONENT = 50;
const MAX_HTTP_DATE_MS = Date.UTC(9999, 11, 31);

const attempt = fc.integer({ min: 0, max: MAX_REALISTIC_ATTEMPT });
const baseDelayMs = fc.integer({ min: 0, max: 60_000 });
const maxDelayMs = fc.integer({ min: 0, max: 600_000 });
const randomValue = fc.double({ min: 0, max: 1, maxExcluded: true, noNaN: true });
const nowMs = fc.integer({ min: 0, max: MAX_HTTP_DATE_MS });
const MAX_DIGITS = 400;
const digit = fc.constantFrom(...'0123456789');
const digits = fc.integer({ min: 1, max: MAX_DIGITS }).chain((length) => fc.string({ unit: digit, minLength: length, maxLength: length }));
const httpDate = fc.date({ min: new Date(0), max: new Date(MAX_HTTP_DATE_MS), noInvalidDate: true }).map((date) => date.toUTCString());
const retryAfterHeader = fc.oneof(fc.string(), digits, httpDate, fc.constant(null), fc.constant(undefined));

describe('computeBackoff properties', () => {
  it('always returns a whole number of milliseconds between 0 and maxDelayMs', () => {
    fc.assert(fc.property(attempt, baseDelayMs, maxDelayMs, randomValue, (attemptNumber, base, max, random) => {
      const delay = computeBackoff(attemptNumber, base, max, () => random);
      expect(Number.isInteger(delay)).toBe(true);
      expect(delay).toBeGreaterThanOrEqual(0);
      expect(delay).toBeLessThanOrEqual(max);
    }));
  });

  it('never exceeds the exponential window baseDelayMs × 2^attempt', () => {
    const exactAttempt = fc.integer({ min: 0, max: LARGEST_EXACT_EXPONENT });
    fc.assert(fc.property(exactAttempt, baseDelayMs, maxDelayMs, randomValue, (attemptNumber, base, max, random) => {
      expect(computeBackoff(attemptNumber, base, max, () => random)).toBeLessThanOrEqual(base * 2 ** attemptNumber);
    }));
  });
});

describe('parseRetryAfter properties', () => {
  it('returns undefined or a finite, non-negative delay for any header value', () => {
    fc.assert(fc.property(retryAfterHeader, nowMs, (header, now) => {
      const delay = parseRetryAfter(header, now);
      if (delay === undefined) return;
      expect(Number.isFinite(delay)).toBe(true);
      expect(delay).toBeGreaterThanOrEqual(0);
    }));
  });

  it('reads delta-seconds within the safe range as that many seconds', () => {
    const seconds = fc.integer({ min: 0, max: Math.floor(Number.MAX_SAFE_INTEGER / 1000) });
    fc.assert(fc.property(seconds, (value) => {
      expect(parseRetryAfter(String(value))).toBe(value * 1000);
    }));
  });

  it('reads an HTTP-date as the time left until it, and 0 once it has passed', () => {
    const wholeSecondDate = fc.integer({ min: 0, max: MAX_HTTP_DATE_MS / 1000 }).map((seconds) => new Date(seconds * 1000));
    fc.assert(fc.property(wholeSecondDate, nowMs, (date, now) => {
      expect(parseRetryAfter(date.toUTCString(), now)).toBe(Math.max(0, date.getTime() - now));
    }));
  });
});
