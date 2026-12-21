import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ContentTypeResource, ValidationRules } from '../src/resources/content-type-resource.js';
import { HttpClient } from '../src/http-client.js';
import { T4ApiError } from '../src/errors.js';
import { getCacheEpoch, invalidateAllCaches } from '../src/utils.js';
import { ELEMENT_TYPES, HTML_EDITORS, RecordedCall, nth, fetchesOf, delay, rejectionOf } from './helpers.js';

function mockHttpClient() {
  return { request: vi.fn() } as unknown as HttpClient;
}

describe('ContentTypeResource', () => {
  let http: HttpClient;
  let resource: ContentTypeResource;

  beforeEach(() => {
    http = mockHttpClient();
    resource = new ContentTypeResource(http);
  });

  const LIST_PATH = '/contenttype?excludeElements=true';
  const SUMMARY_ONLY_MEMBERS = ['fields', 'save', 'addField', 'removeField', 'layouts', 'minUserLevel', 'workflow', 'sharedGroups', 'primaryGroup', 'directEdit', 'canRemoveOrRenameElements'];
  const listedContentType = {
    id: 1, name: 'Article', alias: 'Article Alias', description: 'A news article',
    workflow: 7, sharedGroups: [{ id: 4 }, { id: 5 }],
    contentTypeElements: [{ name: 'Title', type: 1 }],
  };
  function mockListResponse(response: unknown[]) {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
      if (opts.path === LIST_PATH) return response;
      throw new Error(`Unexpected: ${opts.path}`);
    });
  }
  it('list() returns summaries with the correct property values', async () => {
    mockListResponse([listedContentType]);
    const result = await resource.list();
    expect(result).toEqual([{
      id: 1, name: 'Article Alias', description: 'A news article', isSystem: false,
    }]);
  });
  it.each(SUMMARY_ONLY_MEMBERS)('list() items have no %s', async (member) => {
    mockListResponse([listedContentType]);
    const [summary] = await resource.list();
    expect(member in summary).toBe(false);
  });
  it('list() makes only the lightweight request', async () => {
    mockListResponse([listedContentType]);
    await resource.list();
    expect(http.request).toHaveBeenCalledTimes(1);
    expect(http.request).toHaveBeenCalledWith({ method: 'GET', path: LIST_PATH });
  });
  it('get(id) still returns a full ContentType with fields', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path === '/contenttype/1') return listedContentType;
      throw new Error(`Unexpected: ${opts.path}`);
    });
    const result = await resource.get(1);
    expect(Object.keys(result.fields)).toEqual(['Title']);
    expect(typeof result.save).toBe('function');
  });
  it('get(id) returns the properties the list endpoint omits', async () => {
    const detailedContentType = { ...listedContentType, minAuthLevel: 3, primaryGroup: { id: 9 }, enableDirectEdit: false };
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path === '/contenttype/1') return detailedContentType;
      throw new Error(`Unexpected: ${opts.path}`);
    });
    const result = await resource.get(1);
    expect(result.minUserLevel).toEqual(expect.any(String));
    expect(result.workflow).toBe(7);
    expect(result.sharedGroups).toEqual([4, 5]);
    expect(result.primaryGroup).toBe(9);
    expect(result.directEdit).toBe(false);
  });
  it('get(id) resolves numeric type IDs to names', async () => {
    const getResponse = {
      id: 5, name: 'Page', alias: 'page', description: 'A page',
      contentTypeElements: [
        { name: 'Heading', description: 'Page heading', type: 1, compulsory: true, maxSize: 100, listId: 0, shown: true },
        { name: 'Size', description: '', type: 7, compulsory: false, maxSize: 0, listId: 1, shown: true },
      ],
    };
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path === '/contenttype/5') return getResponse;
      if (opts.path.startsWith('/list/1/')) return { id: 1, name: 'Sizes', items: [] };
      throw new Error(`Unexpected: ${opts.path}`);
    });

    const result = await resource.get(5);

    expect(result.fields['Heading'].type).toBe('Plain Text');
    expect(result.fields['Size'].type).toBe('Select Box');
    expect(result.fields['Size'].listId).toBe(1);
    expect(result.fields['Size'].listName).toBe('Sizes');
  });

  it('get(id) does not populate config for non-Repeater elements with contentTypeElementConfiguration', async () => {
    const getResponse = {
      id: 6, name: 'Rich Page', alias: 'Rich Page', description: '',
      contentTypeElements: [
        { id: 1, name: 'Name', type: 1, compulsory: true, maxSize: 80, listId: 0, shown: true, alias: 'Name' },
        { id: 2, name: 'Body', type: 3, compulsory: false, maxSize: 5000, listId: 0, shown: true, alias: 'Body',
          contentTypeElementConfiguration: { editorType: 'markdown' } },
        { id: 3, name: 'Items', type: 19, compulsory: false, maxSize: 80, listId: 0, shown: true, alias: 'Items',
          contentTypeElementConfiguration: { contentTypeId: 55, contentTypeDTO: { name: 'Sub', alias: 'Sub', contentTypeElements: [] }, layout: '', minRepeats: 0, maxRepeats: 10 } },
      ],
    };
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path === '/contenttype/6') return getResponse;
      throw new Error(`Unexpected: ${opts.path}`);
    });

    const result = await resource.get(6);

    expect(result.fields['Body'].type).toBe('HTML');
    expect(result.fields['Body'].config).toBeUndefined();

    expect(result.fields['Items'].type).toBe('Repeater');
    expect(result.fields['Items'].config).toBeDefined();
    expect(result.fields['Items'].config!.contentTypeId).toBe(55);
  });

  it('get(id) resolves editorID to friendly name on HTML elements', async () => {
    const getResponse = {
      id: 7, name: 'With Editor', alias: 'With Editor', description: '',
      contentTypeElements: [
        { id: 1, name: 'Name', type: 1, compulsory: true, maxSize: 80, listId: 0, shown: true, alias: 'Name' },
        { id: 2, name: 'Body', type: 3, compulsory: false, maxSize: 5000, listId: 0, shown: true, alias: 'Body',
          contentTypeElementConfiguration: { editorID: 5 } },
        { id: 3, name: 'Plain HTML', type: 3, compulsory: false, maxSize: 5000, listId: 0, shown: true, alias: 'Plain HTML' },
      ],
    };
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path === '/contenttype/7') return getResponse;
      throw new Error(`Unexpected: ${opts.path}`);
    });

    const result = await resource.get(7);

    expect(result.fields['Body'].editor).toBe('TinyMCE');
    expect(result.fields['Plain HTML'].editor).toBeUndefined();
  });

  it('addField() sets editor on HTML element and resolves to editorID on save', async () => {
    const ctResponse = {
      id: 343, name: 'Test', alias: 'Test', description: '',
      contentTypeElements: [
        { id: 1, name: 'Name', type: 1, compulsory: true, maxSize: 80, listId: 0, sequence: 1, alias: 'Name', shown: true },
      ],
    };
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.method === 'GET' && opts.path === '/contenttype/343') return ctResponse;
      if (opts.method === 'PUT' && opts.path === '/contenttype/343') return undefined;
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });

    const ct = await resource.get(343);
    await ct.addField({ name: 'Content', type: 'HTML', editor: 'TinyMCE' });

    expect(ct.fields['Content'].editor).toBe('TinyMCE');

    await ct.save({ wait: false });

    const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
    );
    const body = putCall![0] as { body: { contentTypeElements: Array<Record<string, unknown>> } };
    const htmlEl = body.body.contentTypeElements.find((el) => el.name === 'Content');
    expect(htmlEl!.contentTypeElementConfiguration).toEqual({ editorID: 5 });
  });

  it('addField() throws for invalid editor name', async () => {
    const ctResponse = {
      id: 343, name: 'Test', alias: 'Test', description: '',
      contentTypeElements: [
        { id: 1, name: 'Name', type: 1, compulsory: true, maxSize: 80, listId: 0, sequence: 1, alias: 'Name', shown: true },
      ],
    };
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path === '/contenttype/343') return ctResponse;
      throw new Error(`Unexpected: ${opts.path}`);
    });

    const ct = await resource.get(343);
    await expect(ct.addField({ name: 'Body', type: 'HTML', editor: 'NonExistent' }))
      .rejects.toThrow(/Unknown editor "NonExistent".*"Standard Textarea".*"TinyMCE"/);
  });

  it('addField() throws if editor is set on non-HTML element', async () => {
    const ctResponse = {
      id: 343, name: 'Test', alias: 'Test', description: '',
      contentTypeElements: [
        { id: 1, name: 'Name', type: 1, compulsory: true, maxSize: 80, listId: 0, sequence: 1, alias: 'Name', shown: true },
      ],
    };
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path === '/contenttype/343') return ctResponse;
      throw new Error(`Unexpected: ${opts.path}`);
    });

    const ct = await resource.get(343);
    await expect(ct.addField({ name: 'Title', type: 'Plain Text', editor: 'TinyMCE' }))
      .rejects.toThrow(/editor is only valid for HTML elements/);
  });

  it('ContentType.save() syncs editor changes to contentTypeElementConfiguration', async () => {
    const ctResponse = {
      id: 343, name: 'Test', alias: 'Test', description: '',
      contentTypeElements: [
        { id: 1, name: 'Name', type: 1, compulsory: true, maxSize: 80, listId: 0, sequence: 1, alias: 'Name', shown: true },
        { id: 2, name: 'Body', type: 3, compulsory: false, maxSize: 5000, listId: 0, sequence: 2, alias: 'Body', shown: true,
          contentTypeElementConfiguration: { editorID: 2 } },
      ],
    };
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.method === 'GET' && opts.path === '/contenttype/343') return ctResponse;
      if (opts.method === 'PUT' && opts.path === '/contenttype/343') return undefined;
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });

    const ct = await resource.get(343);
    expect(ct.fields['Body'].editor).toBe('Standard Textarea');

    ct.fields['Body'].editor = 'TinyMCE';
    await ct.save({ wait: false });

    const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
    );
    const body = putCall![0] as { body: { contentTypeElements: Array<Record<string, unknown>> } };
    const bodyEl = body.body.contentTypeElements.find((el) => el.name === 'Body');
    expect(bodyEl!.contentTypeElementConfiguration).toEqual({ editorID: 5 });
  });

  it('ContentType.save() removes editor when set to null', async () => {
    const ctResponse = {
      id: 343, name: 'Test', alias: 'Test', description: '',
      contentTypeElements: [
        { id: 1, name: 'Name', type: 1, compulsory: true, maxSize: 80, listId: 0, sequence: 1, alias: 'Name', shown: true },
        { id: 2, name: 'Body', type: 3, compulsory: false, maxSize: 5000, listId: 0, sequence: 2, alias: 'Body', shown: true,
          contentTypeElementConfiguration: { editorID: 5 } },
      ],
    };
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.method === 'GET' && opts.path === '/contenttype/343') return ctResponse;
      if (opts.method === 'PUT' && opts.path === '/contenttype/343') return undefined;
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });

    const ct = await resource.get(343);
    expect(ct.fields['Body'].editor).toBe('TinyMCE');

    ct.fields['Body'].editor = null;
    await ct.save({ wait: false });

    const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
    );
    const body = putCall![0] as { body: { contentTypeElements: Array<Record<string, unknown>> } };
    const bodyEl = body.body.contentTypeElements.find((el) => el.name === 'Body');
    expect(bodyEl!.contentTypeElementConfiguration).toBeUndefined();
  });

  it('contentTypes.create() sets editor on HTML elements', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.method === 'GET' && opts.path === '/contenttype?excludeElements=true') return [];
      if (opts.method === 'POST' && opts.path === '/contenttype') return {
        id: 500, name: 'New CT', alias: 'New CT', description: '',
        contentTypeElements: [
          { id: 1, name: 'Name', type: 1, alias: 'Name', sequence: 1 },
          { id: 2, name: 'Body', type: 3, alias: 'Body', sequence: 2,
            contentTypeElementConfiguration: { editorID: 5 } },
        ],
      };
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });

    const ct = await resource.create({
      name: 'New CT',
      elements: [
        { name: 'Body', type: 'HTML', editor: 'TinyMCE' },
      ],
    }, { wait: false });

    const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => (c[0] as { method: string }).method === 'POST',
    );
    const body = postCall![0] as { body: { contentTypeElements: Array<Record<string, unknown>> } };
    const bodyEl = body.body.contentTypeElements.find((el) => el.name === 'Body');
    expect(bodyEl!.contentTypeElementConfiguration).toEqual({ editorID: 5 });

    expect(ct.fields['Body'].editor).toBe('TinyMCE');
  });

  it('handles object-style element type', async () => {
    const getResponse = {
      id: 10, name: 'Test', alias: 'test',
      contentTypeElements: [
        { name: 'Field1', type: { name: 'Date' }, compulsory: false },
      ],
    };
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path === '/contenttype/10') return getResponse;
      throw new Error(`Unexpected: ${opts.path}`);
    });
    const result = await resource.get(10);
    expect(result.fields['Field1'].type).toBe('Date');
  });
  it('defaults missing fields gracefully', async () => {
    const getResponse = {
      id: 10, name: 'Test', alias: 'test',
      contentTypeElements: [
        { name: 'Field1', type: undefined, compulsory: undefined },
      ],
    };
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path === '/contenttype/10') return getResponse;
      throw new Error(`Unexpected: ${opts.path}`);
    });

    const result = await resource.get(10);
    expect(result.description).toBe('');
    expect(result.fields['Field1']).toEqual({ name: 'Field1', description: '', type: '', required: false, maxSize: 0, listId: 0, listName: '', shown: true, useAsFilename: false });
  });

  it('decodes HTML entities in name and description', async () => {
    const getResponse = {
      id: 20, name: 'Content &#x2F; Page', alias: 'Content &#x2F; Page', description: 'It&#x27;s a page',
      contentTypeElements: [],
    };
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path === '/contenttype/20') return getResponse;
      throw new Error(`Unexpected: ${opts.path}`);
    });

    const result = await resource.get(20);
    expect(result.name).toBe('Content / Page');
    expect(result.description).toBe("It's a page");
  });

  it('layouts.list() returns layouts without IDs', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path === '/contenttype/343') return { id: 343, name: 'All', alias: 'all', contentTypeElements: [] };
      if (opts.path === '/layout/contenttype/343/en') return [
        { id: 11771, name: 'text/foo', lastModified: 1776098921883 },
        { id: 11088, name: 'text/html', lastModified: 1718190390000 },
      ];
      throw new Error(`Unexpected: ${opts.path}`);
    });

    const ct = await resource.get(343);
    const layouts = await ct.layouts.list();

    expect(layouts).toHaveLength(2);
    expect(layouts[0].name).toBe('text/foo');
    expect(layouts[0].lastModified).toBeInstanceOf(Date);
    expect(layouts[0]).not.toHaveProperty('id');
    expect(layouts[1].name).toBe('text/html');
  });

  const layoutContentType = {
    contentTypeElements: [
      { id: 1, name: 'name', type: 1 },
      { id: 2, name: 'formatcode', type: 1 },
      { id: 3, name: 'templateid', type: 1 },
      { id: 4, name: 'extension', type: 1 },
      { id: 5, name: 'Format Processor', type: 13 },
      { id: 6, name: 'syntax', type: 13 },
    ],
  };

  it('layouts.create() sends PUT with dynamically resolved element keys', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path === '/contenttype/343') return { id: 343, name: 'All', alias: 'all', contentTypeElements: [] };
      if (opts.path === '/config/contentType.layoutContentType') return { name: 'contentType.layoutContentType', type: 'contentType', value: '2' };
      if (opts.path === '/contenttype/2') return layoutContentType;
      if (opts.path === '/syntaxType') return LAYOUT_SYNTAX_TYPES;
      if (opts.path === '/publishProcessor/20') return LAYOUT_PROCESSORS;
      if (opts.path === '/fileExtension') return LAYOUT_EXTENSIONS;
      if (opts.path === '/layout/contenttype/343/en') return [];
      if (opts.path === '/syntaxType') return [{ id: 3, name: 'HTML/XML' }, { id: 1, name: 'Javascript' }];
      if (opts.path === '/publishProcessor/20') return [
        { id: 2, name: 'T4 Tag Content' },
        { id: 16, name: 'Handlebars Content' },
      ];
      if (opts.method === 'PUT' && opts.path === '/layout/343') return { id: 999, name: 'text/new', lastModified: 1776109686289, elements: { 'formatcode#2:1': 'Hello', 'name#1:1': 'text/new', 'syntax#6:13': '3', 'Format Processor#5:13': '16', 'extension#4:1': '' } };
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });

    const ct = await resource.get(343);
    const result = await ct.layouts.create({ name: 'text/new', code: 'Hello' });

    expect(result.name).toBe('text/new');
    expect(result.lastModified).toBeInstanceOf(Date);
    expect(result.code).toBe('Hello');
    expect(typeof result.save).toBe('function');

    const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
    );
    expect(putCall).toBeDefined();
    const body = (putCall![0] as { body: { elements: Record<string, string> } }).body;
    expect(body.elements['formatcode#2:1']).toBe('Hello');
    expect(body.elements['syntax#6:13']).toBe('3');
    expect(body.elements['Format Processor#5:13']).toBe('16');
    expect(body.elements['name#1:1']).toBe('text/new');
    expect(body.elements['extension#4:1']).toBe('');
  });

  it('layouts.create() throws if name already exists', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path === '/contenttype/343') return { id: 343, name: 'All', alias: 'all', contentTypeElements: [] };
      if (opts.path === '/layout/contenttype/343/en') return [{ id: 1, name: 'text/html', lastModified: 0 }];
      throw new Error(`Unexpected: ${opts.path}`);
    });

    const ct = await resource.get(343);
    await expect(ct.layouts.create({ name: 'text/html', code: 'x' })).rejects.toThrow('already exists');
  });

  const LAYOUT_SYNTAX_TYPES = [{ id: 3, name: 'HTML/XML' }, { id: 4, name: 'JSON' }];
  const LAYOUT_PROCESSORS = [
    { id: 15, name: 'T4 Tag Content' },
    { id: 16, name: 'Handlebars Content' },
    { id: 17, name: 'Programmable Layout Content' },
  ];
  const LAYOUT_EXTENSIONS = [{ extension: 'html' }, { extension: 'json' }];
  const fullLayoutResponse = {
    id: 100, name: 'text/html', lastModified: 1776111621000,
    contentTypeID: 2, status: 0, channels: [], sectionIDs: [7897],
    elements: {
      'name#1:1': 'text/html',
      'formatcode#2:1': '<h1>Hello</h1>',
      'extension#4:1': '',
      'syntax#6:13': '3',
      'Format Processor#5:13': '16',
    },
  };

  it('layouts.get() returns a mutable Layout object', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path === '/contenttype/343') return { id: 343, name: 'All', alias: 'all', contentTypeElements: [] };
      if (opts.path === '/config/contentType.layoutContentType') return { name: 'contentType.layoutContentType', type: 'contentType', value: '2' };
      if (opts.path === '/contenttype/2') return layoutContentType;
      if (opts.path === '/syntaxType') return LAYOUT_SYNTAX_TYPES;
      if (opts.path === '/publishProcessor/20') return LAYOUT_PROCESSORS;
      if (opts.path === '/fileExtension') return LAYOUT_EXTENSIONS;
      if (opts.path === '/layout/contenttype/343/en') return [{ id: 100, name: 'text/html', lastModified: 1776111621000 }];
      if (opts.path === '/layout/100/en') return fullLayoutResponse;
      throw new Error(`Unexpected: ${opts.path}`);
    });

    const ct = await resource.get(343);
    const layout = await ct.layouts.get('text/html');

    expect(layout.name).toBe('text/html');
    expect(layout.code).toBe('<h1>Hello</h1>');
    expect(layout.lastModified).toBeInstanceOf(Date);
  });

  it('layouts.get() throws if layout not found', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path === '/contenttype/343') return { id: 343, name: 'All', alias: 'all', contentTypeElements: [] };
      if (opts.path === '/layout/contenttype/343/en') return [];
      throw new Error(`Unexpected: ${opts.path}`);
    });

    const ct = await resource.get(343);
    await expect(ct.layouts.get('text/missing')).rejects.toThrow('not found');
  });

  it('Layout.save() sends PUT with updated code', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path === '/contenttype/343') return { id: 343, name: 'All', alias: 'all', contentTypeElements: [] };
      if (opts.path === '/config/contentType.layoutContentType') return { name: 'contentType.layoutContentType', type: 'contentType', value: '2' };
      if (opts.path === '/contenttype/2') return layoutContentType;
      if (opts.path === '/syntaxType') return LAYOUT_SYNTAX_TYPES;
      if (opts.path === '/publishProcessor/20') return LAYOUT_PROCESSORS;
      if (opts.path === '/fileExtension') return LAYOUT_EXTENSIONS;
      if (opts.path === '/layout/contenttype/343/en') return [{ id: 100, name: 'text/html', lastModified: 1776111621000 }];
      if (opts.method === 'GET' && opts.path === '/layout/100/en') return fullLayoutResponse;
      if (opts.method === 'PUT' && opts.path === '/layout/100/en') return { ...fullLayoutResponse, elements: { ...fullLayoutResponse.elements, 'formatcode#2:1': 'Updated' } };
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });

    const ct = await resource.get(343);
    const layout = await ct.layouts.get('text/html');
    layout.code = 'Updated';
    await layout.save();

    const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => {
        const o = c[0] as { method: string; path: string };
        return o.method === 'PUT' && o.path === '/layout/100/en';
      },
    );
    expect(putCall).toBeDefined();
    const body = (putCall![0] as { body: { elements: Record<string, string> } }).body;
    expect(body.elements['formatcode#2:1']).toBe('Updated');
  });

  it('Layout.save() checks name uniqueness on rename', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path === '/contenttype/343') return { id: 343, name: 'All', alias: 'all', contentTypeElements: [] };
      if (opts.path === '/config/contentType.layoutContentType') return { name: 'contentType.layoutContentType', type: 'contentType', value: '2' };
      if (opts.path === '/contenttype/2') return layoutContentType;
      if (opts.path === '/syntaxType') return LAYOUT_SYNTAX_TYPES;
      if (opts.path === '/publishProcessor/20') return LAYOUT_PROCESSORS;
      if (opts.path === '/fileExtension') return LAYOUT_EXTENSIONS;
      if (opts.path === '/layout/contenttype/343/en') return [
        { id: 100, name: 'text/html', lastModified: 0 },
        { id: 101, name: 'text/json', lastModified: 0 },
      ];
      if (opts.method === 'GET' && opts.path === '/layout/100/en') return fullLayoutResponse;
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });

    const ct = await resource.get(343);
    const layout = await ct.layouts.get('text/html');
    layout.name = 'text/json';
    await expect(layout.save()).rejects.toThrow('already exists');
  });

  it('layouts.update() immutably updates a layout by name', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path === '/contenttype/343') return { id: 343, name: 'All', alias: 'all', contentTypeElements: [] };
      if (opts.path === '/config/contentType.layoutContentType') return { name: 'contentType.layoutContentType', type: 'contentType', value: '2' };
      if (opts.path === '/contenttype/2') return layoutContentType;
      if (opts.path === '/syntaxType') return LAYOUT_SYNTAX_TYPES;
      if (opts.path === '/publishProcessor/20') return LAYOUT_PROCESSORS;
      if (opts.path === '/fileExtension') return LAYOUT_EXTENSIONS;
      if (opts.path === '/layout/contenttype/343/en') return [{ id: 100, name: 'text/html', lastModified: 0 }];
      if (opts.method === 'GET' && opts.path === '/layout/100/en') return fullLayoutResponse;
      if (opts.method === 'PUT' && opts.path === '/layout/100/en') return { ...fullLayoutResponse, name: 'text/html', lastModified: 9999 };
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });

    const ct = await resource.get(343);
    const result = await ct.layouts.update('text/html', { code: 'New code' });

    expect(result.name).toBe('text/html');
    expect(result.lastModified).toBeInstanceOf(Date);
    expect(result.code).toBeDefined();
    expect(typeof result.save).toBe('function');
  });

  it('layouts.delete() resolves name to ID and sends DELETE', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path === '/contenttype/343') return { id: 343, name: 'All', alias: 'all', contentTypeElements: [] };
      if (opts.path === '/layout/contenttype/343/en') return [{ id: 100, name: 'text/html', lastModified: 0 }];
      if (opts.method === 'DELETE' && opts.path === '/layout/100/en') return undefined;
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });

    const ct = await resource.get(343);
    await ct.layouts.delete('text/html');

    const deleteCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => (c[0] as { method: string }).method === 'DELETE',
    );
    expect(deleteCall).toBeDefined();
    expect((deleteCall![0] as { path: string }).path).toBe('/layout/100/en');
  });

  it('layouts.delete() throws if layout not found', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path === '/contenttype/343') return { id: 343, name: 'All', alias: 'all', contentTypeElements: [] };
      if (opts.path === '/layout/contenttype/343/en') return [];
      throw new Error(`Unexpected: ${opts.path}`);
    });

    const ct = await resource.get(343);
    await expect(ct.layouts.delete('text/missing')).rejects.toThrow('not found');
  });

  const fullContentType = {
    id: 343, name: 'All elements', alias: 'All elements', description: 'Test CT',
    minAuthLevel: 2, workflow: 0, enableDirectEdit: true, sharedGroups: [],
    contentTypeElements: [],
  };

  it('ContentType.save() sends PUT with updated properties', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.method === 'GET' && opts.path === '/contenttype/343') return fullContentType;
      if (opts.method === 'PUT' && opts.path === '/contenttype/343') return undefined;
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });

    const ct = await resource.get(343);
    ct.name = 'Renamed';
    ct.description = 'Updated desc';
    ct.minUserLevel = 'moderator';
    ct.workflow = 5;
    ct.directEdit = false;
    await ct.save({ wait: false });

    const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
    );
    expect(putCall).toBeDefined();
    const body = putCall![0] as { body: Record<string, unknown> };
    expect(body.body.alias).toBe('Renamed');
    expect(body.body.description).toBe('Updated desc');
    expect(body.body.minAuthLevel).toBe('1');
    expect(body.body.workflow).toBe('5');
    expect(body.body.enableDirectEdit).toBe(false);
  });

  it('reads and writes primaryGroup and sharedGroups', async () => {
    const groupedCt = {
      ...fullContentType,
      primaryGroup: { id: 1, group: { id: 1 } },
      sharedGroups: [{ id: 34 }, { id: 40 }],
    };
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.method === 'GET' && opts.path === '/contenttype/343') return groupedCt;
      if (opts.method === 'PUT' && opts.path === '/contenttype/343') return undefined;
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });

    const ct = await resource.get(343);
    expect(ct.primaryGroup).toBe(1);
    expect(ct.sharedGroups).toEqual([34, 40]);

    ct.primaryGroup = 35;
    ct.sharedGroups = [40];
    await ct.save({ wait: false });

    const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
    );
    const body = putCall![0] as { body: Record<string, unknown> };
    expect(body.body.primaryGroup).toEqual({ id: 35 });
    expect(body.body.sharedGroups).toEqual([{ id: 40 }]);
  });

  it('save() throws when sharedGroups contains primaryGroup', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.method === 'GET' && opts.path === '/contenttype/343') return fullContentType;
      if (opts.method === 'PUT' && opts.path === '/contenttype/343') return undefined;
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });

    const ct = await resource.get(343);
    ct.primaryGroup = 35;
    ct.sharedGroups = [35];
    await expect(ct.save()).rejects.toThrow('sharedGroups cannot contain the primaryGroup id (35)');

    const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
    );
    expect(putCall).toBeUndefined();
  });

  it('create() throws when sharedGroups contains primaryGroup', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      throw new Error(`Unexpected: ${opts.path}`);
    });

    await expect(resource.create({
      name: 'Bad',
      elements: [{ name: 'Body', type: 'HTML' }],
      primaryGroup: 35,
      sharedGroups: [35],
    })).rejects.toThrow('sharedGroups cannot contain the primaryGroup id (35)');
  });

  it('contentTypes.update() immutably updates a content type', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.method === 'GET' && opts.path === '/contenttype/343') return fullContentType;
      if (opts.method === 'PUT' && opts.path === '/contenttype/343') return undefined;
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });

    const ct = await resource.update(343, { name: 'Updated', directEdit: false });
    expect(ct.name).toBe('Updated');
    expect(ct.directEdit).toBe(false);
  });

  describe('contentTypes.delete()', () => {
    it('deletes a regular content type (GET then DELETE)', async () => {
      const calls: Array<{ method: string; path: string }> = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        calls.push(opts);
        if (opts.method === 'GET' && opts.path === '/contenttype/44') return { id: 44, name: 'Article', alias: 'Article', type: 10, contentTypeElements: [] };
        if (opts.method === 'DELETE' && opts.path === '/contenttype/44') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await resource.delete(44);

      const deleteCall = calls.find((c) => c.method === 'DELETE');
      expect(deleteCall).toBeDefined();
      expect(deleteCall!.path).toBe('/contenttype/44');
    });

    it('blocks deleting a system content type (type 30) and sends no DELETE', async () => {
      const calls: Array<{ method: string; path: string }> = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        calls.push(opts);
        if (opts.method === 'GET' && opts.path === '/contenttype/75') return { id: 75, name: 'Section Meta Data', alias: 'Section Meta Data', type: 30, contentTypeElements: [] };
        if (opts.method === 'DELETE' && opts.path === '/contenttype/75') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await expect(resource.delete(75)).rejects.toThrow(/system content type/i);

      const deleteCall = calls.find((c) => c.method === 'DELETE');
      expect(deleteCall).toBeUndefined();
    });

    it('names the content type in the block error', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/contenttype/75') return { id: 75, name: 'Section Meta Data', alias: 'Section Meta Data', type: 30, contentTypeElements: [] };
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await expect(resource.delete(75)).rejects.toThrow('Cannot delete content type "Section Meta Data" (75)');
    });
  });

  it('contentTypes.update() supports addFields', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.method === 'GET' && opts.path === '/contenttype/343') return fullContentType;
      if (opts.method === 'PUT' && opts.path === '/contenttype/343') return undefined;
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });

    const ct = await resource.update(343, {
      addFields: [{ name: 'Summary', type: 'Plain Text', maxSize: 300 }],
    });

    expect(ct.fields['Summary']).toBeDefined();
    expect(ct.fields['Summary'].type).toBe('Plain Text');
    expect(ct.fields['Summary'].maxSize).toBe(300);

    const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
    );
    const body = putCall![0] as { body: { contentTypeElements: Array<Record<string, unknown>> } };
    const names = body.body.contentTypeElements.map((el) => el.name);
    expect(names).toContain('Summary');
  });

  it('contentTypes.update() supports addFields with repeater', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.method === 'GET' && opts.path === '/layout/contenttype/88/en') return [{ id: 1, name: 'text/item' }];
      if (opts.method === 'GET' && opts.path === '/contenttype/343') return fullContentType;
      if (opts.method === 'PUT' && opts.path === '/contenttype/343') return undefined;
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });

    const ct = await resource.update(343, {
      addFields: [{
        name: 'Items',
        type: 'Repeater',
        repeater: { contentTypeId: 88, layout: 'text/item', minRepeats: 0, maxRepeats: 20 },
      }],
    });

    expect(ct.fields['Items']).toBeDefined();
    expect(ct.fields['Items'].type).toBe('Repeater');
    expect(ct.fields['Items'].config).toBeDefined();
    expect(ct.fields['Items'].config!.contentTypeId).toBe(88);

    const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
    );
    const body = putCall![0] as { body: { contentTypeElements: Array<Record<string, unknown>> } };
    const repeaterEl = body.body.contentTypeElements.find((el) => el.name === 'Items');
    expect(repeaterEl).toBeDefined();
    expect((repeaterEl!.contentTypeElementConfiguration as Record<string, unknown>).contentTypeId).toBe(88);
  });

  it('contentTypes.update() supports removeFields', async () => {
    const ctWithName = {
      ...fullContentType,
      contentTypeElements: [
        { id: 1, contentTypeID: 343, name: 'Name', type: 1, maxSize: 80, compulsory: true, listId: 0, sequence: 1, alias: 'Name', shown: true },
        { id: 2, contentTypeID: 343, name: 'Body', type: 3, maxSize: 5000, compulsory: false, listId: 0, sequence: 2, alias: 'Body', shown: true },
      ],
    };
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.method === 'GET' && opts.path === '/contenttype/343') return ctWithName;
      if (opts.method === 'PUT' && opts.path === '/contenttype/343') return undefined;
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });

    const ct = await resource.update(343, { removeFields: ['Body'] }, { wait: false });

    expect(ct.fields['Body']).toBeUndefined();
    expect(ct.fields['Name']).toBeDefined();

    const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
    );
    const body = putCall![0] as { body: { contentTypeElements: Array<Record<string, unknown>> } };
    const names = body.body.contentTypeElements.map((el) => el.name);
    expect(names).not.toContain('Body');
    expect(names).toContain('Name');
  });

  describe('contentTypes.update() updateFields', () => {
    const ctForUpdate = () => ({
      ...fullContentType,
      contentTypeElements: [
        { id: 1, contentTypeID: 343, name: 'Name', description: 'The name', type: 1, maxSize: 80, compulsory: true, listId: 0, sequence: 1, alias: 'Name', shown: true },
        { id: 2, contentTypeID: 343, name: 'Title', description: 'The title', type: 1, maxSize: 100, compulsory: false, listId: 0, sequence: 2, alias: 'Title', shown: true },
      ],
    });

    const mockFor = (getResponse: unknown) => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/htmlEditor') return HTML_EDITORS;
        if (opts.method === 'GET' && opts.path === '/contenttype/343') return getResponse;
        if (opts.method === 'PUT' && opts.path === '/contenttype/343') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });
    };

    const putBody = () => {
      const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
      );
      return (putCall![0] as { body: { contentTypeElements: Array<Record<string, unknown>> } }).body;
    };

    it('increases an existing element maxSize and writes it in the PUT body', async () => {
      mockFor(ctForUpdate());

      const ct = await resource.update(343, { updateFields: [{ name: 'Title', maxSize: 500 }] });

      expect(ct.fields['Title'].maxSize).toBe(500);
      const titleEl = putBody().contentTypeElements.find((el) => el.name === 'Title');
      expect(titleEl!.maxSize).toBe(500);
    });

    it('updates description, required and shown on an existing element', async () => {
      mockFor(ctForUpdate());

      const ct = await resource.update(343, {
        updateFields: [{ name: 'Title', description: 'New title desc', required: true, shown: false }],
      });

      expect(ct.fields['Title'].description).toBe('New title desc');
      expect(ct.fields['Title'].required).toBe(true);
      expect(ct.fields['Title'].shown).toBe(false);

      const titleEl = putBody().contentTypeElements.find((el) => el.name === 'Title');
      expect(titleEl!.description).toBe('New title desc');
      expect(titleEl!.compulsory).toBe(true);
      expect(titleEl!.shown).toBe(false);
    });

    it('leaves omitted properties unchanged', async () => {
      mockFor(ctForUpdate());

      const ct = await resource.update(343, { updateFields: [{ name: 'Title', maxSize: 250 }] });

      expect(ct.fields['Title'].maxSize).toBe(250);
      expect(ct.fields['Title'].description).toBe('The title');
      expect(ct.fields['Name'].maxSize).toBe(80);
    });

    it('throws when the named field does not exist and sends no PUT', async () => {
      const calls: Array<{ method: string; path: string }> = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        calls.push(opts);
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/htmlEditor') return HTML_EDITORS;
        if (opts.method === 'GET' && opts.path === '/contenttype/343') return ctForUpdate();
        if (opts.method === 'PUT' && opts.path === '/contenttype/343') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await expect(
        resource.update(343, { updateFields: [{ name: 'Nonexistent', maxSize: 500 }] }),
      ).rejects.toThrow('Cannot update field "Nonexistent" because it does not exist');

      expect(calls.find((c) => c.method === 'PUT')).toBeUndefined();
    });

    it('renames an existing element via newName and writes the new alias in the PUT body', async () => {
      mockFor(ctForUpdate());

      const ct = await resource.update(343, { updateFields: [{ name: 'Title', newName: 'Headline' }] }, { wait: false });

      expect(ct.fields['Headline']).toBeDefined();
      expect(ct.fields['Headline'].name).toBe('Headline');

      const renamedEl = putBody().contentTypeElements.find((el) => el.id === 2);
      expect(renamedEl!.alias).toBe('Headline');
    });

    it('renames and changes other properties in the same entry', async () => {
      mockFor(ctForUpdate());

      const ct = await resource.update(343, {
        updateFields: [{ name: 'Title', newName: 'Headline', maxSize: 300, required: true }],
      }, { wait: false });

      expect(ct.fields['Headline'].maxSize).toBe(300);
      expect(ct.fields['Headline'].required).toBe(true);

      const renamedEl = putBody().contentTypeElements.find((el) => el.id === 2);
      expect(renamedEl!.alias).toBe('Headline');
      expect(renamedEl!.maxSize).toBe(300);
      expect(renamedEl!.compulsory).toBe(true);
    });
  });

  describe('contentTypes.update() updateFields editor, useAsFilename and repeat limits', () => {
    const baseElement = { contentTypeID: 343, description: '', maxSize: 80, compulsory: false, listId: 0, shown: true, conditionalShown: true, binary: false };
    const ctWithTypedFields = () => ({
      ...fullContentType,
      contentTypeElements: [
        { ...baseElement, id: 1, name: 'Name', alias: 'Name', type: 1, sequence: 1 },
        { ...baseElement, id: 2, name: 'Slug', alias: 'Slug', type: 1, sequence: 2 },
        { ...baseElement, id: 3, name: 'Body', alias: 'Body', type: 3, sequence: 3, contentTypeElementConfiguration: { editorID: 2 } },
        { ...baseElement, id: 4, name: 'Slides', alias: 'Slides', type: 19, sequence: 4,
          contentTypeElementConfiguration: { contentTypeId: 67, layout: 'text/html', minRepeats: 2, maxRepeats: 50 } },
      ],
    });
    const requestedMethods = () => (http.request as ReturnType<typeof vi.fn>).mock.calls.map((c: unknown[]) => (c[0] as { method: string }).method);
    const putBodyOf = () => {
      const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find((c: unknown[]) => (c[0] as { method: string }).method === 'PUT');
      return (putCall![0] as { body: unknown }).body;
    };
    beforeEach(() => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/htmlEditor') return HTML_EDITORS;
        if (opts.method === 'GET' && opts.path === '/contenttype/343') return ctWithTypedFields();
        if (opts.method === 'PUT' && opts.path === '/contenttype/343') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });
    });
    const putBodyAfterMutableChange = async (change: (fields: Record<string, { editor?: string | null; useAsFilename: boolean; config?: { minRepeats: number; maxRepeats: number } }>) => void) => {
      const ct = await resource.get(343);
      change(ct.fields as never);
      (http.request as ReturnType<typeof vi.fn>).mockClear();
      await ct.save({ wait: false });
      return putBodyOf();
    };
    const putBodyAfterUpdate = async (change: Record<string, unknown>) => {
      (http.request as ReturnType<typeof vi.fn>).mockClear();
      await resource.update(343, { updateFields: [change as never] }, { wait: false });
      return putBodyOf();
    };

    it('editor produces the same request body as the mutable change', async () => {
      const mutable = await putBodyAfterMutableChange((f) => { f['Body'].editor = 'TinyMCE'; });
      expect(await putBodyAfterUpdate({ name: 'Body', editor: 'TinyMCE' })).toEqual(mutable);
    });

    it('editor null removes the editor configuration', async () => {
      const body = await putBodyAfterUpdate({ name: 'Body', editor: null }) as { contentTypeElements: Array<Record<string, unknown>> };
      expect(body.contentTypeElements.find((el) => el.id === 3)!.contentTypeElementConfiguration).toBeUndefined();
    });

    it('an unknown editor lists the valid editors', async () => {
      await expect(resource.update(343, { updateFields: [{ name: 'Body', editor: 'Nope' }] }))
        .rejects.toThrow('Unknown editor "Nope". Valid options: "Standard Textarea", "TinyMCE"');
    });

    it('useAsFilename produces the same request body as the mutable change', async () => {
      const mutable = await putBodyAfterMutableChange((f) => { f['Slug'].useAsFilename = true; });
      const body = await putBodyAfterUpdate({ name: 'Slug', useAsFilename: true });
      expect(body).toEqual(mutable);
      expect((body as { elementIdforFilename: number }).elementIdforFilename).toBe(2);
    });

    it('minRepeats and maxRepeats produce the same request body as the mutable change', async () => {
      const mutable = await putBodyAfterMutableChange((f) => {
        f['Slides'].config!.minRepeats = 1;
        f['Slides'].config!.maxRepeats = 10;
      });
      expect(await putBodyAfterUpdate({ name: 'Slides', minRepeats: 1, maxRepeats: 10 })).toEqual(mutable);
    });

    it('a single repeat limit leaves the other limit unchanged', async () => {
      const body = await putBodyAfterUpdate({ name: 'Slides', maxRepeats: 10 }) as { contentTypeElements: Array<{ id: number; contentTypeElementConfiguration: Record<string, unknown> }> };
      const config = body.contentTypeElements.find((el) => el.id === 4)!.contentTypeElementConfiguration;
      expect(config.minRepeats).toBe(2);
      expect(config.maxRepeats).toBe(10);
    });

    it.each([
      ['editor on a non-HTML field', { name: 'Slug', editor: 'TinyMCE' }, 'Field "Slug" is type "Plain Text" — editor is only valid for HTML elements'],
      ['editor null on a non-HTML field', { name: 'Slug', editor: null }, 'Field "Slug" is type "Plain Text" — editor is only valid for HTML elements'],
      ['useAsFilename on a non-Plain Text field', { name: 'Body', useAsFilename: true }, 'Only Plain Text elements can be used as filename. "Body" is type "HTML"'],
      ['minRepeats on a non-Repeater field', { name: 'Slug', minRepeats: 1 }, 'Field "Slug" is type "Plain Text" — minRepeats and maxRepeats are only valid for Repeater elements'],
      ['maxRepeats on a non-Repeater field', { name: 'Body', maxRepeats: 5 }, 'Field "Body" is type "HTML" — minRepeats and maxRepeats are only valid for Repeater elements'],
    ])('%s throws naming the field and sends no PUT', async (_label, change, message) => {
      await expect(resource.update(343, { updateFields: [change as never] })).rejects.toThrow(message);
      expect(requestedMethods()).not.toContain('PUT');
    });

    it('an unsupported key in an updateFields entry throws before any request', async () => {
      await expect(resource.update(343, { updateFields: [{ name: 'Body', colour: 'red' } as never] })).rejects.toThrow(/colour/);
      expect(http.request).not.toHaveBeenCalled();
    });
  });
  const ctWithElements = () => ({
    ...fullContentType,
    contentTypeElements: [
      { id: 1, contentTypeID: 343, name: 'Name', description: 'The name', type: 1, maxSize: 80, compulsory: true, listId: 0, sequence: 1, alias: 'Name', shown: true, conditionalShown: true, binary: false },
      { id: 20, contentTypeID: 343, name: 'Repeater', description: '', type: 19, maxSize: 80, compulsory: false, listId: 0, sequence: 2, alias: 'Repeater', shown: true, conditionalShown: true, binary: false,
        contentTypeElementConfiguration: { contentTypeId: 67, layout: 'text/html', minRepeats: 2, maxRepeats: 50 } },
    ],
  });

  it('ContentType.save() syncs field property changes to raw elements', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.method === 'GET' && opts.path === '/contenttype/343') return ctWithElements();
      if (opts.method === 'PUT' && opts.path === '/contenttype/343') return undefined;
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });

    const ct = await resource.get(343);

    ct.fields['Name'].name = 'Renamed Element';
    ct.fields['Name'].description = 'New desc';
    ct.fields['Name'].maxSize = 200;
    ct.fields['Name'].required = false;
    ct.fields['Name'].shown = false;

    ct.fields['Repeater'].config!.minRepeats = 1;
    ct.fields['Repeater'].config!.maxRepeats = 100;

    await ct.save({ wait: false });

    const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
    );
    const body = putCall![0] as { body: { contentTypeElements: Array<Record<string, unknown>> } };
    const els = body.body.contentTypeElements;

    expect(els[0].alias).toBe('Renamed Element');
    expect(els[0].description).toBe('New desc');
    expect(els[0].maxSize).toBe(200);
    expect(els[0].compulsory).toBe(false);
    expect(els[0].shown).toBe(false);

    const repeaterCfg = els[1].contentTypeElementConfiguration as Record<string, unknown>;
    expect(repeaterCfg.minRepeats).toBe(1);
    expect(repeaterCfg.maxRepeats).toBe(100);
    expect(repeaterCfg.contentTypeId).toBe(67);
    expect(repeaterCfg.layout).toBe('text/html');
  });

  it('ContentType.save() does not write repeater config to non-Repeater elements with contentTypeElementConfiguration', async () => {
    const ctWithHtmlConfig = {
      ...fullContentType,
      contentTypeElements: [
        { id: 1, contentTypeID: 343, name: 'Name', description: '', type: 1, maxSize: 80, compulsory: true, listId: 0, sequence: 1, alias: 'Name', shown: true },
        { id: 2, contentTypeID: 343, name: 'Body', description: '', type: 3, maxSize: 5000, compulsory: false, listId: 0, sequence: 2, alias: 'Body', shown: true,
          contentTypeElementConfiguration: { editorType: 'markdown' } },
      ],
    };
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.method === 'GET' && opts.path === '/contenttype/343') return ctWithHtmlConfig;
      if (opts.method === 'PUT' && opts.path === '/contenttype/343') return undefined;
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });

    const ct = await resource.get(343);

    expect(ct.fields['Body'].config).toBeUndefined();

    ct.fields['Body'].description = 'Updated body';
    await ct.save({ wait: false });

    const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
    );
    const body = putCall![0] as { body: { contentTypeElements: Array<Record<string, unknown>> } };
    const bodyEl = body.body.contentTypeElements.find((el) => el.name === 'Body');

    expect(bodyEl!.contentTypeElementConfiguration).toEqual({ editorType: 'markdown' });
  });

  it('ContentType.removeField() removes element from fields and raw data on save', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.method === 'GET' && opts.path === '/contenttype/343') return ctWithElements();
      if (opts.method === 'PUT' && opts.path === '/contenttype/343') return undefined;
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });

    const ct = await resource.get(343);
    expect(ct.fields['Name']).toBeDefined();

    ct.removeField('Name');
    expect(ct.fields['Name']).toBeUndefined();

    await ct.save({ wait: false });

    const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
    );
    const body = putCall![0] as { body: { contentTypeElements: Array<Record<string, unknown>> } };
    const names = body.body.contentTypeElements.map((el) => el.name);
    expect(names).not.toContain('Name');
    expect(names).toContain('Repeater');
  });

  it('ContentType.removeField() throws for unknown field', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path === '/contenttype/343') return ctWithElements();
      throw new Error(`Unexpected: ${opts.path}`);
    });

    const ct = await resource.get(343);
    expect(() => ct.removeField('NonExistent')).toThrow('not found');
  });

  describe('system content type element protection', () => {
    /** A system content type (type 30) with two elements that can be removed or renamed. */
    const systemCt = (id: number) => ({
      id, name: 'System CT', alias: 'System CT', description: '', type: 30,
      minAuthLevel: 2, workflow: 0, enableDirectEdit: true, sharedGroups: [],
      contentTypeElements: [
        { id: 1, contentTypeID: id, name: 'Name', description: '', type: 1, maxSize: 80, compulsory: true, listId: 0, sequence: 1, alias: 'Name', shown: true },
        { id: 2, contentTypeID: id, name: 'Title', description: '', type: 1, maxSize: 200, compulsory: false, listId: 0, sequence: 2, alias: 'Title', shown: true },
      ],
    });

    const SECTION_META_CONFIG = { name: 'hierarchy.metaDataContentType', type: 'contentType', value: '75' };

    it('blocks removing an element from a system content type', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/htmlEditor') return HTML_EDITORS;
        if (opts.method === 'GET' && opts.path === '/contenttype/900') return systemCt(900);
        if (opts.path === '/config/hierarchy.metaDataContentType') return SECTION_META_CONFIG;
        if (opts.path === '/userSearch/credentials') return { userExtensibleObjectID: 420 };
        if (opts.method === 'PUT' && opts.path === '/contenttype/900') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const ct = await resource.get(900);
      ct.removeField('Title');
      await expect(ct.save()).rejects.toThrow(/system content type/i);
    });

    it('does not send a PUT when a system content type removal is blocked', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/htmlEditor') return HTML_EDITORS;
        if (opts.method === 'GET' && opts.path === '/contenttype/900') return systemCt(900);
        if (opts.path === '/config/hierarchy.metaDataContentType') return SECTION_META_CONFIG;
        if (opts.path === '/userSearch/credentials') return { userExtensibleObjectID: 420 };
        if (opts.method === 'PUT' && opts.path === '/contenttype/900') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const ct = await resource.get(900);
      ct.removeField('Title');
      await expect(ct.save()).rejects.toThrow();

      const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
      );
      expect(putCall).toBeUndefined();
    });

    it('blocks removing via update({ removeFields }) on a system content type', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/htmlEditor') return HTML_EDITORS;
        if (opts.method === 'GET' && opts.path === '/contenttype/900') return systemCt(900);
        if (opts.path === '/config/hierarchy.metaDataContentType') return SECTION_META_CONFIG;
        if (opts.path === '/userSearch/credentials') return { userExtensibleObjectID: 420 };
        if (opts.method === 'PUT' && opts.path === '/contenttype/900') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await expect(resource.update(900, { removeFields: ['Title'] })).rejects.toThrow(/system content type/i);
    });

    it('blocks renaming an element on a system content type', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/htmlEditor') return HTML_EDITORS;
        if (opts.method === 'GET' && opts.path === '/contenttype/900') return systemCt(900);
        if (opts.path === '/config/hierarchy.metaDataContentType') return SECTION_META_CONFIG;
        if (opts.path === '/userSearch/credentials') return { userExtensibleObjectID: 420 };
        if (opts.method === 'PUT' && opts.path === '/contenttype/900') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const ct = await resource.get(900);
      ct.fields['Title'].name = 'Headline';
      await expect(ct.save()).rejects.toThrow(/rename.*system content type/i);
    });

    it('allows adding an element to a system content type', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/htmlEditor') return HTML_EDITORS;
        if (opts.method === 'GET' && opts.path === '/contenttype/900') return systemCt(900);
        if (opts.method === 'PUT' && opts.path === '/contenttype/900') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const ct = await resource.get(900);
      await ct.addField({ name: 'Extra', type: 'Plain Text', maxSize: 100 });
      await ct.save({ wait: false });

      const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
      );
      expect(putCall).toBeDefined();
      const body = putCall![0] as { body: { contentTypeElements: Array<Record<string, unknown>> } };
      expect(body.body.contentTypeElements.map((el) => el.name)).toContain('Extra');
    });

    it('allows changing maxSize and description on a system content type', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/htmlEditor') return HTML_EDITORS;
        if (opts.method === 'GET' && opts.path === '/contenttype/900') return systemCt(900);
        if (opts.method === 'PUT' && opts.path === '/contenttype/900') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const ct = await resource.get(900);
      ct.description = 'Updated content type description';
      ct.fields['Title'].maxSize = 500;
      ct.fields['Title'].description = 'Updated element description';
      await ct.save({ wait: false });

      const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
      );
      expect(putCall).toBeDefined();
      const body = putCall![0] as { body: { description: string; contentTypeElements: Array<Record<string, unknown>> } };
      expect(body.body.description).toBe('Updated content type description');
      const titleEl = body.body.contentTypeElements.find((el) => el.alias === 'Title');
      expect(titleEl!.maxSize).toBe(500);
      expect(titleEl!.description).toBe('Updated element description');
    });

    it('allows removing an element from the exempt Section Meta Data content type', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/htmlEditor') return HTML_EDITORS;
        if (opts.method === 'GET' && opts.path === '/contenttype/75') return systemCt(75);
        if (opts.path === '/config/hierarchy.metaDataContentType') return SECTION_META_CONFIG;
        if (opts.path === '/userSearch/credentials') return { userExtensibleObjectID: 420 };
        if (opts.method === 'PUT' && opts.path === '/contenttype/75') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const ct = await resource.get(75);
      ct.removeField('Title');
      await ct.save({ wait: false });

      const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
      );
      expect(putCall).toBeDefined();
      const body = putCall![0] as { body: { contentTypeElements: Array<Record<string, unknown>> } };
      expect(body.body.contentTypeElements.map((el) => el.name)).not.toContain('Title');
    });

    it('allows renaming an element on the exempt Extended User content type', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/htmlEditor') return HTML_EDITORS;
        if (opts.method === 'GET' && opts.path === '/contenttype/420') return systemCt(420);
        if (opts.path === '/config/hierarchy.metaDataContentType') return SECTION_META_CONFIG;
        if (opts.path === '/userSearch/credentials') return { userExtensibleObjectID: 420 };
        if (opts.method === 'PUT' && opts.path === '/contenttype/420') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const ct = await resource.get(420);
      ct.fields['Title'].name = 'Headline';
      await ct.save({ wait: false });

      const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
      );
      expect(putCall).toBeDefined();
      const body = putCall![0] as { body: { contentTypeElements: Array<Record<string, unknown>> } };
      const renamed = body.body.contentTypeElements.find((el) => el.id === 2);
      expect(renamed!.alias).toBe('Headline');
    });

    it('blocks removal when Extended User content type is not configured (userExtensibleObjectID missing)', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/htmlEditor') return HTML_EDITORS;
        if (opts.method === 'GET' && opts.path === '/contenttype/900') return systemCt(900);
        if (opts.path === '/config/hierarchy.metaDataContentType') return SECTION_META_CONFIG;
        if (opts.path === '/userSearch/credentials') return {};
        if (opts.method === 'PUT' && opts.path === '/contenttype/900') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const ct = await resource.get(900);
      ct.removeField('Title');
      await expect(ct.save()).rejects.toThrow(/system content type/i);
    });

    it('treats a negative or zero userExtensibleObjectID as not configured', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/htmlEditor') return HTML_EDITORS;
        if (opts.method === 'GET' && opts.path === '/contenttype/900') return systemCt(900);
        if (opts.path === '/config/hierarchy.metaDataContentType') return SECTION_META_CONFIG;
        if (opts.path === '/userSearch/credentials') return { userExtensibleObjectID: -1 };
        if (opts.method === 'PUT' && opts.path === '/contenttype/900') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const ct = await resource.get(900);
      ct.removeField('Title');
      await expect(ct.save()).rejects.toThrow(/system content type/i);
    });

    it('allows removal on a regular (non-system) content type without extra lookups', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/htmlEditor') return HTML_EDITORS;
        if (opts.method === 'GET' && opts.path === '/contenttype/901') return { ...systemCt(901), id: 901, type: 10 };
        if (opts.method === 'PUT' && opts.path === '/contenttype/901') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const ct = await resource.get(901);
      ct.removeField('Title');
      await ct.save({ wait: false });

      const configCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { path: string }).path === '/config/hierarchy.metaDataContentType',
      );
      const credsCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { path: string }).path === '/userSearch/credentials',
      );
      expect(configCall).toBeUndefined();
      expect(credsCall).toBeUndefined();
    });

    it('blocks renaming an element on a system content type via update(updateFields.newName) and sends no PUT', async () => {
      const calls: Array<{ method: string; path: string }> = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        calls.push(opts);
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/htmlEditor') return HTML_EDITORS;
        if (opts.method === 'GET' && opts.path === '/contenttype/900') return systemCt(900);
        if (opts.path === '/config/hierarchy.metaDataContentType') return SECTION_META_CONFIG;
        if (opts.path === '/userSearch/credentials') return { userExtensibleObjectID: 420 };
        if (opts.method === 'PUT' && opts.path === '/contenttype/900') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await expect(
        resource.update(900, { updateFields: [{ name: 'Title', newName: 'Headline' }] }),
      ).rejects.toThrow(/rename.*system content type/i);

      expect(calls.find((c) => c.method === 'PUT')).toBeUndefined();
    });

    it('allows renaming an element via update(updateFields.newName) on the exempt Section Meta Data type', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/htmlEditor') return HTML_EDITORS;
        if (opts.method === 'GET' && opts.path === '/contenttype/75') return systemCt(75);
        if (opts.path === '/config/hierarchy.metaDataContentType') return SECTION_META_CONFIG;
        if (opts.path === '/userSearch/credentials') return { userExtensibleObjectID: 420 };
        if (opts.method === 'PUT' && opts.path === '/contenttype/75') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const ct = await resource.update(75, { updateFields: [{ name: 'Title', newName: 'Headline' }] }, { wait: false });

      expect(ct.fields['Headline']).toBeDefined();
    });
  });

  it('ContentType.addField() adds a new field and includes it on save', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.method === 'GET' && opts.path === '/contenttype/343') return ctWithElements();
      if (opts.method === 'PUT' && opts.path === '/contenttype/343') return undefined;
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });

    const ct = await resource.get(343);
    const fieldCountBefore = Object.keys(ct.fields).length;

    await ct.addField({ name: 'Summary', type: 'Plain Text', maxSize: 200, required: true });

    expect(Object.keys(ct.fields)).toHaveLength(fieldCountBefore + 1);
    expect(ct.fields['Summary']).toBeDefined();
    expect(ct.fields['Summary'].type).toBe('Plain Text');
    expect(ct.fields['Summary'].maxSize).toBe(200);
    expect(ct.fields['Summary'].required).toBe(true);

    await ct.save({ wait: false });

    const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
    );
    const body = putCall![0] as { body: { contentTypeElements: Array<Record<string, unknown>> } };
    const names = body.body.contentTypeElements.map((el) => el.name);
    expect(names).toContain('Summary');
  });

  it('ContentType.addField() throws for empty name', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path === '/contenttype/343') return ctWithElements();
      throw new Error(`Unexpected: ${opts.path}`);
    });

    const ct = await resource.get(343);
    await expect(ct.addField({ name: '', type: 'Plain Text' })).rejects.toThrow('name is required');
  });

  it('ContentType.addField() throws for empty type', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path === '/contenttype/343') return ctWithElements();
      throw new Error(`Unexpected: ${opts.path}`);
    });

    const ct = await resource.get(343);
    await expect(ct.addField({ name: 'Test', type: '' })).rejects.toThrow('type is required');
  });

  it('ContentType.addField() throws for duplicate field name', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path === '/contenttype/343') return ctWithElements();
      throw new Error(`Unexpected: ${opts.path}`);
    });

    const ct = await resource.get(343);
    await expect(ct.addField({ name: 'Name', type: 'Plain Text' })).rejects.toThrow('already exists');
  });

  it('ContentType.addField() throws for unknown element type', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path === '/contenttype/343') return ctWithElements();
      throw new Error(`Unexpected: ${opts.path}`);
    });

    const ct = await resource.get(343);
    await expect(ct.addField({ name: 'Test', type: 'Nonexistent Type' })).rejects.toThrow('Unknown element type');
  });

  it('ContentType.addField() throws if list-based type has no listId', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path === '/contenttype/343') return ctWithElements();
      throw new Error(`Unexpected: ${opts.path}`);
    });

    const ct = await resource.get(343);
    await expect(ct.addField({ name: 'Category', type: 'Select Box' })).rejects.toThrow('requires a listId');
  });

  it('ContentType.addField() accepts list-based type with listId', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path === '/contenttype/343') return ctWithElements();
      throw new Error(`Unexpected: ${opts.path}`);
    });

    const ct = await resource.get(343);
    await ct.addField({ name: 'Category', type: 'Select Box', listId: 71 });

    expect(ct.fields['Category']).toBeDefined();
    expect(ct.fields['Category'].listId).toBe(71);
  });

  it('contentTypes.create() sends POST with elements and returns ContentType', async () => {
    const createdResponse = {
      id: 412, name: 'New CT', alias: 'New CT', description: 'Test',
      minAuthLevel: 2, workflow: 0, enableDirectEdit: true, sharedGroups: [],
      contentTypeElements: [
        { id: 1, name: 'Name', alias: 'Name', type: 1, maxSize: 80, compulsory: true, sequence: 1 },
        { id: 2, name: 'Body', alias: 'Body', type: 3, maxSize: 500, compulsory: true, sequence: 2 },
      ],
    };
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.method === 'GET' && opts.path === '/contenttype?excludeElements=true') return [];
      if (opts.method === 'POST' && opts.path === '/contenttype') return createdResponse;
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });

    const ct = await resource.create({
      name: 'New CT',
      description: 'Test',
      elements: [
        { name: 'Body', type: 'HTML', maxSize: 500, required: true },
      ],
    }, { wait: false });

    expect(ct.id).toBe(412);
    expect(ct.name).toBe('New CT');
    expect(ct.fields['Body']).toBeDefined();

    const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => (c[0] as { method: string }).method === 'POST',
    );
    const body = (postCall![0] as { body: { contentTypeElements: Array<Record<string, unknown>> } }).body;
    expect(body.contentTypeElements).toHaveLength(2);
    expect(body.contentTypeElements[0].name).toBe('Name');
    expect(body.contentTypeElements[1].name).toBe('Body');
  });

  it('contentTypes.create() throws if name is empty', async () => {
    await expect(resource.create({ name: '', elements: [{ name: 'X', type: 'Plain Text' }] }))
      .rejects.toThrow('name is required');
  });

  it('contentTypes.create() throws if no elements', async () => {
    await expect(resource.create({ name: 'Test', elements: [] }))
      .rejects.toThrow('at least one element');
  });

  it('contentTypes.create() throws for unknown element type', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path === '/contenttype?excludeElements=true') return [];
      throw new Error(`Unexpected: ${opts.path}`);
    });

    await expect(resource.create({ name: 'Test', elements: [{ name: 'X', type: 'FakeType' }] }))
      .rejects.toThrow('Unknown element type');
  });

  it('contentTypes.create() throws if list-based type has no listId', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path === '/contenttype?excludeElements=true') return [];
      throw new Error(`Unexpected: ${opts.path}`);
    });

    await expect(resource.create({ name: 'Test', elements: [{ name: 'Category', type: 'Select Box' }] }))
      .rejects.toThrow('requires a listId');
  });

  it('contentTypes.create() accepts list-based type with listId', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.method === 'GET' && opts.path === '/contenttype?excludeElements=true') return [];
      if (opts.method === 'POST' && opts.path === '/contenttype') return {
        id: 501, name: 'Test', alias: 'Test', contentTypeElements: [],
      };
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });

    await resource.create({ name: 'Test', elements: [{ name: 'Category', type: 'Select Box', listId: 71 }] }, { wait: false });

    const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => (c[0] as { method: string }).method === 'POST',
    );
    const body = postCall![0] as { body: { contentTypeElements: Array<{ listId: string }> } };
    expect(body.body.contentTypeElements[1].listId).toBe('71');
  });

  it('contentTypes.create() defaults elementIdforFilename to Name element', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.method === 'GET' && opts.path === '/contenttype?excludeElements=true') return [];
      if (opts.method === 'POST' && opts.path === '/contenttype') return {
        id: 500, name: 'Test', alias: 'Test', contentTypeElements: [],
      };
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });

    await resource.create({ name: 'Test', elements: [{ name: 'Body', type: 'HTML' }] }, { wait: false });

    const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => (c[0] as { method: string }).method === 'POST',
    );
    const body = (postCall![0] as { body: { elementIdforFilename: number } }).body;
    expect(body.elementIdforFilename).toBe(1);
  });

  it('contentTypes.create() sets elementIdforFilename for useAsFilename element', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.method === 'GET' && opts.path === '/contenttype?excludeElements=true') return [];
      if (opts.method === 'POST' && opts.path === '/contenttype') return {
        id: 500, name: 'Test', alias: 'Test', contentTypeElements: [],
      };
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });

    await resource.create({
      name: 'Test',
      elements: [{ name: 'Slug', type: 'Plain Text', useAsFilename: true }],
    }, { wait: false });

    const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => (c[0] as { method: string }).method === 'POST',
    );
    const body = (postCall![0] as { body: { elementIdforFilename: number; contentTypeElements: Array<{ id: number; name: string }> } }).body;
    const slugEl = body.contentTypeElements.find((el) => el.name === 'Slug');
    expect(body.elementIdforFilename).toBe(slugEl!.id);
  });

  it('contentTypes.create() throws if multiple elements have useAsFilename', async () => {
    await expect(resource.create({
      name: 'Test',
      elements: [
        { name: 'A', type: 'Plain Text', useAsFilename: true },
        { name: 'B', type: 'Plain Text', useAsFilename: true },
      ],
    })).rejects.toThrow('Only one element');
  });

  it('contentTypes.create() throws if non-Plain Text element has useAsFilename', async () => {
    await expect(resource.create({
      name: 'Test',
      elements: [{ name: 'Body', type: 'HTML', useAsFilename: true }],
    })).rejects.toThrow('Only Plain Text');
  });

  it('ContentType.save() updates elementIdforFilename when useAsFilename is changed', async () => {
    const ctWithFilename = {
      ...fullContentType,
      elementIdforFilename: 1,
      contentTypeElements: [
        { id: 1, contentTypeID: 343, name: 'Name', type: 1, maxSize: 80, compulsory: true, listId: 0, sequence: 1, alias: 'Name', shown: true },
        { id: 2, contentTypeID: 343, name: 'Slug', type: 1, maxSize: 200, compulsory: false, listId: 0, sequence: 2, alias: 'Slug', shown: true },
      ],
    };
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.method === 'GET' && opts.path === '/contenttype/343') return ctWithFilename;
      if (opts.method === 'PUT' && opts.path === '/contenttype/343') return undefined;
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });

    const ct = await resource.get(343);
    expect(ct.fields['Name'].useAsFilename).toBe(true);
    expect(ct.fields['Slug'].useAsFilename).toBe(false);

    ct.fields['Slug'].useAsFilename = true;
    await ct.save({ wait: false });

    expect(ct.fields['Name'].useAsFilename).toBe(false);
    expect(ct.fields['Slug'].useAsFilename).toBe(true);

    const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
    );
    const body = putCall![0] as { body: { elementIdforFilename: number } };
    expect(body.body.elementIdforFilename).toBe(2);
  });

  it('ContentType.save() throws if non-Plain Text element has useAsFilename', async () => {
    const ctMixed = {
      ...fullContentType,
      elementIdforFilename: 1,
      contentTypeElements: [
        { id: 1, contentTypeID: 343, name: 'Name', type: 1, maxSize: 80, compulsory: true, listId: 0, sequence: 1, alias: 'Name', shown: true },
        { id: 3, contentTypeID: 343, name: 'HTML', type: 3, maxSize: 80, compulsory: false, listId: 0, sequence: 2, alias: 'HTML', shown: true },
      ],
    };
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path === '/contenttype/343') return ctMixed;
      throw new Error(`Unexpected: ${opts.path}`);
    });

    const ct = await resource.get(343);
    ct.fields['Name'].useAsFilename = false;
    ct.fields['HTML'].useAsFilename = true;
    await expect(ct.save()).rejects.toThrow('Only Plain Text');
  });

  it('ContentType.addField() adds a repeater field with config', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.method === 'GET' && opts.path === '/layout/contenttype/99/en') return [{ id: 1, name: 'text/slides' }];
      if (opts.method === 'GET' && opts.path === '/contenttype/343') return ctWithElements();
      if (opts.method === 'PUT' && opts.path === '/contenttype/343') return undefined;
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });

    const ct = await resource.get(343);
    await ct.addField({
      name: 'Slides',
      type: 'Repeater',
      repeater: { contentTypeId: 99, layout: 'text/slides', minRepeats: 1, maxRepeats: 10 },
    });

    expect(ct.fields['Slides']).toBeDefined();
    expect(ct.fields['Slides'].type).toBe('Repeater');
    expect(ct.fields['Slides'].config).toEqual({
      contentTypeId: 99,
      contentTypeName: '',
      contentTypeDescription: '',
      layout: 'text/slides',
      minRepeats: 1,
      maxRepeats: 10,
    });

    await ct.save({ wait: false });

    const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
    );
    const body = putCall![0] as { body: { contentTypeElements: Array<Record<string, unknown>> } };
    const repeaterEl = body.body.contentTypeElements.find((el) => el.name === 'Slides');
    expect(repeaterEl).toBeDefined();
    expect(repeaterEl!.contentTypeElementConfiguration).toEqual({
      contentTypeId: 99,
      layout: 'text/slides',
      minRepeats: 1,
      maxRepeats: 10,
      maxRepeatsLimit: 10,
    });
  });

  it('ContentType.addField() uses defaults for optional repeater min and max repeats', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path === '/layout/contenttype/55/en') return [{ id: 1, name: 'text/rows' }];
      if (opts.path === '/contenttype/343') return ctWithElements();
      throw new Error(`Unexpected: ${opts.path}`);
    });

    const ct = await resource.get(343);
    await ct.addField({
      name: 'Items',
      type: 'Repeater',
      repeater: { contentTypeId: 55, layout: 'text/rows' },
    });

    expect(ct.fields['Items'].config).toEqual({
      contentTypeId: 55,
      contentTypeName: '',
      contentTypeDescription: '',
      layout: 'text/rows',
      minRepeats: 0,
      maxRepeats: 100,
    });
  });

  it('ContentType.addField() throws if Repeater type has no repeater config', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path === '/contenttype/343') return ctWithElements();
      throw new Error(`Unexpected: ${opts.path}`);
    });

    const ct = await resource.get(343);
    await expect(ct.addField({ name: 'Items', type: 'Repeater' })).rejects.toThrow('requires a repeater configuration');
  });

  it('ContentType.addField() throws if non-Repeater type has repeater config', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path === '/contenttype/343') return ctWithElements();
      throw new Error(`Unexpected: ${opts.path}`);
    });

    const ct = await resource.get(343);
    await expect(ct.addField({
      name: 'Title',
      type: 'Plain Text',
      repeater: { contentTypeId: 99 },
    } as Parameters<typeof ct.addField>[0])).rejects.toThrow('only valid for Repeater elements');
  });

  it('contentTypes.create() includes contentTypeElementConfiguration for Repeater elements', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.method === 'GET' && opts.path === '/layout/contenttype/77/en') return [{ id: 1, name: 'text/item' }];
      if (opts.method === 'GET' && opts.path === '/contenttype?excludeElements=true') return [];
      if (opts.method === 'POST' && opts.path === '/contenttype') return {
        id: 600, name: 'With Repeater', alias: 'With Repeater',
        contentTypeElements: [
          { id: 1, name: 'Name', alias: 'Name', type: 1, sequence: 1 },
          { id: 2, name: 'Items', alias: 'Items', type: 19, sequence: 2,
            contentTypeElementConfiguration: { contentTypeId: 77, layout: 'text/item', minRepeats: 2, maxRepeats: 20 } },
        ],
      };
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });

    const ct = await resource.create({
      name: 'With Repeater',
      elements: [
        { name: 'Items', type: 'Repeater', repeater: { contentTypeId: 77, layout: 'text/item', minRepeats: 2, maxRepeats: 20 } },
      ],
    }, { wait: false });

    expect(ct.id).toBe(600);

    const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => (c[0] as { method: string }).method === 'POST',
    );
    const body = (postCall![0] as { body: { contentTypeElements: Array<Record<string, unknown>> } }).body;
    const repeaterEl = body.contentTypeElements.find((el) => el.name === 'Items');
    expect(repeaterEl).toBeDefined();
    expect(repeaterEl!.contentTypeElementConfiguration).toEqual({
      contentTypeId: 77,
      layout: 'text/item',
      minRepeats: 2,
      maxRepeats: 20,
      maxRepeatsLimit: 20,
    });
  });

  it('contentTypes.create() uses defaults for optional repeater min and max repeats', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.method === 'GET' && opts.path === '/layout/contenttype/44/en') return [{ id: 1, name: 'text/rows' }];
      if (opts.method === 'GET' && opts.path === '/contenttype?excludeElements=true') return [];
      if (opts.method === 'POST' && opts.path === '/contenttype') return {
        id: 601, name: 'Test', alias: 'Test', contentTypeElements: [],
      };
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });

    await resource.create({
      name: 'Test',
      elements: [
        { name: 'Rows', type: 'Repeater', repeater: { contentTypeId: 44, layout: 'text/rows' } },
      ],
    }, { wait: false });

    const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => (c[0] as { method: string }).method === 'POST',
    );
    const body = (postCall![0] as { body: { contentTypeElements: Array<Record<string, unknown>> } }).body;
    const repeaterEl = body.contentTypeElements.find((el) => el.name === 'Rows');
    expect(repeaterEl!.contentTypeElementConfiguration).toEqual({
      contentTypeId: 44,
      layout: 'text/rows',
      minRepeats: 0,
      maxRepeats: 100,
      maxRepeatsLimit: 100,
    });
  });

  it('contentTypes.create() throws if Repeater element has no repeater config', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path === '/contenttype?excludeElements=true') return [];
      throw new Error(`Unexpected: ${opts.path}`);
    });

    await expect(resource.create({
      name: 'Test',
      elements: [{ name: 'Items', type: 'Repeater' }],
    })).rejects.toThrow('requires a repeater configuration');
  });

  it('contentTypes.create() throws if non-Repeater element has repeater config', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path === '/contenttype?excludeElements=true') return [];
      throw new Error(`Unexpected: ${opts.path}`);
    });

    await expect(resource.create({
      name: 'Test',
      elements: [{ name: 'Title', type: 'Plain Text', repeater: { contentTypeId: 99, layout: 'text/item' } }],
    })).rejects.toThrow('only valid for Repeater elements');
  });

  describe('cache invalidation on writes', () => {
    const regularCt = {
      id: 343, name: 'Test', alias: 'Test', description: '', type: 10,
      minAuthLevel: 2, workflow: 0, enableDirectEdit: true, sharedGroups: [],
      contentTypeElements: [
        { id: 1, name: 'Name', type: 1, maxSize: 80, compulsory: true, listId: 0, sequence: 1, alias: 'Name', shown: true },
      ],
    };

    it('bumps the cache epoch after update()', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/htmlEditor') return HTML_EDITORS;
        if (opts.method === 'GET' && opts.path === '/contenttype/343') return regularCt;
        if (opts.method === 'PUT' && opts.path === '/contenttype/343') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const before = getCacheEpoch();
      await resource.update(343, { description: 'changed' });
      expect(getCacheEpoch()).toBeGreaterThan(before);
    });

    it('bumps the cache epoch after delete()', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/contenttype/44') return { id: 44, name: 'Article', alias: 'Article', type: 10, contentTypeElements: [] };
        if (opts.method === 'DELETE' && opts.path === '/contenttype/44') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const before = getCacheEpoch();
      await resource.delete(44);
      expect(getCacheEpoch()).toBeGreaterThan(before);
    });

    it('does NOT bump the cache epoch when a delete is blocked (system content type)', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/contenttype/900') return { id: 900, name: 'System', alias: 'System', type: 30, contentTypeElements: [] };
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const before = getCacheEpoch();
      await expect(resource.delete(900)).rejects.toThrow('system content type');
      expect(getCacheEpoch()).toBe(before);
    });

    it('bumps the cache epoch after create()', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/htmlEditor') return HTML_EDITORS;
        if (opts.method === 'GET' && opts.path === '/contenttype?excludeElements=true') return [];
        if (opts.method === 'POST' && opts.path === '/contenttype') return {
          id: 500, name: 'New CT', alias: 'New CT', description: '', type: 10,
          contentTypeElements: [{ id: 1, name: 'Name', type: 1, alias: 'Name', sequence: 1 }],
        };
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const before = getCacheEpoch();
      await resource.create({ name: 'New CT', elements: [{ name: 'Title', type: 'Plain Text' }] }, { wait: false });
      expect(getCacheEpoch()).toBeGreaterThan(before);
    });
  });
  describe('name validation guards', () => {
    const fullCt = {
      id: 343, name: 'All elements', alias: 'All elements', description: 'Test CT',
      minAuthLevel: 2, workflow: 0, enableDirectEdit: true, sharedGroups: [],
      contentTypeElements: [],
    };

    it('layouts.create() with empty name rejects and sends no PUT to /layout/', async () => {
      const calls: Array<{ method: string; path: string }> = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        calls.push(opts);
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/htmlEditor') return HTML_EDITORS;
        if (opts.path === '/contenttype/343') return { id: 343, name: 'All', alias: 'all', contentTypeElements: [] };
        if (opts.path === '/config/contentType.layoutContentType') return { name: 'contentType.layoutContentType', type: 'contentType', value: '2' };
        if (opts.path === '/contenttype/2') return layoutContentType;
        if (opts.path === '/syntaxType') return LAYOUT_SYNTAX_TYPES;
        if (opts.path === '/publishProcessor/20') return LAYOUT_PROCESSORS;
        if (opts.path === '/fileExtension') return LAYOUT_EXTENSIONS;
        if (opts.path === '/layout/contenttype/343/en') return [];
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const ct = await resource.get(343);
      await expect(ct.layouts.create({ name: '', code: 'Hello' })).rejects.toThrow('Layout name is required');

      const putCall = calls.find((c) => c.method === 'PUT' && c.path.startsWith('/layout/'));
      expect(putCall).toBeUndefined();
    });

    it('layouts.update() with empty name rejects with "is required" and sends no PUT', async () => {
      const calls: Array<{ method: string; path: string }> = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        calls.push(opts);
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/htmlEditor') return HTML_EDITORS;
        if (opts.path === '/contenttype/343') return { id: 343, name: 'All', alias: 'all', contentTypeElements: [] };
        if (opts.path === '/config/contentType.layoutContentType') return { name: 'contentType.layoutContentType', type: 'contentType', value: '2' };
        if (opts.path === '/contenttype/2') return layoutContentType;
        if (opts.path === '/syntaxType') return LAYOUT_SYNTAX_TYPES;
        if (opts.path === '/publishProcessor/20') return LAYOUT_PROCESSORS;
        if (opts.path === '/fileExtension') return LAYOUT_EXTENSIONS;
        if (opts.path === '/layout/contenttype/343/en') return [{ id: 100, name: 'text/html', lastModified: 0 }];
        if (opts.method === 'GET' && opts.path === '/layout/100/en') return fullLayoutResponse;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const ct = await resource.get(343);
      await expect(ct.layouts.update('text/html', { name: '' })).rejects.toThrow('Layout name is required');

      const putCall = calls.find((c) => c.method === 'PUT' && c.path.startsWith('/layout/'));
      expect(putCall).toBeUndefined();
    });

    it('update(id, { name: "" }) rejects and sends no PUT', async () => {
      const calls: Array<{ method: string; path: string }> = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        calls.push(opts);
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/htmlEditor') return HTML_EDITORS;
        if (opts.method === 'GET' && opts.path === '/contenttype/343') return fullCt;
        if (opts.method === 'PUT' && opts.path === '/contenttype/343') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await expect(resource.update(343, { name: '' })).rejects.toThrow('Content type name is required');

      const putCall = calls.find((c) => c.method === 'PUT');
      expect(putCall).toBeUndefined();
    });

    it('get() then name = "" then save() rejects and sends no PUT', async () => {
      const calls: Array<{ method: string; path: string }> = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        calls.push(opts);
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/htmlEditor') return HTML_EDITORS;
        if (opts.method === 'GET' && opts.path === '/contenttype/343') return fullCt;
        if (opts.method === 'PUT' && opts.path === '/contenttype/343') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const ct = await resource.get(343);
      ct.name = '   ';
      await expect(ct.save()).rejects.toThrow('Content type name is required');

      const putCall = calls.find((c) => c.method === 'PUT');
      expect(putCall).toBeUndefined();
    });
  });

  describe('read-after-write settle', () => {
    /**
     * Builds a content type response with freshly cloned elements on every call, so the
     * in-place mutation `save()` makes to raw elements (for example `rawEl.alias = newName`)
     * cannot leak across mock reads.
     */
    const baseCt = (elements: Array<Record<string, unknown>>) => ({
      id: 343, name: 'Article', alias: 'Article', description: 'desc', type: 10,
      minAuthLevel: 2, workflow: 0, enableDirectEdit: true, sharedGroups: [],
      contentTypeElements: elements.map((el) => ({ ...el })),
    });

    const nameEl = { id: 1, contentTypeID: 343, name: 'Name', description: '', type: 1, maxSize: 80, compulsory: true, listId: 0, sequence: 1, alias: 'Name', shown: true };
    const exampleEl = { id: 2, contentTypeID: 343, name: 'Example', description: '', type: 1, maxSize: 80, compulsory: false, listId: 0, sequence: 2, alias: 'Example', shown: true };

    afterEach(() => {
      vi.useRealTimers();
    });

    it('addFields: polls GET until the new element is visible, then resolves', async () => {
      let confirmReads = 0;
      const getReads: number[] = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/htmlEditor') return HTML_EDITORS;
        if (opts.method === 'PUT' && opts.path === '/contenttype/343') return undefined;
        if (opts.method === 'GET' && opts.path === '/contenttype/343') {
          getReads.push(Date.now());
          if (getReads.length === 1) return baseCt([nameEl]);
          confirmReads++;
          return confirmReads >= 3 ? baseCt([nameEl, exampleEl]) : baseCt([nameEl]);
        }
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      vi.useFakeTimers();
      const promise = resource.update(343, { addFields: [{ name: 'Example', type: 'Plain Text', maxSize: 80 }] });

      await vi.runAllTimersAsync();

      const ct = await promise;
      expect(ct.fields['Example']).toBeDefined();
      expect(confirmReads).toBe(3);
    });

    it('wait:false skips the settle poll (single internal GET, no extra reads)', async () => {
      const getPaths: string[] = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/htmlEditor') return HTML_EDITORS;
        if (opts.method === 'PUT' && opts.path === '/contenttype/343') return undefined;
        if (opts.method === 'GET' && opts.path === '/contenttype/343') {
          getPaths.push(opts.path);
          return baseCt([nameEl]);
        }
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await resource.update(343, { addFields: [{ name: 'Example', type: 'Plain Text', maxSize: 80 }] }, { wait: false });

      expect(getPaths).toHaveLength(1);
    });

    it('resolves best-effort (no throw) if the change never becomes visible within waitTimeout', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const prevDebug = process.env.T4_DEBUG;
      process.env.T4_DEBUG = '1';

      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/htmlEditor') return HTML_EDITORS;
        if (opts.method === 'PUT' && opts.path === '/contenttype/343') return undefined;
        if (opts.method === 'GET' && opts.path === '/contenttype/343') return baseCt([nameEl]);
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      vi.useFakeTimers();
      const promise = resource.update(
        343,
        { addFields: [{ name: 'Example', type: 'Plain Text', maxSize: 80 }] },
        { waitTimeout: 300 },
      );

      await vi.runAllTimersAsync();

      const ct = await promise;
      expect(ct).toBeDefined();
      expect(warnSpy).toHaveBeenCalled();

      warnSpy.mockRestore();
      process.env.T4_DEBUG = prevDebug;
    });

    it('removeFields: polls until the removed element is gone', async () => {
      let confirmReads = 0;
      const getReads: number[] = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/htmlEditor') return HTML_EDITORS;
        if (opts.method === 'PUT' && opts.path === '/contenttype/343') return undefined;
        if (opts.method === 'GET' && opts.path === '/contenttype/343') {
          getReads.push(Date.now());
          if (getReads.length === 1) return baseCt([nameEl, exampleEl]);
          confirmReads++;
          return confirmReads >= 2 ? baseCt([nameEl]) : baseCt([nameEl, exampleEl]);
        }
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      vi.useFakeTimers();
      const promise = resource.update(343, { removeFields: ['Example'] });
      await vi.runAllTimersAsync();
      await promise;
      expect(confirmReads).toBe(2);
    });

    it('updateFields rename: polls until the new name is visible', async () => {
      let confirmReads = 0;
      const getReads: number[] = [];
      const renamedEl = { ...exampleEl, name: 'Headline', alias: 'Headline' };
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/htmlEditor') return HTML_EDITORS;
        if (opts.method === 'PUT' && opts.path === '/contenttype/343') return undefined;
        if (opts.method === 'GET' && opts.path === '/contenttype/343') {
          getReads.push(Date.now());
          if (getReads.length === 1) return baseCt([nameEl, exampleEl]);
          confirmReads++;
          return confirmReads >= 2 ? baseCt([nameEl, renamedEl]) : baseCt([nameEl, exampleEl]);
        }
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      vi.useFakeTimers();
      const promise = resource.update(343, { updateFields: [{ name: 'Example', newName: 'Headline' }] });
      await vi.runAllTimersAsync();
      await promise;
      expect(confirmReads).toBe(2);
    });

    it('create: polls GET /contenttype/{id} until the created type is readable', async () => {
      let confirmReads = 0;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/htmlEditor') return HTML_EDITORS;
        if (opts.method === 'GET' && opts.path === '/contenttype?excludeElements=true') return [];
        if (opts.method === 'POST' && opts.path === '/contenttype') {
          return baseCt([nameEl, exampleEl]);
        }
        if (opts.method === 'GET' && opts.path === '/contenttype/343') {
          confirmReads++;
          return confirmReads >= 2 ? baseCt([nameEl, exampleEl]) : { id: 343, contentTypeElements: [] };
        }
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      vi.useFakeTimers();
      const promise = resource.create({
        name: 'Article',
        elements: [{ name: 'Example', type: 'Plain Text', maxSize: 80 }],
      });
      await vi.runAllTimersAsync();
      const ct = await promise;
      expect(ct.id).toBe(343);
      expect(confirmReads).toBe(2);
    });

    it('create with wait:false does not poll', async () => {
      const getCalls: string[] = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/htmlEditor') return HTML_EDITORS;
        if (opts.method === 'GET' && opts.path === '/contenttype?excludeElements=true') return [];
        if (opts.method === 'POST' && opts.path === '/contenttype') return baseCt([nameEl, exampleEl]);
        if (opts.method === 'GET' && opts.path === '/contenttype/343') { getCalls.push(opts.path); return baseCt([nameEl, exampleEl]); }
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await resource.create(
        { name: 'Article', elements: [{ name: 'Example', type: 'Plain Text', maxSize: 80 }] },
        { wait: false },
      );
      expect(getCalls).toHaveLength(0);
    });

    it('ContentType.save({ wait: false }) skips the poll', async () => {
      const getPaths: string[] = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/htmlEditor') return HTML_EDITORS;
        if (opts.method === 'PUT' && opts.path === '/contenttype/343') return undefined;
        if (opts.method === 'GET' && opts.path === '/contenttype/343') { getPaths.push(opts.path); return baseCt([nameEl]); }
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const ct = await resource.get(343);
      ct.description = 'changed';
      await ct.save({ wait: false });
      expect(getPaths).toHaveLength(1);
    });
  });

  describe('type-based default maxSize', () => {
    /** Builds a POST /contenttype mock whose response echoes the request elements. */
    function mockCreate() {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: unknown }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/htmlEditor') return HTML_EDITORS;
        if (opts.method === 'GET' && opts.path === '/contenttype?excludeElements=true') return [];
        if (opts.method === 'POST' && opts.path === '/contenttype') {
          const reqElements = (opts.body as { contentTypeElements?: Array<Record<string, unknown>> }).contentTypeElements ?? [];
          return {
            id: 500, name: 'New CT', alias: 'New CT', description: '',
            contentTypeElements: reqElements.map((el, i) => ({
              id: i + 1, name: el.name, type: Number(el.type), alias: el.name, sequence: i + 1,
            })),
          };
        }
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });
    }

    function createdElements() {
      const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'POST',
      );
      const body = postCall![0] as { body: { contentTypeElements: Array<Record<string, unknown>> } };
      return body.body.contentTypeElements;
    }

    it('create() defaults Plain Text to 240, HTML to 5000, Image/File to 10000, other to 80', async () => {
      mockCreate();
      await resource.create({
        name: 'New CT',
        elements: [
          { name: 'Title', type: 'Plain Text' },
          { name: 'Body', type: 'HTML' },
          { name: 'Picture', type: 'Image' },
          { name: 'Attachment', type: 'File' },
          { name: 'Published', type: 'Date' },
        ],
      }, { wait: false });

      const els = createdElements();
      const byName = (n: string) => els.find((e) => e.name === n)!;
      expect(byName('Title').maxSize).toBe('240');
      expect(byName('Body').maxSize).toBe('5000');
      expect(byName('Picture').maxSize).toBe('10000');
      expect(byName('Attachment').maxSize).toBe('10000');
      expect(byName('Published').maxSize).toBe('80');
    });

    it('create() honours an explicit maxSize over the type default', async () => {
      mockCreate();
      await resource.create({
        name: 'New CT',
        elements: [{ name: 'Summary', type: 'Plain Text', maxSize: 500 }],
      }, { wait: false });
      expect(createdElements().find((e) => e.name === 'Summary')!.maxSize).toBe('500');
    });

    it('create() preserves an explicit maxSize of 0 (does not apply the default)', async () => {
      mockCreate();
      await resource.create({
        name: 'New CT',
        elements: [{ name: 'Zero', type: 'Plain Text', maxSize: 0 }],
      }, { wait: false });
      expect(createdElements().find((e) => e.name === 'Zero')!.maxSize).toBe('0');
    });

    it('create() keeps the injected system Name element at 80', async () => {
      mockCreate();
      await resource.create({
        name: 'New CT',
        elements: [{ name: 'Body', type: 'HTML' }],
      }, { wait: false });
      expect(createdElements().find((e) => e.name === 'Name')!.maxSize).toBe(80);
    });

    it('addField() defaults by type when maxSize is omitted', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/htmlEditor') return HTML_EDITORS;
        if (opts.method === 'GET' && opts.path === '/contenttype/343') return ctWithElements();
        if (opts.method === 'PUT' && opts.path === '/contenttype/343') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const ct = await resource.get(343);
      await ct.addField({ name: 'Body', type: 'HTML' });
      expect(ct.fields['Body'].maxSize).toBe(5000);

      await ct.addField({ name: 'Headline', type: 'Plain Text' });
      expect(ct.fields['Headline'].maxSize).toBe(240);

      await ct.addField({ name: 'Priority', type: 'Whole Number' });
      expect(ct.fields['Priority'].maxSize).toBe(80);
    });

    it('addField() honours an explicit maxSize (including 0)', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/htmlEditor') return HTML_EDITORS;
        if (opts.method === 'GET' && opts.path === '/contenttype/343') return ctWithElements();
        if (opts.method === 'PUT' && opts.path === '/contenttype/343') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const ct = await resource.get(343);
      await ct.addField({ name: 'Body', type: 'HTML', maxSize: 120 });
      expect(ct.fields['Body'].maxSize).toBe(120);

      await ct.addField({ name: 'Zero', type: 'Plain Text', maxSize: 0 });
      expect(ct.fields['Zero'].maxSize).toBe(0);
    });

    it('update({ addFields }) applies the type default when maxSize is omitted', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/htmlEditor') return HTML_EDITORS;
        if (opts.method === 'GET' && opts.path === '/contenttype/343') return fullContentType;
        if (opts.method === 'PUT' && opts.path === '/contenttype/343') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const ct = await resource.update(343, {
        addFields: [{ name: 'Body', type: 'HTML' }],
      });
      expect(ct.fields['Body'].maxSize).toBe(5000);
    });

    it('update({ updateFields }) does NOT apply a type default to an existing element', async () => {
      const ctForUpdate = () => ({
        ...fullContentType,
        contentTypeElements: [
          { id: 1, contentTypeID: 343, name: 'Name', description: '', type: 1, maxSize: 80, compulsory: true, listId: 0, sequence: 1, alias: 'Name', shown: true },
          { id: 2, contentTypeID: 343, name: 'Body', description: '', type: 3, maxSize: 123, compulsory: false, listId: 0, sequence: 2, alias: 'Body', shown: true },
        ],
      });
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/htmlEditor') return HTML_EDITORS;
        if (opts.method === 'GET' && opts.path === '/contenttype/343') return ctForUpdate();
        if (opts.method === 'PUT' && opts.path === '/contenttype/343') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const ct = await resource.update(343, {
        updateFields: [{ name: 'Body', required: true }],
      });

      const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
      );
      const body = putCall![0] as { body: { contentTypeElements: Array<Record<string, unknown>> } };
      const bodyEl = body.body.contentTypeElements.find((el) => el.name === 'Body');
      expect(bodyEl!.maxSize).toBe(123);
      expect(ct.fields['Body'].maxSize).toBe(123);
    });
  });
});

