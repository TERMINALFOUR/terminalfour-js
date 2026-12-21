import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ContentTypeResource, Layout } from '../src/resources/content-type-resource.js';
import { PageLayoutResource } from '../src/resources/page-layout-resource.js';
import { HttpClient } from '../src/http-client.js';
import { invalidateAllCaches } from '../src/utils.js';
import { ELEMENT_TYPES, HTML_EDITORS, RequestMock, rejectionOf } from './helpers.js';

interface RecordedRequest {
  method: string;
  path: string;
  body?: { name?: string; elements?: Record<string, string> };
}

const CONTENT_TYPE_ID = 343;
const LAYOUT_ID = 100;
const LAYOUT_NAME = 'text/html';
const LAYOUT_PATH = `/layout/${LAYOUT_ID}/en`;
const SYNTAX_KEY = 'syntax#6:13';
const PROCESSOR_KEY = 'Format Processor#5:13';
const EXTENSION_KEY = 'extension#4:1';
const CODE_KEY = 'formatcode#2:1';
const NAME_KEY = 'name#1:1';
const UNMAPPED_PROCESSOR_ID = '99';

const SYNTAX_TYPES = [{ id: 3, name: 'HTML/XML' }, { id: 4, name: 'JSON' }];
const CONTENT_PROCESSORS = [
  { id: 15, name: 'T4 Tag Content' },
  { id: 16, name: 'Handlebars Content' },
  { id: 17, name: 'Programmable Layout Content' },
];
const PAGE_PROCESSORS = [
  { id: 25, name: 'T4 Tag Page' },
  { id: 26, name: 'Handlebars Page' },
];
const EXTENSIONS = [{ extension: 'html' }, { extension: 'json' }];

const LAYOUT_CONTENT_TYPE = {
  id: 2,
  contentTypeElements: [
    { id: 1, name: 'name', type: 1 },
    { id: 2, name: 'formatcode', type: 1 },
    { id: 4, name: 'extension', type: 1 },
    { id: 5, name: 'Format Processor', type: 13 },
    { id: 6, name: 'syntax', type: 13 },
  ],
};

function layoutResponse(overrides: Record<string, string> = {}) {
  return {
    id: LAYOUT_ID, name: LAYOUT_NAME, lastModified: 1776111621000,
    contentTypeID: 2, status: 0, channels: [], sectionIDs: [7897],
    elements: {
      [NAME_KEY]: LAYOUT_NAME,
      [CODE_KEY]: '<h1>Hello</h1>',
      [EXTENSION_KEY]: 'html',
      [SYNTAX_KEY]: '3',
      [PROCESSOR_KEY]: '16',
      ...overrides,
    },
  };
}

