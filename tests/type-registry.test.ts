import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TypeRegistry } from '../src/type-registry.js';
import { HttpClient } from '../src/http-client.js';
import { invalidateAllCaches } from '../src/utils.js';
import { ELEMENT_TYPES, RecordedCall, nth, fetchesOf, delay } from './helpers.js';

function mockHttpClient() {
  return { request: vi.fn() } as unknown as HttpClient;
}

describe('TypeRegistry cache invalidation', () => {
  let http: HttpClient;
  let registry: TypeRegistry;

  beforeEach(() => {
    invalidateAllCaches();
    http = mockHttpClient();
    registry = new TypeRegistry(http);
  });

  function mockTypes(responses: unknown[]): RecordedCall[] {
    const calls: RecordedCall[] = [];
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (req: RecordedCall) => {
      calls.push(req);
      if (req.method === 'GET' && req.path === '/type/') {
        return nth(responses, fetchesOf(calls, '/type/').length - 1);
      }
      throw new Error(`Unexpected: ${req.method} ${req.path}`);
    });
    return calls;
  }

  it('re-fetches GET /type/ after invalidateAllCaches()', async () => {
    const ELEMENT_TYPES_V2 = ELEMENT_TYPES.map((t) => (t.id === 1 ? { ...t, name: 'Text' } : t));
    const calls = mockTypes([ELEMENT_TYPES, ELEMENT_TYPES_V2]);

    expect(await registry.getNameById(1)).toBe('Plain Text');

    invalidateAllCaches();

    expect(await registry.getNameById(1)).toBe('Text');
    expect(fetchesOf(calls, '/type/')).toHaveLength(2);
  });

  it('does not keep types whose request resolves after invalidateAllCaches()', async () => {
    const RESPONSE_DELAY_MS = 20;
    const ELEMENT_TYPES_V2 = ELEMENT_TYPES.map((t) => (t.id === 1 ? { ...t, name: 'Text' } : t));
    const calls: RecordedCall[] = [];
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (req: RecordedCall) => {
      calls.push(req);
      const response = nth([ELEMENT_TYPES, ELEMENT_TYPES_V2], fetchesOf(calls, '/type/').length - 1);
      await delay(RESPONSE_DELAY_MS);
      return response;
    });
    const inFlight = registry.getNameById(1);
    invalidateAllCaches();
    await inFlight;
    expect(await registry.getNameById(1)).toBe('Text');
    expect(fetchesOf(calls, '/type/')).toHaveLength(2);
  });

  it('gives each caller its own types and caches the fresh ones when the older response finishes last', async () => {
    const ELEMENT_TYPES_V2 = ELEMENT_TYPES.map((t) => (t.id === 1 ? { ...t, name: 'Text' } : t));
    const resolvers: Array<(types: unknown) => void> = [];
    const calls: RecordedCall[] = [];
    (http.request as ReturnType<typeof vi.fn>).mockImplementation((req: RecordedCall) => {
      calls.push(req);
      return new Promise((resolve) => resolvers.push(resolve));
    });
    const beforeClear = registry.getNameById(1);
    invalidateAllCaches();
    const afterClear = registry.getNameById(1);
    resolvers[1](ELEMENT_TYPES_V2);
    resolvers[0](ELEMENT_TYPES);
    expect(await beforeClear).toBe('Plain Text');
    expect(await afterClear).toBe('Text');
    expect(await registry.getNameById(1)).toBe('Text');
    expect(fetchesOf(calls, '/type/')).toHaveLength(2);
  });

  it('does not cache types from a request that started before the clear when it finishes first', async () => {
    const ELEMENT_TYPES_V2 = ELEMENT_TYPES.map((t) => (t.id === 1 ? { ...t, name: 'Text' } : t));
    const resolvers: Array<(types: unknown) => void> = [];
    const calls: RecordedCall[] = [];
    (http.request as ReturnType<typeof vi.fn>).mockImplementation((req: RecordedCall) => {
      calls.push(req);
      return new Promise((resolve) => resolvers.push(resolve));
    });
    const beforeClear = registry.getNameById(1);
    invalidateAllCaches();
    const afterClear = registry.getNameById(1);
    resolvers[0](ELEMENT_TYPES);
    resolvers[1](ELEMENT_TYPES_V2);
    expect(await beforeClear).toBe('Plain Text');
    expect(await afterClear).toBe('Text');
    expect(await registry.getNameById(1)).toBe('Text');
    expect(fetchesOf(calls, '/type/')).toHaveLength(2);
  });
});