describe('ContentTypeResource length validation', () => {
  let http: HttpClient;
  let resource: ContentTypeResource;

  const CONTENT_TYPE_RULES = {
    name: [{ msgTemplate: 'notBlank', required: true }, { msgTemplate: 'maxLength', maxLength: 100 }],
    description: [{ msgTemplate: 'maxLength', maxLength: 200, required: false }],
  };
  const EMOJI_COUNT_EXCEEDING_LIMIT = 51;
  const UTF16_UNITS_PER_EMOJI = 2;
  const TEMPLATE_ELEMENT_RULES = {
    name: [{ msgTemplate: 'maxLength', maxLength: 50, required: false }],
    description: [{ msgTemplate: 'maxLength', maxLength: 200, required: false }],
  };

  beforeEach(() => {
    http = mockHttpClient();
    resource = new ContentTypeResource(http);
  });

  /** Sentinel a handler returns to signal it did not handle the request. */
  const UNHANDLED = Symbol('unhandled');

  /** Base mock serving type/editor maps plus both validation-rule endpoints. */
  const baseMock = (handler: (opts: { method: string; path: string; body?: unknown }) => unknown) => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: unknown }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path === '/validationrule/contenttype') return CONTENT_TYPE_RULES;
      if (opts.path === '/validationrule/templateElement') return TEMPLATE_ELEMENT_RULES;
      if (opts.method === 'GET' && opts.path === '/contenttype?excludeElements=true') return [];
      const result = handler(opts);
      if (result === UNHANDLED) throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      return result;
    });
  };

  const sentPost = () =>
    (http.request as ReturnType<typeof vi.fn>).mock.calls.some(
      (c: unknown[]) => (c[0] as { method: string; path: string }).method === 'POST' && (c[0] as { path: string }).path === '/contenttype',
    );
  const sentPut = () =>
    (http.request as ReturnType<typeof vi.fn>).mock.calls.some(
      (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
    );

  describe('create()', () => {
    it('rejects an over-length content type description and sends no POST', async () => {
      baseMock(() => UNHANDLED);
      await expect(
        resource.create({ name: 'Blog', description: 'x'.repeat(201), elements: [{ name: 'Title', type: 'Plain Text' }] }, { wait: false }),
      ).rejects.toThrow('Content type description is too long (201 characters). The maximum is 200.');
      expect(sentPost()).toBe(false);
    });

    it('rejects an over-length content type name and sends no POST', async () => {
      baseMock(() => UNHANDLED);
      await expect(
        resource.create({ name: 'n'.repeat(101), elements: [{ name: 'Title', type: 'Plain Text' }] }, { wait: false }),
      ).rejects.toThrow('Content type name is too long (101 characters). The maximum is 100.');
      expect(sentPost()).toBe(false);
    });

    it('rejects an over-length element name (limit 50) and sends no POST', async () => {
      baseMock(() => UNHANDLED);
      await expect(
        resource.create({ name: 'Blog', elements: [{ name: 'e'.repeat(51), type: 'Plain Text' }] }, { wait: false }),
      ).rejects.toThrow('Element "' + 'e'.repeat(51) + '" name is too long (51 characters). The maximum is 50.');
      expect(sentPost()).toBe(false);
    });

    it('rejects an over-length element description and sends no POST', async () => {
      baseMock(() => UNHANDLED);
      await expect(
        resource.create({ name: 'Blog', elements: [{ name: 'Title', description: 'd'.repeat(201), type: 'Plain Text' }] }, { wait: false }),
      ).rejects.toThrow('Element "Title" description is too long (201 characters). The maximum is 200.');
      expect(sentPost()).toBe(false);
    });

    it('allows values at exactly the limit and sends the POST', async () => {
      baseMock((opts) => {
        if (opts.method === 'GET' && opts.path === '/contenttype?excludeElements=true') return [];
        if (opts.method === 'POST' && opts.path === '/contenttype') {
          return { id: 700, name: 'x', alias: 'x', contentTypeElements: [] };
        }
        return UNHANDLED;
      });
      await resource.create(
        { name: 'n'.repeat(100), description: 'x'.repeat(200), elements: [{ name: 'e'.repeat(50), description: 'd'.repeat(200), type: 'Plain Text' }] },
        { wait: false },
      );
      expect(sentPost()).toBe(true);
    });

    it('counts emoji in UTF-16 units (😀 = 2) for the content type name', async () => {
      baseMock(() => UNHANDLED);
      await expect(
        resource.create({ name: '😀'.repeat(EMOJI_COUNT_EXCEEDING_LIMIT), elements: [{ name: 'Title', type: 'Plain Text' }] }, { wait: false }),
      ).rejects.toThrow(`Content type name is too long (${EMOJI_COUNT_EXCEEDING_LIMIT * UTF16_UNITS_PER_EMOJI} characters). The maximum is 100.`);
      expect(sentPost()).toBe(false);
    });

    it('skips validation and sends the POST when the rules endpoint fails', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/htmlEditor') return HTML_EDITORS;
        if (opts.path.startsWith('/validationrule/')) throw new Error('500');
        if (opts.method === 'GET' && opts.path === '/contenttype?excludeElements=true') return [];
        if (opts.method === 'POST' && opts.path === '/contenttype') return { id: 701, name: 'x', alias: 'x', contentTypeElements: [] };
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });
      await resource.create({ name: 'Blog', description: 'x'.repeat(5000), elements: [{ name: 'Title', type: 'Plain Text' }] }, { wait: false });
      expect(sentPost()).toBe(true);
    });
  });

  describe('update() / save()', () => {
    const ct343 = () => ({
      id: 343, name: 'Article', alias: 'Article', description: 'Desc', type: 10,
      minAuthLevel: 2, workflow: 0, enableDirectEdit: true, sharedGroups: [], primaryGroup: 0,
      contentTypeElements: [
        { id: 1, contentTypeID: 343, name: 'Name', description: '', type: 1, maxSize: 80, compulsory: true, listId: 0, sequence: 1, alias: 'Name', shown: true },
        { id: 2, contentTypeID: 343, name: 'Title', description: 'The title', type: 1, maxSize: 100, compulsory: false, listId: 0, sequence: 2, alias: 'Title', shown: true },
      ],
    });

    it('rejects an over-length description via update() and sends no PUT', async () => {
      baseMock((opts) => {
        if (opts.method === 'GET' && opts.path === '/contenttype/343') return ct343();
        if (opts.method === 'PUT' && opts.path === '/contenttype/343') return undefined;
        return UNHANDLED;
      });
      await expect(
        resource.update(343, { description: 'x'.repeat(201) }, { wait: false }),
      ).rejects.toThrow('Content type description is too long (201 characters). The maximum is 200.');
      expect(sentPut()).toBe(false);
    });

    it('rejects an over-length element description via updateFields and sends no PUT', async () => {
      baseMock((opts) => {
        if (opts.method === 'GET' && opts.path === '/contenttype/343') return ct343();
        if (opts.method === 'PUT' && opts.path === '/contenttype/343') return undefined;
        return UNHANDLED;
      });
      await expect(
        resource.update(343, { updateFields: [{ name: 'Title', description: 'd'.repeat(201) }] }, { wait: false }),
      ).rejects.toThrow('Element "Title" description is too long (201 characters). The maximum is 200.');
      expect(sentPut()).toBe(false);
    });

    it('rejects renaming an element to an over-length name (limit 50) and sends no PUT', async () => {
      baseMock((opts) => {
        if (opts.method === 'GET' && opts.path === '/contenttype/343') return ct343();
        if (opts.method === 'PUT' && opts.path === '/contenttype/343') return undefined;
        return UNHANDLED;
      });
      await expect(
        resource.update(343, { updateFields: [{ name: 'Title', newName: 'r'.repeat(51) }] }, { wait: false }),
      ).rejects.toThrow('name is too long (51 characters). The maximum is 50.');
      expect(sentPut()).toBe(false);
    });

    it('rejects an over-length added field name via addFields and sends no PUT', async () => {
      baseMock((opts) => {
        if (opts.method === 'GET' && opts.path === '/contenttype/343') return ct343();
        if (opts.method === 'PUT' && opts.path === '/contenttype/343') return undefined;
        return UNHANDLED;
      });
      await expect(
        resource.update(343, { addFields: [{ name: 'a'.repeat(51), type: 'Plain Text' }] }, { wait: false }),
      ).rejects.toThrow('name is too long (51 characters). The maximum is 50.');
      expect(sentPut()).toBe(false);
    });

    it('allows a within-limit update and sends the PUT', async () => {
      baseMock((opts) => {
        if (opts.method === 'GET' && opts.path === '/contenttype/343') return ct343();
        if (opts.method === 'PUT' && opts.path === '/contenttype/343') return undefined;
        return UNHANDLED;
      });
      await resource.update(343, { description: 'x'.repeat(200), updateFields: [{ name: 'Title', description: 'd'.repeat(200) }] }, { wait: false });
      expect(sentPut()).toBe(true);
    });

    it('validates on the mutable get() -> mutate -> save() path', async () => {
      baseMock((opts) => {
        if (opts.method === 'GET' && opts.path === '/contenttype/343') return ct343();
        if (opts.method === 'PUT' && opts.path === '/contenttype/343') return undefined;
        return UNHANDLED;
      });
      const ct = await resource.get(343);
      ct.description = 'x'.repeat(201);
      await expect(ct.save({ wait: false })).rejects.toThrow('Content type description is too long (201 characters). The maximum is 200.');
      expect(sentPut()).toBe(false);
    });

    it('skips validation and sends the PUT when the rules endpoint fails', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/htmlEditor') return HTML_EDITORS;
        if (opts.path.startsWith('/validationrule/')) throw new Error('500');
        if (opts.method === 'GET' && opts.path === '/contenttype/343') return ct343();
        if (opts.method === 'PUT' && opts.path === '/contenttype/343') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });
      await resource.update(343, { description: 'x'.repeat(5000) }, { wait: false });
      expect(sentPut()).toBe(true);
    });
  });

  it('caches the rule responses (fetched once, reused across operations)', async () => {
    const ruleCalls: string[] = [];
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path === '/validationrule/contenttype') { ruleCalls.push(opts.path); return CONTENT_TYPE_RULES; }
      if (opts.path === '/validationrule/templateElement') { ruleCalls.push(opts.path); return TEMPLATE_ELEMENT_RULES; }
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });

    await expect(
      resource.create({ name: 'n'.repeat(101), elements: [{ name: 'Title', type: 'Plain Text' }] }, { wait: false }),
    ).rejects.toThrow('too long');
    await expect(
      resource.create({ name: 'm'.repeat(101), elements: [{ name: 'Title', type: 'Plain Text' }] }, { wait: false }),
    ).rejects.toThrow('too long');

    expect(ruleCalls.filter((p) => p === '/validationrule/contenttype')).toHaveLength(1);
    expect(ruleCalls.filter((p) => p === '/validationrule/templateElement')).toHaveLength(1);
  });
});

