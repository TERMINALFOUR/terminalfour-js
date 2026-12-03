import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ContentTypeResource } from '../src/resources/content-type-resource.js';
import { ContentTypeConditional, RawConditional } from '../src/content-type-conditionals.js';
import { HttpClient } from '../src/http-client.js';
import { ELEMENT_TYPES, HTML_EDITORS } from './helpers.js';

const CONTENT_TYPE_ID = 7;
const CONTENT_TYPE_PATH = `/contenttype/${CONTENT_TYPE_ID}`;
const LIST_PATH = '/list/10/en?override=false';
const NO_WAIT = { wait: false } as const;
const SYSTEM_CONTENT_TYPE = 30;

const GROUP_SEARCH = {
  groupAllowed: [
    { id: 31, name: 'International Admissions', membersCount: 1, enabled: true, ldap: false, children: [], groupChildren: [] },
  ],
};
const SIZE_LIST = { id: 10, name: 'Sizes', items: [{ id: 100, name: 'Small' }, { id: 101, name: 'Large' }] };

function rawElement(id: number, name: string, type = 1, listId = 0) {
  return { id, name, description: '', type, compulsory: false, maxSize: 80, listId, shown: true, sequence: id };
}

const STORED_CONDITIONAL: RawConditional = {
  id: 5,
  conditionType: 'ELEMENT',
  conditionRule: 'CONTAINS',
  conditionElement: 2,
  conditionValue: 'Foo',
  contentType: CONTENT_TYPE_ID,
  elements: [{ id: 9, elementId: 3 }],
};

function rawContentType(overrides: Record<string, unknown> = {}) {
  return {
    id: CONTENT_TYPE_ID,
    name: 'Article',
    alias: 'Article',
    description: '',
    type: 10,
    minAuthLevel: 2,
    workflow: 0,
    enableDirectEdit: true,
    elementIdforFilename: 1,
    sharedGroups: [],
    primaryGroup: { id: null },
    contentTypeElements: [
      rawElement(1, 'Name'),
      rawElement(2, 'Title'),
      rawElement(3, 'Notes'),
      rawElement(4, 'Size', 7, 10),
    ],
    ...overrides,
  };
}

