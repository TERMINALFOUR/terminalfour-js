import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MediaTypeResource, MediaType, MediaTypeLayout } from '../src/resources/media-type-resource.js';
import { HttpClient } from '../src/http-client.js';
import { RecordedCall, rejectionOf } from './helpers.js';

function mockHttpClient() {
  return { request: vi.fn() } as unknown as HttpClient;
}

const rawListResponse = [
  {
    id: 1, name: 'Image', permittedExtensions: 'gif,jpg,jpeg,png', parseForTagsEnabled: false, maxSize: 0, binary: true,
    formats: [
      { mediaTypeID: 1, mediaLayout: 'image/*', default: false },
      { mediaTypeID: 1, mediaLayout: 'image/normal', default: true },
    ],
    permittedExtensionsFormatted: ['gif', 'jpg', 'jpeg', 'png'],
    defaultFormat: { mediaLayout: 'image/normal', default: true },
  },
  {
    id: 4, name: 'CSS Stylesheet File', permittedExtensions: 'css', parseForTagsEnabled: true, maxSize: 5120, binary: false,
    formats: [
      { mediaTypeID: 4, mediaLayout: 'css/*', default: true },
    ],
    permittedExtensionsFormatted: ['css'],
    defaultFormat: { mediaLayout: 'css/*', default: true },
  },
];

const rawGetResponse = {
  id: 1, name: 'Image', permittedExtensions: 'gif,jpg,jpeg,png', enableParseForTags: false, maxSize: 0,
  formatters: [
    { mediaTypeID: 1, mediaLayout: 'image/*', isDefault: false },
    { mediaTypeID: 1, mediaLayout: 'image/normal', isDefault: true },
  ],
  isBinary: true,
};

const rawGetCssResponse = {
  id: 4, name: 'CSS Stylesheet File', permittedExtensions: 'css', enableParseForTags: true, maxSize: 5120,
  formatters: [
    { mediaTypeID: 4, mediaLayout: 'css/*', isDefault: true },
  ],
  isBinary: false,
};

