import { describe, it, expect, vi } from 'vitest';
import fc from 'fast-check';
import { createContentItem } from '../src/models/content-item.js';
import { ElementResolver, TemplateElement } from '../src/element-resolver.js';
import { HttpClient } from '../src/http-client.js';
import { TypeRegistry } from '../src/type-registry.js';
import { ContentDTO } from '../src/types.js';
import { ELEMENT_TYPES } from './helpers.js';

const SECTION_ID = 10;
const CONTENT_ID = 100;
const FIELD_ELEMENT_ID = 5;
const LIST_ID = 7;
const OUTER_CASCADING_LIST_ID = 20;
const FIRST_INNER_CASCADING_LIST_ID = 21;
const TYPE_ID_BY_NAME = new Map(ELEMENT_TYPES.map((type) => [type.name, type.id]));
const RAW_LIST_VALUE = /^\d+:\d+$/;

interface ListItem { id: number; name: string; value: string; listId: number; sublist: number }
interface List { id: number; items: ListItem[] }
interface StoredSsLink { id: number; toSection: number; toContent: number; linkText: string }
interface FakeInstance {
  lists?: List[];
  ssLinks?: StoredSsLink[];
  groups?: Array<{ id: number; name: string }>;
  users?: Array<{ id: number; username: string }>;
}

/** Answers the reads a content item makes, from an in-memory instance. */
function fakeHttpClient(instance: FakeInstance): HttpClient {
  const request = vi.fn(async ({ path }: { path: string }) => {
    if (path === '/type/') return ELEMENT_TYPES;
    if (path === '/group/topLevelGroups') return instance.groups ?? [];
    const listId = /^\/list\/(\d+)\//.exec(path)?.[1];
    if (listId) return instance.lists?.find((list) => list.id === Number(listId));
    const ssLinkId = /^\/ssl\/(\d+)\/en\/\d+\/\d+$/.exec(path)?.[1];
    if (ssLinkId) return { path: 'Home', ...instance.ssLinks?.find((link) => link.id === Number(ssLinkId)) };
    const userId = /^\/user\/(\d+)$/.exec(path)?.[1];
    if (userId) return { firstName: '', lastName: '', emailAddress: '', authLevel: 2, ...instance.users?.find((user) => user.id === Number(userId)) };
    throw new Error(`Unexpected request: ${path}`);
  });
  return { request } as unknown as HttpClient;
}

function fieldElement(typeName: string, listId = LIST_ID): TemplateElement {
  return { id: FIELD_ELEMENT_ID, name: 'Field', alias: 'Field', type: TYPE_ID_BY_NAME.get(typeName)!, sequence: 1, listId };
}

/** Builds a content item holding one field with the given stored value. */
async function readField(instance: FakeInstance, element: TemplateElement, storedValue: unknown) {
  const http = fakeHttpClient(instance);
  const typeRegistry = new TypeRegistry(http);
  const resolver = new ElementResolver(http, 'en', typeRegistry);
  const dto = {
    id: CONTENT_ID, contentTypeID: 44, name: 'Item', language: 'en', status: 1,
    elements: { [`Field#${FIELD_ELEMENT_ID}:${element.type}`]: storedValue },
    version: '1.0', owner: { id: 0, type: 'USER' }, channels: [1],
  } as ContentDTO;
  const item = await createContentItem(dto, http, SECTION_ID, resolver, [element], typeRegistry);
  return { value: (item.fields as Record<string, unknown>).Field, resolver };
}

/** Writes a friendly value, stores the result and reads it back as a content item would. */
async function writeThenRead(instance: FakeInstance, element: TemplateElement, friendly: unknown) {
  const http = fakeHttpClient(instance);
  const stored = await new ElementResolver(http, 'en', new TypeRegistry(http)).resolveValue(friendly, element, 'en');
  return (await readField(instance, element, stored)).value;
}

/** Reads a stored value and writes the friendly result back unchanged. */
async function readThenWrite(instance: FakeInstance, element: TemplateElement, stored: unknown) {
  const { value, resolver } = await readField(instance, element, stored);
  return resolver.resolveValue(value, element, 'en');
}

