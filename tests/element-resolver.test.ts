import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ElementResolver, TemplateElement, ResolveContext } from '../src/element-resolver.js';
import { HttpClient } from '../src/http-client.js';
import { TypeRegistry } from '../src/type-registry.js';
import { ELEMENT_TYPES, delay } from './helpers.js';
import { invalidateAllCaches } from '../src/utils.js';

function mockHttpClient() {
  return { request: vi.fn() } as unknown as HttpClient;
}

function makeElement(overrides: Partial<TemplateElement> & { type: number }): TemplateElement {
  return {
    id: 1,
    name: 'Test',
    alias: 'Test',
    sequence: 1,
    listId: 0,
    ...overrides,
  };
}

const sizeList = {
  id: 1,
  items: [
    { id: 1, name: 'Large', value: 'large', listId: 1, sublist: 0 },
    { id: 2, name: 'Small', value: 'small', listId: 1, sublist: 0 },
  ],
};

const cascadingOuterList = {
  id: 75,
  items: [
    { id: 311, name: 'Soccer', value: 'soccer', listId: 75, sublist: 74 },
  ],
};

const soccerTeamsList = {
  id: 74,
  items: [
    { id: 309, name: 'Liverpool', value: 'liverpool', listId: 74, sublist: 0 },
  ],
};

function setupListMock(http: HttpClient) {
  (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
    if (opts.path === '/type/') return ELEMENT_TYPES;
    if (opts.path.startsWith('/list/1/')) return sizeList;
    if (opts.path.startsWith('/list/75/')) return cascadingOuterList;
    if (opts.path.startsWith('/list/74/')) return soccerTeamsList;
    throw new Error(`Unexpected list request: ${opts.path}`);
  });
}