describe('content layout syntax, processor and extension', () => {
  let http: HttpClient;
  let requests: RecordedRequest[];
  let resource: ContentTypeResource;
  let rawLayout: ReturnType<typeof layoutResponse>;
  let failingPaths: Map<string, Error>;

  function putBodies(): Array<NonNullable<RecordedRequest['body']>> {
    return requests.filter((r) => r.method === 'PUT' && r.path === LAYOUT_PATH).map((r) => r.body!);
  }

  function lookupRequestCount(path: string): number {
    return requests.filter((r) => r.path === path).length;
  }

  beforeEach(() => {
    rawLayout = layoutResponse();
    requests = [];
    failingPaths = new Map();
    http = { request: vi.fn() } as unknown as HttpClient;
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: RecordedRequest) => {
      requests.push(opts);
      const failure = failingPaths.get(opts.path);
      if (failure) throw failure;
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path === `/contenttype/${CONTENT_TYPE_ID}`) return { id: CONTENT_TYPE_ID, name: 'All', alias: 'all', contentTypeElements: [] };
      if (opts.path === '/config/contentType.layoutContentType') return { name: 'contentType.layoutContentType', type: 'contentType', value: '2' };
      if (opts.path === '/contenttype/2') return LAYOUT_CONTENT_TYPE;
      if (opts.path === `/layout/contenttype/${CONTENT_TYPE_ID}/en`) return [{ id: LAYOUT_ID, name: LAYOUT_NAME, lastModified: 0 }];
      if (opts.path === '/syntaxType') return SYNTAX_TYPES;
      if (opts.path === '/publishProcessor/20') return CONTENT_PROCESSORS;
      if (opts.path === '/fileExtension') return EXTENSIONS;
      if (opts.method === 'GET' && opts.path === LAYOUT_PATH) return rawLayout;
      if (opts.method === 'PUT' && opts.path === LAYOUT_PATH) return { ...rawLayout, elements: opts.body!.elements };
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });
    resource = new ContentTypeResource(http);
  });

  async function getLayout(): Promise<Layout> {
    const contentType = await resource.get(CONTENT_TYPE_ID);
    return contentType.layouts.get(LAYOUT_NAME);
  }

  describe('reading', () => {
    it('get() returns the friendly syntax, processor and extension', async () => {
      const layout = await getLayout();

      expect(layout.syntax).toBe('HTML/XML');
      expect(layout.processor).toBe('handlebars');
      expect(layout.extension).toBe('html');
    });

    it('reads an unmapped processor as unknown (<id>)', async () => {
      rawLayout = layoutResponse({ [PROCESSOR_KEY]: UNMAPPED_PROCESSOR_ID });

      const layout = await getLayout();

      expect(layout.processor).toBe(`unknown (${UNMAPPED_PROCESSOR_ID})`);
    });

    it('exposes syntax, processor and extension as enumerable properties', async () => {
      const layout = await getLayout();

      expect(Object.keys(layout)).toEqual(expect.arrayContaining(['name', 'code', 'syntax', 'processor', 'extension']));
    });
  });

  describe('save()', () => {
    it('sends the resolved ID for a changed syntax', async () => {
      const layout = await getLayout();
      layout.syntax = 'json';
      await layout.save();

      expect(putBodies()[0].elements![SYNTAX_KEY]).toBe('4');
    });

    it('sends the resolved ID for a changed processor', async () => {
      const layout = await getLayout();
      layout.processor = 't4-tags';
      await layout.save();

      expect(putBodies()[0].elements![PROCESSOR_KEY]).toBe('15');
    });

    it('sends the instance casing for a changed extension', async () => {
      const layout = await getLayout();
      layout.extension = 'JSON';
      await layout.save();

      expect(putBodies()[0].elements![EXTENSION_KEY]).toBe('json');
    });

    it('clears the extension without a lookup', async () => {
      const layout = await getLayout();
      layout.extension = '';
      await layout.save();

      expect(putBodies()[0].elements![EXTENSION_KEY]).toBe('');
      expect(lookupRequestCount('/fileExtension')).toBe(0);
    });

    it('does not validate unchanged properties', async () => {
      const layout = await getLayout();
      requests.length = 0;
      layout.code = 'changed';
      await layout.save();

      expect(lookupRequestCount('/fileExtension')).toBe(0);
      expect(putBodies()[0].elements![SYNTAX_KEY]).toBe('3');
      expect(putBodies()[0].elements![PROCESSOR_KEY]).toBe('16');
    });

    it('saves other edits on a layout with an unmapped processor and sends it unchanged', async () => {
      rawLayout = layoutResponse({ [PROCESSOR_KEY]: UNMAPPED_PROCESSOR_ID });
      const layout = await getLayout();
      layout.code = 'changed';
      await layout.save();

      expect(putBodies()[0].elements![PROCESSOR_KEY]).toBe(UNMAPPED_PROCESSOR_ID);
      expect(putBodies()[0].elements![CODE_KEY]).toBe('changed');
    });

    it('updates the properties and baseline from the response', async () => {
      const layout = await getLayout();
      layout.processor = 'programmable-layouts';
      await layout.save();
      requests.length = 0;
      layout.code = 'again';
      await layout.save();

      expect(layout.processor).toBe('programmable-layouts');
      expect(putBodies()[0].elements![PROCESSOR_KEY]).toBe('17');
    });

    it.each([
      ['syntax', 'Cobol', 'Unknown syntax "Cobol". Valid options: HTML/XML, JSON'],
      ['processor', 'velocity', 'Unknown processor "velocity". Valid options: t4-tags, handlebars, programmable-layouts'],
      ['extension', 'exe', 'Unknown extension "exe". Valid options: html, json'],
    ] as const)('throws for an invalid %s listing the valid options and sends no write', async (property, value, message) => {
      const layout = await getLayout();
      layout[property] = value;

      await expect(layout.save()).rejects.toThrow(message);
      expect(putBodies()).toHaveLength(0);
    });

    it.each([
      ['syntax', '/syntaxType', 'JSON', 'Could not validate syntax "JSON"'],
      ['processor', '/publishProcessor/20', 't4-tags', 'Could not validate processor "t4-tags"'],
      ['extension', '/fileExtension', 'json', 'Could not validate file extension "json"'],
    ] as const)('surfaces a failed %s lookup with the original error as cause', async (property, path, value, message) => {
      const layout = await getLayout();
      const lookupFailure = new Error('lookup down');
      failingPaths.set(path, lookupFailure);
      invalidateAllCaches();
      layout[property] = value;

      const error = await rejectionOf(layout.save());

      expect((error as Error).message).toContain(message);
      expect((error as Error).cause).toBe(lookupFailure);
      expect(putBodies()).toHaveLength(0);
    });

    it('rejects an empty name with no write', async () => {
      const layout = await getLayout();
      layout.name = '  ';

      await expect(layout.save()).rejects.toThrow('Layout name is required');
      expect(putBodies()).toHaveLength(0);
    });
  });

  describe('update() and the mutable pattern share one write path', () => {
    const CHANGES = { name: 'text/json', code: '{}', syntax: 'JSON', processor: 't4-tags', extension: 'json' } as const;

    it('send the same request body', async () => {
      const contentType = await resource.get(CONTENT_TYPE_ID);
      await contentType.layouts.update(LAYOUT_NAME, CHANGES);
      const immutableBody = putBodies()[0];
      requests.length = 0;

      const layout = await contentType.layouts.get(LAYOUT_NAME);
      Object.assign(layout, CHANGES);
      await layout.save();

      expect(putBodies()[0]).toEqual(immutableBody);
    });

    it('update() returns the saved Layout with its new properties', async () => {
      const contentType = await resource.get(CONTENT_TYPE_ID);
      const layout = await contentType.layouts.update(LAYOUT_NAME, { syntax: 'JSON' });

      expect(layout).toBeInstanceOf(Layout);
      expect(layout.syntax).toBe('JSON');
    });

    it('update() throws for a missing layout', async () => {
      const contentType = await resource.get(CONTENT_TYPE_ID);

      await expect(contentType.layouts.update('text/missing', { code: 'x' })).rejects.toThrow('Layout "text/missing" not found');
    });

    it('update() rejects renaming to an existing layout name', async () => {
      const contentType = await resource.get(CONTENT_TYPE_ID);
      const listLayouts = (http.request as RequestMock).getMockImplementation()!;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: RecordedRequest) => {
        if (opts.path === `/layout/contenttype/${CONTENT_TYPE_ID}/en`) {
          return [{ id: LAYOUT_ID, name: LAYOUT_NAME }, { id: 101, name: 'text/json' }];
        }
        return listLayouts(opts);
      });

      await expect(contentType.layouts.update(LAYOUT_NAME, { name: 'text/json' })).rejects.toThrow('already exists');
      expect(putBodies()).toHaveLength(0);
    });

    it('update() rejects an empty name with no write', async () => {
      const contentType = await resource.get(CONTENT_TYPE_ID);

      await expect(contentType.layouts.update(LAYOUT_NAME, { name: '' })).rejects.toThrow('Layout name is required');
      expect(putBodies()).toHaveLength(0);
    });

    it('update() rejects an unsupported option before any layout request', async () => {
      const contentType = await resource.get(CONTENT_TYPE_ID);
      requests.length = 0;

      await expect(contentType.layouts.update(LAYOUT_NAME, { codee: 'x' } as never)).rejects.toThrow('contentType.layouts.update()');
      expect(requests).toHaveLength(0);
    });
  });

  describe('options()', () => {
    it('returns the content layout syntaxes, processors and extensions', async () => {
      const contentType = await resource.get(CONTENT_TYPE_ID);

      expect(await contentType.layouts.options()).toEqual({
        syntaxes: ['HTML/XML', 'JSON'],
        processors: ['t4-tags', 'handlebars', 'programmable-layouts'],
        extensions: ['html', 'json'],
      });
    });

    it('lists only processors that exist on the instance', async () => {
      const contentType = await resource.get(CONTENT_TYPE_ID);
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: RecordedRequest) => {
        if (opts.path === '/syntaxType') return SYNTAX_TYPES;
        if (opts.path === '/publishProcessor/20') return [CONTENT_PROCESSORS[1]];
        if (opts.path === '/fileExtension') return EXTENSIONS;
        throw new Error(`Unexpected: ${opts.path}`);
      });

      expect((await contentType.layouts.options()).processors).toEqual(['handlebars']);
    });

    it('caches the lookups across calls', async () => {
      const contentType = await resource.get(CONTENT_TYPE_ID);
      await contentType.layouts.options();
      await contentType.layouts.options();

      expect(lookupRequestCount('/syntaxType')).toBe(1);
    });
  });
});