const listOf = (id: number, names: string[], sublistOf: (index: number) => number = () => 0): List => ({
  id,
  items: names.map((name, index) => ({ id: index + 1, name, value: name, listId: id, sublist: sublistOf(index) })),
});
/** List item names, unique ignoring case. Names shaped like `3:4` are read as raw IDs, so they are left out. */
const listItemNames = fc.uniqueArray(
  fc.string({ minLength: 1, maxLength: 12 }).filter((name) => !RAW_LIST_VALUE.test(name)),
  { minLength: 1, maxLength: 6, selector: (name) => name.toLowerCase() },
);
const listWithChoice = listItemNames.chain((names) => fc.tuple(fc.constant(listOf(LIST_ID, names)), fc.constantFrom(...names)));
/** An empty Check Box, Multiple Select or Multi-select List reads as `[""]` (known bug #128), so choices are never empty. */
const listWithChoices = listItemNames.chain((names) =>
  fc.tuple(fc.constant(listOf(LIST_ID, names)), fc.array(fc.constantFrom(...names), { minLength: 1, maxLength: 4 })),
);
const singleChoiceType = fc.constantFrom('Select Box', 'Radio Button');
const multipleChoiceType = fc.constantFrom('Check Box', 'Multiple Select', 'Multi-select List');

/**
 * Keyword Selector names and free text. T4's format joins OR items with `,` and AND items
 * with `&&` and the read trims each item, so text holding those, starting or ending with `&`,
 * or with surrounding spaces can't round trip.
 */
const keywordText = fc.string({ minLength: 1, maxLength: 12 }).filter((text) =>
  text === text.trim() && !text.includes(',') && !text.includes('&&') && !text.startsWith('&') && !text.endsWith('&') && !RAW_LIST_VALUE.test(text));
const keywordList = fc.uniqueArray(keywordText, { minLength: 1, maxLength: 5, selector: (name) => name.toLowerCase() });
function keywordSelection(names: string[]) {
  const freeText = keywordText.filter((text) => !names.some((name) => name.toLowerCase() === text.toLowerCase()));
  const term = fc.oneof(fc.constantFrom(...names), freeText);
  return fc.record({ or: fc.array(fc.oneof(term, fc.record({ and: fc.array(term, { minLength: 2, maxLength: 3 }) })), { maxLength: 4 }) });
}

/** A two-level cascading list: each outer item opens its own inner list. */
const cascadingLists = fc.array(listItemNames, { minLength: 1, maxLength: 3 }).chain((innerNameLists) =>
  fc.uniqueArray(fc.string({ minLength: 1, maxLength: 12 }).filter((name) => !RAW_LIST_VALUE.test(name)), {
    minLength: innerNameLists.length, maxLength: innerNameLists.length, selector: (name) => name.toLowerCase(),
  }).map((outerNames) => [
    listOf(OUTER_CASCADING_LIST_ID, outerNames, (index) => FIRST_INNER_CASCADING_LIST_ID + index),
    ...innerNameLists.map((names, index) => listOf(FIRST_INNER_CASCADING_LIST_ID + index, names)),
  ]),
);
const cascadingListsWithPath = cascadingLists.chain((lists) =>
  fc.integer({ min: 0, max: lists.length - 2 }).chain((outerIndex) =>
    fc.tuple(
      fc.constant(lists),
      fc.constant(lists[0].items[outerIndex].name),
      fc.constantFrom(...lists[outerIndex + 1].items.map((item) => item.name)),
      fc.boolean(),
    ).map(([all, outer, inner, includeInner]) => [all, includeInner ? [outer, inner] : [outer]] as const),
  ),
);

/** Epoch 0 is how an unset Date reads, so it reads back as `null` and is left out. */
const nonEpochDate = fc.date({ noInvalidDate: true }).filter((date) => date.getTime() !== 0);
const groups = fc.uniqueArray(fc.integer({ min: 1, max: 500 }), { minLength: 1, maxLength: 6 })
  .map((ids) => ids.map((id) => ({ id, name: `Group ${id}`, groupChildren: [] })));

