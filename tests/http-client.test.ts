import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { HttpClient } from '../src/http-client.js';
import { T4ApiError } from '../src/errors.js';
import type { HttpRequestOptions } from '../src/types.js';

describe('HttpClient', () => {
  const baseUrl = 'https://api.example.com';
  const apiToken = 'test-token-123';
  let client: HttpClient;

  beforeEach(() => {
    client = new HttpClient(baseUrl, apiToken);
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function mockFetchOk(body: unknown) {
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: true,
      text: () => Promise.resolve(body != null ? JSON.stringify(body) : ''),
    });
  }

  function mockFetchError(status: number, statusText: string, body?: unknown, retryAfter?: string) {
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: false,
      status,
      statusText,
      headers: { get: (name: string) => (name.toLowerCase() === 'retry-after' ? retryAfter ?? null : null) },
      text: () => Promise.resolve(JSON.stringify(body ?? {})),
    });
  }

  function mockFetchErrorText(status: number, bodyText: string) {
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: false,
      status,
      statusText: 'Error',
      headers: { get: () => null },
      text: () => Promise.resolve(bodyText),
    });
  }

  async function captureThrownError(): Promise<T4ApiError> {
    try {
      await client.request({ method: 'GET', path: '/bad' });
    } catch (e) {
      return e as T4ApiError;
    }
    throw new Error('expected request to throw');
  }

  it('prepends baseUrl to path', async () => {
    mockFetchOk({ ok: true });
    await client.request({ method: 'GET', path: '/content/123' });
    expect(globalThis.fetch).toHaveBeenCalledWith(
      'https://api.example.com/content/123',
      expect.anything(),
    );
  });

  it('sets Authorization header with apiToken', async () => {
    mockFetchOk({});
    await client.request({ method: 'GET', path: '/test' });
    const callArgs = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(callArgs[1].headers.Authorization).toBe('test-token-123');
  });

  it('sets Content-Type to application/json;charset=UTF-8 for non-multipart', async () => {
    mockFetchOk({});
    await client.request({ method: 'GET', path: '/test' });
    const callArgs = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(callArgs[1].headers['Content-Type']).toBe('application/json;charset=UTF-8');
  });

  it('serializes body as JSON', async () => {
    mockFetchOk({});
    const body = { name: 'test', value: 42 };
    await client.request({ method: 'POST', path: '/test', body });
    const callArgs = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(callArgs[1].body).toBe(JSON.stringify(body));
  });

  it('sets the default SDK User-Agent header when one is provided', async () => {
    const uaClient = new HttpClient(baseUrl, apiToken, undefined, 'Terminalfour-JS-SDK/1.2.0');
    mockFetchOk({});
    await uaClient.request({ method: 'GET', path: '/test' });
    const callArgs = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(callArgs[1].headers['User-Agent']).toBe('Terminalfour-JS-SDK/1.2.0');
  });

  it('does not set a User-Agent header when none is provided', async () => {
    mockFetchOk({});
    await client.request({ method: 'GET', path: '/test' });
    const callArgs = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(callArgs[1].headers['User-Agent']).toBeUndefined();
  });

  it('applies the SDK User-Agent to multipart upload requests', async () => {
    const uaClient = new HttpClient(baseUrl, apiToken, undefined, 'Terminalfour-JS-SDK/1.2.0');
    mockFetchOk({});
    const formData = new FormData();
    formData.append('file', 'data');
    await uaClient.request({ method: 'POST', path: '/upload', multipart: true, formData });
    const callArgs = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(callArgs[1].headers['User-Agent']).toBe('Terminalfour-JS-SDK/1.2.0');
    expect(callArgs[1].headers['Content-Type']).toBeUndefined();
  });

  it('does not allow a per-request header to override the SDK User-Agent', async () => {
    const uaClient = new HttpClient(baseUrl, apiToken, undefined, 'Terminalfour-JS-SDK/1.2.0');
    mockFetchOk({});
    await uaClient.request({
      method: 'GET',
      path: '/test',
      headers: { 'User-Agent': 'Sneaky/9.9' },
    });
    const callArgs = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(callArgs[1].headers['User-Agent']).toBe('Terminalfour-JS-SDK/1.2.0');
  });

  it('passes FormData directly for multipart without Content-Type header', async () => {
    mockFetchOk({});
    const formData = new FormData();
    formData.append('file', 'data');
    await client.request({ method: 'POST', path: '/upload', multipart: true, formData });
    const callArgs = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(callArgs[1].body).toBe(formData);
    expect(callArgs[1].headers['Content-Type']).toBeUndefined();
  });

  it('passes an AbortSignal when timeoutMs is set', async () => {
    mockFetchOk({});
    await client.request({ method: 'COPY', path: '/dup', timeoutMs: 600000 });
    const callArgs = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(callArgs[1].signal).toBeInstanceOf(AbortSignal);
  });

  it('does not pass a signal when timeoutMs is omitted', async () => {
    mockFetchOk({});
    await client.request({ method: 'GET', path: '/x' });
    const callArgs = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(callArgs[1].signal).toBeUndefined();
  });

  it('wraps a body-read failure on a successful response in a T4ApiError', async () => {
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      text: () => Promise.reject(new Error('terminated: body timeout')),
    });

    try {
      await client.request({ method: 'COPY', path: '/dup' });
      expect.fail('should have thrown');
    } catch (e) {
      const err = e as T4ApiError;
      expect(err).toBeInstanceOf(T4ApiError);
      expect(err.statusCode).toBe(0);
      expect(err.statusText).toBe('Response Stream Error');
      expect(err.bodyReadFailed).toBe(true);
      expect(String(err.responseBody)).toMatch(/may have\s+completed the work/);
      expect(String(err.responseBody)).toMatch(/status 200/);
      expect((err.cause as Error).message).toBe('terminated: body timeout');
    }
  });

  it('throws T4ApiError on non-ok response (4xx)', async () => {
    mockFetchError(404, 'Not Found', { error: 'not found' });
    await expect(client.request({ method: 'GET', path: '/missing' }))
      .rejects.toThrow(T4ApiError);

    try {
      await client.request({ method: 'GET', path: '/missing' });
    } catch (e) {
      const err = e as T4ApiError;
      expect(err.statusCode).toBe(404);
      expect(err.requestUrl).toBe('https://api.example.com/missing');
      expect(err.requestMethod).toBe('GET');
    }
  });

  it('throws T4ApiError on non-ok response (5xx)', async () => {
    mockFetchError(500, 'Internal Server Error');
    await expect(client.request({ method: 'POST', path: '/fail' }))
      .rejects.toThrow(T4ApiError);
  });

  it('throws T4ApiError with statusCode 0 on network error', async () => {
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Network failure'));
    try {
      await client.request({ method: 'GET', path: '/offline' });
      expect.fail('should have thrown');
    } catch (e) {
      const err = e as T4ApiError;
      expect(err).toBeInstanceOf(T4ApiError);
      expect(err.statusCode).toBe(0);
      expect(err.statusText).toBe('Network Error');
      expect(err.bodyReadFailed).toBe(false);
      expect(err.cause).toBeInstanceOf(Error);
      expect((err.cause as Error).message).toBe('Network failure');
    }
  });

  describe('error response bodies', () => {
    it.each([
      ['plain text', 502, 'Bad Gateway: upstream timed out'],
      ['HTML', 503, '<html><body>Service Unavailable</body></html>'],
    ])('keeps a %s error body as raw text', async (_label, status, bodyText) => {
      mockFetchErrorText(status, bodyText);
      const error = await captureThrownError();
      expect(error.statusCode).toBe(status);
      expect(error.responseBody).toBe(bodyText);
    });

    it('parses a JSON error body into an object', async () => {
      mockFetchErrorText(400, '{"message":"bad"}');
      const error = await captureThrownError();
      expect(error.responseBody).toEqual({ message: 'bad' });
    });

    it('returns an empty string for an empty error body', async () => {
      mockFetchErrorText(500, '');
      const error = await captureThrownError();
      expect(error.responseBody).toBe('');
    });

    it('returns null when the error body cannot be read', async () => {
      (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
        ok: false,
        status: 500,
        statusText: 'Error',
        headers: { get: () => null },
        text: () => Promise.reject(new Error('stream broken')),
      });
      const error = await captureThrownError();
      expect(error.responseBody).toBeNull();
    });
  });

  describe('concurrency validation', () => {
    it.each([0, -1, NaN, 1.5, Infinity])('rejects concurrency %s', (value) => {
      expect(() => new HttpClient(baseUrl, apiToken, value)).toThrow(/concurrency must be a positive integer/);
    });

    it('accepts a positive integer', () => {
      expect(() => new HttpClient(baseUrl, apiToken, 3)).not.toThrow();
    });

    it('uses the default when concurrency is undefined', () => {
      expect(() => new HttpClient(baseUrl, apiToken, undefined)).not.toThrow();
    });
  });

  it('GET request does not send body (body should be undefined)', async () => {
    mockFetchOk({ ok: true });
    await client.request({ method: 'GET', path: '/test' });
    const callArgs = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(callArgs[1].body).toBeUndefined();
  });

  describe('form-encoded bodies', () => {
    const FORM_HEADERS = { 'Content-Type': 'application/x-www-form-urlencoded' };

    it('passes a form-encoded string body through unchanged with its Content-Type', async () => {
      mockFetchOk({});
      await client.request({ method: 'POST', path: '/login', headers: FORM_HEADERS, body: 'user=a&pass=b' });
      const callArgs = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
      expect(callArgs[1].body).toBe('user=a&pass=b');
      expect(callArgs[1].headers['Content-Type']).toBe('application/x-www-form-urlencoded');
    });

    it('sends a non-string body as JSON even with a form-encoded Content-Type', async () => {
      mockFetchOk({});
      await client.request({ method: 'POST', path: '/login', headers: FORM_HEADERS, body: { user: 'a' } });
      const callArgs = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
      expect(callArgs[1].body).toBe('{"user":"a"}');
      expect(callArgs[1].headers['Content-Type']).toBe('application/json;charset=UTF-8');
    });
  });

  describe('successful response bodies', () => {
    function mockFetchOkText(text: string) {
      (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true, text: () => Promise.resolve(text) });
    }

    it('returns undefined for an empty body', async () => {
      mockFetchOkText('');
      await expect(client.request({ method: 'DELETE', path: '/content/1' })).resolves.toBeUndefined();
    });

    it('returns the raw text when the body is not JSON', async () => {
      mockFetchOkText('Duplicated section id: 8822\nDUPLICATE_BRANCH_SUCCESS');
      await expect(client.request({ method: 'COPY', path: '/hierarchy/1/en' }))
        .resolves.toBe('Duplicated section id: 8822\nDUPLICATE_BRANCH_SUCCESS');
    });

    it('returns a JSON body as text when the request asks for text', async () => {
      const jsonChannelOutput = '{ "sectionId": "233" }';
      mockFetchOkText(jsonChannelOutput);
      await expect(client.request({ method: 'GET', path: '/preview/7/en/233', responseType: 'text' }))
        .resolves.toBe(jsonChannelOutput);
    });

    it('returns an empty string for an empty body when the request asks for text', async () => {
      mockFetchOkText('');
      await expect(client.request({ method: 'GET', path: '/preview/1/en/233', responseType: 'text' })).resolves.toBe('');
    });

    it('lets a request replace the Accept header', async () => {
      mockFetchOkText('<html></html>');
      await client.request({ method: 'GET', path: '/preview/1/en/233', headers: { Accept: 'text/html' }, responseType: 'text' });
      const [, init] = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string, { headers: Record<string, string> }];
      expect(init.headers.Accept).toBe('text/html');
    });
  });

  describe('T4_DEBUG logging', () => {
    const DEBUG_BODY_LIMIT = 3000;

    function enableDebugLogging() {
      vi.stubEnv('T4_DEBUG', '1');
      return vi.spyOn(console, 'log').mockImplementation(() => {});
    }

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it('logs the method and URL', async () => {
      const logSpy = enableDebugLogging();
      mockFetchOk({});
      await client.request({ method: 'GET', path: '/content/1' });
      expect(logSpy).toHaveBeenCalledWith('\n[DEBUG] GET https://api.example.com/content/1');
    });

    it('logs only the first 3000 characters of a string body', async () => {
      const logSpy = enableDebugLogging();
      mockFetchOk({});
      const longValue = 'x'.repeat(DEBUG_BODY_LIMIT * 2);
      await client.request({ method: 'POST', path: '/content', body: { value: longValue } });
      const bodyLog = logSpy.mock.calls.find((args) => args[0] === '[DEBUG] Body:');
      expect(bodyLog![1]).toBe(JSON.stringify({ value: longValue }).substring(0, DEBUG_BODY_LIMIT));
    });

    it.each<[string, HttpRequestOptions]>([
      ['a request without a body', { method: 'GET', path: '/x' }],
      ['a multipart body', { method: 'POST', path: '/upload', multipart: true, formData: new FormData() }],
    ])('does not log a body for %s', async (_label, options) => {
      const logSpy = enableDebugLogging();
      mockFetchOk({});
      await client.request(options);
      expect(logSpy.mock.calls.some((args) => args[0] === '[DEBUG] Body:')).toBe(false);
    });
  });

  it('debug logging does not run when T4_DEBUG is not "1"', async () => {
    const consoleSpy = vi.spyOn(console, 'log');
    delete process.env.T4_DEBUG;

    mockFetchOk({ ok: true });
    await client.request({ method: 'POST', path: '/test', body: { data: 'value' } });

    const debugCalls = consoleSpy.mock.calls.filter(
      (args) => typeof args[0] === 'string' && args[0].includes('[DEBUG]'),
    );
    expect(debugCalls).toHaveLength(0);
    consoleSpy.mockRestore();
  });

  describe('concurrency limiting', () => {
    it('defaults to 10 concurrent requests', async () => {
      const limitedClient = new HttpClient(baseUrl, apiToken);
      let peakConcurrency = 0;
      let currentConcurrency = 0;

      (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementation(async () => {
        currentConcurrency++;
        peakConcurrency = Math.max(peakConcurrency, currentConcurrency);
        await new Promise((r) => setTimeout(r, 10));
        currentConcurrency--;
        return { ok: true, text: () => Promise.resolve('{}') };
      });

      await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          limitedClient.request({ method: 'GET', path: `/test/${i}` }),
        ),
      );

      expect(peakConcurrency).toBeLessThanOrEqual(10);
      expect(peakConcurrency).toBeGreaterThan(1);
    });

    it('respects custom concurrency limit', async () => {
      const limitedClient = new HttpClient(baseUrl, apiToken, 2);
      let peakConcurrency = 0;
      let currentConcurrency = 0;

      (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementation(async () => {
        currentConcurrency++;
        peakConcurrency = Math.max(peakConcurrency, currentConcurrency);
        await new Promise((r) => setTimeout(r, 10));
        currentConcurrency--;
        return { ok: true, text: () => Promise.resolve('{}') };
      });

      await Promise.all(
        Array.from({ length: 6 }, (_, i) =>
          limitedClient.request({ method: 'GET', path: `/test/${i}` }),
        ),
      );

      expect(peakConcurrency).toBeLessThanOrEqual(2);
      expect(peakConcurrency).toBeGreaterThan(0);
    });

    it('releases slots after errors so subsequent requests proceed', async () => {
      const limitedClient = new HttpClient(baseUrl, apiToken, 1);
      let callCount = 0;

      (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementation(async () => {
        callCount++;
        if (callCount === 1) {
          return { ok: false, status: 500, statusText: 'Error', headers: { get: () => null }, text: () => Promise.resolve('{}') };
        }
        return { ok: true, text: () => Promise.resolve('{"ok":true}') };
      });

      await expect(limitedClient.request({ method: 'GET', path: '/fail' })).rejects.toThrow(T4ApiError);

      const result = await limitedClient.request<{ ok: boolean }>({ method: 'GET', path: '/ok' });
      expect(result).toEqual({ ok: true });
    });
  });
});