describe('ValidationRules', () => {
  const CONTENT_TYPE_RULES = {
    name: [{ msgTemplate: 'maxLength', maxLength: 100 }],
    description: [{ msgTemplate: 'maxLength', maxLength: 200 }],
  };
  const TEMPLATE_ELEMENT_RULES = {
    name: [{ msgTemplate: 'maxLength', maxLength: 50 }],
    description: [{ msgTemplate: 'maxLength', maxLength: 200 }],
  };
  const ELEMENT_NAME_LIMIT = 50;
  const ELEMENT_DESCRIPTION_LIMIT = 200;
  const CONTENT_TYPE_NAME_LIMIT = 100;
  const CONTENT_TYPE_DESCRIPTION_LIMIT = 200;

  let http: HttpClient;
  let rules: ValidationRules;

  const serveRules = (contentTypeRules: unknown = CONTENT_TYPE_RULES, elementRules: unknown = TEMPLATE_ELEMENT_RULES) => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
      if (opts.path === '/validationrule/contenttype') return contentTypeRules;
      if (opts.path === '/validationrule/templateElement') return elementRules;
      throw new Error(`Unexpected: ${opts.path}`);
    });
  };

  beforeEach(() => {
    http = mockHttpClient();
    rules = new ValidationRules(http);
  });

  describe('assertElement()', () => {
    it('throws for an over-length element name with the exact message', async () => {
      serveRules();
      const name = 'e'.repeat(ELEMENT_NAME_LIMIT + 1);
      await expect(rules.assertElement({ name })).rejects.toThrow(
        `Element "${name}" name is too long (${ELEMENT_NAME_LIMIT + 1} characters). The maximum is ${ELEMENT_NAME_LIMIT}.`,
      );
    });

    it('throws for an over-length element description with the exact message', async () => {
      serveRules();
      await expect(rules.assertElement({ name: 'Title', description: 'd'.repeat(ELEMENT_DESCRIPTION_LIMIT + 1) })).rejects.toThrow(
        `Element "Title" description is too long (${ELEMENT_DESCRIPTION_LIMIT + 1} characters). The maximum is ${ELEMENT_DESCRIPTION_LIMIT}.`,
      );
    });

    it('passes values at exactly the limit', async () => {
      serveRules();
      await expect(
        rules.assertElement({ name: 'e'.repeat(ELEMENT_NAME_LIMIT), description: 'd'.repeat(ELEMENT_DESCRIPTION_LIMIT) }),
      ).resolves.toBeUndefined();
    });

    it('skips validation when the rule for the field is missing', async () => {
      serveRules({}, {});
      await expect(rules.assertElement({ name: 'e'.repeat(5000), description: 'd'.repeat(5000) })).resolves.toBeUndefined();
    });

    it('skips validation when the rules fetch fails', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('500'));
      await expect(rules.assertElement({ name: 'e'.repeat(5000) })).resolves.toBeUndefined();
    });
  });

  describe('assertElements()', () => {
    it('passes for an empty list', async () => {
      serveRules();
      await expect(rules.assertElements([])).resolves.toBeUndefined();
    });

    it('throws for the first over-length element in the list', async () => {
      serveRules();
      await expect(
        rules.assertElements([{ name: 'Fine' }, { name: 'Bad', description: 'd'.repeat(ELEMENT_DESCRIPTION_LIMIT + 1) }]),
      ).rejects.toThrow('Element "Bad" description is too long');
    });

    it('fetches the template element rules once for many elements', async () => {
      serveRules();
      await rules.assertElements([{ name: 'A' }, { name: 'B' }, { name: 'C' }]);
      expect(http.request).toHaveBeenCalledTimes(1);
    });
  });

  describe('assertContentTypeName()', () => {
    it('throws for an over-length name with the exact message', async () => {
      serveRules();
      await expect(rules.assertContentTypeName('n'.repeat(CONTENT_TYPE_NAME_LIMIT + 1))).rejects.toThrow(
        `Content type name is too long (${CONTENT_TYPE_NAME_LIMIT + 1} characters). The maximum is ${CONTENT_TYPE_NAME_LIMIT}.`,
      );
    });
    it('passes a name at exactly the limit', async () => {
      serveRules();
      await expect(rules.assertContentTypeName('n'.repeat(CONTENT_TYPE_NAME_LIMIT))).resolves.toBeUndefined();
    });
    it('skips validation when the name rule is missing', async () => {
      serveRules({}, {});
      await expect(rules.assertContentTypeName('n'.repeat(5000))).resolves.toBeUndefined();
    });
    it('skips validation when the rules fetch fails', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('500'));
      await expect(rules.assertContentTypeName('n'.repeat(5000))).resolves.toBeUndefined();
    });
  });

  describe('assertContentType()', () => {
    it('throws for an over-length content type name', async () => {
      serveRules();
      await expect(rules.assertContentType({ name: 'n'.repeat(CONTENT_TYPE_NAME_LIMIT + 1) }, [])).rejects.toThrow(
        `Content type name is too long (${CONTENT_TYPE_NAME_LIMIT + 1} characters). The maximum is ${CONTENT_TYPE_NAME_LIMIT}.`,
      );
    });

    it('throws for an over-length content type description', async () => {
      serveRules();
      await expect(
        rules.assertContentType({ name: 'Blog', description: 'x'.repeat(CONTENT_TYPE_DESCRIPTION_LIMIT + 1) }, []),
      ).rejects.toThrow(
        `Content type description is too long (${CONTENT_TYPE_DESCRIPTION_LIMIT + 1} characters). The maximum is ${CONTENT_TYPE_DESCRIPTION_LIMIT}.`,
      );
    });

    it('throws for an over-length element name', async () => {
      serveRules();
      await expect(
        rules.assertContentType({ name: 'Blog' }, [{ name: 'e'.repeat(ELEMENT_NAME_LIMIT + 1) }]),
      ).rejects.toThrow('is too long');
    });

    it('passes when the content type and every element are within limits', async () => {
      serveRules();
      await expect(
        rules.assertContentType(
          { name: 'n'.repeat(CONTENT_TYPE_NAME_LIMIT), description: 'x'.repeat(CONTENT_TYPE_DESCRIPTION_LIMIT) },
          [{ name: 'e'.repeat(ELEMENT_NAME_LIMIT), description: 'd'.repeat(ELEMENT_DESCRIPTION_LIMIT) }],
        ),
      ).resolves.toBeUndefined();
    });

    it('validates a record of fields via Object.values', async () => {
      serveRules();
      const fields = { Bad: { name: 'Bad', description: 'd'.repeat(ELEMENT_DESCRIPTION_LIMIT + 1) } };
      await expect(rules.assertContentType({ name: 'Blog' }, Object.values(fields))).rejects.toThrow('Element "Bad" description');
    });

    it('skips validation when the rules fetch fails', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('500'));
      await expect(
        rules.assertContentType({ name: 'n'.repeat(5000) }, [{ name: 'e'.repeat(5000) }]),
      ).resolves.toBeUndefined();
    });
  });

  describe('cache invalidation and in-flight dedupe', () => {
    const RESPONSE_DELAY_MS = 20;
    const CONTENT_TYPE_PATH = '/validationrule/contenttype';
    const TEMPLATE_ELEMENT_PATH = '/validationrule/templateElement';
    const CONTENT_TYPE_RULES_V2 = {
      name: [{ msgTemplate: 'maxLength', maxLength: 150 }],
      description: [{ msgTemplate: 'maxLength', maxLength: 200 }],
    };
    const TEMPLATE_ELEMENT_RULES_V2 = {
      name: [{ msgTemplate: 'maxLength', maxLength: 75 }],
      description: [{ msgTemplate: 'maxLength', maxLength: 200 }],
    };

    /**
     * Serves both rule endpoints from per-path response sequences, records every
     * request, and delays the rule responses by `delayMs` when set.
     */
    const mockRuleEndpoints = (contentTypeResponses: unknown[], elementResponses: unknown[], delayMs = 0): RecordedCall[] => {
      const calls: RecordedCall[] = [];
      const responsesByPath: Record<string, unknown[]> = {
        [CONTENT_TYPE_PATH]: contentTypeResponses,
        [TEMPLATE_ELEMENT_PATH]: elementResponses,
      };
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: RecordedCall) => {
        const callIndex = fetchesOf(calls, opts.path).length;
        calls.push({ method: opts.method, path: opts.path, body: opts.body });
        const responses = responsesByPath[opts.path];
        if (opts.method !== 'GET' || !responses) throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
        if (delayMs > 0) await delay(delayMs);
        return nth(responses, callIndex);
      });
      return calls;
    };

    beforeEach(() => {
      invalidateAllCaches();
    });

    it('re-fetches GET /validationrule/contenttype after invalidateAllCaches()', async () => {
      const calls = mockRuleEndpoints([CONTENT_TYPE_RULES, CONTENT_TYPE_RULES_V2], [TEMPLATE_ELEMENT_RULES]);

      expect(await rules.contentType()).toEqual(CONTENT_TYPE_RULES);
      invalidateAllCaches();
      const refetched = await rules.contentType();

      expect(refetched).toEqual(CONTENT_TYPE_RULES_V2);
      expect(fetchesOf(calls, CONTENT_TYPE_PATH)).toHaveLength(2);
    });

    it('re-fetches GET /validationrule/templateElement after invalidateAllCaches()', async () => {
      const calls = mockRuleEndpoints([CONTENT_TYPE_RULES], [TEMPLATE_ELEMENT_RULES, TEMPLATE_ELEMENT_RULES_V2]);

      expect(await rules.templateElement()).toEqual(TEMPLATE_ELEMENT_RULES);
      invalidateAllCaches();
      const refetched = await rules.templateElement();

      expect(refetched).toEqual(TEMPLATE_ELEMENT_RULES_V2);
      expect(fetchesOf(calls, TEMPLATE_ELEMENT_PATH)).toHaveLength(2);
    });

    it('does not keep content type rules whose request resolves after invalidateAllCaches()', async () => {
      const calls = mockRuleEndpoints([CONTENT_TYPE_RULES, CONTENT_TYPE_RULES_V2], [TEMPLATE_ELEMENT_RULES], RESPONSE_DELAY_MS);
      const inFlight = rules.contentType();
      invalidateAllCaches();
      await inFlight;
      expect(await rules.contentType()).toEqual(CONTENT_TYPE_RULES_V2);
      expect(fetchesOf(calls, CONTENT_TYPE_PATH)).toHaveLength(2);
    });

    it('does not keep template element rules whose request resolves after invalidateAllCaches()', async () => {
      const calls = mockRuleEndpoints([CONTENT_TYPE_RULES], [TEMPLATE_ELEMENT_RULES, TEMPLATE_ELEMENT_RULES_V2], RESPONSE_DELAY_MS);
      const inFlight = rules.templateElement();
      invalidateAllCaches();
      await inFlight;
      expect(await rules.templateElement()).toEqual(TEMPLATE_ELEMENT_RULES_V2);
      expect(fetchesOf(calls, TEMPLATE_ELEMENT_PATH)).toHaveLength(2);
    });
    it('does not share a pending content type rules request with a lookup started after invalidateAllCaches()', async () => {
      const calls = mockRuleEndpoints([CONTENT_TYPE_RULES, CONTENT_TYPE_RULES_V2], [TEMPLATE_ELEMENT_RULES], RESPONSE_DELAY_MS);
      const beforeClear = rules.contentType();
      invalidateAllCaches();
      const afterClear = rules.contentType();
      expect(await afterClear).toEqual(CONTENT_TYPE_RULES_V2);
      expect(await beforeClear).toEqual(CONTENT_TYPE_RULES);
      expect(fetchesOf(calls, CONTENT_TYPE_PATH)).toHaveLength(2);
    });
    it('does not share a pending template element rules request with a lookup started after invalidateAllCaches()', async () => {
      const calls = mockRuleEndpoints([CONTENT_TYPE_RULES], [TEMPLATE_ELEMENT_RULES, TEMPLATE_ELEMENT_RULES_V2], RESPONSE_DELAY_MS);
      const beforeClear = rules.templateElement();
      invalidateAllCaches();
      const afterClear = rules.templateElement();
      expect(await afterClear).toEqual(TEMPLATE_ELEMENT_RULES_V2);
      expect(await beforeClear).toEqual(TEMPLATE_ELEMENT_RULES);
      expect(fetchesOf(calls, TEMPLATE_ELEMENT_PATH)).toHaveLength(2);
    });

    it('shares one in-flight GET /validationrule/contenttype across concurrent callers', async () => {
      const calls = mockRuleEndpoints([CONTENT_TYPE_RULES, CONTENT_TYPE_RULES_V2], [TEMPLATE_ELEMENT_RULES], RESPONSE_DELAY_MS);

      const [first, second] = await Promise.all([rules.contentType(), rules.contentType()]);

      expect(fetchesOf(calls, CONTENT_TYPE_PATH)).toHaveLength(1);
      expect(first).toEqual(CONTENT_TYPE_RULES);
      expect(second).toEqual(CONTENT_TYPE_RULES);
    });

    it('shares one in-flight GET /validationrule/templateElement across concurrent callers', async () => {
      const calls = mockRuleEndpoints([CONTENT_TYPE_RULES], [TEMPLATE_ELEMENT_RULES, TEMPLATE_ELEMENT_RULES_V2], RESPONSE_DELAY_MS);

      const [first, second] = await Promise.all([rules.templateElement(), rules.templateElement()]);

      expect(fetchesOf(calls, TEMPLATE_ELEMENT_PATH)).toHaveLength(1);
      expect(first).toEqual(TEMPLATE_ELEMENT_RULES);
      expect(second).toEqual(TEMPLATE_ELEMENT_RULES);
    });
  });
});

