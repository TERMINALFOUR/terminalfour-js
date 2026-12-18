import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ContentTypeResource } from '../src/resources/content-type-resource.js';
import { ContentTypeConditional, RawConditional } from '../src/content-type-conditionals.js';
import { HttpClient } from '../src/http-client.js';
import { ELEMENT_TYPES, HTML_EDITORS, RequestMock, rejectionOf } from './helpers.js';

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

    describe('groups that share a name', () => {
      const SHARED_NAME = 'Editors';

      const TWO_GROUPS_SAME_NAME = {
        groupAllowed: [31, 32].map((id) => ({ id, name: SHARED_NAME, membersCount: 1, enabled: true, ldap: false, children: [], groupChildren: [] })),
      };

      const groupRule = (id: number, groupId: string): RawConditional => ({
        ...STORED_CONDITIONAL, id, conditionType: 'USER', conditionRule: 'IN_GROUP', conditionValue: groupId, conditionElement: undefined,
      });

      function mockSharedGroups() {
        request.mockImplementation(async (options: { method: string; path: string }) => {
          if (options.path === '/type/') return ELEMENT_TYPES;
          if (options.path === '/htmlEditor') return HTML_EDITORS;
          if (options.path === '/groupSearch') return TWO_GROUPS_SAME_NAME;
          if (options.path === CONTENT_TYPE_PATH && options.method === 'GET') {
            return rawContentType({ conditionals: [groupRule(5, '31'), groupRule(6, '32')] });
          }
          if (options.path === CONTENT_TYPE_PATH && options.method === 'PUT') return undefined;
          throw new Error(`Unexpected: ${options.method} ${options.path}`);
        });
      }

      it('reads each rule with its group ID instead of the shared name', async () => {
        mockSharedGroups();
        const contentType = await resource.get(CONTENT_TYPE_ID);
        expect(contentType.conditionals.map((conditional) => conditional.if)).toEqual([{ userInGroup: 31 }, { userInGroup: 32 }]);
      });

      it('keeps the second group when the first rule is removed', async () => {
        mockSharedGroups();
        const contentType = await resource.get(CONTENT_TYPE_ID);
        contentType.conditionals.splice(0, 1);
        await contentType.save(NO_WAIT);
        expect(putBody().conditionals).toEqual([groupRule(6, '32')]);
      });

      it('keeps the first group when the second rule is removed', async () => {
        mockSharedGroups();
        const contentType = await resource.get(CONTENT_TYPE_ID);
        contentType.conditionals.splice(1, 1);
        await contentType.save(NO_WAIT);
        expect(putBody().conditionals).toEqual([groupRule(5, '31')]);
      });
    });

    describe('list items', () => {
      const LANGUAGE = 'fr';
      const ENCODED_LIST = { id: 10, name: 'Sizes', items: [{ id: 100, name: 'Tom &amp; Jerry' }, { id: 101, name: 'Large' }] };
      const listConditional = { ...STORED_CONDITIONAL, conditionElement: 4, conditionValue: '100' };

      function mockFrenchList() {
        request.mockImplementation(async (options: { method: string; path: string }) => {
          if (options.path === '/type/') return ELEMENT_TYPES;
          if (options.path === '/htmlEditor') return HTML_EDITORS;
          if (options.path === `/list/10/${LANGUAGE}?override=false`) return ENCODED_LIST;
          if (options.path === CONTENT_TYPE_PATH && options.method === 'GET') return rawContentType({ conditionals: [listConditional] });
          if (options.path === CONTENT_TYPE_PATH && options.method === 'PUT') return undefined;
          throw new Error(`Unexpected: ${options.method} ${options.path}`);
        });
        resource = new ContentTypeResource(http, LANGUAGE);
      }

      it('reads the list in the client language and decodes item names', async () => {
        mockFrenchList();
        const contentType = await resource.get(CONTENT_TYPE_ID);
        expect(contentType.conditionals[0].if).toEqual({ element: 'Size', contains: 'Tom & Jerry' });
      });

      it('accepts the name it read when the conditional is changed', async () => {
        mockFrenchList();
        const contentType = await resource.get(CONTENT_TYPE_ID);
        contentType.conditionals.push({ if: { element: 'Size', doesNotContain: 'Tom & Jerry' }, show: ['Notes'] });
        await contentType.save(NO_WAIT);
        expect((putBody().conditionals as RawConditional[])[1]).toMatchObject({ conditionRule: 'NOT_CONTAINS', conditionValue: '100' });
      });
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

    it('rejects a conditionals value that is not an array before sending anything', async () => {
      mockInstance();
      const contentType = await resource.get(CONTENT_TYPE_ID);
      contentType.conditionals = null as unknown as ContentTypeConditional[];
      await expect(contentType.save(NO_WAIT)).rejects.toThrow('"conditionals" must be an array');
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

    describe('conditionals the SDK cannot represent', () => {
      const unrecognised = { ...STORED_CONDITIONAL, id: 6, conditionRule: 'STARTS_WITH' };
      const hiddenOnly = () => mockInstance(rawContentType({ conditionals: [unrecognised] }));

      it('keeps one through an unrelated save', async () => {
        hiddenOnly();
        const contentType = await resource.get(CONTENT_TYPE_ID);
        contentType.description = 'Changed';
        await contentType.save(NO_WAIT);
        expect(putBody().conditionals).toEqual([unrecognised]);
      });

      it('keeps one when a rule is added to the list in place', async () => {
        mockInstance(rawContentType({ conditionals: [STORED_CONDITIONAL, unrecognised] }));
        const contentType = await resource.get(CONTENT_TYPE_ID);
        contentType.conditionals.push({ if: { element: 'Title', isEmpty: true }, show: ['Size'] });
        await contentType.save(NO_WAIT);
        expect(putBody().conditionals).toContainEqual(unrecognised);
      });

      it('removes one when a new list replaces the conditionals', async () => {
        mockInstance(rawContentType({ conditionals: [STORED_CONDITIONAL, unrecognised] }));
        const contentType = await resource.get(CONTENT_TYPE_ID);
        contentType.conditionals = [{ if: { element: 'Title', isEmpty: true }, show: ['Size'] }];
        await contentType.save(NO_WAIT);
        expect(putBody().conditionals).toEqual([
          { conditionType: 'ELEMENT', conditionRule: 'EMPTY', conditionElement: 2, elements: [{ elementId: 4 }] },
        ]);
      });

      it('removes one when update() replaces the conditionals', async () => {
        mockInstance(rawContentType({ conditionals: [STORED_CONDITIONAL, unrecognised] }));
        await resource.update(CONTENT_TYPE_ID, { conditionals: [{ if: { element: 'Title', isEmpty: true }, show: ['Size'] }] }, NO_WAIT);
        expect(putBody().conditionals).not.toContainEqual(unrecognised);
      });

      it('rejects replacing the conditionals on a system content type that holds one it cannot represent', async () => {
        mockInstance(rawContentType({ type: SYSTEM_CONTENT_TYPE, conditionals: [unrecognised] }));
        const contentType = await resource.get(CONTENT_TYPE_ID);
        contentType.conditionals = [];
        await expect(contentType.save(NO_WAIT)).rejects.toThrow('system content type');
      });

      it('removes every conditional, including one it cannot represent, when an empty list is assigned', async () => {
        mockInstance(rawContentType({ conditionals: [STORED_CONDITIONAL, unrecognised] }));
        const contentType = await resource.get(CONTENT_TYPE_ID);
        contentType.conditionals = [];
        await contentType.save(NO_WAIT);
        expect(putBody().conditionals).toEqual([]);
      });

      it('removes one it cannot represent when update() is given an empty list', async () => {
        hiddenOnly();
        await resource.update(CONTENT_TYPE_ID, { conditionals: [] }, NO_WAIT);
        expect(putBody().conditionals).toEqual([]);
      });

      it('removes every conditional when the last visible one is deleted from the list', async () => {
        mockInstance(rawContentType({ conditionals: [STORED_CONDITIONAL, unrecognised] }));
        const contentType = await resource.get(CONTENT_TYPE_ID);
        contentType.conditionals.length = 0;
        await contentType.save(NO_WAIT);
        expect(putBody().conditionals).toEqual([]);
      });

      it('keeps the cleared state for the next save', async () => {
        mockInstance(rawContentType({ conditionals: [STORED_CONDITIONAL, unrecognised] }));
        const contentType = await resource.get(CONTENT_TYPE_ID);
        contentType.conditionals = [];
        await contentType.save(NO_WAIT);
        request.mockClear();
        await contentType.save(NO_WAIT);
        expect(putBody().conditionals).toEqual([]);
      });
    });

    describe('a conditional with nothing to show', () => {
      it('is rejected by update() without sending a PUT', async () => {
        mockInstance();
        await expect(
          resource.update(CONTENT_TYPE_ID, { conditionals: [{ if: { userAtLeast: 'admin' }, show: [] }] }, NO_WAIT),
        ).rejects.toThrow('at least one element name');
        expect(requestsTo('PUT', CONTENT_TYPE_PATH)).toHaveLength(0);
      });

      it('is rejected by save() and leaves the stored rules in place', async () => {
        mockInstance();
        const contentType = await resource.get(CONTENT_TYPE_ID);
        contentType.conditionals = [{ if: { userAtLeast: 'admin' }, show: [] }];
        await expect(contentType.save(NO_WAIT)).rejects.toThrow('at least one element name');
        expect(requestsTo('PUT', CONTENT_TYPE_PATH)).toHaveLength(0);
      });
    });

    describe('removing an element', () => {
      const removeNotes = async (conditionals: RawConditional[]) => {
        mockInstance(rawContentType({ conditionals }));
        const contentType = await resource.get(CONTENT_TYPE_ID);
        contentType.removeField('Notes');
        await contentType.save(NO_WAIT);
        return contentType;
      };

      it('drops a conditional that only shows the removed element', async () => {
        await removeNotes([STORED_CONDITIONAL]);
        expect(putBody().conditionals).toEqual([]);
      });

      it('removes the dependent conditional from the returned object', async () => {
        const contentType = await removeNotes([STORED_CONDITIONAL]);
        expect(contentType.conditionals).toEqual([]);
      });

      it('takes the removed element out of the other targets of a conditional', async () => {
        const contentType = await removeNotes([{ ...STORED_CONDITIONAL, elements: [{ id: 9, elementId: 3 }, { id: 10, elementId: 4 }] }]);
        expect(putBody().conditionals).toEqual([{ ...STORED_CONDITIONAL, elements: [{ id: 10, elementId: 4 }] }]);
        expect(contentType.conditionals).toEqual([{ if: { element: 'Title', contains: 'Foo' }, show: ['Size'] }]);
      });

      it('drops a conditional whose condition element was removed', async () => {
        mockInstance();
        const contentType = await resource.get(CONTENT_TYPE_ID);
        contentType.removeField('Title');
        await contentType.save(NO_WAIT);
        expect(putBody().conditionals).toEqual([]);
      });

      it('drops a conditional it cannot represent that shows only the removed element', async () => {
        await removeNotes([{ ...STORED_CONDITIONAL, conditionRule: 'STARTS_WITH' }]);
        expect(putBody().conditionals).toEqual([]);
      });

      it('keeps the next save consistent after the removal', async () => {
        const contentType = await removeNotes([STORED_CONDITIONAL]);
        request.mockClear();
        await contentType.save(NO_WAIT);
        expect(putBody().conditionals).toEqual([]);
      });

      it('takes the removed element out of a conditional it cannot represent', async () => {
        const unrepresentable = { ...STORED_CONDITIONAL, conditionRule: 'STARTS_WITH', elements: [{ id: 9, elementId: 3 }, { id: 10, elementId: 4 }] };
        await removeNotes([unrepresentable]);
        expect(putBody().conditionals).toEqual([{ ...unrepresentable, elements: [{ id: 10, elementId: 4 }] }]);
      });

      it('drops a conditional it cannot represent whose condition element was removed', async () => {
        mockInstance(rawContentType({ conditionals: [{ ...STORED_CONDITIONAL, conditionRule: 'STARTS_WITH' }] }));
        const contentType = await resource.get(CONTENT_TYPE_ID);
        contentType.removeField('Title');
        await contentType.save(NO_WAIT);
        expect(putBody().conditionals).toEqual([]);
      });

      it('drops a new conditional whose condition element is removed in the same save', async () => {
        mockInstance(rawContentType({ conditionals: [] }));
        const contentType = await resource.get(CONTENT_TYPE_ID);
        contentType.conditionals = [{ if: { element: 'Notes', isNotEmpty: true }, show: ['Size'] }];
        contentType.removeField('Notes');
        await contentType.save(NO_WAIT);
        expect(putBody().conditionals).toEqual([]);
        expect(contentType.conditionals).toEqual([]);
      });

      it('rejects a new conditional with nothing to show instead of dropping it, and sends no PUT', async () => {
        mockInstance(rawContentType({ conditionals: [] }));
        const contentType = await resource.get(CONTENT_TYPE_ID);
        contentType.conditionals = [{ if: { userAtLeast: 'admin' }, show: [] }];
        contentType.removeField('Notes');
        await expect(contentType.save(NO_WAIT)).rejects.toThrow('at least one element name');
        expect(requestsTo('PUT', CONTENT_TYPE_PATH)).toHaveLength(0);
      });
    });

    describe('removing an element that a changed conditional used to show', () => {
      it('keeps the conditional the caller changed instead of erasing it', async () => {
        mockInstance();
        const contentType = await resource.get(CONTENT_TYPE_ID);
        contentType.conditionals[0].show = ['Size'];
        contentType.removeField('Notes');
        await contentType.save(NO_WAIT);
        expect(putBody().conditionals).toEqual([
          { conditionType: 'ELEMENT', conditionRule: 'CONTAINS', conditionElement: 2, conditionValue: 'Foo', elements: [{ elementId: 4 }] },
        ]);
        expect(contentType.conditionals).toEqual([{ if: { element: 'Title', contains: 'Foo' }, show: ['Size'] }]);
      });

      it('drops a conditional whose trigger was renamed and then removed', async () => {
        mockInstance();
        const contentType = await resource.get(CONTENT_TYPE_ID);
        contentType.fields.Title.name = 'Headline';
        contentType.fields.Headline = contentType.fields.Title;
        delete contentType.fields.Title;
        contentType.removeField('Headline');
        await contentType.save(NO_WAIT);
        expect(putBody().conditionals).toEqual([]);
        expect(contentType.conditionals).toEqual([]);
      });
    });

    describe('removing the trigger a conditional was read with', () => {
      it('keeps the original target when names are reused after the trigger changed', async () => {
        const withExtra = rawContentType({
          conditionals: [STORED_CONDITIONAL],
          contentTypeElements: [...stored.contentTypeElements, rawElement(5, 'Extra')],
        });
        mockInstance(withExtra);
        const contentType = await resource.get(CONTENT_TYPE_ID);
        contentType.conditionals[0].if = { element: 'Size', isNotEmpty: true };
        contentType.removeField('Title');
        contentType.fields.Notes.name = 'Remarks';
        contentType.fields.Remarks = contentType.fields.Notes;
        delete contentType.fields.Notes;
        contentType.fields.Extra.name = 'Notes';
        contentType.fields.Notes = contentType.fields.Extra;
        delete contentType.fields.Extra;
        await contentType.save(NO_WAIT);
        const [conditional] = putBody().conditionals as RawConditional[];
        expect(conditional.conditionElement).toBe(4);
        expect(conditional.elements).toEqual([{ elementId: 3 }]);
      });
    });

    describe('removing a renamed target', () => {
      const THREE_TARGETS: RawConditional = { ...STORED_CONDITIONAL, elements: [{ id: 9, elementId: 3 }, { id: 10, elementId: 4 }, { id: 11, elementId: 5 }] };

      const withExtra = () => rawContentType({
        conditionals: [THREE_TARGETS],
        contentTypeElements: [...stored.contentTypeElements, rawElement(5, 'Extra')],
      });

      async function renameNotesAndRemoveIt() {
        mockInstance(withExtra());
        const contentType = await resource.get(CONTENT_TYPE_ID);
        contentType.fields.Notes.name = 'Remarks';
        contentType.fields.Remarks = contentType.fields.Notes;
        delete contentType.fields.Notes;
        contentType.removeField('Remarks');
        await contentType.save(NO_WAIT);
        return contentType;
      }

      it('sends the remaining targets and shows them by name', async () => {
        const contentType = await renameNotesAndRemoveIt();
        expect((putBody().conditionals as RawConditional[])[0].elements).toEqual([{ id: 10, elementId: 4 }, { id: 11, elementId: 5 }]);
        expect(contentType.conditionals[0].show).toEqual(['Size', 'Extra']);
      });

      it('keeps the right target when the next save keeps only the first remaining one', async () => {
        const contentType = await renameNotesAndRemoveIt();
        request.mockClear();
        contentType.conditionals[0].show = ['Size'];
        await contentType.save(NO_WAIT);
        expect((putBody().conditionals as RawConditional[])[0].elements).toEqual([{ elementId: 4 }]);
      });
    });

    describe('renaming an element', () => {
      it('lets the next save edit a conditional on the renamed element', async () => {
        mockInstance();
        const renamed = await resource.update(CONTENT_TYPE_ID, { updateFields: [{ name: 'Title', newName: 'Headline' }] }, NO_WAIT);
        expect(renamed.conditionals).toEqual([{ if: { element: 'Headline', contains: 'Foo' }, show: ['Notes'] }]);
        renamed.conditionals[0].show = ['Size'];
        request.mockClear();
        await renamed.save(NO_WAIT);
        expect(putBody().conditionals).toEqual([
          { conditionType: 'ELEMENT', conditionRule: 'CONTAINS', conditionElement: 2, conditionValue: 'Foo', elements: [{ elementId: 4 }] },
        ]);
      });

      it('lets one save rename a field and change the target of its conditional', async () => {
        mockInstance();
        const contentType = await resource.get(CONTENT_TYPE_ID);
        contentType.fields.Title.name = 'Headline';
        contentType.fields.Headline = contentType.fields.Title;
        delete contentType.fields.Title;
        contentType.conditionals[0].show = ['Size'];
        await contentType.save(NO_WAIT);
        expect(putBody().conditionals).toEqual([
          { conditionType: 'ELEMENT', conditionRule: 'CONTAINS', conditionElement: 2, conditionValue: 'Foo', elements: [{ elementId: 4 }] },
        ]);
        expect(contentType.conditionals).toEqual([{ if: { element: 'Headline', contains: 'Foo' }, show: ['Size'] }]);
      });

      it('lets update() rename a field and change the target of its conditional in one call', async () => {
        mockInstance();
        const edited: ContentTypeConditional[] = [{ if: { element: 'Title', contains: 'Foo' }, show: ['Size'] }];
        await resource.update(CONTENT_TYPE_ID, { updateFields: [{ name: 'Title', newName: 'Headline' }], conditionals: edited }, NO_WAIT);
        expect(putBody().conditionals).toEqual([
          { conditionType: 'ELEMENT', conditionRule: 'CONTAINS', conditionElement: 2, conditionValue: 'Foo', elements: [{ elementId: 4 }] },
        ]);
      });

      it('resolves a name that a new element reuses against the final fields', async () => {
        mockInstance();
        const edited: ContentTypeConditional[] = [{ if: { element: 'Headline', isNotEmpty: true }, show: ['Title'] }];
        await resource.update(
          CONTENT_TYPE_ID,
          { updateFields: [{ name: 'Title', newName: 'Headline' }], addFields: [{ name: 'Title', type: 'Plain Text' }], conditionals: edited },
          NO_WAIT,
        );
        const [conditional] = putBody().conditionals as RawConditional[];
        expect(conditional.conditionElement).toBe(2);
        expect(conditional.elements[0].elementId).toBeLessThan(0);
      });

      it('still renames an inherited conditional when a new element reuses the old name', async () => {
        mockInstance();
        const contentType = await resource.get(CONTENT_TYPE_ID);
        contentType.fields.Title.name = 'Headline';
        contentType.fields.Headline = contentType.fields.Title;
        delete contentType.fields.Title;
        await contentType.addField({ name: 'Title', type: 'Plain Text' });
        await contentType.save(NO_WAIT);
        expect(putBody().conditionals).toEqual([STORED_CONDITIONAL]);
        expect(contentType.conditionals).toEqual([{ if: { element: 'Headline', contains: 'Foo' }, show: ['Notes'] }]);
      });

      describe('when a new element takes the old name', () => {
        async function renameTitleAndAddNewTitle() {
          mockInstance();
          const contentType = await resource.get(CONTENT_TYPE_ID);
          contentType.fields.Title.name = 'Headline';
          contentType.fields.Headline = contentType.fields.Title;
          delete contentType.fields.Title;
          await contentType.addField({ name: 'Title', type: 'Plain Text' });
          return contentType;
        }

        it('keeps the original trigger when only the target of a read conditional changes', async () => {
          const contentType = await renameTitleAndAddNewTitle();
          contentType.conditionals[0].show = ['Size'];
          await contentType.save(NO_WAIT);
          expect(putBody().conditionals).toEqual([
            { conditionType: 'ELEMENT', conditionRule: 'CONTAINS', conditionElement: 2, conditionValue: 'Foo', elements: [{ elementId: 4 }] },
          ]);
          expect(contentType.conditionals).toEqual([{ if: { element: 'Headline', contains: 'Foo' }, show: ['Size'] }]);
        });

        it('uses the new element when the same words are assigned explicitly', async () => {
          const contentType = await renameTitleAndAddNewTitle();
          contentType.conditionals = [{ if: { element: 'Title', contains: 'Foo' }, show: ['Notes'] }];
          await contentType.save(NO_WAIT);
          const [conditional] = putBody().conditionals as RawConditional[];
          expect(conditional.conditionElement).toBeLessThan(0);
          expect(conditional.elements).toEqual([{ elementId: 3 }]);
        });

        it('resolves the trigger and the target independently when the target is the new element', async () => {
          const contentType = await renameTitleAndAddNewTitle();
          contentType.conditionals[0].show = ['Title'];
          await contentType.save(NO_WAIT);
          const [conditional] = putBody().conditionals as RawConditional[];
          expect(conditional.conditionElement).toBe(2);
          expect(conditional.elements[0].elementId).toBeLessThan(0);
        });

        it('keeps the original trigger when a retry follows a rejected save', async () => {
          const contentType = await renameTitleAndAddNewTitle();
          contentType.conditionals.push({ if: { element: 'Missing', isEmpty: true }, show: ['Notes'] });
          await expect(contentType.save(NO_WAIT)).rejects.toThrow('Element "Missing" does not exist');
          expect(requestsTo('PUT', CONTENT_TYPE_PATH)).toHaveLength(0);
          contentType.conditionals.pop();
          await contentType.save(NO_WAIT);
          expect(putBody().conditionals).toEqual([STORED_CONDITIONAL]);
        });

        it('keeps the new field as the trigger when an explicit rule is retried after a failed write', async () => {
          const contentType = await renameTitleAndAddNewTitle();
          const readOrWrite = (request as RequestMock).getMockImplementation()!;
          let failNextWrite = true;
          request.mockImplementation(async (options: { method: string; path: string }) => {
            if (options.method === 'PUT' && failNextWrite) {
              failNextWrite = false;
              throw new Error('server unavailable');
            }
            return readOrWrite(options);
          });
          contentType.conditionals = [{ if: { element: 'Title', contains: 'Foo' }, show: ['Notes'] }];
          await expect(contentType.save(NO_WAIT)).rejects.toThrow('server unavailable');
          request.mockClear();
          await contentType.save(NO_WAIT);
          expect((putBody().conditionals as RawConditional[])[0].conditionElement).toBeLessThan(0);
        });

        it('keeps the original trigger when a retry follows a failed write', async () => {
          const contentType = await renameTitleAndAddNewTitle();
          const readOrWrite = (request as RequestMock).getMockImplementation()!;
          let failNextWrite = true;
          request.mockImplementation(async (options: { method: string; path: string }) => {
            if (options.method === 'PUT' && failNextWrite) {
              failNextWrite = false;
              throw new Error('server unavailable');
            }
            return readOrWrite(options);
          });
          contentType.conditionals[0].show = ['Size'];
          await expect(contentType.save(NO_WAIT)).rejects.toThrow('server unavailable');
          request.mockClear();
          await contentType.save(NO_WAIT);
          expect((putBody().conditionals as RawConditional[])[0].conditionElement).toBe(2);
        });

        it('keeps the original trigger of an unchanged read conditional', async () => {
          const contentType = await renameTitleAndAddNewTitle();
          await contentType.save(NO_WAIT);
          expect(putBody().conditionals).toEqual([STORED_CONDITIONAL]);
          expect(contentType.conditionals).toEqual([{ if: { element: 'Headline', contains: 'Foo' }, show: ['Notes'] }]);
        });

        it('settles on the first read when the stored fields and rule have the new identities', async () => {
          const NEW_TITLE_ID = 9;
          const existing = rawContentType({ conditionals: [STORED_CONDITIONAL] });
          const afterWrite = rawContentType({
            conditionals: [{ conditionType: 'ELEMENT', conditionRule: 'NOT_EMPTY', conditionElement: 2, elements: [{ id: 30, elementId: NEW_TITLE_ID }] }],
            contentTypeElements: [
              rawElement(1, 'Name'),
              { ...rawElement(2, 'Title'), alias: 'Headline' },
              rawElement(3, 'Notes'),
              rawElement(4, 'Size', 7, 10),
              { ...rawElement(NEW_TITLE_ID, 'Title_9'), alias: 'Title' },
            ],
          });
          let written = false;
          let readsAfterWrite = 0;
          request.mockImplementation(async (options: { method: string; path: string }) => {
            if (options.path === '/type/') return ELEMENT_TYPES;
            if (options.path === '/htmlEditor') return HTML_EDITORS;
            if (options.path === CONTENT_TYPE_PATH && options.method === 'PUT') {
              written = true;
              return undefined;
            }
            if (options.path === CONTENT_TYPE_PATH && options.method === 'GET') {
              if (!written) return existing;
              readsAfterWrite++;
              return afterWrite;
            }
            throw new Error(`Unexpected: ${options.method} ${options.path}`);
          });
          await resource.update(
            CONTENT_TYPE_ID,
            {
              updateFields: [{ name: 'Title', newName: 'Headline' }],
              addFields: [{ name: 'Title', type: 'Plain Text' }],
              conditionals: [{ if: { element: 'Headline', isNotEmpty: true }, show: ['Title'] }],
            },
            { waitTimeout: 2000 },
          );
          expect(readsAfterWrite).toBe(1);
        });
      });

      it('lets the next save edit a conditional that shows the renamed element', async () => {
        mockInstance();
        const renamed = await resource.update(CONTENT_TYPE_ID, { updateFields: [{ name: 'Notes', newName: 'Remarks' }] }, NO_WAIT);
        expect(renamed.conditionals[0].show).toEqual(['Remarks']);
        renamed.conditionals[0].if = { element: 'Title', isEmpty: true };
        request.mockClear();
        await renamed.save(NO_WAIT);
        expect(putBody().conditionals).toEqual([
          { conditionType: 'ELEMENT', conditionRule: 'EMPTY', conditionElement: 2, elements: [{ elementId: 3 }] },
        ]);
      });
    });

    describe('waiting for the write to be readable', () => {
      const SETTLE_OPTIONS = { waitTimeout: 2000 } as const;
      const EDITED_SET: ContentTypeConditional[] = [{ if: { element: 'Title', isEmpty: true }, show: ['Size'] }];
      const writtenSet = { conditionType: 'ELEMENT', conditionRule: 'EMPTY', conditionElement: 2, elements: [{ id: 30, elementId: 4 }] };

      it('keeps reading until the new rules are visible after a rules-only edit', async () => {
        let reads = 0;
        const stale = rawContentType({ conditionals: [STORED_CONDITIONAL] });
        const fresh = rawContentType({ conditionals: [writtenSet] });
        request.mockImplementation(async (options: { method: string; path: string }) => {
          if (options.path === '/type/') return ELEMENT_TYPES;
          if (options.path === '/htmlEditor') return HTML_EDITORS;
          if (options.path === CONTENT_TYPE_PATH && options.method === 'PUT') return undefined;
          if (options.path === CONTENT_TYPE_PATH && options.method === 'GET') {
            reads++;
            return reads <= 3 ? stale : fresh;
          }
          throw new Error(`Unexpected: ${options.method} ${options.path}`);
        });
        const contentType = await resource.get(CONTENT_TYPE_ID);
        reads = 0;
        contentType.conditionals = EDITED_SET;
        await contentType.save(SETTLE_OPTIONS);
        expect(reads).toBe(4);
      });

      it('waits for the stored rule to name a new element, not only for the same number of rules', async () => {
        const NEW_ELEMENT_ID = 9;
        const STALE_READS = 2;
        const existing = rawContentType({ conditionals: [STORED_CONDITIONAL] });
        const withNewElement = (conditionals: unknown[]) => rawContentType({
          conditionals,
          contentTypeElements: [...existing.contentTypeElements, rawElement(NEW_ELEMENT_ID, 'Extra')],
        });
        const stale = withNewElement([STORED_CONDITIONAL]);
        const fresh = withNewElement([
          { conditionType: 'ELEMENT', conditionRule: 'NOT_EMPTY', conditionElement: 2, elements: [{ id: 30, elementId: NEW_ELEMENT_ID }] },
        ]);
        let written = false;
        let readsAfterWrite = 0;
        request.mockImplementation(async (options: { method: string; path: string }) => {
          if (options.path === '/type/') return ELEMENT_TYPES;
          if (options.path === '/htmlEditor') return HTML_EDITORS;
          if (options.path === CONTENT_TYPE_PATH && options.method === 'PUT') {
            written = true;
            return undefined;
          }
          if (options.path === CONTENT_TYPE_PATH && options.method === 'GET') {
            if (!written) return existing;
            return ++readsAfterWrite <= STALE_READS ? stale : fresh;
          }
          throw new Error(`Unexpected: ${options.method} ${options.path}`);
        });
        await resource.update(
          CONTENT_TYPE_ID,
          { addFields: [{ name: 'Extra', type: 'Plain Text' }], conditionals: [{ if: { element: 'Title', isNotEmpty: true }, show: ['Extra'] }] },
          SETTLE_OPTIONS,
        );
        expect(readsAfterWrite).toBe(STALE_READS + 1);
      });

      it('waits for a field added and then removed through the same object to be gone under its stored ID', async () => {
        const STORED_EXTRA_ID = 9;
        const STALE_READS_AFTER_REMOVAL = 2;
        const before = rawContentType({ conditionals: [] });
        const withExtra = rawContentType({ conditionals: [], contentTypeElements: [...before.contentTypeElements, rawElement(STORED_EXTRA_ID, 'Extra')] });
        let phase: 'adding' | 'removing' = 'adding';
        let writes = 0;
        let readsAfterRemoval = 0;
        request.mockImplementation(async (options: { method: string; path: string }) => {
          if (options.path === '/type/') return ELEMENT_TYPES;
          if (options.path === '/htmlEditor') return HTML_EDITORS;
          if (options.path === CONTENT_TYPE_PATH && options.method === 'PUT') {
            writes++;
            return undefined;
          }
          if (options.path === CONTENT_TYPE_PATH && options.method === 'GET') {
            if (writes === 0) return structuredClone(before);
            if (phase === 'adding') return structuredClone(withExtra);
            readsAfterRemoval++;
            return structuredClone(readsAfterRemoval <= STALE_READS_AFTER_REMOVAL ? withExtra : before);
          }
          throw new Error(`Unexpected: ${options.method} ${options.path}`);
        });
        const contentType = await resource.get(CONTENT_TYPE_ID);
        await contentType.addField({ name: 'Extra', type: 'Plain Text' });
        await contentType.save(SETTLE_OPTIONS);
        phase = 'removing';
        contentType.removeField('Extra');
        await contentType.save(SETTLE_OPTIONS);
        expect(readsAfterRemoval).toBe(STALE_READS_AFTER_REMOVAL + 1);
      });

      it('does not adopt a stored ID for a replacement of a field that was never confirmed', async () => {
        const RETIRED_ID = 12;
        const before = rawContentType({ conditionals: [] });
        const staleWithRetiredCaption = rawContentType({
          conditionals: [{ conditionType: 'ELEMENT', conditionRule: 'NOT_EMPTY', conditionElement: 2, elements: [{ id: 30, elementId: RETIRED_ID }] }],
          contentTypeElements: [...before.contentTypeElements, rawElement(RETIRED_ID, 'Caption')],
        });
        let writes = 0;
        request.mockImplementation(async (options: { method: string; path: string }) => {
          if (options.path === '/type/') return ELEMENT_TYPES;
          if (options.path === '/htmlEditor') return HTML_EDITORS;
          if (options.path === CONTENT_TYPE_PATH && options.method === 'PUT') {
            writes++;
            return undefined;
          }
          if (options.path === CONTENT_TYPE_PATH && options.method === 'GET') {
            return structuredClone(writes === 0 ? before : staleWithRetiredCaption);
          }
          throw new Error(`Unexpected: ${options.method} ${options.path}`);
        });
        const contentType = await resource.get(CONTENT_TYPE_ID);
        await contentType.addField({ name: 'Caption', type: 'Plain Text' });
        await contentType.save(NO_WAIT);
        contentType.removeField('Caption');
        await contentType.addField({ name: 'Caption', type: 'Plain Text' });
        contentType.conditionals.push({ if: { element: 'Title', isNotEmpty: true }, show: ['Caption'] });
        await contentType.save(SETTLE_OPTIONS);
        expect((contentType.fields.Caption as unknown as { _elementId: number })._elementId).toBeLessThan(0);
        request.mockClear();
        await contentType.save(NO_WAIT);
        const [conditional] = putBody().conditionals as RawConditional[];
        expect(conditional.elements[0].elementId).toBeLessThan(0);
      });

      it('adopts the stored ID of a field whose earlier draft was discarded before the first write', async () => {
        const FIRST_ID = 12;
        const REPLACEMENT_ID = 13;
        const STALE_READS_AFTER_REMOVAL = 2;
        const base = rawContentType({ conditionals: [] });
        const captionRule = (elementId: number) => ({
          conditionType: 'ELEMENT', conditionRule: 'NOT_EMPTY', conditionElement: 2, elements: [{ id: 30, elementId }],
        });
        const withCaption = (id: number) => rawContentType({
          conditionals: [captionRule(id)],
          contentTypeElements: [...base.contentTypeElements, rawElement(id, 'Caption')],
        });
        let writes = 0;
        let readsAfterRemoval = 0;
        request.mockImplementation(async (options: { method: string; path: string }) => {
          if (options.path === '/type/') return ELEMENT_TYPES;
          if (options.path === '/htmlEditor') return HTML_EDITORS;
          if (options.path === CONTENT_TYPE_PATH && options.method === 'PUT') {
            writes++;
            return undefined;
          }
          if (options.path === CONTENT_TYPE_PATH && options.method === 'GET') {
            if (writes === 0) return structuredClone(base);
            if (writes === 1) return structuredClone(withCaption(FIRST_ID));
            if (writes === 2) {
              readsAfterRemoval++;
              return structuredClone(readsAfterRemoval <= STALE_READS_AFTER_REMOVAL ? withCaption(FIRST_ID) : base);
            }
            return structuredClone(withCaption(REPLACEMENT_ID));
          }
          throw new Error(`Unexpected: ${options.method} ${options.path}`);
        });
        const caption = (contentType: Awaited<ReturnType<typeof resource.get>>) => (contentType.fields.Caption as unknown as { _elementId: number })._elementId;
        const contentType = await resource.get(CONTENT_TYPE_ID);
        await contentType.addField({ name: 'Caption', type: 'Plain Text' });
        contentType.removeField('Caption');
        await contentType.addField({ name: 'Caption', type: 'Plain Text' });
        contentType.conditionals.push({ if: { element: 'Title', isNotEmpty: true }, show: ['Caption'] });
        await contentType.save(SETTLE_OPTIONS);
        expect(caption(contentType)).toBe(FIRST_ID);
        contentType.removeField('Caption');
        await contentType.save(SETTLE_OPTIONS);
        expect(readsAfterRemoval).toBe(STALE_READS_AFTER_REMOVAL + 1);
        await contentType.addField({ name: 'Caption', type: 'Plain Text' });
        contentType.conditionals.push({ if: { element: 'Title', isNotEmpty: true }, show: ['Caption'] });
        await contentType.save(SETTLE_OPTIONS);
        expect(caption(contentType)).toBe(REPLACEMENT_ID);
        request.mockClear();
        await contentType.save(NO_WAIT);
        expect((putBody().conditionals as RawConditional[])[0].elements).toEqual([{ elementId: REPLACEMENT_ID }]);
      });

      it('does not wait for rules when the write leaves the stored rules unchanged', async () => {
        mockInstance();
        const contentType = await resource.get(CONTENT_TYPE_ID);
        request.mockClear();
        contentType.description = 'Changed';
        await contentType.save(SETTLE_OPTIONS);
        expect(requestsTo('GET', CONTENT_TYPE_PATH)).toHaveLength(1);
      });

      it('does not wait for rules on an instance that sends no conditionals', async () => {
        mockInstance(rawContentType());
        const contentType = await resource.get(CONTENT_TYPE_ID);
        request.mockClear();
        contentType.conditionals = EDITED_SET;
        await contentType.save(SETTLE_OPTIONS);
        expect(requestsTo('GET', CONTENT_TYPE_PATH)).toHaveLength(1);
      });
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

    type PostedBody = { contentTypeElements: Array<{ id: number; name: string }>; conditionals: RawConditional[] };
    const STORED_ID_BASE = 100;

    /** What the server stores for a POST: new elements get real IDs and the conditionals follow them. */
    function storedFromPost(body: PostedBody, withTemporaryIds = false) {
      const storedId = new Map(body.contentTypeElements.map((el, index) => [el.id, el.id === 1 ? 1 : STORED_ID_BASE + index]));
      const idOf = (id: number) => (withTemporaryIds ? id : storedId.get(id) ?? id);
      return rawContentType({
        id: CREATED_ID,
        name: 'Created',
        alias: 'Created',
        contentTypeElements: body.contentTypeElements.map((el) => rawElement(storedId.get(el.id) ?? el.id, el.name)),
        conditionals: body.conditionals.map((conditional, index) => ({
          ...conditional,
          id: index + 1,
          contentType: CREATED_ID,
          conditionElement: conditional.conditionElement === undefined ? undefined : idOf(conditional.conditionElement),
          elements: conditional.elements.map((element) => ({ elementId: idOf(element.elementId) })),
        })),
      });
    }

    function mockCreate(readStored: (stored: ReturnType<typeof rawContentType>, body: PostedBody, attempt: number) => unknown = (stored) => stored) {
      let posted: PostedBody | undefined;
      let reads = 0;
      request.mockImplementation(async (options: { method: string; path: string; body?: PostedBody }) => {
        if (options.path === '/type/') return ELEMENT_TYPES;
        if (options.path === '/htmlEditor') return HTML_EDITORS;
        if (options.path === '/contenttype?excludeElements=true') return [];
        if (options.method === 'POST' && options.path === '/contenttype') {
          posted = options.body!;
          return { ...storedFromPost(posted, true), conditionals: [] };
        }
        if (options.method === 'GET' && options.path === CREATED_PATH) return readStored(storedFromPost(posted!), posted!, ++reads);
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
      expect(created.conditionals).toEqual([{ if: { element: 'Title', isNotEmpty: true }, show: ['Notes'] }]);
    });

    describe('reading the created content type back', () => {
      const SHORT_WAIT = { wait: false, waitTimeout: 300 } as const;
      const notFound = Object.assign(new Error('Not Found'), { statusCode: 404 });

      it('returns the created content type when the first read is a 404', async () => {
        mockCreate((stored, _body, attempt) => {
          if (attempt === 1) throw notFound;
          return stored;
        });
        const created = await resource.create(createData, SHORT_WAIT);
        expect(created.id).toBe(CREATED_ID);
        expect(requestsTo('POST', '/contenttype')).toHaveLength(1);
      });

      it('keeps reading while the conditionals still hold temporary element IDs', async () => {
        mockCreate((stored, body, attempt) => (attempt === 1 ? storedFromPost(body, true) : stored));
        const created = await resource.create(createData, SHORT_WAIT);
        expect(created.conditionals).toEqual([{ if: { element: 'Title', isNotEmpty: true }, show: ['Notes'] }]);
      });

      it('keeps reading until the submitted rule is stored, not just any conditionals', async () => {
        mockCreate((stored, _body, attempt) => {
          if (attempt === 1) return { ...stored, conditionals: [] };
          if (attempt === 2) return { ...stored, conditionals: [{ ...STORED_CONDITIONAL, contentType: CREATED_ID, conditionElement: 101, elements: [{ id: 9, elementId: 101 }] }] };
          return stored;
        });
        const created = await resource.create(createData, SHORT_WAIT);
        expect(created.conditionals).toEqual([{ if: { element: 'Title', isNotEmpty: true }, show: ['Notes'] }]);
        expect(requestsTo('GET', CREATED_PATH).length).toBeGreaterThanOrEqual(3);
      });

      it('accepts an instance that returns no conditionals property', async () => {
        mockCreate((stored) => {
          const { conditionals: _ignored, ...withoutConditionals }: typeof stored & { conditionals?: unknown } = stored;
          return withoutConditionals;
        });
        const created = await resource.create(createData, SHORT_WAIT);
        expect(created.id).toBe(CREATED_ID);
        expect(created.conditionals).toEqual([]);
      });

      it('gives new elements distinct negative IDs and reads the rule back when the random number is tiny', async () => {
        vi.spyOn(Math, 'random').mockReturnValue(0.0000005);
        mockCreate();
        const created = await resource.create(createData, SHORT_WAIT);
        const elementIds = (postBody().contentTypeElements as Array<{ id: number }>).map((element) => element.id).filter((id) => id !== 1);
        expect(new Set(elementIds).size).toBe(elementIds.length);
        expect(Math.max(...elementIds)).toBeLessThan(0);
        expect(created.conditionals).toEqual([{ if: { element: 'Title', isNotEmpty: true }, show: ['Notes'] }]);
        vi.restoreAllMocks();
      });

      it('gives an added field a negative ID that differs from the existing ones when the random number is zero', async () => {
        mockInstance();
        const contentType = await resource.get(CONTENT_TYPE_ID);
        vi.spyOn(Math, 'random').mockReturnValue(0);
        await contentType.addField({ name: 'First', type: 'Plain Text' });
        await contentType.addField({ name: 'Second', type: 'Plain Text' });
        vi.restoreAllMocks();
        const ids = ['First', 'Second'].map((name) => (contentType.fields[name] as unknown as { _elementId: number })._elementId);
        expect(ids[0]).toBeLessThan(0);
        expect(ids[1]).toBeLessThan(0);
        expect(ids[0]).not.toBe(ids[1]);
      });

      it('says the content type exists when it never becomes readable', async () => {
        mockCreate(() => {
          throw notFound;
        });
        const failure = await rejectionOf(resource.create(createData, { wait: false, waitTimeout: 120 }));
        expect(failure.message).toContain(`Created content type "Created" (id ${CREATED_ID})`);
        expect(failure.message).toContain('do not create it again');
        expect(requestsTo('POST', '/contenttype')).toHaveLength(1);
      });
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