describe('element value round trips: friendly → stored → friendly', () => {
  it('Select Box and Radio Button read back the chosen item', async () => {
    await fc.assert(fc.asyncProperty(singleChoiceType, listWithChoice, async (type, [list, choice]) => {
      expect(await writeThenRead({ lists: [list] }, fieldElement(type), choice)).toBe(choice);
    }));
  });

  it('Check Box, Multiple Select and Multi-select List read back the chosen items in order', async () => {
    await fc.assert(fc.asyncProperty(multipleChoiceType, listWithChoices, async (type, [list, choices]) => {
      expect(await writeThenRead({ lists: [list] }, fieldElement(type), choices)).toEqual(choices);
    }));
  });

  it('Cascading List reads back the chosen path', async () => {
    await fc.assert(fc.asyncProperty(cascadingListsWithPath, async ([lists, path]) => {
      expect(await writeThenRead({ lists }, fieldElement('Cascading List', OUTER_CASCADING_LIST_ID), path)).toEqual(path);
    }));
  });

  it('Keyword Selector reads back the same OR and AND expression', async () => {
    const listWithExpression = keywordList.chain((names) => fc.tuple(fc.constant(listOf(LIST_ID, names)), keywordSelection(names)));
    await fc.assert(fc.asyncProperty(listWithExpression, async ([list, expression]) => {
      expect(await writeThenRead({ lists: [list] }, fieldElement('Keyword Selector'), expression)).toEqual(expression);
    }));
  });

  it('Date reads back the same instant', async () => {
    await fc.assert(fc.asyncProperty(nonEpochDate, async (date) => {
      expect(await writeThenRead({}, fieldElement('Date'), date)).toEqual(date);
    }));
  });

  it('Whole Number, Decimal Number and Plain Text read back unchanged', async () => {
    const typedValue = fc.oneof(
      fc.tuple(fc.constant('Whole Number'), fc.integer()),
      fc.tuple(fc.constant('Decimal Number'), fc.double({ noNaN: true, noDefaultInfinity: true })),
      fc.tuple(fc.constant('Plain Text'), fc.string()),
    );
    await fc.assert(fc.asyncProperty(typedValue, async ([type, value]) => {
      expect(await writeThenRead({}, fieldElement(type), value)).toBe(value);
    }));
  });

  it('Group Select reads back the chosen groups by ID', async () => {
    const groupsWithChoice = groups.chain((all) => fc.tuple(fc.constant(all), fc.subarray(all.map((group) => group.id))));
    await fc.assert(fc.asyncProperty(groupsWithChoice, async ([all, chosenIds]) => {
      const read = await writeThenRead({ groups: all }, fieldElement('Group Select'), chosenIds) as Array<{ id: number }>;
      expect(read.map((group) => group.id)).toEqual(chosenIds);
    }));
  });
});

