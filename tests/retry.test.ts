import { describe, it, expect } from 'vitest';
import {
  DEFAULT_RETRY_CONFIG,
  resolveRetryConfig,
  computeBackoff,
  parseRetryAfter,
  isRetryableError,
  retryAfterDelay,
} from '../src/retry.js';
import { T4ApiError } from '../src/errors.js';

const apiError = (over: Partial<ConstructorParameters<typeof T4ApiError>[0]> = {}) =>
  new T4ApiError({
    statusCode: 503,
    statusText: 'Service Unavailable',
    responseBody: null,
    requestUrl: 'https://x/y',
    requestMethod: 'GET',
    ...over,
  });

describe('resolveRetryConfig', () => {
  it('returns the defaults when given undefined', () => {
    expect(resolveRetryConfig(undefined)).toEqual(DEFAULT_RETRY_CONFIG);
  });

  it('disables retry (maxRetries 0) when given false', () => {
    expect(resolveRetryConfig(false).maxRetries).toBe(0);
  });

  it('merges a partial over the defaults', () => {
    const resolved = resolveRetryConfig({ maxRetries: 5, baseDelayMs: 100 });
    expect(resolved.maxRetries).toBe(5);
    expect(resolved.baseDelayMs).toBe(100);
    expect(resolved.retryOn).toEqual(DEFAULT_RETRY_CONFIG.retryOn);
    expect(resolved.maxDelayMs).toBe(DEFAULT_RETRY_CONFIG.maxDelayMs);
    expect(resolved.respectRetryAfter).toBe(true);
  });

  it('keeps the default maxRetries when a partial omits it', () => {
    const resolved = resolveRetryConfig({ retryOn: [503], maxDelayMs: 2000, respectRetryAfter: false });
    expect(resolved).toEqual({
      maxRetries: DEFAULT_RETRY_CONFIG.maxRetries,
      retryOn: [503],
      baseDelayMs: DEFAULT_RETRY_CONFIG.baseDelayMs,
      maxDelayMs: 2000,
      respectRetryAfter: false,
    });
  });

  it('honours an explicit maxRetries: 0 as disabled', () => {
    expect(resolveRetryConfig({ maxRetries: 0 }).maxRetries).toBe(0);
  });
});

describe('computeBackoff (full jitter)', () => {
  const BASE_DELAY_MS = 500;
  const MAX_DELAY_MS = 10_000;
  const FIRST_WINDOW_MS = BASE_DELAY_MS;
  const SECOND_WINDOW_MS = BASE_DELAY_MS * 2;
  const THIRD_WINDOW_MS = BASE_DELAY_MS * 4;
  const ATTEMPT_PAST_THE_CAP = 5;
  const bottomOfWindow = () => 0;
  const nearTopOfWindow = () => 0.9995;
  const middleOfWindow = () => 0.5;

  it('returns a value in [0, base*2^attempt] below the cap', () => {
    expect(computeBackoff(0, BASE_DELAY_MS, MAX_DELAY_MS, bottomOfWindow)).toBe(0);
    expect(computeBackoff(0, BASE_DELAY_MS, MAX_DELAY_MS, nearTopOfWindow)).toBe(FIRST_WINDOW_MS - 1);
    expect(computeBackoff(1, BASE_DELAY_MS, MAX_DELAY_MS, nearTopOfWindow)).toBe(SECOND_WINDOW_MS - 1);
    expect(computeBackoff(2, BASE_DELAY_MS, MAX_DELAY_MS, nearTopOfWindow)).toBe(THIRD_WINDOW_MS - 1);
  });

  it('clamps the window to maxDelayMs', () => {
    expect(BASE_DELAY_MS * 2 ** ATTEMPT_PAST_THE_CAP).toBeGreaterThan(MAX_DELAY_MS);
    expect(computeBackoff(ATTEMPT_PAST_THE_CAP, BASE_DELAY_MS, MAX_DELAY_MS, middleOfWindow)).toBe(MAX_DELAY_MS / 2);
  });
  it('returns 0 with a zero base delay even once 2^attempt overflows to Infinity', () => {
    const FIRST_OVERFLOWING_ATTEMPT = 1024;
    expect(computeBackoff(FIRST_OVERFLOWING_ATTEMPT, 0, 10_000, () => 0.5)).toBe(0);
  });
});