describe('page layout options()', () => {
  it('returns the page layout processors, not the content layout ones', async () => {
    const http = { request: vi.fn() } as unknown as HttpClient;
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: RecordedRequest) => {
      if (opts.path === '/syntaxType') return SYNTAX_TYPES;
      if (opts.path === '/publishProcessor/10') return PAGE_PROCESSORS;
      if (opts.path === '/fileExtension') return EXTENSIONS;
      throw new Error(`Unexpected: ${opts.path}`);
    });

    const options = await new PageLayoutResource(http).options();

    expect(options).toEqual({
      syntaxes: ['HTML/XML', 'JSON'],
      processors: ['t4-tags', 'handlebars'],
      extensions: ['html', 'json'],
    });
  });

  it('keeps a newer lookup cached when an older one fails after invalidateAllCaches()', async () => {
    let failFirstSyntaxLookup!: (error: Error) => void;
    let syntaxLookups = 0;
    const http = { request: vi.fn() } as unknown as HttpClient;
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: RecordedRequest) => {
      if (opts.path === '/syntaxType') {
        syntaxLookups++;
        if (syntaxLookups === 1) return new Promise((_resolve, reject) => { failFirstSyntaxLookup = reject; });
        return SYNTAX_TYPES;
      }
      if (opts.path === '/publishProcessor/10') return PAGE_PROCESSORS;
      if (opts.path === '/fileExtension') return EXTENSIONS;
      throw new Error(`Unexpected: ${opts.path}`);
    });
    const resource = new PageLayoutResource(http);

    const firstOptions = resource.options();
    invalidateAllCaches();
    const secondOptions = await resource.options();
    failFirstSyntaxLookup(new Error('lookup down'));
    await expect(firstOptions).rejects.toThrow('lookup down');

    await expect(resource.options()).resolves.toEqual(secondOptions);
    expect(syntaxLookups).toBe(2);
  });

  it('surfaces a failed lookup instead of returning partial options', async () => {
    const http = { request: vi.fn().mockRejectedValue(new Error('down')) } as unknown as HttpClient;

    await expect(new PageLayoutResource(http).options()).rejects.toThrow('down');
  });
});