describe('HttpClient retry', () => {
  const baseUrl = 'https://api.example.com';
  const apiToken = 'tok';

  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** A no-op sleep + fixed random so backoff adds no real delay and is deterministic. */
  const hooks = { sleep: () => Promise.resolve(), random: () => 0.5 };

  const okResponse = (body: unknown = { ok: true }) => ({
    ok: true,
    text: () => Promise.resolve(JSON.stringify(body)),
  });
  const errResponse = (status: number, retryAfter?: string) => ({
    ok: false,
    status,
    statusText: 'err',
    headers: { get: (n: string) => (n.toLowerCase() === 'retry-after' ? retryAfter ?? null : null) },
    json: () => Promise.resolve({}),
    text: () => Promise.resolve(''),
  });

  /** Queues a sequence of fetch outcomes (resolved responses or rejections). */
  const queueFetch = (outcomes: Array<{ value?: unknown; reject?: unknown }>) => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    for (const o of outcomes) {
      if (o.reject !== undefined) fetchMock.mockRejectedValueOnce(o.reject);
      else fetchMock.mockResolvedValueOnce(o.value);
    }
  };
  const fetchCalls = () => (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.length;
  const INITIAL_ATTEMPT = 1;
  const ONE_RETRY = 1;
  const MAX_RETRIES = 2;

  it('retries a GET on 503 and succeeds on the second attempt', async () => {
    const client = new HttpClient(baseUrl, apiToken, undefined, undefined, undefined, hooks);
    queueFetch([{ value: errResponse(503) }, { value: okResponse({ hi: 1 }) }]);

    const result = await client.request<{ hi: number }>({ method: 'GET', path: '/x' });
    expect(result).toEqual({ hi: 1 });
    expect(fetchCalls()).toBe(INITIAL_ATTEMPT + ONE_RETRY);
  });

  it('retries each configured transient status (429/502/503/504)', async () => {
    for (const status of [429, 502, 503, 504]) {
      vi.restoreAllMocks();
      vi.stubGlobal('fetch', vi.fn());
      const client = new HttpClient(baseUrl, apiToken, undefined, undefined, undefined, hooks);
      queueFetch([{ value: errResponse(status) }, { value: okResponse() }]);
      await client.request({ method: 'GET', path: '/x' });
      expect(fetchCalls()).toBe(INITIAL_ATTEMPT + ONE_RETRY);
    }
  });

  it('retries a GET on a network error (statusCode 0)', async () => {
    const client = new HttpClient(baseUrl, apiToken, undefined, undefined, undefined, hooks);
    queueFetch([{ reject: new Error('ECONNRESET') }, { value: okResponse() }]);
    await client.request({ method: 'GET', path: '/x' });
    expect(fetchCalls()).toBe(INITIAL_ATTEMPT + ONE_RETRY);
  });

  it('gives up after maxRetries and throws the last error', async () => {
    const client = new HttpClient(baseUrl, apiToken, undefined, undefined, { maxRetries: MAX_RETRIES }, hooks);
    queueFetch(Array.from({ length: INITIAL_ATTEMPT + MAX_RETRIES }, () => ({ value: errResponse(503) })));

    await expect(client.request({ method: 'GET', path: '/x' })).rejects.toMatchObject({ statusCode: 503 });
    expect(fetchCalls()).toBe(INITIAL_ATTEMPT + MAX_RETRIES);
  });

  it('does not retry a non-transient status (500)', async () => {
    const client = new HttpClient(baseUrl, apiToken, undefined, undefined, undefined, hooks);
    queueFetch([{ value: errResponse(500) }]);
    await expect(client.request({ method: 'GET', path: '/x' })).rejects.toMatchObject({ statusCode: 500 });
    expect(fetchCalls()).toBe(INITIAL_ATTEMPT);
  });

  it('does not retry a non-GET method even on 503', async () => {
    const client = new HttpClient(baseUrl, apiToken, undefined, undefined, undefined, hooks);
    queueFetch([{ value: errResponse(503) }]);
    await expect(client.request({ method: 'POST', path: '/x', body: {} })).rejects.toMatchObject({ statusCode: 503 });
    expect(fetchCalls()).toBe(INITIAL_ATTEMPT);
  });

  it('does not retry when disabled via retry: false', async () => {
    const client = new HttpClient(baseUrl, apiToken, undefined, undefined, false, hooks);
    queueFetch([{ value: errResponse(503) }]);
    await expect(client.request({ method: 'GET', path: '/x' })).rejects.toMatchObject({ statusCode: 503 });
    expect(fetchCalls()).toBe(INITIAL_ATTEMPT);
  });

  it('does not retry a body-read failure (ambiguous: server may have acted)', async () => {
    const client = new HttpClient(baseUrl, apiToken, undefined, undefined, undefined, hooks);
    queueFetch([{ value: { ok: true, status: 200, text: () => Promise.reject(new Error('stream dropped')) } }]);
    await expect(client.request({ method: 'GET', path: '/x' })).rejects.toMatchObject({ bodyReadFailed: true });
    expect(fetchCalls()).toBe(INITIAL_ATTEMPT);
  });

  it('honours Retry-After: uses it as the delay, overriding computed backoff', async () => {
    const delays: number[] = [];
    const client = new HttpClient(baseUrl, apiToken, undefined, undefined, undefined, {
      sleep: (ms: number) => { delays.push(ms); return Promise.resolve(); },
      random: () => 0.5,
    });
    queueFetch([{ value: errResponse(503, '2') }, { value: okResponse() }]);

    await client.request({ method: 'GET', path: '/x' });
    expect(delays).toEqual([2000]);
  });

  it('releases the concurrency slot during backoff so other requests proceed', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let waited = false;

    const client = new HttpClient(baseUrl, apiToken, 1, undefined, undefined, {
      sleep: () => gate,
      random: () => 0.5,
    });

    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementation(async (url: string) => {
      if (String(url).endsWith('/retrying')) {
        return waited ? okResponse({ done: 'retry' }) : errResponse(503);
      }
      return okResponse({ done: 'other' });
    });

    const retrying = client.request<{ done: string }>({ method: 'GET', path: '/retrying' });
    await Promise.resolve();
    await Promise.resolve();

    const other = await client.request<{ done: string }>({ method: 'GET', path: '/other' });
    expect(other).toEqual({ done: 'other' });

    waited = true;
    release();
    const result = await retrying;
    expect(result).toEqual({ done: 'retry' });
  });
});
