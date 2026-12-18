import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ValidationRuleLoader, invalidateAllCaches } from '../src/utils.js';
import { HttpClient } from '../src/http-client.js';
import { RecordedCall, RequestMock, delay, fetchesOf, nth } from './helpers.js';

const RULES_PATH = '/validationrule/language';
const RULES = { name: [{ msgTemplate: 'maxLength', maxLength: 30 }] };
const NEWER_RULES = { name: [{ msgTemplate: 'maxLength', maxLength: 80 }] };
const RESPONSE_DELAY_MS = 20;

describe('ValidationRuleLoader', () => {
  let request: RequestMock;
  let loader: ValidationRuleLoader;

  beforeEach(() => {
    request = vi.fn() as RequestMock;
    loader = new ValidationRuleLoader({ request } as unknown as HttpClient, 'language');
    invalidateAllCaches();
  });

  afterEach(() => {
    delete process.env.T4_DEBUG;
    vi.restoreAllMocks();
  });

  function serveInOrder(...responses: unknown[]): RecordedCall[] {
    const calls: RecordedCall[] = [];
    request.mockImplementation(async (options: RecordedCall) => {
      const callIndex = calls.length;
      calls.push(options);
      await delay(RESPONSE_DELAY_MS);
      return nth(responses, callIndex);
    });
    return calls;
  }

  it('reads the rule set of its entity', async () => {
    const calls = serveInOrder(RULES);
    expect(await loader.load()).toEqual(RULES);
    expect(calls).toEqual([{ method: 'GET', path: RULES_PATH }]);
  });

  it('reads the rules once while they are cached', async () => {
    const calls = serveInOrder(RULES);
    await loader.load();
    await loader.load();
    expect(calls).toHaveLength(1);
  });

  it('shares one in-flight request between concurrent callers', async () => {
    const calls = serveInOrder(RULES);
    const [first, second] = await Promise.all([loader.load(), loader.load()]);
    expect(first).toBe(second);
    expect(calls).toHaveLength(1);
  });

  it('reads the rules again after invalidateAllCaches()', async () => {
    const calls = serveInOrder(RULES, NEWER_RULES);
    await loader.load();
    invalidateAllCaches();
    expect(await loader.load()).toEqual(NEWER_RULES);
    expect(calls).toHaveLength(2);
  });

  it('does not keep rules whose request resolves after invalidateAllCaches()', async () => {
    const calls = serveInOrder(RULES, NEWER_RULES);
    const inFlight = loader.load();
    await vi.waitFor(() => expect(calls).toHaveLength(1), { interval: 1 });
    invalidateAllCaches();
    await inFlight;
    expect(await loader.load()).toEqual(NEWER_RULES);
    expect(fetchesOf(calls, RULES_PATH)).toHaveLength(2);
  });

  it('does not share a pending request with a lookup started after invalidateAllCaches()', async () => {
    const calls = serveInOrder(RULES, NEWER_RULES);
    const beforeClear = loader.load();
    invalidateAllCaches();
    const afterClear = loader.load();
    expect(await afterClear).toEqual(NEWER_RULES);
    expect(await beforeClear).toEqual(RULES);
    expect(calls).toHaveLength(2);
  });

  it('reads a response without a body as an empty rule set', async () => {
    serveInOrder(undefined);
    expect(await loader.load()).toEqual({});
  });

  it('resolves to an empty rule set with a debug warning when the request fails', async () => {
    process.env.T4_DEBUG = '1';
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    request.mockRejectedValue(new Error('rules unavailable'));
    expect(await loader.load()).toEqual({});
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(`Failed to fetch validation rules from ${RULES_PATH}; skipping length validation`),
    );
  });

  it('reads the rules again after a failed request', async () => {
    request.mockRejectedValueOnce(new Error('rules unavailable'));
    await loader.load();
    request.mockResolvedValue(RULES);
    expect(await loader.load()).toEqual(RULES);
    expect(request).toHaveBeenCalledTimes(2);
  });
});