describe('ContentTypeResource.create() name auto-suffix', () => {
  let http: HttpClient;
  let resource: ContentTypeResource;

  beforeEach(() => {
    http = mockHttpClient();
    resource = new ContentTypeResource(http);
  });

  /**
   * Wires up the mock so create() can resolve element types, read length rules,
   * fetch the existing content type list for the uniqueness check, and POST. The
   * POSTed `name` is echoed back in the response so assertions can read the final
   * (possibly suffixed) name off the returned content type. Length rules are
   * returned empty unless a name limit is given, so length validation never interferes with the suffix checks.
   */
  function mockCreateWithExisting(existingNames: string[], nameLimit?: number) {
    const listResponse = existingNames.map((name, i) => ({
      id: 100 + i,
      name,
      alias: name,
      description: '',
      type: 10,
    }));
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: { name?: string } }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path === '/validationrule/contenttype' && nameLimit !== undefined) {
        return { name: [{ msgTemplate: 'maxLength', maxLength: nameLimit }] };
      }
      if (opts.path.startsWith('/validationrule/')) return {};
      if (opts.method === 'GET' && opts.path === '/contenttype?excludeElements=true') return listResponse;
      if (opts.method === 'POST' && opts.path === '/contenttype') {
        return {
          id: 500,
          name: opts.body?.name,
          alias: opts.body?.name,
          description: '',
          contentTypeElements: [
            { id: 1, name: 'Name', type: 1, alias: 'Name', sequence: 1 },
            { id: 2, name: 'Title', type: 1, alias: 'Title', sequence: 2 },
          ],
        };
      }
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });
  }

  /** Reads the `name` field from the single POST /contenttype call body. */
  function postedName(): string {
    const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => (c[0] as { method: string; path: string }).method === 'POST'
        && (c[0] as { path: string }).path === '/contenttype',
    );
    return (postCall![0] as { body: { name: string } }).body.name;
  }

  const CONTENT_TYPE_NAME_LIMIT = 100;
  const titleElement = [{ name: 'Title', type: 'Plain Text' }];

  function postedCalls() {
    return (http.request as ReturnType<typeof vi.fn>).mock.calls.filter(
      (c: unknown[]) => (c[0] as { method: string }).method === 'POST',
    );
  }

  it('sends the name unchanged when there is no collision', async () => {
    mockCreateWithExisting(['Press Release', 'Event']);

    const ct = await resource.create({ name: 'News Article', elements: titleElement }, { wait: false });

    expect(postedName()).toBe('News Article');
    expect(ct.name).toBe('News Article');
  });

  it('appends " (1)" on the first exact collision', async () => {
    mockCreateWithExisting(['News Article']);

    const ct = await resource.create({ name: 'News Article', elements: titleElement }, { wait: false });

    expect(postedName()).toBe('News Article (1)');
    expect(ct.name).toBe('News Article (1)');
  });

  it('increments to the next free (n) when earlier suffixes are taken', async () => {
    mockCreateWithExisting(['News Article', 'News Article (1)', 'News Article (2)']);

    const ct = await resource.create({ name: 'News Article', elements: titleElement }, { wait: false });

    expect(postedName()).toBe('News Article (3)');
    expect(ct.name).toBe('News Article (3)');
  });

  it('skips over gaps and picks the first free index', async () => {
    mockCreateWithExisting(['News Article', 'News Article (2)']);

    const ct = await resource.create({ name: 'News Article', elements: titleElement }, { wait: false });

    expect(postedName()).toBe('News Article (1)');
    expect(ct.name).toBe('News Article (1)');
  });

  it('uses the base name unchanged when only a suffixed variant exists', async () => {
    mockCreateWithExisting(['News Article (1)']);

    const ct = await resource.create({ name: 'News Article', elements: titleElement }, { wait: false });

    expect(postedName()).toBe('News Article');
    expect(ct.name).toBe('News Article');
  });

  it('matches collisions case-insensitively', async () => {
    mockCreateWithExisting(['News Article']);

    const ct = await resource.create({ name: 'news article', elements: titleElement }, { wait: false });

    expect(postedName()).toBe('news article (1)');
    expect(ct.name).toBe('news article (1)');
  });

  it('trims the input name before checking for a collision', async () => {
    mockCreateWithExisting(['News Article']);

    const ct = await resource.create({ name: '  News Article  ', elements: titleElement }, { wait: false });

    expect(postedName()).toBe('News Article (1)');
    expect(ct.name).toBe('News Article (1)');
  });

  it('decodes HTML entities in existing names before comparing', async () => {
    mockCreateWithExisting(['Tom &amp; Jerry']);

    const ct = await resource.create({ name: 'Tom & Jerry', elements: titleElement }, { wait: false });

    expect(postedName()).toBe('Tom & Jerry (1)');
    expect(ct.name).toBe('Tom & Jerry (1)');
  });

  it('rejects a suffixed name that exceeds the live length limit', async () => {
    mockCreateWithExisting(['n'.repeat(CONTENT_TYPE_NAME_LIMIT)], CONTENT_TYPE_NAME_LIMIT);
    await expect(
      resource.create({ name: 'n'.repeat(CONTENT_TYPE_NAME_LIMIT), elements: titleElement }, { wait: false }),
    ).rejects.toThrow('Content type name is too long (104 characters). The maximum is 100.');
    expect(postedCalls()).toHaveLength(0);
  });

  it('accepts a name whose suffixed form is exactly at the limit', async () => {
    const baseName = 'n'.repeat(CONTENT_TYPE_NAME_LIMIT - ' (1)'.length);
    mockCreateWithExisting([baseName], CONTENT_TYPE_NAME_LIMIT);
    await resource.create({ name: baseName, elements: titleElement }, { wait: false });
    expect(postedName()).toBe(`${baseName} (1)`);
  });

  /**
   * Counts how often the heavy `GET /contenttype?excludeElements=true` list is
   * fetched. `listCalls` increments per fetch so the caching assertions can read
   * it. Length-rule endpoints return empty so length validation never interferes.
   */
  function mockWithListCounter({ postFails = false } = {}) {
    const counter = { listCalls: 0 };
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: { name?: string } }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      if (opts.path.startsWith('/validationrule/')) return {};
      if (opts.method === 'GET' && opts.path === '/contenttype?excludeElements=true') {
        counter.listCalls++;
        return [{ id: 101, name: 'Existing', alias: 'Existing', type: 10 }];
      }
      if (opts.method === 'POST' && opts.path === '/contenttype') {
        if (postFails) throw new Error('POST rejected');
        return { id: 500, name: opts.body?.name, alias: opts.body?.name, description: '', contentTypeElements: [] };
      }
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });
    return counter;
  }

  it('caches the existing-names list across creates that do not invalidate', async () => {
    const counter = mockWithListCounter({ postFails: true });

    await expect(
      resource.create({ name: 'A', elements: titleElement }, { wait: false }),
    ).rejects.toThrow('POST rejected');
    await expect(
      resource.create({ name: 'B', elements: titleElement }, { wait: false }),
    ).rejects.toThrow('POST rejected');

    expect(counter.listCalls).toBe(1);
  });

  it('does not fetch the existing names list when an element type is unknown', async () => {
    const counter = mockWithListCounter();

    await expect(
      resource.create({ name: 'A', elements: [{ name: 'X', type: 'FakeType' }] }, { wait: false }),
    ).rejects.toThrow(/Unknown element type/);

    expect(counter.listCalls).toBe(0);
  });

  it('does not fetch the existing names list when a list-based element is missing its listId', async () => {
    const counter = mockWithListCounter();

    await expect(
      resource.create({ name: 'A', elements: [{ name: 'X', type: 'Select Box' }] }, { wait: false }),
    ).rejects.toThrow(/requires a listId/);

    expect(counter.listCalls).toBe(0);
  });

  it('fetches the existing names list once and posts the suffixed name on a valid create', async () => {
    const counter = mockWithListCounter();

    await resource.create({ name: 'Existing', elements: titleElement }, { wait: false });

    expect(counter.listCalls).toBe(1);
    expect(postedName()).toBe('Existing (1)');
  });

  it('refetches the existing-names list after a successful create invalidates caches', async () => {
    const counter = mockWithListCounter();

    await resource.create({ name: 'A', elements: titleElement }, { wait: false });
    await resource.create({ name: 'B', elements: titleElement }, { wait: false });

    expect(counter.listCalls).toBe(2);
  });
});

