import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ContentResource } from '../src/resources/content-resource.js';
import { ContentList } from '../src/models/content-list.js';
import { OrderedList, ReorderOptions } from '../src/models/ordered-list.js';
import { HttpClient } from '../src/http-client.js';
import { T4ApiError } from '../src/errors.js';
import { ContentDTO } from '../src/types.js';
import { cacheSectionMirrorStatus } from '../src/utils.js';

function mockHttpClient() {
  return { request: vi.fn() } as unknown as HttpClient;
}

const SECTION_ID = 8461;

function dto(id: number, name: string): ContentDTO {
  return {
    id,
    contentTypeID: 44,
    name,
    language: 'en',
    status: 1,
    elements: {},
    version: '1.0',
    owner: { id: 0, type: 'USER' },
    channels: [1],
  };
}

/** Builds the /contents response for a given ordered set of items. */
function contentsResponse(items: Array<{ id: number; name: string }>) {
  return {
    children: items.map((item, i) => ({
      id: 1000 + i,
      content: dto(item.id, item.name),
      printSequence: i + 1,
      sortLock: 'UNLOCKED',
    })),
    sortType: 0,
  };
}

const DEFAULT_ITEMS = [
  { id: 11922, name: 'Alpha' },
  { id: 11923, name: 'Bravo' },
  { id: 11924, name: 'Charlie' },
];

/** Returns the single-item index PUT calls that were made, in order. */
function indexCalls(http: HttpClient): Array<{ contentId: number; index: number }> {
  return (http.request as ReturnType<typeof vi.fn>).mock.calls
    .map((c: unknown[]) => c[0] as { method: string; path: string; body?: { id: number; index: number } })
    .filter((o) => o.method === 'PUT' && /\/contents\/\d+\/index$/.test(o.path))
    .map((o) => ({ contentId: o.body!.id, index: o.body!.index }));
}