describe('MediaTypeResource', () => {
  let http: HttpClient;
  let resource: MediaTypeResource;

  beforeEach(() => {
    http = mockHttpClient();
    resource = new MediaTypeResource(http);
  });

  describe('list()', () => {
    it('returns mapped MediaType instances from the list endpoint', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValue(rawListResponse);

      const types = await resource.list();

      expect(types).toHaveLength(2);
      expect(types[0]).toBeInstanceOf(MediaType);
      expect(types[0].id).toBe(1);
      expect(types[0].name).toBe('Image');
      expect(types[0].extensions).toEqual(['gif', 'jpg', 'jpeg', 'png']);
      expect(types[0].binary).toBe(true);
      expect(types[0].parseForTags).toBe(false);
      expect(types[0].maxSize).toBeNull();
      expect(types[0].layouts).toEqual([
        { name: 'image/*', default: false },
        { name: 'image/normal', default: true },
      ]);
      expect(types[0].defaultLayout).toBe('image/normal');
    });

    it('formats maxSize as friendly string when non-zero', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValue(rawListResponse);

      const types = await resource.list();
      expect(types[1].maxSize).toBe('5.0 KB');
    });
  });

  describe('get()', () => {
    it('returns a mutable MediaType from the detail endpoint', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValue(rawGetResponse);

      const mt = await resource.get(1);

      expect(mt).toBeInstanceOf(MediaType);
      expect(mt.id).toBe(1);
      expect(mt.name).toBe('Image');
      expect(mt.extensions).toEqual(['gif', 'jpg', 'jpeg', 'png']);
      expect(mt.binary).toBe(true);
      expect(mt.parseForTags).toBe(false);
      expect(mt.maxSize).toBeNull();
      expect(mt.layouts).toEqual([
        { name: 'image/*', default: false },
        { name: 'image/normal', default: true },
      ]);
      expect(mt.defaultLayout).toBe('image/normal');
    });

    it('formats maxSize when non-zero', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValue(rawGetCssResponse);

      const mt = await resource.get(4);
      expect(mt.maxSize).toBe('5.0 KB');
      expect(mt.parseForTags).toBe(true);
      expect(mt.binary).toBe(false);
    });
  });

  describe('MediaType.save()', () => {
    it('sends PUT with correctly formatted body', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/mediaType/1') return rawGetResponse;
        if (opts.method === 'PUT' && opts.path === '/mediaType/1') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const mt = await resource.get(1);
      mt.name = 'Image Renamed';
      mt.extensions = ['gif', 'jpg', 'png', 'webp'];
      await mt.save();

      const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
      );
      expect(putCall).toBeDefined();
      const body = (putCall![0] as { body: Record<string, unknown> }).body;
      expect(body.name).toBe('Image Renamed');
      expect(body.permittedExtensions).toBe('gif,jpg,png,webp');
      expect(body.isBinary).toBe(true);
      expect(body.enableParseForTags).toBe(false);
      expect(body.maxSize).toBe('0');
      expect(body.formatters).toEqual([
        { isDefault: false, mediaLayout: 'image/*' },
        { isDefault: true, mediaLayout: 'image/normal' },
      ]);
    });

    it('syncs defaultLayout into layouts array on save', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/mediaType/1') return rawGetResponse;
        if (opts.method === 'PUT' && opts.path === '/mediaType/1') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const mt = await resource.get(1);
      mt.defaultLayout = 'image/*';
      await mt.save();

      const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
      );
      const body = (putCall![0] as { body: { formatters: Array<{ isDefault: boolean; mediaLayout: string }> } }).body;
      expect(body.formatters.find((f) => f.mediaLayout === 'image/*')!.isDefault).toBe(true);
      expect(body.formatters.find((f) => f.mediaLayout === 'image/normal')!.isDefault).toBe(false);
    });

    it('converts friendly maxSize string to bytes', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/mediaType/4') return rawGetCssResponse;
        if (opts.method === 'PUT' && opts.path === '/mediaType/4') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const mt = await resource.get(4);
      mt.maxSize = '2 MB';
      await mt.save();

      const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
      );
      const body = (putCall![0] as { body: { maxSize: string } }).body;
      expect(body.maxSize).toBe(String(2 * 1024 * 1024));
    });

    it('sends maxSize 0 when set to null (unlimited)', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/mediaType/4') return rawGetCssResponse;
        if (opts.method === 'PUT' && opts.path === '/mediaType/4') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const mt = await resource.get(4);
      mt.maxSize = null;
      await mt.save();

      const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
      );
      const body = (putCall![0] as { body: { maxSize: string } }).body;
      expect(body.maxSize).toBe('0');
    });

    it('throws if binary is set to true while parseForTags is already true', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/mediaType/4') return rawGetCssResponse;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const mt = await resource.get(4);
      mt.binary = true;
      await expect(mt.save()).rejects.toThrow('parseForTags cannot be true when binary is true');
    });

    it('throws if binary is true and parseForTags is explicitly true', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValue(rawGetResponse);

      const mt = await resource.get(1);
      mt.parseForTags = true;
      await expect(mt.save()).rejects.toThrow('parseForTags cannot be true when binary is true');
    });

    it('throws if no layout is set as default', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValue(rawGetResponse);

      const mt = await resource.get(1);
      mt.defaultLayout = '';
      mt.layouts = [{ name: 'image/*', default: false }];
      await expect(mt.save()).rejects.toThrow('At least one layout must be set as default');
    });
  });

  describe('update()', () => {
    it('fetches, merges, and saves (immutable pattern)', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/mediaType/1') return rawGetResponse;
        if (opts.method === 'PUT' && opts.path === '/mediaType/1') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const mt = await resource.update(1, { name: 'Image Updated', extensions: ['jpg', 'png'] });

      expect(mt.name).toBe('Image Updated');
      expect(mt.extensions).toEqual(['jpg', 'png']);

      const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
      );
      expect(putCall).toBeDefined();
    });

    it('accepts numeric maxSize (bytes)', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/mediaType/1') return rawGetResponse;
        if (opts.method === 'PUT' && opts.path === '/mediaType/1') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const mt = await resource.update(1, { maxSize: 10240 });
      expect(mt.maxSize).toBe('10.0 KB');
    });

    it('accepts string maxSize (friendly)', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/mediaType/1') return rawGetResponse;
        if (opts.method === 'PUT' && opts.path === '/mediaType/1') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const mt = await resource.update(1, { maxSize: '5 MB' });
      expect(mt.maxSize).toBe('5 MB');
    });

    it('accepts null maxSize (unlimited)', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/mediaType/4') return rawGetCssResponse;
        if (opts.method === 'PUT' && opts.path === '/mediaType/4') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const mt = await resource.update(4, { maxSize: null });
      expect(mt.maxSize).toBeNull();
    });

    describe('optional fields reach the PUT body', () => {
      function setupCssUpdate() {
        (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
          if (opts.method === 'GET' && opts.path === '/mediaType/4') return rawGetCssResponse;
          if (opts.method === 'PUT' && opts.path === '/mediaType/4') return undefined;
          throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
        });
      }

      function putBody() {
        const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
          (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
        );
        return (putCall![0] as { body: Record<string, unknown> }).body;
      }

      it('sends binary as isBinary', async () => {
        setupCssUpdate();
        await resource.update(4, { binary: true, parseForTags: false });
        expect(putBody().isBinary).toBe(true);
        expect(putBody().enableParseForTags).toBe(false);
      });

      it('sends parseForTags as enableParseForTags', async () => {
        setupCssUpdate();
        await resource.update(4, { parseForTags: false });
        expect(putBody().enableParseForTags).toBe(false);
      });

      it('sends layouts as formatters', async () => {
        setupCssUpdate();
        await resource.update(4, { layouts: [{ name: 'css/*', default: true }, { name: 'css/inline', default: false }] });
        expect(putBody().formatters).toEqual([
          { isDefault: true, mediaLayout: 'css/*' },
          { isDefault: false, mediaLayout: 'css/inline' },
        ]);
      });

      it('marks only the named defaultLayout as default', async () => {
        setupCssUpdate();
        await resource.update(4, {
          layouts: [{ name: 'css/*', default: true }, { name: 'css/inline', default: false }],
          defaultLayout: 'css/inline',
        });
        expect(putBody().formatters).toEqual([
          { isDefault: false, mediaLayout: 'css/*' },
          { isDefault: true, mediaLayout: 'css/inline' },
        ]);
      });

      it('throws and sends no PUT when binary is turned on for a type that parses tags', async () => {
        setupCssUpdate();
        await expect(resource.update(4, { binary: true })).rejects.toThrow('parseForTags cannot be true when binary is true');
        expect((http.request as ReturnType<typeof vi.fn>).mock.calls.some((c: unknown[]) => (c[0] as { method: string }).method === 'PUT')).toBe(false);
      });
    });
  });

  describe('extension and layout mapping', () => {
    it('list() splits permittedExtensions when permittedExtensionsFormatted is absent', async () => {
      const { permittedExtensionsFormatted: _formatted, ...withoutFormatted } = rawListResponse[0];
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValue([{ ...withoutFormatted, permittedExtensions: 'gif, jpg,,png' }]);
      const [mt] = await resource.list();
      expect(mt.extensions).toEqual(['gif', 'jpg', 'png']);
    });

    it('list() returns no extensions when neither extension field is set', async () => {
      const { permittedExtensionsFormatted: _formatted, ...withoutFormatted } = rawListResponse[0];
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValue([{ ...withoutFormatted, permittedExtensions: '' }]);
      const [mt] = await resource.list();
      expect(mt.extensions).toEqual([]);
    });

    it('get() returns no extensions when permittedExtensions is empty', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValue({ ...rawGetResponse, permittedExtensions: '' });
      const mt = await resource.get(1);
      expect(mt.extensions).toEqual([]);
    });

    it('get() returns an empty defaultLayout when no layout is marked default', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValue({
        ...rawGetResponse,
        formatters: rawGetResponse.formatters.map((f) => ({ ...f, isDefault: false })),
      });
      const mt = await resource.get(1);
      expect(mt.defaultLayout).toBe('');
    });

    it('list() returns an empty defaultLayout when no layout is marked default', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValue([
        { ...rawListResponse[0], formats: rawListResponse[0].formats.map((f) => ({ ...f, default: false })) },
      ]);
      const [mt] = await resource.list();
      expect(mt.defaultLayout).toBe('');
    });
  });

  describe('create()', () => {
    it('sends POST and re-fetches to get real ID', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'POST' && opts.path === '/mediaType') return { id: 0, name: 'New Type' };
        if (opts.method === 'GET' && opts.path === '/mediaType/') return [
          ...rawListResponse,
          {
            id: 12, name: 'New Type', permittedExtensions: 'foo,bar', parseForTagsEnabled: false, maxSize: 2048, binary: true,
            formats: [{ mediaTypeID: 12, mediaLayout: 'application/*', default: true }],
            permittedExtensionsFormatted: ['foo', 'bar'],
          },
        ];
        if (opts.method === 'GET' && opts.path === '/mediaType/12') return {
          id: 12, name: 'New Type', permittedExtensions: 'foo,bar', enableParseForTags: false, maxSize: 2048, isBinary: true,
          formatters: [{ mediaTypeID: 12, mediaLayout: 'application/*', isDefault: true }],
        };
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const mt = await resource.create({
        name: 'New Type',
        extensions: ['foo', 'bar'],
        binary: true,
        maxSize: '2 KB',
        layouts: [{ name: 'application/*', default: true }],
      });

      expect(mt.id).toBe(12);
      expect(mt.name).toBe('New Type');
      expect(mt.extensions).toEqual(['foo', 'bar']);
      expect(mt.maxSize).toBe('2.0 KB');
      expect(mt.binary).toBe(true);

      const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'POST',
      );
      const body = (postCall![0] as { body: Record<string, unknown> }).body;
      expect(body.name).toBe('New Type');
      expect(body.permittedExtensions).toBe('foo,bar');
      expect(body.maxSize).toBe('2048');
      expect(body.isBinary).toBe(true);
      expect(body.enableParseForTags).toBe(false);
    });

    it('syncs defaultLayout into layouts on create', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'POST' && opts.path === '/mediaType') return { id: 0, name: 'Video' };
        if (opts.method === 'GET' && opts.path === '/mediaType/') return [
          { id: 13, name: 'Video', permittedExtensions: 'mp4', parseForTagsEnabled: false, maxSize: 0, binary: true,
            formats: [{ mediaTypeID: 13, mediaLayout: 'video/*', default: false }, { mediaTypeID: 13, mediaLayout: 'video/looping', default: true }],
            permittedExtensionsFormatted: ['mp4'] },
        ];
        if (opts.method === 'GET' && opts.path === '/mediaType/13') return {
          id: 13, name: 'Video', permittedExtensions: 'mp4', enableParseForTags: false, maxSize: 0, isBinary: true,
          formatters: [{ mediaTypeID: 13, mediaLayout: 'video/*', isDefault: false }, { mediaTypeID: 13, mediaLayout: 'video/looping', isDefault: true }],
        };
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await resource.create({
        name: 'Video',
        extensions: ['mp4'],
        binary: true,
        layouts: [{ name: 'video/*', default: false }, { name: 'video/looping', default: false }],
        defaultLayout: 'video/looping',
      });

      const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'POST',
      );
      const body = (postCall![0] as { body: { formatters: Array<{ isDefault: boolean; mediaLayout: string }> } }).body;
      expect(body.formatters.find((f) => f.mediaLayout === 'video/looping')!.isDefault).toBe(true);
      expect(body.formatters.find((f) => f.mediaLayout === 'video/*')!.isDefault).toBe(false);
    });

    it('throws if name is empty', async () => {
      await expect(resource.create({
        name: '', extensions: ['jpg'], binary: true,
        layouts: [{ name: 'image/*', default: true }],
      })).rejects.toThrow('name is required');
    });

    it('throws when the created type is missing from the listing', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'POST' && opts.path === '/mediaType') return { id: 0, name: 'Ghost' };
        if (opts.method === 'GET' && opts.path === '/mediaType/') return rawListResponse;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await expect(resource.create({
        name: 'Ghost', extensions: ['gho'], binary: true,
        layouts: [{ name: 'path/*', default: true }],
      })).rejects.toThrow('Created media type "Ghost" but could not find it in the listing');
    });

    it('throws if no extensions', async () => {
      await expect(resource.create({
        name: 'Test', extensions: [], binary: true,
        layouts: [{ name: 'image/*', default: true }],
      })).rejects.toThrow('At least one file extension');
    });

    it('throws if no layouts', async () => {
      await expect(resource.create({
        name: 'Test', extensions: ['jpg'], binary: true,
        layouts: [],
      })).rejects.toThrow('At least one layout');
    });

    it('throws if no default layout', async () => {
      await expect(resource.create({
        name: 'Test', extensions: ['jpg'], binary: true,
        layouts: [{ name: 'image/*', default: false }],
      })).rejects.toThrow('At least one layout must be set as default');
    });

    it('throws if binary with parseForTags', async () => {
      await expect(resource.create({
        name: 'Test', extensions: ['jpg'], binary: true, parseForTags: true,
        layouts: [{ name: 'image/*', default: true }],
      })).rejects.toThrow('parseForTags cannot be true when binary is true');
    });

    it('forces parseForTags to false for binary types even if not explicitly set', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'POST' && opts.path === '/mediaType') return { id: 0, name: 'Bin' };
        if (opts.method === 'GET' && opts.path === '/mediaType/') return [
          { id: 14, name: 'Bin', permittedExtensions: 'bin', parseForTagsEnabled: false, maxSize: 0, binary: true,
            formats: [{ mediaTypeID: 14, mediaLayout: 'path/*', default: true }],
            permittedExtensionsFormatted: ['bin'] },
        ];
        if (opts.method === 'GET' && opts.path === '/mediaType/14') return {
          id: 14, name: 'Bin', permittedExtensions: 'bin', enableParseForTags: false, maxSize: 0, isBinary: true,
          formatters: [{ mediaTypeID: 14, mediaLayout: 'path/*', isDefault: true }],
        };
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const mt = await resource.create({
        name: 'Bin', extensions: ['bin'], binary: true,
        layouts: [{ name: 'path/*', default: true }],
      });
      expect(mt.parseForTags).toBe(false);
    });
  });

  describe('name validation guard', () => {
    function setupGet() {
      const calls: Array<{ method: string; path: string }> = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        calls.push(opts);
        if (opts.method === 'GET' && opts.path === '/mediaType/1') return rawGetResponse;
        if (opts.method === 'PUT' && opts.path === '/mediaType/1') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });
      return calls;
    }

    it('update(id, { name: "" }) rejects and sends no PUT', async () => {
      const calls = setupGet();
      await expect(resource.update(1, { name: '' })).rejects.toThrow('Media type name is required');
      expect(calls.find((c) => c.method === 'PUT')).toBeUndefined();
    });

    it('get() then name = "" then save() rejects and sends no PUT', async () => {
      const calls = setupGet();
      const mt = await resource.get(1);
      mt.name = '   ';
      await expect(mt.save()).rejects.toThrow('Media type name is required');
      expect(calls.find((c) => c.method === 'PUT')).toBeUndefined();
    });
  });

  describe('required layouts and extensions on save', () => {
    const NO_LAYOUTS_ERROR = 'At least one layout is required';
    const NO_EXTENSIONS_ERROR = 'At least one file extension is required';

    function mockImageType(): Array<{ method: string; path: string }> {
      const calls: Array<{ method: string; path: string }> = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        calls.push(opts);
        if (opts.method === 'GET' && opts.path === '/mediaType/1') return structuredClone(rawGetResponse);
        if (opts.method === 'PUT' && opts.path === '/mediaType/1') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });
      return calls;
    }

    const putsOf = (calls: Array<{ method: string }>) => calls.filter((c) => c.method === 'PUT');

    it('update() with no layouts rejects and sends no PUT', async () => {
      const calls = mockImageType();
      await expect(resource.update(1, { layouts: [] })).rejects.toThrow(NO_LAYOUTS_ERROR);
      expect(putsOf(calls)).toHaveLength(0);
    });

    it('emptying layouts then save() rejects and sends no PUT', async () => {
      const calls = mockImageType();
      const mediaType = await resource.get(1);
      mediaType.layouts = [];
      await expect(mediaType.save()).rejects.toThrow(NO_LAYOUTS_ERROR);
      expect(putsOf(calls)).toHaveLength(0);
    });

    it('update() with no extensions rejects and sends no PUT', async () => {
      const calls = mockImageType();
      await expect(resource.update(1, { extensions: [] })).rejects.toThrow(NO_EXTENSIONS_ERROR);
      expect(putsOf(calls)).toHaveLength(0);
    });

    it('emptying extensions then save() rejects and sends no PUT', async () => {
      const calls = mockImageType();
      const mediaType = await resource.get(1);
      mediaType.extensions = [];
      await expect(mediaType.save()).rejects.toThrow(NO_EXTENSIONS_ERROR);
      expect(putsOf(calls)).toHaveLength(0);
    });

    it('create() and save() reject an empty layout list with the same message', async () => {
      mockImageType();
      const createError = await rejectionOf(resource.create({ name: 'Test', extensions: ['jpg'], binary: true, layouts: [] }));
      const mediaType = await resource.get(1);
      mediaType.layouts = [];
      const saveError = await rejectionOf(mediaType.save());
      expect(saveError.message).toBe(createError.message);
    });

    it('create() and save() reject an empty extension list with the same message', async () => {
      mockImageType();
      const createError = await rejectionOf(resource.create({ name: 'Test', extensions: [], binary: true, layouts: [{ name: 'image/*', default: true }] }));
      const mediaType = await resource.get(1);
      mediaType.extensions = [];
      const saveError = await rejectionOf(mediaType.save());
      expect(saveError.message).toBe(createError.message);
    });
  });
});