describe('parseRetryAfter', () => {
  it('parses delta-seconds to milliseconds', () => {
    expect(parseRetryAfter('120')).toBe(120_000);
    expect(parseRetryAfter('0')).toBe(0);
  });
  it('caps a delta-seconds value too large for a number at the largest safe integer', () => {
    const OVERFLOWING_SECONDS = '9'.repeat(309);
    expect(parseRetryAfter(OVERFLOWING_SECONDS)).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('parses an HTTP-date relative to now', () => {
    const now = Date.parse('2026-10-22T07:28:00Z');
    expect(parseRetryAfter('Wed, 21 Oct 2026 07:28:00 GMT', now)).toBe(0);
    expect(parseRetryAfter('Thu, 22 Oct 2026 07:28:30 GMT', now)).toBe(30_000);
  });

  it('returns undefined for absent or unparseable values', () => {
    expect(parseRetryAfter(null)).toBeUndefined();
    expect(parseRetryAfter(undefined)).toBeUndefined();
    expect(parseRetryAfter('')).toBeUndefined();
    expect(parseRetryAfter('not a date')).toBeUndefined();
  });

  it('never returns a negative value', () => {
    const now = Date.parse('2026-10-22T07:28:00Z');
    expect(parseRetryAfter('Mon, 01 Jan 2001 00:00:00 GMT', now)).toBe(0);
  });
});

describe('isRetryableError', () => {
  const cfg = DEFAULT_RETRY_CONFIG;

  it('retries a configured status code', () => {
    expect(isRetryableError(apiError({ statusCode: 503 }), cfg)).toBe(true);
    expect(isRetryableError(apiError({ statusCode: 429 }), cfg)).toBe(true);
    expect(isRetryableError(apiError({ statusCode: 502 }), cfg)).toBe(true);
    expect(isRetryableError(apiError({ statusCode: 504 }), cfg)).toBe(true);
  });

  it('retries a network-layer failure (statusCode 0)', () => {
    expect(isRetryableError(apiError({ statusCode: 0, statusText: 'Network Error' }), cfg)).toBe(true);
  });

  it('does NOT retry a body-read failure even though statusCode is 0', () => {
    expect(isRetryableError(apiError({ statusCode: 0, bodyReadFailed: true }), cfg)).toBe(false);
  });

  it('does not retry a non-configured status code', () => {
    expect(isRetryableError(apiError({ statusCode: 500 }), cfg)).toBe(false);
    expect(isRetryableError(apiError({ statusCode: 404 }), cfg)).toBe(false);
    expect(isRetryableError(apiError({ statusCode: 400 }), cfg)).toBe(false);
  });

  it('does not retry a non-T4ApiError', () => {
    expect(isRetryableError(new Error('boom'), cfg)).toBe(false);
    expect(isRetryableError('nope', cfg)).toBe(false);
  });
});

describe('retryAfterDelay', () => {
  const cfg = DEFAULT_RETRY_CONFIG;

  it('returns the header delay when present and respected', () => {
    expect(retryAfterDelay(apiError({ retryAfter: '5' }), cfg)).toBe(5000);
  });

  it('clamps the header delay to maxDelayMs', () => {
    expect(retryAfterDelay(apiError({ retryAfter: '999' }), cfg)).toBe(cfg.maxDelayMs);
  });

  it('returns undefined when respectRetryAfter is false', () => {
    expect(retryAfterDelay(apiError({ retryAfter: '5' }), { ...cfg, respectRetryAfter: false })).toBeUndefined();
  });

  it('returns undefined when there is no Retry-After header', () => {
    expect(retryAfterDelay(apiError({ retryAfter: undefined }), cfg)).toBeUndefined();
  });

  it('returns undefined for a non-T4ApiError', () => {
    expect(retryAfterDelay(new Error('x'), cfg)).toBeUndefined();
  });
});