describe('ContentList', () => {
  let http: HttpClient;
  let resource: ContentResource;

  beforeEach(() => {
    http = mockHttpClient();
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(
      async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path.includes('/contents')) {
          return contentsResponse(DEFAULT_ITEMS);
        }
        if (opts.method === 'PUT' && /\/contents\/\d+\/index$/.test(opts.path)) {
          return undefined;
        }
        throw new Error(`Unexpected request: ${opts.method} ${opts.path}`);
      },
    );
    cacheSectionMirrorStatus(http as unknown as object, SECTION_ID, {});
    resource = new ContentResource(http, SECTION_ID, 'en');
  });

  describe('list()', () => {
    it('returns a ContentList that is also an Array', async () => {
      const list = await resource.list();
      expect(list).toBeInstanceOf(ContentList);
      expect(Array.isArray(list)).toBe(true);
      expect(list).toHaveLength(3);
      expect(list[0].id).toBe(11922);
      expect(list.map((i) => i.id)).toEqual([11922, 11923, 11924]);
    });

    it('array methods return plain arrays (Symbol.species)', async () => {
      const list = await resource.list();
      const filtered = list.filter((i) => i.id > 11922);
      expect(filtered).not.toBeInstanceOf(ContentList);
      expect(Array.isArray(filtered)).toBe(true);
    });
  });

  describe('direct construction guard', () => {
    it('reorder() on a directly-constructed instance throws a descriptive error', async () => {
      const list = new ContentList();
      await expect(list.reorder(1, { position: 1 })).rejects.toThrow(
        /ContentList was constructed directly.*section\(id\)\.content\.list\(\)/s,
      );
    });

    it('setOrder() on a directly-constructed instance throws a descriptive error', async () => {
      const list = new ContentList();
      await expect(list.setOrder([])).rejects.toThrow(
        /constructed directly.*content\.list\(\)/s,
      );
    });
  });

  describe('reorder() — target computation (0-based wire index)', () => {
    it('position is 1-based and sent 0-based', async () => {
      const list = await resource.list();
      await list.reorder(11924, { position: 1 });
      expect(indexCalls(http)).toEqual([{ contentId: 11924, index: 0 }]);
      expect(list.map((i) => i.id)).toEqual([11924, 11922, 11923]);
    });

    it('position: 2 moves to the second slot', async () => {
      const list = await resource.list();
      await list.reorder(11924, { position: 2 });
      expect(indexCalls(http)).toEqual([{ contentId: 11924, index: 1 }]);
      expect(list.map((i) => i.id)).toEqual([11922, 11924, 11923]);
    });

    it("to: 'first' moves to index 0", async () => {
      const list = await resource.list();
      await list.reorder(11923, { to: 'first' });
      expect(indexCalls(http)).toEqual([{ contentId: 11923, index: 0 }]);
      expect(list.map((i) => i.id)).toEqual([11923, 11922, 11924]);
    });

    it("to: 'last' moves to the end", async () => {
      const list = await resource.list();
      await list.reorder(11922, { to: 'last' });
      expect(indexCalls(http)).toEqual([{ contentId: 11922, index: 2 }]);
      expect(list.map((i) => i.id)).toEqual([11923, 11924, 11922]);
    });

    it('before: references a sibling position', async () => {
      const list = await resource.list();
      await list.reorder(11924, { before: 11922 });
      expect(indexCalls(http)).toEqual([{ contentId: 11924, index: 0 }]);
      expect(list.map((i) => i.id)).toEqual([11924, 11922, 11923]);
    });

    it('after: references a sibling position', async () => {
      const list = await resource.list();
      await list.reorder(11922, { after: 11923 });
      expect(indexCalls(http)).toEqual([{ contentId: 11922, index: 1 }]);
      expect(list.map((i) => i.id)).toEqual([11923, 11922, 11924]);
    });

    it('clamps an out-of-range position to the last slot', async () => {
      const list = await resource.list();
      await list.reorder(11922, { position: 99 });
      expect(indexCalls(http)).toEqual([{ contentId: 11922, index: 2 }]);
      expect(list.map((i) => i.id)).toEqual([11923, 11924, 11922]);
    });
  });

  describe('reorder() — validation', () => {
    it('throws when the content ID is not in the section', async () => {
      const list = await resource.list();
      await expect(list.reorder(99999, { position: 1 })).rejects.toThrow(
        /not in section 8461/,
      );
    });

    it('throws when no option is provided', async () => {
      const list = await resource.list();
      await expect(list.reorder(11922, {})).rejects.toThrow(
        /exactly one of: position, before, after, or to/,
      );
    });

    it('throws when more than one option is provided', async () => {
      const list = await resource.list();
      await expect(
        list.reorder(11922, { position: 1, to: 'last' }),
      ).rejects.toThrow(/exactly one of/);
    });

    it('throws when position is not a positive integer', async () => {
      const list = await resource.list();
      await expect(list.reorder(11922, { position: 0 })).rejects.toThrow(
        /positive integer/,
      );
    });

    it('throws when before references an unknown sibling', async () => {
      const list = await resource.list();
      await expect(list.reorder(11922, { before: 55555 })).rejects.toThrow(
        /not in section 8461/,
      );
    });

    it('throws when before references the moved item itself', async () => {
      const list = await resource.list();
      await expect(list.reorder(11922, { before: 11922 })).rejects.toThrow(
        /cannot reference the item being moved/,
      );
    });

    it('names "after" when after references the moved item itself', async () => {
      const list = await resource.list();
      await expect(list.reorder(11922, { after: 11922 })).rejects.toThrow(
        'reorder after cannot reference the item being moved (11922).',
      );
    });

    it('throws when "to" is neither first nor last and makes no API call', async () => {
      const list = await resource.list();
      (http.request as ReturnType<typeof vi.fn>).mockClear();
      const invalidTo = { to: 'middle' } as unknown as ReorderOptions;
      await expect(list.reorder(11922, invalidTo)).rejects.toThrow(
        "reorder \"to\" must be 'first' or 'last', received 'middle'.",
      );
      expect(indexCalls(http)).toHaveLength(0);
    });

    it.each([1.5, -1])('throws when position is %s', async (position) => {
      const list = await resource.list();
      await expect(list.reorder(11922, { position })).rejects.toThrow(
        `reorder position must be a positive integer (1-based), received ${position}.`,
      );
    });

    it('makes no API call when validation fails', async () => {
      const list = await resource.list();
      (http.request as ReturnType<typeof vi.fn>).mockClear();
      await expect(list.reorder(99999, { position: 1 })).rejects.toThrow();
      expect(indexCalls(http)).toHaveLength(0);
    });
  });

  describe('setOrder()', () => {
    it('issues one PUT per item, in ascending index order', async () => {
      const list = await resource.list();
      await list.setOrder([11924, 11922, 11923]);
      expect(indexCalls(http)).toEqual([
        { contentId: 11924, index: 0 },
        { contentId: 11922, index: 1 },
        { contentId: 11923, index: 2 },
      ]);
    });

    it('updates the in-memory order to match', async () => {
      const list = await resource.list();
      await list.setOrder([11923, 11924, 11922]);
      expect(list.map((i) => i.id)).toEqual([11923, 11924, 11922]);
    });

    it('throws when an ID is missing from the input', async () => {
      const list = await resource.list();
      await expect(list.setOrder([11922, 11923])).rejects.toThrow(
        /missing: 11924/,
      );
    });

    it('throws when an unknown ID is included', async () => {
      const list = await resource.list();
      await expect(
        list.setOrder([11922, 11923, 11924, 77777]),
      ).rejects.toThrow(/not in section 8461: 77777/);
    });

    it('throws when a duplicate ID is included', async () => {
      const list = await resource.list();
      await expect(
        list.setOrder([11922, 11922, 11923]),
      ).rejects.toThrow(/duplicate content ID/);
    });

    it('makes no API call when validation fails', async () => {
      const list = await resource.list();
      (http.request as ReturnType<typeof vi.fn>).mockClear();
      await expect(list.setOrder([11922])).rejects.toThrow();
      expect(indexCalls(http)).toHaveLength(0);
    });
  });

  describe('server rejects a disallowed move (auto-sorted / unpinned)', () => {
    beforeEach(() => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(
        async (opts: { method: string; path: string }) => {
          if (opts.method === 'GET' && opts.path.includes('/contents')) {
            return contentsResponse(DEFAULT_ITEMS);
          }
          if (opts.method === 'PUT' && /\/contents\/\d+\/index$/.test(opts.path)) {
            throw new T4ApiError({
              statusCode: 417,
              statusText: 'Expectation Failed',
              responseBody: { errorMessage: 'invalid_index_collection' },
              requestUrl: 'https://x/' + opts.path,
              requestMethod: 'PUT',
            });
          }
          throw new Error(`Unexpected request: ${opts.method} ${opts.path}`);
        },
      );
    });

    it('reorder() rethrows a clear, actionable error mentioning pinned items', async () => {
      const list = await resource.list();
      await expect(list.reorder(11924, { position: 1 })).rejects.toThrow(
        /Terminalfour rejected moving content 11924.*pinned/s,
      );
    });

    it('the rethrown error preserves the original T4ApiError as its cause', async () => {
      const list = await resource.list();
      try {
        await list.reorder(11924, { position: 1 });
        expect.fail('should have thrown');
      } catch (e) {
        expect((e as Error).cause).toBeInstanceOf(T4ApiError);
        expect(((e as Error).cause as T4ApiError).statusCode).toBe(417);
      }
    });

    it('setOrder() surfaces the same clear error', async () => {
      const list = await resource.list();
      await expect(list.setOrder([11924, 11922, 11923])).rejects.toThrow(
        /invalid_index_collection/,
      );
    });

    it('leaves the in-memory order unchanged when the move is rejected', async () => {
      const list = await resource.list();
      await expect(list.reorder(11924, { position: 1 })).rejects.toThrow();
      expect(list.map((i) => i.id)).toEqual([11922, 11923, 11924]);
    });
  });

  describe('server errors from the index PUT', () => {
    function rejectIndexPutsWith(error: Error) {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(
        async (opts: { method: string; path: string }) => {
          if (opts.method === 'GET' && opts.path.includes('/contents')) {
            return contentsResponse(DEFAULT_ITEMS);
          }
          if (opts.method === 'PUT' && /\/contents\/\d+\/index$/.test(opts.path)) {
            throw error;
          }
          throw new Error(`Unexpected request: ${opts.method} ${opts.path}`);
        },
      );
    }

    function apiError(statusCode: number, responseBody: unknown): T4ApiError {
      return new T4ApiError({
        statusCode,
        statusText: 'Error',
        responseBody,
        requestUrl: `https://x/hierarchy/${SECTION_ID}/en/contents/11924/index`,
        requestMethod: 'PUT',
      });
    }

    it('translates a plain-text invalid_index_collection body into the clear error', async () => {
      const rejection = apiError(417, 'Error: invalid_index_collection');
      rejectIndexPutsWith(rejection);
      const list = await resource.list();
      const result = list.reorder(11924, { position: 1 });
      await expect(result).rejects.toThrow(/Terminalfour rejected moving content 11924 to position 1 in section 8461/);
      await expect(result).rejects.toHaveProperty('cause', rejection);
    });

    it.each([
      ['a T4ApiError with a different error message', apiError(500, { errorMessage: 'server_error' })],
      ['a T4ApiError with a plain-text body', apiError(500, 'Internal Server Error')],
      ['a T4ApiError with no body', apiError(503, null)],
      ['a non-API error', new TypeError('fetch failed')],
    ])('rethrows %s unchanged', async (_label, rejection) => {
      rejectIndexPutsWith(rejection);
      const list = await resource.list();
      await expect(list.reorder(11924, { position: 1 })).rejects.toBe(rejection);
      expect(list.map((i) => i.id)).toEqual([11922, 11923, 11924]);
    });

    it('stops setOrder() at the first failed move and keeps the in-memory order', async () => {
      const rejection = apiError(500, { errorMessage: 'server_error' });
      rejectIndexPutsWith(rejection);
      const list = await resource.list();
      await expect(list.setOrder([11924, 11922, 11923])).rejects.toBe(rejection);
      expect(indexCalls(http)).toEqual([{ contentId: 11924, index: 0 }]);
      expect(list.map((i) => i.id)).toEqual([11922, 11923, 11924]);
    });
  });

  describe('read-only guard when the section is a mirror', () => {
    let mirrorHttp: HttpClient;
    let mirrorResource: ContentResource;

    beforeEach(() => {
      mirrorHttp = mockHttpClient();
      (mirrorHttp.request as ReturnType<typeof vi.fn>).mockImplementation(
        async (opts: { method: string; path: string }) => {
          if (opts.method === 'GET' && opts.path.includes('/contents')) {
            return contentsResponse(DEFAULT_ITEMS);
          }
          if (opts.method === 'GET' && opts.path === `/hierarchy/${SECTION_ID}/en`) {
            return { id: SECTION_ID, name: 'Mirror', parent: 1, mirrorOf: 8817 };
          }
          throw new Error(`Blocked path should not be reached: ${opts.method} ${opts.path}`);
        },
      );
      mirrorResource = new ContentResource(mirrorHttp, SECTION_ID, 'en');
    });

    const err = /Cannot modify content in section 8461: it is a mirror of section 8817/;

    it('reorder() throws and makes no index PUT', async () => {
      const list = await mirrorResource.list();
      await expect(list.reorder(11922, { position: 1 })).rejects.toThrow(err);
      expect(indexCalls(mirrorHttp)).toHaveLength(0);
    });

    it('setOrder() throws and makes no index PUT', async () => {
      const list = await mirrorResource.list();
      await expect(list.setOrder([11924, 11923, 11922])).rejects.toThrow(err);
      expect(indexCalls(mirrorHttp)).toHaveLength(0);
    });
  });
});