describe('ElementResolver', () => {
  let http: HttpClient;
  let resolver: ElementResolver;

  beforeEach(() => {
    http = mockHttpClient();
    setupListMock(http);
    const typeRegistry = new TypeRegistry(http);
    resolver = new ElementResolver(http, 'en', typeRegistry);
  });

  describe('resolveValue', () => {
    it('Type 1 (Plain Text): passes through', async () => {
      const el = makeElement({ type: 1 });
      expect(await resolver.resolveValue('hello', el, 'en')).toBe('hello');
    });

    it('Type 3 (HTML): passes through when no sslink anchors', async () => {
      const el = makeElement({ type: 3 });
      expect(await resolver.resolveValue('<p>hi</p>', el, 'en')).toBe('<p>hi</p>');
    });

    it('Type 3 (HTML): reverts existing sslink anchor to T4 tag', async () => {
      const el = makeElement({ type: 3 });
      const html = '<p>See <a href="#" data-t4-sslink="39" data-section-id="233">courses</a> here.</p>';
      const result = await resolver.resolveValue(html, el, 'en');
      expect(result).toBe('<p>See <t4 type="sslink" sslink_id="39"/> here.</p>');
    });

    it('Type 3 (HTML): reverts multiple sslink anchors', async () => {
      const el = makeElement({ type: 3 });
      const html = '<p><a href="#" data-t4-sslink="10" data-section-id="100">first</a> and <a href="#" data-t4-sslink="20" data-section-id="200" data-content-id="50">second</a></p>';
      const result = await resolver.resolveValue(html, el, 'en');
      expect(result).toBe('<p><t4 type="sslink" sslink_id="10"/> and <t4 type="sslink" sslink_id="20"/></p>');
    });

    it('Type 3 (HTML): creates new SS record for data-t4-sslink="new"', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path.startsWith('/list/')) return sizeList;
        if (opts.path === '/hierarchy/233/en') return { path: 'Home &raquo; Courses', name: 'Courses' };
        if (opts.method === 'PUT' && opts.path === '/ssl') return { id: 42 };
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const el = makeElement({ type: 3 });
      const context: ResolveContext = { fromSectionId: 10, fromContentId: 100 };
      const html = '<p><a href="#" data-t4-sslink="new" data-section-id="233">courses</a></p>';
      const result = await resolver.resolveValue(html, el, 'en', undefined, context);
      expect(result).toBe('<p><t4 type="sslink" sslink_id="42"/></p>');

      const sslCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string; path: string }).method === 'PUT' && (c[0] as { path: string }).path === '/ssl',
      );
      expect(sslCall).toBeDefined();
      const body = (sslCall![0] as { body: Record<string, unknown> }).body;
      expect(body.fromSection).toBe(10);
      expect(body.fromContent).toBe(100);
      expect(body.toSection).toBe(233);
      expect(body.toContent).toBe(0);
      expect(body.linkText).toBe('courses');
    });

    it('Type 3 (HTML): creates new SS record with content target', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path.startsWith('/list/')) return sizeList;
        if (opts.path === '/hierarchy/300/en') return { path: 'Home &raquo; News', name: 'News' };
        if (opts.method === 'PUT' && opts.path === '/ssl') return { id: 55 };
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const el = makeElement({ type: 3 });
      const context: ResolveContext = { fromSectionId: 10, fromContentId: 100 };
      const html = '<p><a href="#" data-t4-sslink="new" data-section-id="300" data-content-id="456">Article</a></p>';
      const result = await resolver.resolveValue(html, el, 'en', undefined, context);
      expect(result).toBe('<p><t4 type="sslink" sslink_id="55"/></p>');

      const sslCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string; path: string }).method === 'PUT' && (c[0] as { path: string }).path === '/ssl',
      );
      const body = (sslCall![0] as { body: Record<string, unknown> }).body;
      expect(body.toSection).toBe(300);
      expect(body.toContent).toBe(456);
      expect(body.linkText).toBe('Article');
    });

    it('Type 3 (HTML): creates new SS record when data-t4-sslink is omitted entirely', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path.startsWith('/list/')) return sizeList;
        if (opts.path === '/hierarchy/500/en') return { path: 'Home &raquo; About', name: 'About' };
        if (opts.method === 'PUT' && opts.path === '/ssl') return { id: 77 };
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const el = makeElement({ type: 3 });
      const context: ResolveContext = { fromSectionId: 10, fromContentId: 100 };
      const html = '<p><a href="#" data-section-id="500" data-content-id="123">Read more</a></p>';
      const result = await resolver.resolveValue(html, el, 'en', undefined, context);
      expect(result).toBe('<p><t4 type="sslink" sslink_id="77"/></p>');
    });

    it('Type 3 (HTML): uses data-linktext over inner text when present', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path.startsWith('/list/')) return sizeList;
        if (opts.path === '/hierarchy/500/en') return { path: 'Home &raquo; About', name: 'About' };
        if (opts.method === 'PUT' && opts.path === '/ssl') return { id: 80 };
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const el = makeElement({ type: 3 });
      const context: ResolveContext = { fromSectionId: 10, fromContentId: 100 };
      const html = '<p><a href="#" data-section-id="500" data-linktext="actual link text">Display text</a></p>';
      const result = await resolver.resolveValue(html, el, 'en', undefined, context);
      expect(result).toBe('<p><t4 type="sslink" sslink_id="80"/></p>');

      const sslCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string; path: string }).method === 'PUT' && (c[0] as { path: string }).path === '/ssl',
      );
      const body = (sslCall![0] as { body: Record<string, unknown> }).body;
      expect(body.linkText).toBe('actual link text');
    });

    it('Type 3 (HTML): sends empty linkText when data-linktext="" is explicitly set', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path.startsWith('/list/')) return sizeList;
        if (opts.path === '/hierarchy/500/en') return { path: 'Home &raquo; About', name: 'About' };
        if (opts.method === 'PUT' && opts.path === '/ssl') return { id: 81 };
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const el = makeElement({ type: 3 });
      const context: ResolveContext = { fromSectionId: 10, fromContentId: 100 };
      const html = '<p><a href="#" data-section-id="500" data-linktext="">Dummy display text</a></p>';
      const result = await resolver.resolveValue(html, el, 'en', undefined, context);
      expect(result).toBe('<p><t4 type="sslink" sslink_id="81"/></p>');

      const sslCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string; path: string }).method === 'PUT' && (c[0] as { path: string }).path === '/ssl',
      );
      const body = (sslCall![0] as { body: Record<string, unknown> }).body;
      expect(body.linkText).toBe('');
    });

    it('Type 5 (Date): Date object → timestamp', async () => {
      const el = makeElement({ type: 5 });
      const d = new Date('2024-01-15T00:00:00Z');
      expect(await resolver.resolveValue(d, el, 'en')).toBe(d.getTime());
    });

    it('Type 5 (Date): number → pass through', async () => {
      const el = makeElement({ type: 5 });
      expect(await resolver.resolveValue(1700000000000, el, 'en')).toBe(1700000000000);
    });

    it('Type 5 (Date): string → parsed timestamp', async () => {
      const el = makeElement({ type: 5 });
      const result = await resolver.resolveValue('2024-01-15T00:00:00Z', el, 'en');
      expect(result).toBe(new Date('2024-01-15T00:00:00Z').getTime());
    });

    it('Type 7 (Select Box): friendly name → "listId:itemId"', async () => {
      const el = makeElement({ type: 7, listId: 1 });
      expect(await resolver.resolveValue('Large', el, 'en')).toBe('1:1');
    });

    it('Type 9 (Radio Button): friendly name → "listId:itemId"', async () => {
      const el = makeElement({ type: 9, listId: 1 });
      expect(await resolver.resolveValue('Small', el, 'en')).toBe('1:2');
    });

    it('Type 6 (Checkbox): array of names → "listId:id1,id2"', async () => {
      const el = makeElement({ type: 6, listId: 1 });
      expect(await resolver.resolveValue(['Large', 'Small'], el, 'en')).toBe('1:1,2');
    });

    it('Type 8 (Multiple Select): array of names → "listId:id1,id2"', async () => {
      const el = makeElement({ type: 8, listId: 1 });
      expect(await resolver.resolveValue(['Large', 'Small'], el, 'en')).toBe('1:1,2');
    });

    it('Type 15 (Multi-Select): array of names → "listId:id1;listId:id2"', async () => {
      const el = makeElement({ type: 15, listId: 1 });
      expect(await resolver.resolveValue(['Large', 'Small'], el, 'en')).toBe('1:1;1:2');
    });

    it('Type 10 (Cascading List): array of names → "listId1:id1, listId2:id2"', async () => {
      const el = makeElement({ type: 10, listId: 75 });
      expect(await resolver.resolveValue(['Soccer', 'Liverpool'], el, 'en')).toBe('75:311, 74:309');
    });

    it('Type 11 (Media): number → string', async () => {
      const el = makeElement({ type: 11 });
      expect(await resolver.resolveValue(42, el, 'en')).toBe('42');
    });

    it.each([null, undefined])('Type 11 (Media): %s → empty string', async (emptyValue) => {
      const el = makeElement({ type: 11 });
      expect(await resolver.resolveValue(emptyValue, el, 'en')).toBe('');
    });

    it('Type 11 (Media): inline upload object → creates media and returns ID string', async () => {
      const mockCreateFn = vi.fn().mockResolvedValue(12345);
      const tr = new TypeRegistry(http);
      const resolverWithMedia = new ElementResolver(http, 'en', tr, mockCreateFn);

      const el = makeElement({ type: 11 });
      const result = await resolverWithMedia.resolveValue(
        { file: new Blob(['test']), name: 'Test Image', category: 391 },
        el,
        'en',
      );

      expect(result).toBe('12345');
      expect(mockCreateFn).toHaveBeenCalledWith({
        file: expect.any(Blob),
        name: 'Test Image',
        category: 391,
      });
    });

    it('Type 11 (Media): inline upload throws when no mediaCreateFn', async () => {
      const el = makeElement({ type: 11 });
      await expect(
        resolver.resolveValue(
          { file: new Blob(['test']), name: 'Test', category: 391 },
          el,
          'en',
        ),
      ).rejects.toThrow('Inline media upload is not available');
    });

    it('Type 12 (Decimal): passes through', async () => {
      const el = makeElement({ type: 12 });
      expect(await resolver.resolveValue(3.14, el, 'en')).toBe(3.14);
    });

    it('Type 13 (Whole Number): passes through', async () => {
      const el = makeElement({ type: 13 });
      expect(await resolver.resolveValue(99, el, 'en')).toBe(99);
    });

    it('Type 16 (Content Owner): number → string', async () => {
      const el = makeElement({ type: 16 });
      expect(await resolver.resolveValue(7, el, 'en')).toBe('7');
    });

    it('Type 17 (Group Select): array → comma-separated string', async () => {
      const el = makeElement({ type: 17 });
      expect(await resolver.resolveValue([10, 20, 30], el, 'en')).toBe('10,20,30');
    });

    it('Type 18 (Keyword Selector): complex OR/AND → formatted string', async () => {
      const el = makeElement({ type: 18, listId: 1 });
      const input = {
        or: ['Large', 'Custom', { and: ['Large', 'Small'] }],
      };
      expect(await resolver.resolveValue(input, el, 'en')).toBe('1:1,Custom,1:1&&1:2');
    });
  });

  describe('getList', () => {
    it('caches results', async () => {
      await resolver.getList(1, 'en');
      await resolver.getList(1, 'en');
      expect(http.request).toHaveBeenCalledTimes(1);
    });

    it('does not keep a list whose request resolves after invalidateAllCaches()', async () => {
      const RESPONSE_DELAY_MS = 20;
      const renamedList = { ...sizeList, items: sizeList.items.map((item) => ({ ...item, name: `${item.name} renamed` })) };
      const lists = [sizeList, renamedList];
      let requestCount = 0;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async () => {
        const response = lists[Math.min(requestCount++, lists.length - 1)];
        await delay(RESPONSE_DELAY_MS);
        return response;
      });
      const inFlight = resolver.getList(1, 'en');
      invalidateAllCaches();
      await inFlight;
      expect(await resolver.getList(1, 'en')).toEqual(renamedList);
      expect(requestCount).toBe(2);
    });
    it('keeps the newer list when a request started before invalidateAllCaches() finishes last', async () => {
      const SLOW_RESPONSE_DELAY_MS = 40;
      const FAST_RESPONSE_DELAY_MS = 5;
      const renamedList = { ...sizeList, items: sizeList.items.map((item) => ({ ...item, name: `${item.name} renamed` })) };
      const responses = [
        { list: sizeList, delayMs: SLOW_RESPONSE_DELAY_MS },
        { list: renamedList, delayMs: FAST_RESPONSE_DELAY_MS },
      ];
      let requestCount = 0;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async () => {
        const { list, delayMs } = responses[Math.min(requestCount++, responses.length - 1)];
        await delay(delayMs);
        return list;
      });
      const beforeClear = resolver.getList(1, 'en');
      invalidateAllCaches();
      const afterClear = resolver.getList(1, 'en');
      expect(await afterClear).toEqual(renamedList);
      expect(await beforeClear).toEqual(sizeList);
      expect(await resolver.getList(1, 'en')).toEqual(renamedList);
      expect(requestCount).toBe(2);
    });
  });

  describe('resolveItemName', () => {
    it('passes through "listId:itemId" format', async () => {
      const el = makeElement({ type: 7, listId: 1 });
      expect(await resolver.resolveValue('1:2', el, 'en')).toBe('1:2');
    });
  });

  describe('File/Image upload (types 2 and 4)', () => {
    it('Type 2 (Image): uploads file and returns element value', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/upload/') return { code: 'abc123', name: 'photo.jpg' };
        throw new Error(`Unexpected request: ${opts.path}`);
      });

      const el = makeElement({ id: 9, type: 2 });
      const result = await resolver.resolveValue(
        { file: new Blob(['data']), filename: 'photo.jpg' },
        el,
        'en',
      );

      expect(result).toEqual({
        existingFile: false,
        code: 'abc123',
        preferredFilename: 'photo.jpg',
      });

      const callArgs = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { path: string }).path === '/upload/',
      )![0];
      expect(callArgs.method).toBe('POST');
      expect(callArgs.path).toBe('/upload/');
      expect(callArgs.multipart).toBe(true);
      expect(callArgs.formData).toBeInstanceOf(FormData);
    });

    it('Type 4 (File): uploads file and returns element value', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/upload/') return { code: 'xyz789', name: 'doc.pdf' };
        throw new Error(`Unexpected request: ${opts.path}`);
      });

      const el = makeElement({ id: 8, type: 4 });
      const result = await resolver.resolveValue(
        { file: new Blob(['pdf data']), filename: 'doc.pdf' },
        el,
        'en',
      );

      expect(result).toEqual({
        existingFile: false,
        code: 'xyz789',
        preferredFilename: 'doc.pdf',
      });
    });

    it('passes through value that already has a code property', async () => {
      const el = makeElement({ type: 2 });
      const existing = { existingFile: false, code: 'existing123', preferredFilename: 'old.jpg' };
      const result = await resolver.resolveValue(existing, el, 'en');
      expect(result).toEqual(existing);
    });

    it('passes through non-FileInput values', async () => {
      const el = makeElement({ type: 4 });
      const result = await resolver.resolveValue(42, el, 'en');
      expect(result).toBe(42);
    });

    it('sends elementID in the FormData', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/upload/') return { code: 'test', name: 'file.txt' };
        throw new Error(`Unexpected request: ${opts.path}`);
      });

      const el = makeElement({ id: 42, type: 4 });
      await resolver.resolveValue(
        { file: new Blob(['data']), filename: 'file.txt' },
        el,
        'en',
      );

      const uploadCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { path: string }).path === '/upload/',
      )!;
      const callArgs = uploadCall[0];
      const formData = callArgs.formData as FormData;
      expect(formData.get('elementID')).toBe('42');
      expect(formData.get('filename')).toBe('file.txt');
    });

    it('accepts a file path string and derives filename', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/upload/') return { code: 'path123', name: 'example.txt' };
        throw new Error(`Unexpected request: ${opts.path}`);
      });

      const el = makeElement({ id: 5, type: 4 });
      const result = await resolver.resolveValue(
        { file: './tests/fixtures/example.txt' },
        el,
        'en',
      );

      expect(result).toEqual({
        existingFile: false,
        code: 'path123',
        preferredFilename: 'example.txt',
      });

      const uploadCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { path: string }).path === '/upload/',
      )!;
      const formData = uploadCall[0].formData as FormData;
      expect(formData.get('filename')).toBe('example.txt');
    });

    it('uses explicit filename over derived path filename', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/upload/') return { code: 'custom', name: 'custom-name.txt' };
        throw new Error(`Unexpected request: ${opts.path}`);
      });

      const el = makeElement({ id: 5, type: 4 });
      await resolver.resolveValue(
        { file: new Blob(['data']), filename: 'custom-name.txt' },
        el,
        'en',
      );

      const uploadCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { path: string }).path === '/upload/',
      )!;
      const formData = uploadCall[0].formData as FormData;
      expect(formData.get('filename')).toBe('custom-name.txt');
    });

    it('wraps a bare string path as FileInput for file/image types', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/upload/') return { code: 'bare', name: 'example.csv' };
        throw new Error(`Unexpected request: ${opts.path}`);
      });

      const el = makeElement({ id: 3, type: 2 });
      const result = await resolver.resolveValue('./tests/fixtures/example.csv', el, 'en');

      expect(result).toEqual({
        existingFile: false,
        code: 'bare',
        preferredFilename: 'example.csv',
      });
    });

    it('fetches file from HTTPS URL', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        blob: () => Promise.resolve(new Blob(['remote data'])),
      }));

      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/upload/') return { code: 'url123', name: 'remote-image.jpg' };
        throw new Error(`Unexpected request: ${opts.path}`);
      });

      const el = makeElement({ id: 9, type: 2 });
      const result = await resolver.resolveValue(
        'https://example.com/images/remote-image.jpg',
        el, 'en',
      );

      expect(result).toEqual({
        existingFile: false,
        code: 'url123',
        preferredFilename: 'remote-image.jpg',
      });

      vi.restoreAllMocks();
    });

    it('derives filename from URL path', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        blob: () => Promise.resolve(new Blob(['data'])),
      }));

      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/upload/') return { code: 'x', name: 'photo.png' };
        throw new Error(`Unexpected: ${opts.path}`);
      });

      const el = makeElement({ id: 3, type: 4 });
      await resolver.resolveValue(
        { file: 'https://cdn.example.com/assets/photo.png' },
        el, 'en',
      );

      const uploadCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { path: string }).path === '/upload/',
      )!;
      expect(uploadCall[0].formData.get('filename')).toBe('photo.png');

      vi.restoreAllMocks();
    });

    it('throws on failed URL fetch', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: false,
        status: 404,
        statusText: 'Not Found',
      }));

      const el = makeElement({ id: 3, type: 2 });
      await expect(resolver.resolveValue(
        'https://example.com/missing.jpg',
        el, 'en',
      )).rejects.toThrow('Failed to fetch file from https://example.com/missing.jpg: 404 Not Found');

      vi.restoreAllMocks();
    });
  });

  describe('Section/Content Link (type 14)', () => {
    const context: ResolveContext = { fromSectionId: 100, fromContentId: -12345 };

    it('creates SS record for section link and returns T4 tag', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path.startsWith('/hierarchy/237/')) return { path: 'Home &raquo; Research', name: 'Research' };
        if (opts.method === 'PUT' && opts.path === '/ssl') return { id: 5 };
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const el = makeElement({ type: 14 });
      const result = await resolver.resolveValue(
        { sectionId: 237, linkText: 'Research' },
        el, 'en', undefined, context,
      );

      expect(result).toBe('<t4 sslink_id="5" type="sslink" />');
    });

    it('uses section name as linkText when not provided', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: unknown }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path.startsWith('/hierarchy/237/')) return { path: 'Home &raquo; Research', name: 'Research' };
        if (opts.method === 'PUT' && opts.path === '/ssl') {
          const body = opts.body as { linkText: string };
          expect(body.linkText).toBe('Research');
          return { id: 6 };
        }
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const el = makeElement({ type: 14 });
      await resolver.resolveValue(
        { sectionId: 237 },
        el, 'en', undefined, context,
      );
    });

    it('creates SS record for content link with contentId', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: unknown }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path.startsWith('/hierarchy/233/')) return { path: 'Home &raquo; Blog', name: 'Blog' };
        if (opts.path.startsWith('/content/233/171/')) return { name: 'My Article' };
        if (opts.method === 'PUT' && opts.path === '/ssl') {
          const body = opts.body as { toContent: number; linkText: string };
          expect(body.toContent).toBe(171);
          expect(body.linkText).toBe('My Article');
          return { id: 7 };
        }
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const el = makeElement({ type: 14 });
      const result = await resolver.resolveValue(
        { sectionId: 233, contentId: 171 },
        el, 'en', undefined, context,
      );

      expect(result).toBe('<t4 sslink_id="7" type="sslink" />');
    });

    it('passes through existing T4 tag strings', async () => {
      const el = makeElement({ type: 14 });
      const tag = '<t4 sslink_id="2" type="sslink" />';
      const result = await resolver.resolveValue(tag, el, 'en', undefined, context);
      expect(result).toBe(tag);
    });

    it('sends correct fromSection and fromContent in SS payload', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: unknown }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path.startsWith('/hierarchy/237/')) return { path: 'Home', name: 'Home' };
        if (opts.method === 'PUT' && opts.path === '/ssl') {
          const body = opts.body as { fromSection: number; fromContent: number };
          expect(body.fromSection).toBe(100);
          expect(body.fromContent).toBe(-12345);
          return { id: 8 };
        }
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const el = makeElement({ type: 14 });
      await resolver.resolveValue(
        { sectionId: 237 },
        el, 'en', undefined, context,
      );
    });
  });

  describe('resolveDate edge cases', () => {
    it('returns 0 for invalid input (object)', async () => {
      const el = makeElement({ type: 5 });
      expect(await resolver.resolveValue({}, el, 'en')).toBe(0);
    });

    it.each([null, undefined, ''])('returns null for %s so the date is cleared', async (emptyValue) => {
      const el = makeElement({ type: 5 });
      expect(await resolver.resolveValue(emptyValue, el, 'en')).toBeNull();
    });
  });

  describe('checkbox with single value (not array)', () => {
    it('still resolves correctly', async () => {
      const el = makeElement({ type: 6, listId: 1 });
      expect(await resolver.resolveValue('Large', el, 'en')).toBe('1:1');
    });
  });

  describe('keyword selector with plain string', () => {
    it('passes through', async () => {
      const el = makeElement({ type: 18, listId: 1 });
      expect(await resolver.resolveValue('already formatted', el, 'en')).toBe('already formatted');
    });
  });

  describe('group select with single value (not array)', () => {
    it('converts to string', async () => {
      const el = makeElement({ type: 17 });
      expect(await resolver.resolveValue(42, el, 'en')).toBe('42');
    });
  });

  describe('cascading list with already-formatted values', () => {
    it('passes through "listId:itemId" values', async () => {
      const el = makeElement({ type: 10, listId: 75 });
      expect(await resolver.resolveValue(['75:311', '74:309'], el, 'en')).toBe('75:311, 74:309');
    });
  });

  describe('list item name matching is case-insensitive', () => {
    it('resolves "large" (lowercase) to "1:1"', async () => {
      const el = makeElement({ type: 7, listId: 1 });
      expect(await resolver.resolveValue('large', el, 'en')).toBe('1:1');
    });

    it('resolves "LARGE" (uppercase) to "1:1"', async () => {
      const el = makeElement({ type: 7, listId: 1 });
      expect(await resolver.resolveValue('LARGE', el, 'en')).toBe('1:1');
    });

    it('checkbox case-insensitive: ["large", "small"] → "1:1,2"', async () => {
      const el = makeElement({ type: 6, listId: 1 });
      expect(await resolver.resolveValue(['large', 'small'], el, 'en')).toBe('1:1,2');
    });
  });

  describe('invalid list value validation', () => {
    it('Select Box throws with valid options listed', async () => {
      const el = makeElement({ type: 7, listId: 1, name: 'Size', alias: 'Size' });
      await expect(resolver.resolveValue('Medium', el, 'en'))
        .rejects.toThrow('Invalid list value "Medium" for field "Size". Valid options are: "Large", "Small"');
    });

    it('Radio Button throws with valid options listed', async () => {
      const el = makeElement({ type: 9, listId: 1, name: 'Pick', alias: 'Pick' });
      await expect(resolver.resolveValue('Huge', el, 'en'))
        .rejects.toThrow('Invalid list value "Huge" for field "Pick"');
    });

    it('Checkbox throws for any invalid item in array', async () => {
      const el = makeElement({ type: 6, listId: 1, name: 'Options', alias: 'Options' });
      await expect(resolver.resolveValue(['Large', 'Invalid'], el, 'en'))
        .rejects.toThrow('Invalid list value "Invalid" for field "Options"');
    });

    it('Multiple Select throws for invalid item', async () => {
      const el = makeElement({ type: 8, listId: 1, name: 'Multi', alias: 'Multi' });
      await expect(resolver.resolveValue(['Nope'], el, 'en'))
        .rejects.toThrow('Invalid list value "Nope" for field "Multi"');
    });

    it('Multi-Select throws for invalid item', async () => {
      const el = makeElement({ type: 15, listId: 1, name: 'MS', alias: 'MS' });
      await expect(resolver.resolveValue(['Large', 'Bad'], el, 'en'))
        .rejects.toThrow('Invalid list value "Bad" for field "MS"');
    });

    it('Cascading List throws for invalid item at any level', async () => {
      const el = makeElement({ type: 10, listId: 75, name: 'Cascade', alias: 'Cascade' });
      await expect(resolver.resolveValue(['Soccer', 'NonExistent'], el, 'en'))
        .rejects.toThrow('Invalid cascading list value "NonExistent" for field "Cascade"');
    });

    it('Keyword Selector allows free text (does not throw)', async () => {
      const el = makeElement({ type: 18, listId: 1, name: 'KW', alias: 'KW' });
      const result = await resolver.resolveValue(
        { or: ['Large', 'FreeTextValue'] },
        el, 'en',
      );
      expect(result).toBe('1:1,FreeTextValue');
    });
  });

  describe('buildElements', () => {
    it('resolves friendly fields to element keys and includes the Name element', async () => {
      const elements: TemplateElement[] = [
        makeElement({ id: 1, name: 'Name', alias: 'Name', type: 1 }),
        makeElement({ id: 2, name: 'Title', alias: 'Title', type: 1 }),
        makeElement({ id: 12, name: 'Size', alias: 'Size', type: 9, listId: 1 }),
      ];

      const result = await resolver.buildElements(
        { Title: 'Hello', Size: 'Large' },
        elements,
        'My Item',
        'en',
        10,
      );

      expect(result['Name#1:1']).toBe('My Item');
      expect(result['Title#2:1']).toBe('Hello');
      expect(result['Size#12:9']).toBe('1:1');
    });

    it('throws on an unknown field', async () => {
      const elements: TemplateElement[] = [
        makeElement({ id: 1, name: 'Name', alias: 'Name', type: 1 }),
      ];
      await expect(
        resolver.buildElements({ Nope: 'x' }, elements, 'N', 'en', 10),
      ).rejects.toThrow('Unknown field "Nope"');
    });

    it('routes repeater fields through buildRepeaterValue', async () => {
      const repeaterSub: TemplateElement[] = [
        makeElement({ id: 1, name: 'Name', alias: 'Name', type: 1 }),
        makeElement({ id: 2, name: 'Heading', alias: 'Heading', type: 1 }),
      ];
      const elements: TemplateElement[] = [
        makeElement({ id: 1, name: 'Name', alias: 'Name', type: 1 }),
        makeElement({
          id: 5, name: 'Slides', alias: 'Slides', type: 19,
          contentTypeElementConfiguration: {
            contentTypeId: 99,
            contentTypeDTO: { id: 99, contentTypeElements: repeaterSub },
            minRepeats: 0,
            maxRepeats: 10,
          },
        }),
      ];

      const result = await resolver.buildElements(
        { Slides: [{ name: 'Slide 1', fields: { Heading: 'H1' } }] },
        elements,
        'Deck',
        'en',
        10,
      );

      const slides = result['Slides#5:19'] as Array<{
        repeaterId: number;
        repeaterContent: { name: string; elements: Record<string, unknown> };
      }>;
      expect(slides).toHaveLength(1);
      expect(slides[0].repeaterId).toBeLessThan(0);
      expect(slides[0].repeaterContent.name).toBe('Slide 1');
      expect(slides[0].repeaterContent.elements['Heading#2:1']).toBe('H1');
      expect(slides[0].repeaterContent.elements['Name#1:1']).toBe('Slide 1');
    });
  });

  describe('clearing field values', () => {
    const FILE_CLEARED = { existingFile: false, code: '' };
    const emptyInputs = [null, ''];
    const clearedValueByType: Array<[string, number, unknown]> = [
      ['Plain Text', 1, ''],
      ['Image', 2, FILE_CLEARED],
      ['HTML', 3, ''],
      ['File', 4, FILE_CLEARED],
      ['Date', 5, null],
      ['Check Box', 6, ''],
      ['Select Box', 7, ''],
      ['Multiple Select', 8, ''],
      ['Radio Button', 9, ''],
      ['Cascading List', 10, ''],
      ['Media', 11, ''],
      ['Decimal Number', 12, ''],
      ['Whole Number', 13, ''],
      ['Section/Content Link', 14, ''],
      ['Multi-select List', 15, ''],
      ['Content Owner', 16, ''],
      ['Group Select', 17, ''],
      ['Keyword Selector', 18, ''],
      ['Repeater', 19, []],
    ];

    it.each(clearedValueByType)('%s clears to its empty value for null and ""', async (_name, typeId, cleared) => {
      const el = makeElement({ type: typeId });
      for (const emptyInput of emptyInputs) {
        expect(await resolver.resolveValue(emptyInput, el, 'en')).toEqual(cleared);
      }
    });

    it.each([['Check Box', 6], ['Multiple Select', 8]])('%s clears to its empty value for an empty array', async (_name, typeId) => {
      const el = makeElement({ type: typeId, listId: 1 });
      expect(await resolver.resolveValue([], el, 'en')).toBe('');
    });

    it.each(clearedValueByType)('%s never resolves to the text "null"', async (_name, typeId) => {
      const el = makeElement({ type: typeId });
      for (const emptyInput of emptyInputs) {
        expect(await resolver.resolveValue(emptyInput, el, 'en')).not.toBe('null');
      }
    });

    it('clearing an Image or File never reads a file or calls the upload endpoint', async () => {
      const el = makeElement({ type: 2 });
      await resolver.resolveValue('', el, 'en');
      await resolver.resolveValue(null, el, 'en');
      const uploadCalls = (http.request as ReturnType<typeof vi.fn>).mock.calls
        .filter(([opts]) => opts.path === '/upload/');
      expect(uploadCalls).toHaveLength(0);
    });

    describe('in buildElements', () => {
      const elements: TemplateElement[] = [
        makeElement({ id: 1, name: 'Name', alias: 'Name', type: 1 }),
        makeElement({ id: 2, name: 'Title', alias: 'Title', type: 1 }),
        makeElement({ id: 4, name: 'Published', alias: 'Published', type: 5 }),
        makeElement({ id: 9, name: 'Hero', alias: 'Hero', type: 2 }),
        makeElement({ id: 12, name: 'Size', alias: 'Size', type: 9, listId: 1 }),
      ];

      it('sends the cleared value for each field set to null', async () => {
        const result = await resolver.buildElements(
          { Title: null, Published: null, Hero: null, Size: null },
          elements,
          'Item',
          'en',
          10,
        );
        expect(result['Title#2:1']).toBe('');
        expect(result['Published#4:5']).toBeNull();
        expect(result['Hero#9:2']).toEqual({ existingFile: false, code: '' });
        expect(result['Size#12:9']).toBe('');
      });

      it('leaves fields set to undefined out of the request', async () => {
        const result = await resolver.buildElements(
          { Title: undefined, Published: undefined },
          elements,
          'Item',
          'en',
          10,
        );
        expect(Object.keys(result)).toEqual(['Name#1:1']);
      });

      it.each(emptyInputs)('clears an Image or File with a small maxSize when given %j', async (emptyInput) => {
        const SMALL_MAX_SIZE = 5;
        const smallImage = makeElement({ id: 9, name: 'Hero', alias: 'Hero', type: 2, maxSize: SMALL_MAX_SIZE });
        const result = await resolver.buildElements({ Hero: emptyInput }, [elements[0], smallImage], 'Item', 'en', 10);
        expect(result['Hero#9:2']).toEqual({ existingFile: false, code: '' });
      });

      it.each(emptyInputs)('rejects clearing the Name element with %j', async (emptyInput) => {
        await expect(
          resolver.buildElements({ Name: emptyInput }, elements, 'Item', 'en', 10),
        ).rejects.toThrow('Name cannot be empty');
      });
    });

    describe('repeater minimum and maximum', () => {
      const repeaterSub: TemplateElement[] = [
        makeElement({ id: 1, name: 'Name', alias: 'Name', type: 1 }),
      ];
      const repeaterWith = (minRepeats: number, maxRepeats: number) => [
        makeElement({ id: 1, name: 'Name', alias: 'Name', type: 1 }),
        makeElement({
          id: 5, name: 'Slides', alias: 'Slides', type: 19,
          contentTypeElementConfiguration: {
            contentTypeId: 99,
            contentTypeDTO: { id: 99, contentTypeElements: repeaterSub },
            minRepeats,
            maxRepeats,
          },
        }),
      ];
      const slide = (name: string) => ({ name, fields: {} });

      it.each([[null], [''], [[]]])('clears a repeater with minimum 0 when given %j', async (emptyInput) => {
        const result = await resolver.buildElements(
          { Slides: emptyInput },
          repeaterWith(0, 10),
          'Deck',
          'en',
          10,
        );
        expect(result['Slides#5:19']).toEqual([]);
      });

      it.each([[null], [''], [[]]])('refuses to clear a repeater with minimum 1 when given %j', async (emptyInput) => {
        await expect(
          resolver.buildElements({ Slides: emptyInput }, repeaterWith(1, 10), 'Deck', 'en', 10),
        ).rejects.toThrow('Field "Slides" needs at least 1 item (minimum repeats: 1, maximum repeats: 10), received 0');
      });

      it('refuses fewer items than the minimum', async () => {
        await expect(
          resolver.buildElements({ Slides: [slide('A')] }, repeaterWith(2, 10), 'Deck', 'en', 10),
        ).rejects.toThrow('needs at least 2 items');
      });

      it('refuses more items than the maximum', async () => {
        await expect(
          resolver.buildElements({ Slides: [slide('A'), slide('B')] }, repeaterWith(0, 1), 'Deck', 'en', 10),
        ).rejects.toThrow('allows at most 1 item');
      });

      it('does not enforce a maximum of 0', async () => {
        const result = await resolver.buildElements(
          { Slides: [slide('A'), slide('B')] },
          repeaterWith(0, 0),
          'Deck',
          'en',
          10,
        );
        expect(result['Slides#5:19']).toHaveLength(2);
      });
    });
  });

  describe('buildRepeaterValue', () => {
    const repeaterSub: TemplateElement[] = [
      makeElement({ id: 1, name: 'Name', alias: 'Name', type: 1 }),
      makeElement({ id: 2, name: 'Heading', alias: 'Heading', type: 1 }),
    ];
    const repeaterEl = makeElement({
      id: 5, name: 'Slides', alias: 'Slides', type: 19,
      contentTypeElementConfiguration: {
        contentTypeId: 99,
        contentTypeDTO: { id: 99, contentTypeElements: repeaterSub },
        minRepeats: 0,
        maxRepeats: 10,
      },
    });

    it('wraps each item in repeaterId/repeaterContent with resolved element keys', async () => {
      const result = await resolver.buildRepeaterValue(
        [
          { name: 'A', fields: { Heading: 'HA' } },
          { name: 'B', fields: { Heading: 'HB' } },
        ],
        repeaterEl,
        'en',
        10,
      ) as Array<{ repeaterId: number; repeaterContent: { name: string; elements: Record<string, unknown> } }>;

      expect(result).toHaveLength(2);
      expect(result[0].repeaterContent.elements['Heading#2:1']).toBe('HA');
      expect(result[1].repeaterContent.elements['Heading#2:1']).toBe('HB');
      expect(result[0].repeaterId).toBeLessThan(0);
      expect(result[1].repeaterId).toBeLessThan(0);
    });

    it('returns items unchanged when the repeater has no sub-content type elements', async () => {
      const bareEl = makeElement({ id: 6, name: 'Empty', alias: 'Empty', type: 19 });
      const items = [{ name: 'X', fields: { Foo: 'bar' } }];
      const result = await resolver.buildRepeaterValue(items, bareEl, 'en', 10);
      expect(result).toBe(items);
    });
  });

  describe('stored Repeater items and files written back as read', () => {
    const SECTION_ID = 10;
    const STORED_ITEM_ID = 12759;
    const OTHER_STORED_ITEM_ID = 12760;
    const UNKNOWN_ITEM_ID = 555;
    const fileSub: TemplateElement[] = [
      makeElement({ id: 1, name: 'Name', alias: 'Name', type: 1 }),
      makeElement({ id: 2, name: 'Text', alias: 'Text', type: 1 }),
      makeElement({ id: 3, name: 'Attachment', alias: 'Attachment', type: 4 }),
      makeElement({ id: 4, name: 'Picture', alias: 'Picture', type: 2 }),
    ];
    const slidesEl = makeElement({
      id: 3, name: 'Slides', alias: 'Slides', type: 19,
      contentTypeElementConfiguration: {
        contentTypeId: 582,
        contentTypeDTO: { id: 582, contentTypeElements: fileSub },
        minRepeats: 0,
        maxRepeats: 10,
      },
    });
    const topFileEl = makeElement({ id: 2, name: 'Top File', alias: 'Top File', type: 4 });
    const storedAttachment = { code: '', preferredFilename: 'probe-one.txt', fileSize: 15, existingFile: true };
    const storedPicture = { code: '', preferredFilename: 'probe-pixel.png', fileSize: 69, existingFile: true };
    const storedEmptyPicture = { code: '', preferredFilename: null, fileSize: 0, existingFile: false };
    const storedSlides = [
      {
        repeaterId: STORED_ITEM_ID,
        repeaterContent: {
          name: 'One',
          elements: { 'Name#1:1': 'One', 'Text#2:1': 'first', 'Attachment#3:4': storedAttachment, 'Picture#4:2': storedPicture },
        },
      },
      {
        repeaterId: OTHER_STORED_ITEM_ID,
        repeaterContent: {
          name: 'Two',
          elements: { 'Name#1:1': 'Two', 'Text#2:1': 'second', 'Attachment#3:4': { ...storedAttachment, preferredFilename: 'probe-two.txt' }, 'Picture#4:2': storedEmptyPicture },
        },
      },
    ];
    const attachmentAsRead = { filename: 'probe-one.txt', fileSize: '15 B', downloadLink: 'https://example.com/one' };
    const pictureAsRead = { filename: 'probe-pixel.png', fileSize: '69 B' };
    const emptyFileAsRead = { filename: null, fileSize: '0 B' };
    type BuiltItem = { repeaterId: number; repeaterContent: { name: string; elements: Record<string, unknown> } };

    function build(items: Parameters<ElementResolver['buildRepeaterValue']>[0]) {
      return resolver.buildRepeaterValue(items, slidesEl, 'en', SECTION_ID, storedSlides) as Promise<BuiltItem[]>;
    }

    it('keeps the stored id of an item read from this Repeater and sends its files back as stored', async () => {
      const [built] = await build([{ id: STORED_ITEM_ID, name: 'One', fields: { Text: 'edited', Attachment: attachmentAsRead, Picture: pictureAsRead } }]);
      expect(built.repeaterId).toBe(STORED_ITEM_ID);
      expect(built.repeaterContent.elements).toEqual({
        'Name#1:1': 'One', 'Text#2:1': 'edited', 'Attachment#3:4': storedAttachment, 'Picture#4:2': storedPicture,
      });
    });

    it('keeps stored values of an item that were not passed', async () => {
      const [built] = await build([{ id: STORED_ITEM_ID, name: 'One', fields: { Text: 'edited' } }]);
      expect(built.repeaterContent.elements['Attachment#3:4']).toEqual(storedAttachment);
      expect(built.repeaterContent.elements['Picture#4:2']).toEqual(storedPicture);
    });

    it('accepts a file value that was copied with JSON', async () => {
      const copied = JSON.parse(JSON.stringify({ id: STORED_ITEM_ID, name: 'One', fields: { Attachment: attachmentAsRead } })) as { id: number; name: string; fields: Record<string, unknown> };
      const [built] = await build([copied]);
      expect(built.repeaterContent.elements['Attachment#3:4']).toEqual(storedAttachment);
    });

    it('keeps each item with its own id when items are reordered', async () => {
      const built = await build([
        { id: OTHER_STORED_ITEM_ID, name: 'Two', fields: {} },
        { id: STORED_ITEM_ID, name: 'One', fields: { Attachment: attachmentAsRead } },
      ]);
      expect(built.map((item) => item.repeaterId)).toEqual([OTHER_STORED_ITEM_ID, STORED_ITEM_ID]);
      expect(built[1].repeaterContent.elements['Attachment#3:4']).toEqual(storedAttachment);
    });

    it('gives an item without an id, or with an id this Repeater does not hold, a new temporary id', async () => {
      const built = await build([
        { name: 'New', fields: { Text: 'new' } },
        { id: UNKNOWN_ITEM_ID, name: 'Copied', fields: { Text: 'copied' } },
      ]);
      for (const item of built) expect(item.repeaterId).toBeLessThan(0);
      expect(built[1].repeaterContent.elements).toEqual({ 'Name#1:1': 'Copied', 'Text#2:1': 'copied' });
    });

    it('throws when a stored item is listed more than once', async () => {
      await expect(build([
        { id: STORED_ITEM_ID, name: 'One', fields: {} },
        { id: STORED_ITEM_ID, name: 'One again', fields: {} },
      ])).rejects.toThrow('Field "Slides" lists Repeater item 12759 more than once. Each stored item can appear only once.');
    });

    it('throws when a file value as read is put in a new item', async () => {
      await expect(build([{ name: 'New', fields: { Attachment: attachmentAsRead } }]))
        .rejects.toThrow('The file "probe-one.txt" in field "Attachment" can only be written back to the field and Repeater item it was read from. Upload it again with a file path or { file, filename }.');
    });

    it('throws when a file value as read is moved to another stored item', async () => {
      await expect(build([{ id: OTHER_STORED_ITEM_ID, name: 'Two', fields: { Picture: pictureAsRead } }]))
        .rejects.toThrow('The file "probe-pixel.png" in field "Picture" can only be written back');
    });

    it('throws when a file value as read is moved to another element of the same item', async () => {
      await expect(build([{ id: STORED_ITEM_ID, name: 'One', fields: { Picture: attachmentAsRead } }]))
        .rejects.toThrow('The file "probe-one.txt" in field "Picture" can only be written back');
    });

    it('clears a file when an empty file value as read is put in a new item', async () => {
      const [built] = await build([{ name: 'New', fields: { Picture: emptyFileAsRead } }]);
      expect(built.repeaterContent.elements['Picture#4:2']).toEqual({ existingFile: false, code: '' });
    });

    it('sends a top-level file value as read back as stored', async () => {
      const storedTopFile = { code: '', preferredFilename: 'probe-top.txt', fileSize: 15, existingFile: true };
      const context: ResolveContext = { fromSectionId: SECTION_ID, fromContentId: 12758, storedElements: { 'Top File#2:4': storedTopFile } };
      const resolved = await resolver.resolveValue({ filename: 'probe-top.txt', fileSize: '15 B', downloadLink: 'https://example.com/top' }, topFileEl, 'en', undefined, context);
      expect(resolved).toEqual(storedTopFile);
    });

    it('throws when a file value as read is written with nothing stored, as on create', async () => {
      await expect(resolver.buildElements({ 'Top File': attachmentAsRead }, [topFileEl], 'Item', 'en', SECTION_ID))
        .rejects.toThrow('The file "probe-one.txt" in field "Top File" can only be written back');
    });

    it('names a field without an alias by its element name when a file value as read is misplaced', async () => {
      const unaliasedFileEl = makeElement({ id: 7, name: 'Brochure', alias: '', type: 4 });
      await expect(resolver.resolveValue(attachmentAsRead, unaliasedFileEl, 'en'))
        .rejects.toThrow('The file "probe-one.txt" in field "Brochure" can only be written back');
    });

    it('treats every item as new when nothing is stored, as on create', async () => {
      const [built] = await resolver.buildRepeaterValue([{ id: STORED_ITEM_ID, name: 'One', fields: { Text: 'x' } }], slidesEl, 'en', SECTION_ID) as BuiltItem[];
      expect(built.repeaterId).toBeLessThan(0);
    });
  });
});