describe('ContentType conditionals', () => {
  let http: HttpClient;
  let request: ReturnType<typeof vi.fn>;
  let resource: ContentTypeResource;
  let stored: ReturnType<typeof rawContentType>;

  function mockInstance(contentType = stored) {
    request.mockImplementation(async (options: { method: string; path: string }) => {
      if (options.path === '/type/') return ELEMENT_TYPES;
      if (options.path === '/htmlEditor') return HTML_EDITORS;
      if (options.path === '/groupSearch') return GROUP_SEARCH;
      if (options.path === LIST_PATH) return SIZE_LIST;
      if (options.path === CONTENT_TYPE_PATH && options.method === 'GET') return contentType;
      if (options.path === CONTENT_TYPE_PATH && options.method === 'PUT') return undefined;
      throw new Error(`Unexpected: ${options.method} ${options.path}`);
    });
  }

  function requestsTo(method: string, path: string) {
    return request.mock.calls.filter(([options]) => options.method === method && options.path === path);
  }

  function putBody(): Record<string, unknown> {
    const [[options]] = requestsTo('PUT', CONTENT_TYPE_PATH);
    return options.body;
  }

  beforeEach(() => {
    request = vi.fn();
    http = { request } as unknown as HttpClient;
    resource = new ContentTypeResource(http);
    stored = rawContentType({ conditionals: [STORED_CONDITIONAL] });
  });

  describe('get', () => {
    it('reads stored conditionals with friendly names', async () => {
      mockInstance();
      const contentType = await resource.get(CONTENT_TYPE_ID);
      expect(contentType.conditionals).toEqual([{ if: { element: 'Title', contains: 'Foo' }, show: ['Notes'] }]);
    });

    it('reads a group condition by group name', async () => {
      const groupConditional = { ...STORED_CONDITIONAL, conditionType: 'USER', conditionRule: 'IN_GROUP', conditionValue: '31', conditionElement: undefined };
      mockInstance(rawContentType({ conditionals: [groupConditional] }));
      const contentType = await resource.get(CONTENT_TYPE_ID);
      expect(contentType.conditionals[0].if).toEqual({ userInGroup: 'International Admissions' });
    });

    it('reads a list condition by item name', async () => {
      const listConditional = { ...STORED_CONDITIONAL, conditionElement: 4, conditionValue: '101' };
      mockInstance(rawContentType({ conditionals: [listConditional] }));
      const contentType = await resource.get(CONTENT_TYPE_ID);
      expect(contentType.conditionals[0].if).toEqual({ element: 'Size', contains: 'Large' });
    });

    it('returns no conditionals when the content type has none', async () => {
      mockInstance(rawContentType({ conditionals: [] }));
      const contentType = await resource.get(CONTENT_TYPE_ID);
      expect(contentType.conditionals).toEqual([]);
    });

    it('returns no conditionals when the instance does not send the property', async () => {
      mockInstance(rawContentType());
      const contentType = await resource.get(CONTENT_TYPE_ID);
      expect(contentType.conditionals).toEqual([]);
    });

    it('makes no group request when no conditional refers to a group', async () => {
      mockInstance();
      await resource.get(CONTENT_TYPE_ID);
      expect(requestsTo('GET', '/groupSearch')).toHaveLength(0);
    });

    it('does not list conditionals on the summary returned by list()', async () => {
      request.mockResolvedValue([rawContentType()]);
      const [summary] = await resource.list();
      expect('conditionals' in summary).toBe(false);
    });
  });

  describe('save', () => {
    it('writes unchanged conditionals back exactly as they were read', async () => {
      mockInstance();
      const contentType = await resource.get(CONTENT_TYPE_ID);
      await contentType.save(NO_WAIT);
      expect(putBody().conditionals).toEqual([STORED_CONDITIONAL]);
    });

    it('does not add a conditionals property when the instance sent none and none were set', async () => {
      mockInstance(rawContentType());
      const contentType = await resource.get(CONTENT_TYPE_ID);
      await contentType.save(NO_WAIT);
      expect('conditionals' in putBody()).toBe(false);
    });

    it('keeps conditionals when an unrelated property changes', async () => {
      mockInstance();
      const contentType = await resource.get(CONTENT_TYPE_ID);
      contentType.description = 'Changed';
      await contentType.save(NO_WAIT);
      expect(putBody().conditionals).toEqual([STORED_CONDITIONAL]);
    });

    it('writes a conditional that was added', async () => {
      mockInstance();
      const contentType = await resource.get(CONTENT_TYPE_ID);
      contentType.conditionals.push({ if: { element: 'Size', contains: 'Small' }, show: ['Notes'] });
      await contentType.save(NO_WAIT);
      expect(putBody().conditionals).toEqual([
        STORED_CONDITIONAL,
        { conditionType: 'ELEMENT', conditionRule: 'CONTAINS', conditionElement: 4, conditionValue: '100', elements: [{ elementId: 3 }] },
      ]);
    });

    it('detects a change made inside an existing conditional', async () => {
      mockInstance();
      const contentType = await resource.get(CONTENT_TYPE_ID);
      contentType.conditionals[0].show.push('Size');
      await contentType.save(NO_WAIT);
      expect(putBody().conditionals).toEqual([
        { conditionType: 'ELEMENT', conditionRule: 'CONTAINS', conditionElement: 2, conditionValue: 'Foo', elements: [{ elementId: 3 }, { elementId: 4 }] },
      ]);
    });

    it('clears conditionals when the list is emptied', async () => {
      mockInstance();
      const contentType = await resource.get(CONTENT_TYPE_ID);
      contentType.conditionals = [];
      await contentType.save(NO_WAIT);
      expect(putBody().conditionals).toEqual([]);
    });

    it('writes a conditional that refers to a field added in the same save', async () => {
      mockInstance();
      const contentType = await resource.get(CONTENT_TYPE_ID);
      await contentType.addField({ name: 'Extra', type: 'Plain Text' });
      contentType.conditionals.push({ if: { element: 'Title', isNotEmpty: true }, show: ['Extra'] });
      await contentType.save(NO_WAIT);
      const [, added] = putBody().conditionals as RawConditional[];
      expect(added.elements[0].elementId).toBeLessThan(0);
    });

    it('rejects an invalid conditional before sending anything', async () => {
      mockInstance();
      const contentType = await resource.get(CONTENT_TYPE_ID);
      contentType.conditionals.push({ if: { element: 'Missing', isEmpty: true }, show: ['Notes'] });
      await expect(contentType.save(NO_WAIT)).rejects.toThrow('Element "Missing" does not exist on this content type');
      expect(requestsTo('PUT', CONTENT_TYPE_PATH)).toHaveLength(0);
    });

    it('rejects adding a conditional to a system content type', async () => {
      mockInstance(rawContentType({ type: SYSTEM_CONTENT_TYPE, conditionals: [] }));
      const contentType = await resource.get(CONTENT_TYPE_ID);
      contentType.conditionals.push({ if: { element: 'Title', isEmpty: true }, show: ['Notes'] });
      await expect(contentType.save(NO_WAIT)).rejects.toThrow('Cannot change conditionals on content type "Article" because it is a system content type');
      expect(requestsTo('PUT', CONTENT_TYPE_PATH)).toHaveLength(0);
    });

    it('rejects removing a conditional from a system content type', async () => {
      mockInstance(rawContentType({ type: SYSTEM_CONTENT_TYPE, conditionals: [STORED_CONDITIONAL] }));
      const contentType = await resource.get(CONTENT_TYPE_ID);
      contentType.conditionals = [];
      await expect(contentType.save(NO_WAIT)).rejects.toThrow('system content type');
    });

    it('still saves a system content type whose conditionals are unchanged', async () => {
      mockInstance(rawContentType({ type: SYSTEM_CONTENT_TYPE, conditionals: [STORED_CONDITIONAL] }));
      const contentType = await resource.get(CONTENT_TYPE_ID);
      await contentType.save(NO_WAIT);
      expect(putBody().conditionals).toEqual([STORED_CONDITIONAL]);
    });

    it('reuses what it wrote on the next save', async () => {
      mockInstance();
      const contentType = await resource.get(CONTENT_TYPE_ID);
      contentType.conditionals.push({ if: { userAtLeast: 'moderator' }, show: ['Size'] });
      await contentType.save(NO_WAIT);
      const firstBody = putBody().conditionals;
      request.mockClear();
      await contentType.save(NO_WAIT);
      expect(putBody().conditionals).toEqual(firstBody);
    });

    it('keeps a stored conditional it cannot represent when the list is cleared', async () => {
      const unrecognised = { ...STORED_CONDITIONAL, conditionRule: 'STARTS_WITH' };
      mockInstance(rawContentType({ conditionals: [unrecognised] }));
      const contentType = await resource.get(CONTENT_TYPE_ID);
      contentType.conditionals = [];
      await contentType.save(NO_WAIT);
      expect(putBody().conditionals).toEqual([unrecognised]);
    });

    it('keeps stored conditionals when a content type is built without a baseline', async () => {
      mockInstance();
      const readBack = await resource.get(CONTENT_TYPE_ID);
      const { ContentType } = await import('../src/resources/content-type-resource.js');
      const { conditionals: _ignored, ...data } = readBack;
      const rebuilt = new ContentType({ ...data, conditionals: [] } as never, http, stored as never);
      await rebuilt.save(NO_WAIT);
      expect(putBody().conditionals).toEqual([STORED_CONDITIONAL]);
    });
  });

  describe('update', () => {
    it('replaces the conditionals', async () => {
      mockInstance();
      const replacement: ContentTypeConditional[] = [{ if: { element: 'Title', isEmpty: true }, show: ['Size'] }];
      await resource.update(CONTENT_TYPE_ID, { conditionals: replacement }, NO_WAIT);
      expect(putBody().conditionals).toEqual([
        { conditionType: 'ELEMENT', conditionRule: 'EMPTY', conditionElement: 2, elements: [{ elementId: 4 }] },
      ]);
    });

    it('clears the conditionals with an empty list', async () => {
      mockInstance();
      await resource.update(CONTENT_TYPE_ID, { conditionals: [] }, NO_WAIT);
      expect(putBody().conditionals).toEqual([]);
    });

    it('leaves the conditionals alone when the option is omitted', async () => {
      mockInstance();
      await resource.update(CONTENT_TYPE_ID, { description: 'Changed' }, NO_WAIT);
      expect(putBody().conditionals).toEqual([STORED_CONDITIONAL]);
    });

    it('lets a conditional refer to a field added in the same update', async () => {
      mockInstance();
      await resource.update(CONTENT_TYPE_ID, {
        addFields: [{ name: 'Extra', type: 'Plain Text' }],
        conditionals: [{ if: { element: 'Title', isNotEmpty: true }, show: ['Extra'] }],
      }, NO_WAIT);
      const [conditional] = putBody().conditionals as RawConditional[];
      expect(conditional.elements[0].elementId).toBeLessThan(0);
    });

    it('keeps conditionals that were not changed when a field is renamed', async () => {
      mockInstance();
      await resource.update(CONTENT_TYPE_ID, { updateFields: [{ name: 'Title', newName: 'Headline' }] }, NO_WAIT);
      expect(putBody().conditionals).toEqual([STORED_CONDITIONAL]);
    });

    it('rejects a misspelt option', async () => {
      mockInstance();
      await expect(resource.update(CONTENT_TYPE_ID, { conditional: [] } as never, NO_WAIT)).rejects.toThrow('conditional');
    });
  });

  describe('create', () => {
    const CREATED_ID = 55;
    const CREATED_PATH = `/contenttype/${CREATED_ID}`;

    function mockCreate() {
      const createdRaw = rawContentType({
        id: CREATED_ID,
        name: 'Created',
        alias: 'Created',
        conditionals: [{ ...STORED_CONDITIONAL, contentType: CREATED_ID }],
      });
      request.mockImplementation(async (options: { method: string; path: string }) => {
        if (options.path === '/type/') return ELEMENT_TYPES;
        if (options.path === '/htmlEditor') return HTML_EDITORS;
        if (options.path === '/contenttype?excludeElements=true') return [];
        if (options.method === 'POST' && options.path === '/contenttype') return { ...createdRaw, conditionals: [] };
        if (options.method === 'GET' && options.path === CREATED_PATH) return createdRaw;
        throw new Error(`Unexpected: ${options.method} ${options.path}`);
      });
    }

    function postBody(): Record<string, unknown> {
      const [[options]] = requestsTo('POST', '/contenttype');
      return options.body;
    }

    const createData = {
      name: 'Created',
      elements: [{ name: 'Title', type: 'Plain Text' }, { name: 'Notes', type: 'Plain Text' }],
      conditionals: [{ if: { element: 'Title', isNotEmpty: true as const }, show: ['Notes'] }],
    };

    it('sends conditionals that refer to the new elements by their temporary IDs', async () => {
      mockCreate();
      await resource.create(createData, NO_WAIT);
      const [conditional] = postBody().conditionals as RawConditional[];
      const elements = postBody().contentTypeElements as Array<{ id: number; name: string }>;
      const idOf = (name: string) => elements.find((element) => element.name === name)!.id;
      expect(conditional).toEqual({
        conditionType: 'ELEMENT',
        conditionRule: 'NOT_EMPTY',
        conditionElement: idOf('Title'),
        elements: [{ elementId: idOf('Notes') }],
      });
    });

    it('lets a conditional refer to the Name element', async () => {
      mockCreate();
      await resource.create({ ...createData, conditionals: [{ if: { element: 'Name', isNotEmpty: true }, show: ['Notes'] }] }, NO_WAIT);
      expect((postBody().conditionals as RawConditional[])[0].conditionElement).toBe(1);
    });

    it('returns the content type with the conditionals the server stored', async () => {
      mockCreate();
      const created = await resource.create(createData, NO_WAIT);
      expect(created.conditionals).toEqual([{ if: { element: 'Title', contains: 'Foo' }, show: ['Notes'] }]);
    });

    it('sends no conditionals when none are given', async () => {
      mockCreate();
      await resource.create({ name: 'Created', elements: [{ name: 'Title', type: 'Plain Text' }] }, NO_WAIT);
      expect(postBody().conditionals).toEqual([]);
    });

    it('rejects an invalid conditional before any request is made', async () => {
      mockCreate();
      const invalid = { ...createData, conditionals: [{ if: { element: 'Missing', isEmpty: true as const }, show: ['Notes'] }] };
      await expect(resource.create(invalid, NO_WAIT)).rejects.toThrow('Element "Missing" does not exist on this content type');
      expect(requestsTo('POST', '/contenttype')).toHaveLength(0);
      expect(requestsTo('GET', '/contenttype?excludeElements=true')).toHaveLength(0);
    });
  });
});