describe('MediaType default layout', () => {
  const CSS_TYPE_ID = 4;
  const CSS_TYPE_PATH = `/mediaType/${CSS_TYPE_ID}`;
  const STORED_DEFAULT = 'css/*';
  const INLINE = 'css/inline';
  const RECURSIVE = 'css/**';
  const UNKNOWN_LAYOUT = 'css/missing';
  const NEW_TYPE_NAME = 'Stylesheet';
  const CREATED_TYPE_ID = 21;

  let http: HttpClient;
  let resource: MediaTypeResource;
  let calls: RecordedCall[];

  beforeEach(() => {
    calls = [];
    http = { request: vi.fn(async (opts: RecordedCall) => {
      calls.push(opts);
      if (opts.method === 'GET' && opts.path === CSS_TYPE_PATH) return structuredClone(rawGetCssResponse);
      if (opts.method === 'PUT' && opts.path === CSS_TYPE_PATH) return undefined;
      if (opts.method === 'POST' && opts.path === '/mediaType') return { id: 0, name: NEW_TYPE_NAME };
      if (opts.method === 'GET' && opts.path === '/mediaType/') return [{ id: CREATED_TYPE_ID, name: NEW_TYPE_NAME }];
      if (opts.method === 'GET' && opts.path === `/mediaType/${CREATED_TYPE_ID}`) return { ...rawGetCssResponse, id: CREATED_TYPE_ID, name: NEW_TYPE_NAME };
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    }) } as unknown as HttpClient;
    resource = new MediaTypeResource(http);
  });

  const writesOf = (method: string) => calls.filter((call) => call.method === method);
  const sentDefaults = (method: string) =>
    (writesOf(method)[0].body as { formatters: Array<{ isDefault: boolean; mediaLayout: string }> }).formatters
      .filter((formatter) => formatter.isDefault)
      .map((formatter) => formatter.mediaLayout);
  const layout = (name: string, isDefault: boolean): MediaTypeLayout => ({ name, default: isDefault });
  const unknownLayoutError = (names: string[]) =>
    `Default layout "${UNKNOWN_LAYOUT}" is not one of the layouts: ${names.map((name) => `"${name}"`).join(', ')}`;

  describe('update()', () => {
    it('uses the default flags in layouts when defaultLayout is not passed', async () => {
      const updated = await resource.update(CSS_TYPE_ID, { layouts: [layout(STORED_DEFAULT, false), layout(INLINE, true)] });
      expect(sentDefaults('PUT')).toEqual([INLINE]);
      expect(updated.defaultLayout).toBe(INLINE);
    });

    it('accepts layouts that leave out the stored default', async () => {
      await resource.update(CSS_TYPE_ID, { layouts: [layout(RECURSIVE, false), layout(INLINE, true)] });
      expect(sentDefaults('PUT')).toEqual([INLINE]);
    });

    it('lets a passed defaultLayout override the flags, even when it is the stored default', async () => {
      const updated = await resource.update(CSS_TYPE_ID, {
        layouts: [layout(STORED_DEFAULT, false), layout(INLINE, true)],
        defaultLayout: STORED_DEFAULT,
      });
      expect(sentDefaults('PUT')).toEqual([STORED_DEFAULT]);
      expect(updated.layouts).toEqual([layout(STORED_DEFAULT, true), layout(INLINE, false)]);
    });

    it('throws and sends no PUT when defaultLayout is not one of the layouts', async () => {
      await expect(resource.update(CSS_TYPE_ID, { defaultLayout: UNKNOWN_LAYOUT })).rejects.toThrow(unknownLayoutError([STORED_DEFAULT]));
      expect(writesOf('PUT')).toHaveLength(0);
    });

    it('does not change the layouts it was given', async () => {
      const layouts = [layout(STORED_DEFAULT, true), layout(INLINE, false)];
      await resource.update(CSS_TYPE_ID, { layouts, defaultLayout: INLINE });
      expect(layouts).toEqual([layout(STORED_DEFAULT, true), layout(INLINE, false)]);
    });
  });

  describe('save()', () => {
    it('uses the default flags in reassigned layouts when defaultLayout is unchanged', async () => {
      const mediaType = await resource.get(CSS_TYPE_ID);
      mediaType.layouts = [layout(RECURSIVE, false), layout(INLINE, true)];
      await mediaType.save();
      expect(sentDefaults('PUT')).toEqual([INLINE]);
      expect(mediaType.defaultLayout).toBe(INLINE);
    });

    it('lets a changed defaultLayout override the flags', async () => {
      const mediaType = await resource.get(CSS_TYPE_ID);
      mediaType.layouts = [layout(STORED_DEFAULT, true), layout(INLINE, false)];
      mediaType.defaultLayout = INLINE;
      await mediaType.save();
      expect(sentDefaults('PUT')).toEqual([INLINE]);
      expect(mediaType.layouts).toEqual([layout(STORED_DEFAULT, false), layout(INLINE, true)]);
    });

    it('uses the flags after a save that changed defaultLayout', async () => {
      const mediaType = await resource.get(CSS_TYPE_ID);
      mediaType.layouts = [layout(STORED_DEFAULT, true), layout(INLINE, false)];
      mediaType.defaultLayout = INLINE;
      await mediaType.save();
      mediaType.layouts = [layout(STORED_DEFAULT, true), layout(INLINE, false)];
      await mediaType.save();
      expect((writesOf('PUT')[1].body as { formatters: Array<{ isDefault: boolean; mediaLayout: string }> }).formatters
        .filter((formatter) => formatter.isDefault).map((formatter) => formatter.mediaLayout)).toEqual([STORED_DEFAULT]);
    });

    it('throws, sends no PUT and keeps its layouts when defaultLayout is not one of the layouts', async () => {
      const mediaType = await resource.get(CSS_TYPE_ID);
      mediaType.defaultLayout = UNKNOWN_LAYOUT;
      await expect(mediaType.save()).rejects.toThrow(unknownLayoutError([STORED_DEFAULT]));
      expect(writesOf('PUT')).toHaveLength(0);
      expect(mediaType.layouts).toEqual([layout(STORED_DEFAULT, true)]);
    });

    it('does not change the layout objects assigned to it', async () => {
      const mediaType = await resource.get(CSS_TYPE_ID);
      const layouts = [layout(STORED_DEFAULT, true), layout(INLINE, false)];
      mediaType.layouts = layouts;
      mediaType.defaultLayout = INLINE;
      await mediaType.save();
      expect(layouts).toEqual([layout(STORED_DEFAULT, true), layout(INLINE, false)]);
    });
  });

  describe('create()', () => {
    const createData = (layouts: MediaTypeLayout[], defaultLayout?: string) => ({
      name: NEW_TYPE_NAME, extensions: ['css'], binary: false, layouts, defaultLayout,
    });

    it('throws and sends no POST when defaultLayout is not one of the layouts', async () => {
      await expect(resource.create(createData([layout(STORED_DEFAULT, true), layout(INLINE, false)], UNKNOWN_LAYOUT)))
        .rejects.toThrow(unknownLayoutError([STORED_DEFAULT, INLINE]));
      expect(writesOf('POST')).toHaveLength(0);
    });

    it('does not change the layouts it was given', async () => {
      const layouts = [layout(STORED_DEFAULT, true), layout(INLINE, false)];
      await resource.create(createData(layouts, INLINE));
      expect(sentDefaults('POST')).toEqual([INLINE]);
      expect(layouts).toEqual([layout(STORED_DEFAULT, true), layout(INLINE, false)]);
    });
  });
});