describe('Repeater layout validation', () => {
  const HOST_TYPE_ID = 343;
  const ITEM_TYPE_ID = 88;
  const OTHER_ITEM_TYPE_ID = 89;
  const ITEM_LAYOUT = 'text/item';
  const CARD_LAYOUT = 'text/card';
  const UNKNOWN_LAYOUT = 'text/missing';
  const SPECIAL_CHARACTER_LAYOUT = `Bob's "layout" <b> & more`;
  const LAYOUT_LIST_FAILURE = new Error('layout list unavailable');
  const LAYOUT_LIST_PATH_PATTERN = /^\/layout\/contenttype\/(\d+)\/en$/;
  const NAME_LOOKUP_PATH = '/contenttype?excludeElements=true';
  const HOST_CONTENT_TYPE = {
    id: HOST_TYPE_ID, name: 'Host', alias: 'Host', description: '',
    minAuthLevel: 2, workflow: 0, enableDirectEdit: true, sharedGroups: [],
    contentTypeElements: [
      { id: 1, contentTypeID: HOST_TYPE_ID, name: 'Name', description: '', type: 1, maxSize: 80, compulsory: true, listId: 0, sequence: 1, alias: 'Name', shown: true },
    ],
  };

  type RawLayoutList = Array<{ id: number; name: string }>;
  type RecordedRequest = { method: string; path: string };

  let http: HttpClient;
  let resource: ContentTypeResource;

  beforeEach(() => {
    http = mockHttpClient();
    resource = new ContentTypeResource(http);
  });

  function layoutsNamed(...names: string[]): RawLayoutList {
    return names.map((name, index) => ({ id: index + 1, name }));
  }

  function mockEndpoints(layoutsByContentTypeId: Record<number, RawLayoutList | Error>) {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: RecordedRequest) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path === '/htmlEditor') return HTML_EDITORS;
      const layoutListMatch = LAYOUT_LIST_PATH_PATTERN.exec(opts.path);
      if (layoutListMatch) {
        const layouts = layoutsByContentTypeId[Number(layoutListMatch[1])] ?? [];
        if (layouts instanceof Error) throw layouts;
        return layouts;
      }
      if (opts.method === 'GET' && opts.path === `/contenttype/${HOST_TYPE_ID}`) return structuredClone(HOST_CONTENT_TYPE);
      if (opts.method === 'PUT' && opts.path === `/contenttype/${HOST_TYPE_ID}`) return undefined;
      if (opts.method === 'GET' && opts.path === NAME_LOOKUP_PATH) return [];
      if (opts.method === 'POST' && opts.path === '/contenttype') {
        return { id: 700, name: 'Created', alias: 'Created', contentTypeElements: [] };
      }
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });
  }

  const recordedRequests = (): RecordedRequest[] =>
    (http.request as ReturnType<typeof vi.fn>).mock.calls.map((call: unknown[]) => call[0] as RecordedRequest);
  const layoutLookups = () => recordedRequests().filter((r) => LAYOUT_LIST_PATH_PATTERN.test(r.path));
  const writeRequests = () => recordedRequests().filter((r) => r.method === 'PUT' || r.method === 'POST');
  const nameLookups = () => recordedRequests().filter((r) => r.path === NAME_LOOKUP_PATH);

  const repeaterWithoutLayout = { contentTypeId: ITEM_TYPE_ID } as never;
  const repeaterWithLayout = (layout: string, contentTypeId = ITEM_TYPE_ID) =>
    ({ contentTypeId, layout, minRepeats: 0, maxRepeats: 5 }) as never;

  type EntryPoint = [label: string, fieldKind: string, attempt: (repeater: never) => Promise<unknown>];
  const entryPoints: EntryPoint[] = [
    ['ContentType.addField()', 'Field', async (repeater) => {
      const contentType = await resource.get(HOST_TYPE_ID);
      await contentType.addField({ name: 'Slides', type: 'Repeater', repeater });
    }],
    ['contentTypes.update() addFields', 'Field', (repeater) =>
      resource.update(HOST_TYPE_ID, { addFields: [{ name: 'Slides', type: 'Repeater', repeater }] }, { wait: false })],
    ['contentTypes.create()', 'Element', (repeater) =>
      resource.create({ name: 'Created', elements: [{ name: 'Slides', type: 'Repeater', repeater }] }, { wait: false })],
  ];

  describe.each(entryPoints)('%s', (_label, fieldKind, attempt) => {
    it.each(['', '   '])('throws before any lookup or write when the layout is %j', async (blankLayout) => {
      mockEndpoints({});

      await expect(attempt(repeaterWithLayout(blankLayout)))
        .rejects.toThrow(`${fieldKind} "Slides" is a Repeater and requires repeater.layout`);

      expect(layoutLookups()).toHaveLength(0);
      expect(writeRequests()).toHaveLength(0);
    });

    it('throws before any lookup or write when the layout is omitted', async () => {
      mockEndpoints({});

      await expect(attempt(repeaterWithoutLayout))
        .rejects.toThrow(`${fieldKind} "Slides" is a Repeater and requires repeater.layout`);

      expect(layoutLookups()).toHaveLength(0);
      expect(writeRequests()).toHaveLength(0);
    });

    it('throws and lists the valid layouts when the layout is not one of the repeater content type layouts', async () => {
      mockEndpoints({ [ITEM_TYPE_ID]: layoutsNamed(ITEM_LAYOUT, CARD_LAYOUT) });

      await expect(attempt(repeaterWithLayout(UNKNOWN_LAYOUT))).rejects.toThrow(
        `Layout "${UNKNOWN_LAYOUT}" not found on content type ${ITEM_TYPE_ID}. Valid layouts: ${ITEM_LAYOUT}, ${CARD_LAYOUT}`,
      );

      expect(writeRequests()).toHaveLength(0);
    });

    it('matches layout names case-sensitively', async () => {
      mockEndpoints({ [ITEM_TYPE_ID]: layoutsNamed(ITEM_LAYOUT) });

      await expect(attempt(repeaterWithLayout('Text/Item'))).rejects.toThrow('not found on content type');
    });

    it('says the repeater content type has no layouts when its layout list is empty', async () => {
      mockEndpoints({ [ITEM_TYPE_ID]: layoutsNamed() });

      await expect(attempt(repeaterWithLayout(ITEM_LAYOUT)))
        .rejects.toThrow(`Content type ${ITEM_TYPE_ID} has no layouts`);

      expect(writeRequests()).toHaveLength(0);
    });

    it('accepts a layout that exists on the repeater content type with one lookup', async () => {
      mockEndpoints({ [ITEM_TYPE_ID]: layoutsNamed(ITEM_LAYOUT, CARD_LAYOUT) });

      await expect(attempt(repeaterWithLayout(CARD_LAYOUT))).resolves.not.toThrow();

      expect(layoutLookups()).toEqual([{ method: 'GET', path: `/layout/contenttype/${ITEM_TYPE_ID}/en` }]);
    });

    it('accepts a layout name containing quotes, angle brackets and ampersands', async () => {
      mockEndpoints({ [ITEM_TYPE_ID]: layoutsNamed(SPECIAL_CHARACTER_LAYOUT) });

      await expect(attempt(repeaterWithLayout(SPECIAL_CHARACTER_LAYOUT))).resolves.not.toThrow();
    });

    it('surfaces a failed layout lookup with the original error as the cause and writes nothing', async () => {
      mockEndpoints({ [ITEM_TYPE_ID]: LAYOUT_LIST_FAILURE });

      const error = await rejectionOf(attempt(repeaterWithLayout(ITEM_LAYOUT)));

      expect((error as Error).message).toBe(
        `Could not read the layouts of content type ${ITEM_TYPE_ID} to validate the Repeater layout for field "Slides"`,
      );
      expect((error as Error).cause).toBe(LAYOUT_LIST_FAILURE);
      expect(writeRequests()).toHaveLength(0);
    });
  });

  describe('contentTypes.create() with several repeater elements', () => {
    const createWithRepeaters = (elements: Array<{ name: string; repeater: never }>) =>
      resource.create(
        { name: 'Created', elements: elements.map((element) => ({ ...element, type: 'Repeater' })) },
        { wait: false },
      );

    it('looks up each repeater content type once even when several elements share it', async () => {
      mockEndpoints({ [ITEM_TYPE_ID]: layoutsNamed(ITEM_LAYOUT, CARD_LAYOUT), [OTHER_ITEM_TYPE_ID]: layoutsNamed(CARD_LAYOUT) });

      await createWithRepeaters([
        { name: 'Slides', repeater: repeaterWithLayout(ITEM_LAYOUT) },
        { name: 'Highlights', repeater: repeaterWithLayout(CARD_LAYOUT) },
        { name: 'Cards', repeater: repeaterWithLayout(CARD_LAYOUT, OTHER_ITEM_TYPE_ID) },
      ]);

      expect(layoutLookups().map((request) => request.path).sort()).toEqual([
        `/layout/contenttype/${ITEM_TYPE_ID}/en`,
        `/layout/contenttype/${OTHER_ITEM_TYPE_ID}/en`,
      ]);
    });

    it('reports the element whose layout is invalid and writes nothing', async () => {
      mockEndpoints({ [ITEM_TYPE_ID]: layoutsNamed(ITEM_LAYOUT), [OTHER_ITEM_TYPE_ID]: layoutsNamed(CARD_LAYOUT) });

      await expect(createWithRepeaters([
        { name: 'Slides', repeater: repeaterWithLayout(ITEM_LAYOUT) },
        { name: 'Cards', repeater: repeaterWithLayout(UNKNOWN_LAYOUT, OTHER_ITEM_TYPE_ID) },
      ])).rejects.toThrow(`Layout "${UNKNOWN_LAYOUT}" not found on content type ${OTHER_ITEM_TYPE_ID}`);

      expect(writeRequests()).toHaveLength(0);
    });

    it('does not look up existing content type names when a layout is invalid', async () => {
      mockEndpoints({ [ITEM_TYPE_ID]: layoutsNamed(ITEM_LAYOUT) });

      await expect(createWithRepeaters([
        { name: 'Slides', repeater: repeaterWithLayout(UNKNOWN_LAYOUT) },
      ])).rejects.toThrow('not found on content type');

      expect(nameLookups()).toHaveLength(0);
    });
  });
});