/** Minimal OrderedList subclass that records moves and keeps the default `assertWritable()`. */
class RecordingOrderedList extends OrderedList<{ id: number }> {
  protected readonly entityLabel = 'item';
  protected readonly scopeLabel = 'the recording list';
  protected readonly creationHint = 'RecordingOrderedList.fromIds()';
  readonly moves: Array<{ id: number; index: number }> = [];

  static fromIds(ids: number[]): RecordingOrderedList {
    const list = new RecordingOrderedList();
    list.push(...ids.map((id) => ({ id })));
    return list;
  }

  protected async moveToIndex(id: number, index: number): Promise<void> {
    this.moves.push({ id, index });
  }
}

describe('OrderedList subclass without a writability check', () => {
  it('reorder() persists the move and updates the in-memory order', async () => {
    const list = RecordingOrderedList.fromIds([1, 2, 3]);
    await list.reorder(3, { before: 2 });
    expect(list.moves).toEqual([{ id: 3, index: 1 }]);
    expect(list.map((item) => item.id)).toEqual([1, 3, 2]);
  });

  it('setOrder() persists one move per item', async () => {
    const list = RecordingOrderedList.fromIds([1, 2, 3]);
    await list.setOrder([2, 3, 1]);
    expect(list.moves).toEqual([
      { id: 2, index: 0 },
      { id: 3, index: 1 },
      { id: 1, index: 2 },
    ]);
    expect(list.map((item) => item.id)).toEqual([2, 3, 1]);
  });

  it('uses the subclass labels in validation errors', async () => {
    const list = RecordingOrderedList.fromIds([1, 2]);
    await expect(list.reorder(9, { position: 1 })).rejects.toThrow(
      'Cannot reorder item 9: it is not in the recording list.',
    );
  });
});