describe('element value round trips: stored → friendly → stored', () => {
  const itemIds = (list: List) => list.items.map((item) => item.id);

  it('list fields write back the stored value unchanged', async () => {
    const storedListValue = listItemNames.map((names) => listOf(LIST_ID, names)).chain((list) => fc.oneof(
      fc.tuple(fc.constant(list), singleChoiceType, fc.constantFrom(...itemIds(list)).map((id) => `${LIST_ID}:${id}`)),
      fc.tuple(fc.constant(list), fc.constantFrom('Check Box', 'Multiple Select'),
        fc.array(fc.constantFrom(...itemIds(list)), { minLength: 1, maxLength: 4 }).map((ids) => `${LIST_ID}:${ids.join(',')}`)),
      fc.tuple(fc.constant(list), fc.constant('Multi-select List'),
        fc.array(fc.constantFrom(...itemIds(list)), { minLength: 1, maxLength: 4 }).map((ids) => ids.map((id) => `${LIST_ID}:${id}`).join(';'))),
    ));
    await fc.assert(fc.asyncProperty(storedListValue, async ([list, type, stored]) => {
      expect(await readThenWrite({ lists: [list] }, fieldElement(type), stored)).toBe(stored);
    }));
  });

  it('Cascading List writes back the stored path unchanged', async () => {
    const storedPath = cascadingListsWithPath.map(([lists, path]) => {
      const outer = lists[0].items.find((item) => item.name === path[0])!;
      const inner = path[1] === undefined ? undefined : lists.find((list) => list.id === outer.sublist)!.items.find((item) => item.name === path[1])!;
      const parts = [`${OUTER_CASCADING_LIST_ID}:${outer.id}`, ...(inner ? [`${outer.sublist}:${inner.id}`] : [])];
      return [lists, parts.join(', ')] as const;
    });
    await fc.assert(fc.asyncProperty(storedPath, async ([lists, stored]) => {
      expect(await readThenWrite({ lists }, fieldElement('Cascading List', OUTER_CASCADING_LIST_ID), stored)).toBe(stored);
    }));
  });

  it('Keyword Selector writes back the stored expression unchanged', async () => {
    const storedExpression = keywordList.map((names) => listOf(LIST_ID, names)).chain((list) => {
      const term = fc.oneof(fc.constantFrom(...itemIds(list)).map((id) => `${LIST_ID}:${id}`), keywordText.filter((text) =>
        !list.items.some((item) => item.name.toLowerCase() === text.toLowerCase())));
      const orItem = fc.oneof(term, fc.array(term, { minLength: 2, maxLength: 3 }).map((terms) => terms.join('&&')));
      return fc.tuple(fc.constant(list), fc.array(orItem, { minLength: 1, maxLength: 4 }).map((items) => items.join(',')));
    });
    await fc.assert(fc.asyncProperty(storedExpression, async ([list, stored]) => {
      expect(await readThenWrite({ lists: [list] }, fieldElement('Keyword Selector'), stored)).toBe(stored);
    }));
  });

  it('Group Select and Content Owner write back the stored IDs unchanged', async () => {
    const storedIds = groups.chain((all) => fc.oneof(
      fc.tuple(fc.constant({ groups: all } as FakeInstance), fc.constant('Group Select'),
        fc.subarray(all.map((group) => group.id), { minLength: 1 }).map((ids) => ids.join(','))),
      fc.integer({ min: 1, max: 5000 }).map((id) => [{ users: [{ id, username: `user${id}` }] } as FakeInstance, 'Content Owner', String(id)] as const),
    ));
    await fc.assert(fc.asyncProperty(storedIds, async ([instance, type, stored]) => {
      expect(await readThenWrite(instance, fieldElement(type), stored)).toBe(stored);
    }));
  });

  it('Date writes back the stored timestamp unchanged', async () => {
    await fc.assert(fc.asyncProperty(nonEpochDate, async (date) => {
      expect(await readThenWrite({}, fieldElement('Date'), date.getTime())).toBe(date.getTime());
    }));
  });
});

describe('HTML SS link round trip properties', () => {
  /** Text around the links. It can't contain T4 tags or anchors of its own, which aren't part of this property. */
  const surroundingHtml = fc.string().filter((text) => !/<t4|sslink_id|data-section-id/i.test(text));
  const ssLink = fc.record({
    id: fc.integer({ min: 1, max: 9999 }),
    toSection: fc.integer({ min: 1, max: 9999 }),
    toContent: fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 9999 })),
    linkText: fc.string(),
  });
  const htmlWithLinks = fc.uniqueArray(ssLink, { minLength: 1, maxLength: 4, selector: (link) => link.id }).chain((links) =>
    fc.tuple(
      fc.constant(links),
      fc.array(fc.oneof(surroundingHtml, fc.constantFrom(...links).map((link) => `<t4 type="sslink" sslink_id="${link.id}"/>`)), { minLength: 1, maxLength: 6 }),
    ).map(([all, parts]) => [all, parts.join('')] as const),
  );

  it('converts links to anchors and back without changing the link IDs or the surrounding HTML', async () => {
    await fc.assert(fc.asyncProperty(htmlWithLinks, async ([links, stored]) => {
      expect(await readThenWrite({ ssLinks: links }, fieldElement('HTML', 0), stored)).toBe(stored);
    }));
  });
});