describe('ContentTypeResource lookups, fallbacks and guards', () => {
  const CONTENT_TYPE_ID = 343;
  const CONTENT_TYPE_PATH = `/contenttype/${CONTENT_TYPE_ID}`;
  const SYSTEM_CONTENT_TYPE_ID = 900;
  const SYSTEM_CONTENT_TYPE_PATH = `/contenttype/${SYSTEM_CONTENT_TYPE_ID}`;
  const CREATE_PATH = '/contenttype';
  const NAMES_PATH = '/contenttype?excludeElements=true';
  const SECTION_META_CONFIG_PATH = '/config/hierarchy.metaDataContentType';
  const CREDENTIALS_PATH = '/userSearch/credentials';
  const SECTION_META_TYPE_ID = 75;
  const EXTENDED_USER_TYPE_ID = 420;
  const SECTION_META_CONFIG = { name: 'hierarchy.metaDataContentType', type: 'contentType', value: String(SECTION_META_TYPE_ID) };
  const NO_WAIT = { wait: false } as const;
  const TINYMCE_EDITOR_ID = 5;
  const STANDARD_TEXTAREA_EDITOR_ID = 2;
  const UNLISTED_TYPE_ID = 99;
  const TITLE_ELEMENT = [{ name: 'Title', type: 'Plain Text' }];

  let request: ReturnType<typeof vi.fn>;
  let http: HttpClient;
  let resource: ContentTypeResource;

  beforeEach(() => {
    request = vi.fn();
    http = { request } as unknown as HttpClient;
    resource = new ContentTypeResource(http);
  });

  /** Serves the element types, HTML editors and empty length rules, plus the given `"METHOD path"` routes. */
  function serve(routes: Record<string, () => unknown>) {
    const table: Record<string, () => unknown> = {
      'GET /type/': () => ELEMENT_TYPES,
      'GET /htmlEditor': () => HTML_EDITORS,
      'GET /validationrule/contenttype': () => ({}),
      'GET /validationrule/templateElement': () => ({}),
      ...routes,
    };
    request.mockImplementation(async (opts: RecordedCall) => {
      const route = table[`${opts.method} ${opts.path}`];
      if (!route) throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      return route();
    });
  }

  const recordedCalls = () => request.mock.calls.map(([opts]) => opts as RecordedCall);
  const callsTo = (method: string, path: string) => recordedCalls().filter((c) => c.method === method && c.path === path);
  const sentBody = (method: string, path: string) => callsTo(method, path)[0].body as Record<string, unknown>;
  const sentElements = (method: string, path: string) => sentBody(method, path).contentTypeElements as Array<Record<string, unknown>>;
  const rejectingWith = (message: string) => () => {
    throw new Error(message);
  };

  const rawElement = (id: number, name: string, extra: Record<string, unknown> = {}) => ({
    id, name, description: '', type: 1, maxSize: 80, compulsory: false, listId: 0, shown: true, sequence: id, ...extra,
  });

  const rawContentType = (overrides: Record<string, unknown> = {}) => ({
    id: CONTENT_TYPE_ID, name: 'Article', alias: 'Article', description: '', type: 10,
    minAuthLevel: 2, workflow: 0, enableDirectEdit: true, sharedGroups: [],
    contentTypeElements: [rawElement(1, 'Name', { alias: 'Name' }), rawElement(2, 'Title', { alias: 'Title' })],
    ...overrides,
  });

  const systemContentType = () => rawContentType({
    id: SYSTEM_CONTENT_TYPE_ID, name: 'System CT', alias: 'System CT', type: 30,
    contentTypeElements: [
      rawElement(1, 'Name', { alias: 'Name' }),
      rawElement(2, 'Title', { alias: 'Title' }),
      rawElement(3, 'Summary', { alias: 'Summary' }),
    ],
  });

  const createdContentType = () => ({
    id: 500, name: 'New CT', alias: 'New CT', description: '',
    contentTypeElements: [rawElement(1, 'Name', { alias: 'Name' })],
  });

  describe('update() content type properties', () => {
    it('writes minUserLevel, workflow, sharedGroups and primaryGroup to the PUT body', async () => {
      serve({ [`GET ${CONTENT_TYPE_PATH}`]: () => rawContentType(), [`PUT ${CONTENT_TYPE_PATH}`]: () => undefined });

      const ct = await resource.update(CONTENT_TYPE_ID, { minUserLevel: 'moderator', workflow: 5, sharedGroups: [40], primaryGroup: 35 }, NO_WAIT);

      expect(sentBody('PUT', CONTENT_TYPE_PATH)).toMatchObject({
        minAuthLevel: '1', workflow: '5', sharedGroups: [{ id: 40 }], primaryGroup: { id: 35 },
      });
      expect(ct).toMatchObject({ minUserLevel: 'moderator', workflow: 5, sharedGroups: [40], primaryGroup: 35 });
    });
  });

  describe('saving a field object that was replaced with a copy', () => {
    it.each([
      ['its alias', rawElement(2, 'title_internal', { alias: 'Title' })],
      ['its name when it has no alias', rawElement(2, 'Title')],
    ])('matches the copy to its element by %s', async (_label, titleElement) => {
      serve({
        [`GET ${CONTENT_TYPE_PATH}`]: () => rawContentType({ contentTypeElements: [rawElement(1, 'Name', { alias: 'Name' }), titleElement] }),
        [`PUT ${CONTENT_TYPE_PATH}`]: () => undefined,
      });
      const ct = await resource.get(CONTENT_TYPE_ID);

      ct.fields.Title = { ...ct.fields.Title, maxSize: 500 };
      await ct.save(NO_WAIT);

      const elements = sentElements('PUT', CONTENT_TYPE_PATH);
      expect(elements).toHaveLength(2);
      expect(elements.find((el) => el.id === 2)).toMatchObject({ alias: 'Title', maxSize: 500 });
    });

    it('saves the copy on a system content type that does not allow removing or renaming elements', async () => {
      serve({
        [`GET ${SYSTEM_CONTENT_TYPE_PATH}`]: systemContentType,
        [`GET ${SECTION_META_CONFIG_PATH}`]: () => SECTION_META_CONFIG,
        [`GET ${CREDENTIALS_PATH}`]: () => ({ userExtensibleObjectID: EXTENDED_USER_TYPE_ID }),
        [`PUT ${SYSTEM_CONTENT_TYPE_PATH}`]: () => undefined,
      });
      const ct = await resource.get(SYSTEM_CONTENT_TYPE_ID);
      ct.fields.Title = { ...ct.fields.Title, maxSize: 500 };
      await ct.save(NO_WAIT);
      expect(ct.canRemoveOrRenameElements).toBe(false);
      expect(sentElements('PUT', SYSTEM_CONTENT_TYPE_PATH).find((el) => el.id === 2)).toMatchObject({ maxSize: 500 });
    });
  });

  describe('system content type flags', () => {
    const REGULAR_CATEGORY = 10;
    const SYSTEM_CATEGORY = 30;
    const exemptLookups = () => ({
      [`GET ${SECTION_META_CONFIG_PATH}`]: () => SECTION_META_CONFIG,
      [`GET ${CREDENTIALS_PATH}`]: () => ({ userExtensibleObjectID: EXTENDED_USER_TYPE_ID }),
    });
    const exemptLookupCalls = () => callsTo('GET', SECTION_META_CONFIG_PATH).length + callsTo('GET', CREDENTIALS_PATH).length;
    const systemTypeWithId = (id: number) => () => ({ ...systemContentType(), id });
    const flagsOf = (ct: { isSystem: boolean; canRemoveOrRenameElements: boolean }) => ({ isSystem: ct.isSystem, canRemoveOrRenameElements: ct.canRemoveOrRenameElements });

    it('marks which listed content types are system types', async () => {
      serve({
        [`GET ${NAMES_PATH}`]: () => [
          { id: 1, name: 'Article', description: '', type: REGULAR_CATEGORY },
          { id: SYSTEM_CONTENT_TYPE_ID, name: 'System CT', description: '', type: SYSTEM_CATEGORY },
          { id: 2, name: 'Untyped', description: '' },
        ],
      });
      const listed = await resource.list();
      expect(listed.map((summary) => [summary.id, summary.isSystem])).toEqual([[1, false], [SYSTEM_CONTENT_TYPE_ID, true], [2, false]]);
    });

    it('lets a regular content type remove and rename elements without looking up exempt types', async () => {
      serve({ [`GET ${CONTENT_TYPE_PATH}`]: () => rawContentType() });
      const ct = await resource.get(CONTENT_TYPE_ID);
      expect(flagsOf(ct)).toEqual({ isSystem: false, canRemoveOrRenameElements: true });
      expect(exemptLookupCalls()).toBe(0);
    });

    it('does not let a system content type remove or rename elements', async () => {
      serve({ [`GET ${SYSTEM_CONTENT_TYPE_PATH}`]: systemContentType, ...exemptLookups() });
      expect(flagsOf(await resource.get(SYSTEM_CONTENT_TYPE_ID))).toEqual({ isSystem: true, canRemoveOrRenameElements: false });
    });

    it.each([
      ['Section Meta Data', SECTION_META_TYPE_ID],
      ['Extended User', EXTENDED_USER_TYPE_ID],
    ])('lets the %s system content type remove and rename elements', async (_label, typeId) => {
      serve({ [`GET /contenttype/${typeId}`]: systemTypeWithId(typeId), ...exemptLookups() });
      expect(flagsOf(await resource.get(typeId))).toEqual({ isSystem: true, canRemoveOrRenameElements: true });
    });

    it('reads the exempt content types once for several gets', async () => {
      serve({ [`GET ${SYSTEM_CONTENT_TYPE_PATH}`]: systemContentType, [`GET /contenttype/${SECTION_META_TYPE_ID}`]: systemTypeWithId(SECTION_META_TYPE_ID), ...exemptLookups() });
      await resource.get(SYSTEM_CONTENT_TYPE_ID);
      await resource.get(SECTION_META_TYPE_ID);
      expect(callsTo('GET', SECTION_META_CONFIG_PATH)).toHaveLength(1);
      expect(callsTo('GET', CREDENTIALS_PATH)).toHaveLength(1);
    });

    it('reads the exempt content types again after the cache is cleared', async () => {
      serve({ [`GET ${SYSTEM_CONTENT_TYPE_PATH}`]: systemContentType, ...exemptLookups() });
      await resource.get(SYSTEM_CONTENT_TYPE_ID);
      invalidateAllCaches();
      await resource.get(SYSTEM_CONTENT_TYPE_ID);
      expect(callsTo('GET', SECTION_META_CONFIG_PATH)).toHaveLength(2);
    });

    it('does not let a system content type remove or rename elements when the exempt types cannot be read, and reads them again next time', async () => {
      let lookupFails = true;
      serve({
        [`GET /contenttype/${SECTION_META_TYPE_ID}`]: systemTypeWithId(SECTION_META_TYPE_ID),
        [`GET ${SECTION_META_CONFIG_PATH}`]: () => {
          if (lookupFails) throw new Error('config unavailable');
          return SECTION_META_CONFIG;
        },
        [`GET ${CREDENTIALS_PATH}`]: () => ({ userExtensibleObjectID: EXTENDED_USER_TYPE_ID }),
      });
      expect((await resource.get(SECTION_META_TYPE_ID)).canRemoveOrRenameElements).toBe(false);
      lookupFails = false;
      expect((await resource.get(SECTION_META_TYPE_ID)).canRemoveOrRenameElements).toBe(true);
    });

    it.each([
      ['Extended User', EXTENDED_USER_TYPE_ID, SECTION_META_CONFIG_PATH],
      ['Section Meta Data', SECTION_META_TYPE_ID, CREDENTIALS_PATH],
    ])('lets the %s system content type remove and rename elements when the other exempt type cannot be read', async (_label, typeId, failingPath) => {
      serve({
        [`GET /contenttype/${typeId}`]: systemTypeWithId(typeId),
        ...exemptLookups(),
        [`GET ${failingPath}`]: rejectingWith('forbidden'),
      });
      expect((await resource.get(typeId)).canRemoveOrRenameElements).toBe(true);
    });

    it('reads only the exempt type that could not be read again next time', async () => {
      let credentialsFail = true;
      serve({
        [`GET /contenttype/${EXTENDED_USER_TYPE_ID}`]: systemTypeWithId(EXTENDED_USER_TYPE_ID),
        ...exemptLookups(),
        [`GET ${CREDENTIALS_PATH}`]: () => {
          if (credentialsFail) throw new Error('credentials unavailable');
          return { userExtensibleObjectID: EXTENDED_USER_TYPE_ID };
        },
      });
      expect((await resource.get(EXTENDED_USER_TYPE_ID)).canRemoveOrRenameElements).toBe(false);
      credentialsFail = false;
      expect((await resource.get(EXTENDED_USER_TYPE_ID)).canRemoveOrRenameElements).toBe(true);
      expect(callsTo('GET', SECTION_META_CONFIG_PATH)).toHaveLength(1);
      expect(callsTo('GET', CREDENTIALS_PATH)).toHaveLength(2);
    });

    it('blocks removing an element exactly when canRemoveOrRenameElements is false', async () => {
      serve({ [`GET ${SYSTEM_CONTENT_TYPE_PATH}`]: systemContentType, [`GET /contenttype/${SECTION_META_TYPE_ID}`]: systemTypeWithId(SECTION_META_TYPE_ID), [`PUT /contenttype/${SECTION_META_TYPE_ID}`]: () => undefined, ...exemptLookups() });
      const blocked = await resource.get(SYSTEM_CONTENT_TYPE_ID);
      const allowed = await resource.get(SECTION_META_TYPE_ID);
      blocked.removeField('Title');
      allowed.removeField('Title');
      await expect(blocked.save(NO_WAIT)).rejects.toThrow(/system content type/);
      await allowed.save(NO_WAIT);
      expect(callsTo('PUT', `/contenttype/${SECTION_META_TYPE_ID}`)).toHaveLength(1);
    });
  });

  describe('system content type guard lookups', () => {
    it('still blocks a removal when the exempt content type lookups fail', async () => {
      serve({
        [`GET ${SYSTEM_CONTENT_TYPE_PATH}`]: systemContentType,
        [`GET ${SECTION_META_CONFIG_PATH}`]: rejectingWith('config unavailable'),
        [`GET ${CREDENTIALS_PATH}`]: rejectingWith('credentials unavailable'),
      });
      const ct = await resource.get(SYSTEM_CONTENT_TYPE_ID);
      ct.removeField('Title');

      await expect(ct.save(NO_WAIT)).rejects.toThrow('Cannot remove element "Title" from content type "System CT" because it is a system content type.');
      expect(callsTo('PUT', SYSTEM_CONTENT_TYPE_PATH)).toHaveLength(0);
    });

    it('reads the exempt content type IDs once when a blocked save is retried', async () => {
      serve({
        [`GET ${SYSTEM_CONTENT_TYPE_PATH}`]: systemContentType,
        [`GET ${SECTION_META_CONFIG_PATH}`]: () => SECTION_META_CONFIG,
        [`GET ${CREDENTIALS_PATH}`]: () => ({ userExtensibleObjectID: 420 }),
      });
      const ct = await resource.get(SYSTEM_CONTENT_TYPE_ID);
      ct.removeField('Title');

      await expect(ct.save(NO_WAIT)).rejects.toThrow(/system content type/);
      await expect(ct.save(NO_WAIT)).rejects.toThrow(/system content type/);

      expect(callsTo('GET', SECTION_META_CONFIG_PATH)).toHaveLength(1);
      expect(callsTo('GET', CREDENTIALS_PATH)).toHaveLength(1);
    });

    it('names every removed element when several are removed', async () => {
      serve({
        [`GET ${SYSTEM_CONTENT_TYPE_PATH}`]: systemContentType,
        [`GET ${SECTION_META_CONFIG_PATH}`]: () => SECTION_META_CONFIG,
        [`GET ${CREDENTIALS_PATH}`]: () => ({ userExtensibleObjectID: 420 }),
      });
      const ct = await resource.get(SYSTEM_CONTENT_TYPE_ID);
      ct.removeField('Title');
      ct.removeField('Summary');

      await expect(ct.save(NO_WAIT)).rejects.toThrow('Cannot remove elements "Title", "Summary" from content type "System CT"');
    });
  });

  describe('reading element types and editors', () => {
    it('reads an HTML editor as "Editor <id>" when the editor list cannot be read', async () => {
      serve({
        'GET /htmlEditor': rejectingWith('editors unavailable'),
        [`GET ${CONTENT_TYPE_PATH}`]: () => rawContentType({
          contentTypeElements: [rawElement(2, 'Body', { type: 3, contentTypeElementConfiguration: { editorID: TINYMCE_EDITOR_ID } })],
        }),
      });

      const ct = await resource.get(CONTENT_TYPE_ID);

      expect(ct.fields.Body.editor).toBe(`Editor ${TINYMCE_EDITOR_ID}`);
    });

    it('reads an element type ID missing from the type list as "Type <id>"', async () => {
      serve({
        [`GET ${CONTENT_TYPE_PATH}`]: () => rawContentType({ contentTypeElements: [rawElement(2, 'Widget', { type: UNLISTED_TYPE_ID })] }),
      });

      const ct = await resource.get(CONTENT_TYPE_ID);

      expect(ct.fields.Widget.type).toBe(`Type ${UNLISTED_TYPE_ID}`);
    });
  });

  describe('create() editors and properties', () => {
    const serveCreate = (names: () => unknown = () => []) => serve({
      [`GET ${NAMES_PATH}`]: names,
      [`POST ${CREATE_PATH}`]: createdContentType,
    });

    it('rejects an unknown editor, lists the valid editors and sends no POST', async () => {
      serveCreate();

      await expect(resource.create({ name: 'New CT', elements: [{ name: 'Body', type: 'HTML', editor: 'Quill' }] }, NO_WAIT))
        .rejects.toThrow('Unknown editor "Quill". Valid options: "Standard Textarea", "TinyMCE"');
      expect(callsTo('POST', CREATE_PATH)).toHaveLength(0);
    });

    it('rejects an editor on a non-HTML element and sends no POST', async () => {
      serveCreate();

      await expect(resource.create({ name: 'New CT', elements: [{ name: 'Title', type: 'Plain Text', editor: 'TinyMCE' }] }, NO_WAIT))
        .rejects.toThrow('Element "Title" is type "Plain Text" — editor is only valid for HTML elements');
      expect(callsTo('POST', CREATE_PATH)).toHaveLength(0);
    });

    it('reads the editor list once before posting several HTML elements with editors', async () => {
      serveCreate();

      await resource.create({
        name: 'New CT',
        elements: [{ name: 'Body', type: 'HTML', editor: 'TinyMCE' }, { name: 'Intro', type: 'HTML', editor: 'Standard Textarea' }],
      }, NO_WAIT);

      const calls = recordedCalls();
      const postIndex = calls.findIndex((c) => c.method === 'POST');
      expect(calls.slice(0, postIndex).filter((c) => c.path === '/htmlEditor')).toHaveLength(1);
      const configurations = sentElements('POST', CREATE_PATH).filter((el) => el.name !== 'Name').map((el) => el.contentTypeElementConfiguration);
      expect(configurations).toEqual([{ editorID: TINYMCE_EDITOR_ID }, { editorID: STANDARD_TEXTAREA_EDITOR_ID }]);
    });

    it.each([
      ['the given workflow and user level as strings', { workflow: 7, minUserLevel: 'moderator' }, { workflow: '7', minAuthLevel: '1' }],
      ['an empty workflow and the contributor level by default', {}, { workflow: '', minAuthLevel: '2' }],
    ])('sends %s', async (_label, options, expected) => {
      serveCreate();

      await resource.create({ name: 'New CT', elements: TITLE_ELEMENT, ...options }, NO_WAIT);

      expect(sentBody('POST', CREATE_PATH)).toMatchObject(expected);
    });

    it('rejects and sends no POST when the existing content type names cannot be read', async () => {
      serveCreate(rejectingWith('names unavailable'));

      await expect(resource.create({ name: 'New CT', elements: TITLE_ELEMENT }, NO_WAIT)).rejects.toThrow('names unavailable');
      expect(callsTo('POST', CREATE_PATH)).toHaveLength(0);
    });

    it('reads the existing names again on the next create after a failed read', async () => {
      let namesReads = 0;
      serveCreate(() => {
        namesReads++;
        if (namesReads === 1) throw new Error('names unavailable');
        return [{ id: 101, name: 'New CT', alias: 'New CT', type: 10 }];
      });

      await expect(resource.create({ name: 'New CT', elements: TITLE_ELEMENT }, NO_WAIT)).rejects.toThrow('names unavailable');
      await resource.create({ name: 'New CT', elements: TITLE_ELEMENT }, NO_WAIT);

      expect(callsTo('GET', NAMES_PATH)).toHaveLength(2);
      expect(sentBody('POST', CREATE_PATH).name).toBe('New CT (1)');
    });
  });

  describe('layouts', () => {
    const LAYOUT_TYPE_CONFIG_PATH = '/config/contentType.layoutContentType';
    const RENAMED_LAYOUT_TYPE_ID = 7;
    const LAYOUT_TYPE_ELEMENTS = [
      { id: 1, name: 'name', type: 1 },
      { id: 2, name: 'formatcode', type: 1 },
      { id: 4, name: 'extension', type: 1 },
      { id: 5, name: 'Format Processor', type: 13 },
      { id: 6, name: 'syntax', type: 13 },
    ];
    const LAYOUT_SYNTAXES = [{ id: 1, name: 'HTML/XML' }];
    const LAYOUT_PROCESSORS = [{ id: 20, name: 'Handlebars Content' }];
    const CONFIG_READ_DELAY_MS = 20;
    const NOT_CONFIGURED = "The instance configuration doesn't name a Content Layout content type";
    const COULD_NOT_READ = 'Could not read the Content Layout content type from the instance configuration';
    const layoutTypeConfig = (value?: string) => () => ({ name: 'contentType.layoutContentType', type: 'contentType', value });
    const renamedLayoutTypeConfig = layoutTypeConfig(String(RENAMED_LAYOUT_TYPE_ID));
    const configReads = () => callsTo('GET', LAYOUT_TYPE_CONFIG_PATH);
    const configApiError = (statusCode: number, errorText: string) => new T4ApiError({
      statusCode, statusText: '', responseBody: { errorText }, requestUrl: LAYOUT_TYPE_CONFIG_PATH, requestMethod: 'GET',
    });

    function serveLayout(configRoute: () => unknown) {
      serve({
        [`GET ${CONTENT_TYPE_PATH}`]: () => rawContentType(),
        [`GET /layout/contenttype/${CONTENT_TYPE_ID}/en`]: () => [{ id: 100, name: 'text/html', lastModified: 0 }],
        'GET /layout/100/en': () => ({ id: 100, name: 'text/html', lastModified: 0, elements: {} }),
        [`GET ${LAYOUT_TYPE_CONFIG_PATH}`]: configRoute,
        [`GET /contenttype/${RENAMED_LAYOUT_TYPE_ID}`]: () => ({ id: RENAMED_LAYOUT_TYPE_ID, name: 'TemplateFormat', alias: 'Renamed layouts', type: 30, contentTypeElements: LAYOUT_TYPE_ELEMENTS }),
        'GET /syntaxType': () => LAYOUT_SYNTAXES,
        'GET /publishProcessor/20': () => LAYOUT_PROCESSORS,
        [`PUT /layout/${CONTENT_TYPE_ID}`]: () => ({ id: 101, name: 'text/new', lastModified: 0, elements: {} }),
      });
    }

    async function readLayoutOnNewContentType() {
      const ct = await resource.get(CONTENT_TYPE_ID);
      return ct.layouts.get('text/html');
    }

    it('reads the Content Layout content type from the instance configuration, not by name', async () => {
      serveLayout(renamedLayoutTypeConfig);
      const layout = await readLayoutOnNewContentType();
      expect(layout.name).toBe('text/html');
      expect(callsTo('GET', `/contenttype/${RENAMED_LAYOUT_TYPE_ID}`)).toHaveLength(1);
      expect(request.mock.calls.filter(([call]) => call.path.startsWith('/contenttype?') || call.path.startsWith('/contenttype/?'))).toHaveLength(0);
    });

    it.each([
      ['0', '0'],
      ['not a number', 'abc'],
      ['missing', undefined],
    ])('get() throws when the configured Content Layout content type is %s', async (_label, value) => {
      serveLayout(layoutTypeConfig(value));
      const ct = await resource.get(CONTENT_TYPE_ID);
      await expect(ct.layouts.get('text/html')).rejects.toThrow(
        `${NOT_CONFIGURED} (contentType.layoutContentType is "${value ?? ''}").`,
      );
    });

    it('get() reports an unset Content Layout content type option as not configured', async () => {
      const notSet = configApiError(409, 'Config option not set: contentType.layoutContentType');
      serveLayout(() => { throw notSet; });
      const error = await rejectionOf(readLayoutOnNewContentType());
      expect(error.message).toBe(`${NOT_CONFIGURED} (contentType.layoutContentType is not set).`);
      expect(error.cause).toBe(notSet);
    });

    it('get() keeps a failed configuration read as the cause', async () => {
      const configFailure = configApiError(500, 'config unavailable');
      serveLayout(() => { throw configFailure; });
      const error = await rejectionOf(readLayoutOnNewContentType());
      expect(error.message).toBe(COULD_NOT_READ);
      expect(error.cause).toBe(configFailure);
    });

    it('reads the Content Layout content type once per client until the cache is cleared', async () => {
      serveLayout(renamedLayoutTypeConfig);
      await readLayoutOnNewContentType();
      await readLayoutOnNewContentType();
      expect(configReads()).toHaveLength(1);

      invalidateAllCaches();
      await readLayoutOnNewContentType();
      expect(configReads()).toHaveLength(2);
    });

    it('does not keep a Content Layout content type read that resolves after invalidateAllCaches()', async () => {
      serveLayout(async () => {
        await delay(CONFIG_READ_DELAY_MS);
        return renamedLayoutTypeConfig();
      });
      const ct = await resource.get(CONTENT_TYPE_ID);
      const firstCreate = ct.layouts.create({ name: 'text/first', code: '' });
      await vi.waitFor(() => expect(configReads()).toHaveLength(1), { interval: 1 });
      invalidateAllCaches();
      await firstCreate;

      await ct.layouts.create({ name: 'text/second', code: '' });
      expect(configReads()).toHaveLength(2);
    });

    it('does not cache a failed Content Layout content type read', async () => {
      let failNextRead = true;
      serveLayout(() => {
        if (!failNextRead) return renamedLayoutTypeConfig();
        failNextRead = false;
        throw configApiError(500, 'config unavailable');
      });
      await expect(readLayoutOnNewContentType()).rejects.toThrow(COULD_NOT_READ);
      await readLayoutOnNewContentType();
      await readLayoutOnNewContentType();
      expect(configReads()).toHaveLength(2);
    });
  });

  describe('validation rules', () => {
    it('skips length validation and keeps the empty rule set when the rules endpoint returns an empty body', async () => {
      request.mockResolvedValue(undefined);
      const rules = new ValidationRules(http);

      await expect(rules.assertContentTypeName('n'.repeat(1000))).resolves.toBeUndefined();
      await rules.assertContentTypeName('Another name');

      expect(request).toHaveBeenCalledTimes(1);
    });
  });
});