describe('ElementResolver – edge cases', () => {
  const UNKNOWN_TYPE_ID = 99;
  const context: ResolveContext = { fromSectionId: 10, fromContentId: 100 };
  let http: HttpClient;
  let resolver: ElementResolver;

  const requests = () => (http.request as ReturnType<typeof vi.fn>).mock.calls
    .map((c: unknown[]) => c[0] as { method: string; path: string; body?: Record<string, unknown> });
  const sslBody = () => requests().find((r) => r.method === 'PUT' && r.path === '/ssl')!.body!;

  /** Answers the type and list lookups, plus a target section lookup and SS link creation. */
  function mockSectionTarget(sectionId: number, target: { path: string; name: string }, contentName?: string) {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === `/hierarchy/${sectionId}/en`) return target;
      if (contentName && opts.path.startsWith(`/content/${sectionId}/`)) return { name: contentName };
      if (opts.method === 'PUT' && opts.path === '/ssl') return { id: 42 };
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });
  }

  beforeEach(() => {
    http = mockHttpClient();
    setupListMock(http);
    resolver = new ElementResolver(http, 'en', new TypeRegistry(http));
  });

  describe('pass-through types', () => {
    it('returns a repeater array unchanged from resolveValue', async () => {
      const items = [{ name: 'Slide', fields: { Heading: 'H' } }];
      expect(await resolver.resolveValue(items, makeElement({ type: 19 }), 'en')).toBe(items);
    });

    it('returns the value unchanged for an element type the instance does not define', async () => {
      const value = { custom: true };
      expect(await resolver.resolveValue(value, makeElement({ type: UNKNOWN_TYPE_ID }), 'en')).toBe(value);
    });
  });

  describe('elements without an alias', () => {
    const unaliased = (type: number, listId: number) => makeElement({ type, listId, name: 'Size', alias: '' });

    it.each([
      ['Select Box', 7, 1],
      ['Radio Button', 9, 1],
      ['Check Box', 6, 1],
      ['Multi-select List', 15, 1],
      ['Cascading List', 10, 75],
    ])('%s names the field by its element name in an invalid value error', async (_label, type, listId) => {
      await expect(resolver.resolveValue('Medium', unaliased(type, listId), 'en'))
        .rejects.toThrow('"Medium" for field "Size"');
    });

    it('names the repeater by its element name when it has too few items', async () => {
      const repeater = makeElement({
        type: 19, name: 'Slides', alias: '',
        contentTypeElementConfiguration: { contentTypeId: 99, minRepeats: 1, maxRepeats: 0 },
      });
      await expect(resolver.buildRepeaterValue([], repeater, 'en', 10))
        .rejects.toThrow('Field "Slides" needs at least 1 item');
    });

    it('lists fields by their element names in an unknown field error', async () => {
      const elements = [makeElement({ id: 1, name: 'Name', alias: 'Name', type: 1 }), makeElement({ id: 2, name: 'Summary', alias: '', type: 1 })];
      await expect(resolver.buildElements({ Nope: 'x' }, elements, 'Item', 'en', 10))
        .rejects.toThrow('Valid fields are: "Summary"');
    });

    it('names the field by its element name when it exceeds maxSize', async () => {
      const SHORT_MAX_SIZE = 3;
      const elements = [makeElement({ id: 2, name: 'Summary', alias: '', type: 1, maxSize: SHORT_MAX_SIZE })];
      await expect(resolver.buildElements({ Summary: 'Hello' }, elements, 'Item', 'en', 10))
        .rejects.toThrow(`Field "Summary" exceeds max size: 5 characters (max ${SHORT_MAX_SIZE})`);
    });
  });

  describe('buildElements', () => {
    it('writes only the given fields when the content type has no Name element', async () => {
      const elements = [makeElement({ id: 2, name: 'Title', alias: 'Title', type: 1 })];
      expect(await resolver.buildElements({ Title: 'Hello' }, elements, 'Item', 'en', 10)).toEqual({ 'Title#2:1': 'Hello' });
    });
  });

  describe('single values for multi-value lists', () => {
    it('resolves a single Multi-select List name', async () => {
      expect(await resolver.resolveValue('Large', makeElement({ type: 15, listId: 1 }), 'en')).toBe('1:1');
    });

    it('resolves a single Cascading List name', async () => {
      expect(await resolver.resolveValue('Soccer', makeElement({ type: 10, listId: 75 }), 'en')).toBe('75:311');
    });
  });

  describe('Section/Content Link path', () => {
    it('uses the section name as the path when the target section has no path', async () => {
      mockSectionTarget(237, { path: '', name: 'Research' });
      await resolver.resolveValue({ sectionId: 237, linkText: 'Go' }, makeElement({ type: 14 }), 'en', undefined, context);
      expect(sslBody().path).toBe('Research');
    });

    it('appends the content name to the section path for a content link', async () => {
      mockSectionTarget(233, { path: 'Home &raquo; Blog', name: 'Blog' }, 'My Article');
      await resolver.resolveValue({ sectionId: 233, contentId: 171 }, makeElement({ type: 14 }), 'en', undefined, context);
      expect(sslBody().path).toBe('Home &raquo; Blog &raquo; My Article');
    });
  });

  describe('HTML SS link anchors', () => {
    const htmlElement = makeElement({ type: 3 });

    it.each([
      ['the section path for a section link', { path: 'Home &raquo; Courses', name: 'Courses' }, '', 'Home &raquo; Courses'],
      ['the section name when the section has no path', { path: '', name: 'Courses' }, '', 'Courses'],
      ['the section name and link text for a content link without a section path', { path: '', name: 'Courses' }, ' data-content-id="456"', 'Courses &raquo; Intro'],
    ])('sends %s as the new link path', async (_label, target, contentAttribute, expectedPath) => {
      mockSectionTarget(233, target);
      const html = `<a href="#" data-t4-sslink="new" data-section-id="233"${contentAttribute}>Intro</a>`;
      await resolver.resolveValue(html, htmlElement, 'en', undefined, context);
      expect(sslBody().path).toBe(expectedPath);
    });

    it('leaves a new link anchor unchanged and creates no link when there is no context', async () => {
      const html = '<p><a href="#" data-t4-sslink="new" data-section-id="233">courses</a></p>';
      (http.request as ReturnType<typeof vi.fn>).mockClear();
      expect(await resolver.resolveValue(html, htmlElement, 'en')).toBe(html);
      expect(requests().filter((r) => r.path !== '/type/')).toEqual([]);
    });

    it('leaves HTML unchanged when data-section-id is on an element that is not an anchor', async () => {
      const html = '<div data-section-id="233">Not a link</div>';
      expect(await resolver.resolveValue(html, htmlElement, 'en', undefined, context)).toBe(html);
      expect(requests().some((r) => r.path === '/ssl')).toBe(false);
    });
  });
});
