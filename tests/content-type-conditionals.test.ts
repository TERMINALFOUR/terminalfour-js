import { describe, it, expect, vi } from 'vitest';
import {
  ConditionalElement,
  ConditionalLookups,
  ContentTypeConditional,
  RawConditional,
  buildRawConditionals,
  conditionalsDiffer,
  createConditionalLookups,
  rawConditionalsMatch,
  readConditionals,
  resolveTemporaryElementIds,
} from '../src/content-type-conditionals.js';
import { HttpClient } from '../src/http-client.js';
import { rejectionOf } from './helpers.js';

const ELEMENTS: ConditionalElement[] = [
  { id: 1, name: 'Name', type: 'Plain Text', listId: 0 },
  { id: 2, name: 'Title', type: 'Plain Text', listId: 0 },
  { id: 3, name: 'Body', type: 'HTML', listId: 0 },
  { id: 4, name: 'Size', type: 'Select Box', listId: 10 },
  { id: 5, name: 'Published', type: 'Date', listId: 0 },
  { id: 6, name: 'Notes', type: 'Plain Text', listId: 0 },
  { id: 7, name: 'Sport', type: 'Cascading List', listId: 75 },
  { id: 8, name: 'Extras', type: 'Plain Text', listId: 0 },
];

const SIZE_ITEMS = [{ id: 100, name: 'Small' }, { id: 101, name: 'Large' }];
const SPORT_ITEMS = [{ id: 310, name: 'Netball' }, { id: 311, name: 'Soccer' }];
const GROUPS = [{ id: 31, name: 'International Admissions' }, { id: 32, name: 'Research' }];

function fakeLookups(overrides: Partial<ConditionalLookups> = {}): ConditionalLookups {
  return {
    listItems: vi.fn(async (listId: number) => (listId === 75 ? SPORT_ITEMS : SIZE_ITEMS)),
    groups: vi.fn(async () => GROUPS),
    ...overrides,
  };
}

function rawElementCondition(overrides: Partial<RawConditional> = {}): RawConditional {
  return {
    id: 22,
    conditionType: 'ELEMENT',
    conditionRule: 'CONTAINS',
    conditionElement: 2,
    conditionValue: 'Foo',
    contentType: 542,
    elements: [{ id: 26, elementId: 6 }],
    ...overrides,
  };
}

function rawUserCondition(rule: string, value: string, elementId = 6): RawConditional {
  return {
    id: 30,
    conditionType: 'USER',
    conditionRule: rule,
    conditionValue: value,
    contentType: 542,
    elements: [{ id: 40, elementId }],
  };
}

async function readOne(raw: RawConditional, lookups = fakeLookups()) {
  const { conditionals } = await readConditionals([raw], ELEMENTS, lookups);
  return conditionals[0];
}

async function build(conditionals: ContentTypeConditional[], rawBaseline: RawConditional[] = [], lookups = fakeLookups()) {
  const { baseline } = await readConditionals(rawBaseline, ELEMENTS, lookups);
  return buildRawConditionals(conditionals, baseline, ELEMENTS, lookups);
}

describe('readConditionals', () => {
  it('returns no conditionals when the instance sends none', async () => {
    const result = await readConditionals(undefined, ELEMENTS, fakeLookups());
    expect(result.conditionals).toEqual([]);
    expect(result.baseline).toEqual([]);
  });

  it.each([
    ['CONTAINS', { contains: 'Foo' }],
    ['NOT_CONTAINS', { doesNotContain: 'Foo' }],
  ])('reads the %s rule on a text element', async (rule, expectedRule) => {
    const condition = await readOne(rawElementCondition({ conditionRule: rule }));
    expect(condition).toEqual({ if: { element: 'Title', ...expectedRule }, show: ['Notes'] });
  });

  it.each([
    ['EMPTY', { isEmpty: true }],
    ['NOT_EMPTY', { isNotEmpty: true }],
  ])('reads the %s rule without a value', async (rule, expectedRule) => {
    const raw = rawElementCondition({ conditionRule: rule, conditionValue: undefined });
    const condition = await readOne(raw);
    expect(condition).toEqual({ if: { element: 'Title', ...expectedRule }, show: ['Notes'] });
  });

  it('reads a list item ID as the item name', async () => {
    const raw = rawElementCondition({ conditionElement: 4, conditionValue: '101' });
    const condition = await readOne(raw);
    expect(condition.if).toEqual({ element: 'Size', contains: 'Large' });
  });

  it('reads a cascading list value as an outer list item name', async () => {
    const raw = rawElementCondition({ conditionElement: 7, conditionValue: '310' });
    const condition = await readOne(raw);
    expect(condition.if).toEqual({ element: 'Sport', contains: 'Netball' });
  });

  it('reads several target elements in order', async () => {
    const raw = rawElementCondition({ elements: [{ id: 1, elementId: 6 }, { id: 2, elementId: 8 }] });
    const condition = await readOne(raw);
    expect(condition.show).toEqual(['Notes', 'Extras']);
  });

  it('reads a group condition as the group name', async () => {
    const condition = await readOne(rawUserCondition('IN_GROUP', '31'));
    expect(condition.if).toEqual({ userInGroup: 'International Admissions' });
  });

  it.each([
    ['0', 'admin'],
    ['40', 'power-user'],
    ['1', 'moderator'],
    ['2', 'contributor'],
  ])('reads user type %s as %s', async (value, level) => {
    const condition = await readOne(rawUserCondition('TYPE', value));
    expect(condition.if).toEqual({ userAtLeast: level });
  });

  it('reads an unresolvable group as unknown with its ID', async () => {
    const condition = await readOne(rawUserCondition('IN_GROUP', '999'));
    expect(condition.if).toEqual({ userInGroup: 'unknown (999)' });
  });

  it('reads an unresolvable user type as unknown with its value', async () => {
    const condition = await readOne(rawUserCondition('TYPE', '7'));
    expect(condition.if).toEqual({ userAtLeast: 'unknown (7)' });
  });

  it('reads an unresolvable list item as unknown with its ID', async () => {
    const raw = rawElementCondition({ conditionElement: 4, conditionValue: '999' });
    const condition = await readOne(raw);
    expect(condition.if).toEqual({ element: 'Size', contains: 'unknown (999)' });
  });

  it('reads an unresolvable source element as unknown with its ID', async () => {
    const condition = await readOne(rawElementCondition({ conditionElement: 99 }));
    expect(condition.if).toEqual({ element: 'unknown (99)', contains: 'Foo' });
  });

  it('reads an unresolvable target element as unknown with its ID', async () => {
    const condition = await readOne(rawElementCondition({ elements: [{ id: 1, elementId: 99 }] }));
    expect(condition.show).toEqual(['unknown (99)']);
  });

  it('falls back to unknown when the group lookup fails', async () => {
    const lookups = fakeLookups({ groups: vi.fn(async () => { throw new Error('boom'); }) });
    const condition = await readOne(rawUserCondition('IN_GROUP', '31'), lookups);
    expect(condition.if).toEqual({ userInGroup: 'unknown (31)' });
  });

  it('falls back to unknown when the list lookup fails', async () => {
    const lookups = fakeLookups({ listItems: vi.fn(async () => { throw new Error('boom'); }) });
    const raw = rawElementCondition({ conditionElement: 4, conditionValue: '101' });
    const condition = await readOne(raw, lookups);
    expect(condition.if).toEqual({ element: 'Size', contains: 'unknown (101)' });
  });

  it('does not look anything up when no condition needs it', async () => {
    const lookups = fakeLookups();
    await readConditionals([rawElementCondition()], ELEMENTS, lookups);
    expect(lookups.listItems).not.toHaveBeenCalled();
    expect(lookups.groups).not.toHaveBeenCalled();
  });

  it('keeps a condition with an unrecognised rule out of the friendly list', async () => {
    const unrecognised = rawElementCondition({ conditionRule: 'STARTS_WITH' });
    const { conditionals, baseline } = await readConditionals([unrecognised], ELEMENTS, fakeLookups());
    expect(conditionals).toEqual([]);
    expect(baseline).toHaveLength(1);
  });

  it.each([
    ['a user condition with an unrecognised rule', rawUserCondition('ROLE', 'editor')],
    ['an unrecognised condition type', rawElementCondition({ conditionType: 'DATE' })],
  ])('records %s as a condition it cannot represent', async (_label, raw) => {
    const { conditionals, baseline } = await readConditionals([raw], ELEMENTS, fakeLookups());
    expect(conditionals).toEqual([]);
    expect(baseline).toEqual([{ key: null, raw, friendly: undefined }]);
  });

  it('reads a list once for several conditions on the same list element', async () => {
    const lookups = fakeLookups();
    const smallCondition = rawElementCondition({ id: 22, conditionElement: 4, conditionValue: '100' });
    const largeCondition = rawElementCondition({ id: 23, conditionElement: 4, conditionValue: '101' });
    const { conditionals } = await readConditionals([smallCondition, largeCondition], ELEMENTS, lookups);
    expect(conditionals.map((condition) => condition.if)).toEqual([
      { element: 'Size', contains: 'Small' },
      { element: 'Size', contains: 'Large' },
    ]);
    expect(lookups.listItems).toHaveBeenCalledTimes(1);
  });
});

describe('createConditionalLookups', () => {
  it('reads list items in the given language and returns none for a list without items', async () => {
    const request = vi.fn(async () => ({ id: 10, name: 'Sizes' }));
    const lookups = createConditionalLookups({ request } as unknown as HttpClient, 'fr');
    await expect(lookups.listItems(10)).resolves.toEqual([]);
    expect(request).toHaveBeenCalledWith({ method: 'GET', path: '/list/10/fr?override=false' });
  });
});

describe('rawConditionalsMatch', () => {
  const written = (value: string, elementId = 6): RawConditional => ({
    conditionType: 'ELEMENT', conditionRule: 'CONTAINS', conditionElement: 2, conditionValue: value, elements: [{ elementId }],
  });

  it.each([
    ['an instance that stores none matches an empty write', undefined, [], true],
    ['an instance that stores none does not match a write', undefined, [written('Foo')], false],
    ['a different number of conditions does not match', [written('Foo')], [written('Foo'), written('Bar')], false],
    ['a different value does not match', [written('Foo')], [written('Bar')], false],
    ['condition IDs and order are ignored', [{ ...written('Bar'), id: 41 }, { ...written('Foo'), id: 40 }], [written('Foo'), written('Bar')], true],
  ])('%s', (_label, stored, toWrite, expected) => {
    expect(rawConditionalsMatch(stored, toWrite)).toBe(expected);
  });
});

describe('resolveTemporaryElementIds', () => {
  const TEMPORARY_SOURCE_ID = -5;
  const TEMPORARY_TARGET_ID = -6;
  const storedIds = new Map([[TEMPORARY_SOURCE_ID, 12], [TEMPORARY_TARGET_ID, 13]]);

  it('replaces the temporary IDs of the condition element and the targets', () => {
    const elementCondition: RawConditional = {
      conditionType: 'ELEMENT', conditionRule: 'EMPTY', conditionElement: TEMPORARY_SOURCE_ID, elements: [{ elementId: TEMPORARY_TARGET_ID }, { elementId: 6 }],
    };
    const [resolved] = resolveTemporaryElementIds([elementCondition], storedIds);
    expect(resolved.conditionElement).toBe(12);
    expect(resolved.elements).toEqual([{ elementId: 13 }, { elementId: 6 }]);
  });

  it('resolves only the targets of a user condition, which has no condition element', () => {
    const userCondition: RawConditional = {
      conditionType: 'USER', conditionRule: 'TYPE', conditionValue: '1', elements: [{ elementId: TEMPORARY_TARGET_ID }],
    };
    const [resolved] = resolveTemporaryElementIds([userCondition], storedIds);
    expect(resolved.conditionElement).toBeUndefined();
    expect(resolved.elements).toEqual([{ elementId: 13 }]);
  });
});

describe('buildRawConditionals preserving what was read', () => {
  const existing = [
    rawElementCondition(),
    rawUserCondition('IN_GROUP', '999'),
    rawUserCondition('TYPE', '7', 8),
  ];

  it('writes unchanged conditions back exactly as they were read', async () => {
    const lookups = fakeLookups();
    const { baseline, conditionals } = await readConditionals(existing, ELEMENTS, lookups);
    const result = await buildRawConditionals(conditionals, baseline, ELEMENTS, lookups);
    expect(result.raw).toEqual(existing);
  });

  it('looks nothing up when nothing changed', async () => {
    const lookups = fakeLookups();
    const { baseline, conditionals } = await readConditionals(existing, ELEMENTS, lookups);
    const callsAfterRead = (lookups.groups as ReturnType<typeof vi.fn>).mock.calls.length;
    await buildRawConditionals(conditionals, baseline, ELEMENTS, lookups);
    expect((lookups.groups as ReturnType<typeof vi.fn>).mock.calls.length).toBe(callsAfterRead);
  });

  it('keeps unchanged conditions when the list is reordered', async () => {
    const lookups = fakeLookups();
    const { baseline, conditionals } = await readConditionals(existing, ELEMENTS, lookups);
    const reordered = [...conditionals].reverse();
    const result = await buildRawConditionals(reordered, baseline, ELEMENTS, lookups);
    expect(result.raw).toEqual([existing[2], existing[1], existing[0]]);
  });

  it('keeps unchanged conditions when copies of them are supplied', async () => {
    const lookups = fakeLookups();
    const { baseline, conditionals } = await readConditionals(existing, ELEMENTS, lookups);
    const copies = JSON.parse(JSON.stringify(conditionals));
    const result = await buildRawConditionals(copies, baseline, ELEMENTS, lookups);
    expect(result.raw).toEqual(existing);
  });

  it('keeps the unresolvable name of a target when an unchanged condition is written back', async () => {
    const lookups = fakeLookups();
    const stored = rawElementCondition({ elements: [{ id: 26, elementId: 99 }] });
    const { baseline, conditionals } = await readConditionals([stored], ELEMENTS, lookups);
    const result = await buildRawConditionals(conditionals, baseline, ELEMENTS, lookups);
    expect(result.raw).toEqual([stored]);
    expect(result.conditionals[0].show).toEqual(['unknown (99)']);
  });

  it('drops a condition that was removed from the list', async () => {
    const lookups = fakeLookups();
    const { baseline, conditionals } = await readConditionals(existing, ELEMENTS, lookups);
    const result = await buildRawConditionals(conditionals.slice(1), baseline, ELEMENTS, lookups);
    expect(result.raw).toEqual([existing[1], existing[2]]);
  });

  it('clears every readable condition when given an empty list', async () => {
    const lookups = fakeLookups();
    const { baseline } = await readConditionals(existing, ELEMENTS, lookups);
    const result = await buildRawConditionals([], baseline, ELEMENTS, lookups);
    expect(result.raw).toEqual([]);
  });

  it('keeps a condition with an unrecognised rule when the list is cleared', async () => {
    const unrecognised = rawElementCondition({ conditionRule: 'STARTS_WITH' });
    const lookups = fakeLookups();
    const { baseline } = await readConditionals([unrecognised], ELEMENTS, lookups);
    const result = await buildRawConditionals([], baseline, ELEMENTS, lookups);
    expect(result.raw).toEqual([unrecognised]);
  });

  it('rebuilds a condition that was modified', async () => {
    const lookups = fakeLookups();
    const { baseline, conditionals } = await readConditionals([rawElementCondition()], ELEMENTS, lookups);
    const modified = [{ ...conditionals[0], show: ['Extras'] }];
    const result = await buildRawConditionals(modified, baseline, ELEMENTS, lookups);
    expect(result.raw).toEqual([{
      conditionType: 'ELEMENT',
      conditionRule: 'CONTAINS',
      conditionElement: 2,
      conditionValue: 'Foo',
      elements: [{ elementId: 8 }],
    }]);
  });

  it('reports no difference for conditions that were not touched', async () => {
    const { baseline, conditionals } = await readConditionals(existing, ELEMENTS, fakeLookups());
    expect(conditionalsDiffer(conditionals, baseline)).toBe(false);
  });

  it('reports a difference when a condition is added', async () => {
    const { baseline, conditionals } = await readConditionals(existing, ELEMENTS, fakeLookups());
    const added = [...conditionals, { if: { element: 'Title', isEmpty: true as const }, show: ['Notes'] }];
    expect(conditionalsDiffer(added, baseline)).toBe(true);
  });

  it('reports a difference when a condition is removed', async () => {
    const { baseline, conditionals } = await readConditionals(existing, ELEMENTS, fakeLookups());
    expect(conditionalsDiffer(conditionals.slice(1), baseline)).toBe(true);
  });

  it('reports no difference when the only stored condition is unrecognised', async () => {
    const unrecognised = rawElementCondition({ conditionRule: 'STARTS_WITH' });
    const { baseline } = await readConditionals([unrecognised], ELEMENTS, fakeLookups());
    expect(conditionalsDiffer([], baseline)).toBe(false);
  });
});

describe('buildRawConditionals writing new conditions', () => {
  it.each([
    [{ contains: 'Foo' }, 'CONTAINS', 'Foo'],
    [{ doesNotContain: 'Foo' }, 'NOT_CONTAINS', 'Foo'],
    [{ isEmpty: true as const }, 'EMPTY', undefined],
    [{ isNotEmpty: true as const }, 'NOT_EMPTY', undefined],
  ])('writes the element rule %j', async (rule, conditionRule, conditionValue) => {
    const { raw } = await build([{ if: { element: 'Title', ...rule }, show: ['Notes'] }]);
    const expected: RawConditional = {
      conditionType: 'ELEMENT',
      conditionRule,
      conditionElement: 2,
      elements: [{ elementId: 6 }],
    };
    if (conditionValue !== undefined) expected.conditionValue = conditionValue;
    expect(raw).toEqual([expected]);
  });

  it('writes a list item name as its ID', async () => {
    const { raw } = await build([{ if: { element: 'Size', contains: 'Large' }, show: ['Notes'] }]);
    expect(raw[0].conditionValue).toBe('101');
  });

  it('writes a cascading list item name as its outer list item ID', async () => {
    const { raw } = await build([{ if: { element: 'Sport', doesNotContain: 'Soccer' }, show: ['Notes'] }]);
    expect(raw[0].conditionValue).toBe('311');
  });

  it('writes several targets in order', async () => {
    const { raw } = await build([{ if: { element: 'Title', isEmpty: true }, show: ['Extras', 'Notes'] }]);
    expect(raw[0].elements).toEqual([{ elementId: 8 }, { elementId: 6 }]);
  });

  it('writes a group condition from a group name', async () => {
    const { raw } = await build([{ if: { userInGroup: 'Research' }, show: ['Notes'] }]);
    expect(raw).toEqual([{ conditionType: 'USER', conditionRule: 'IN_GROUP', conditionValue: '32', elements: [{ elementId: 6 }] }]);
  });

  it('writes a group condition from a group ID', async () => {
    const { raw } = await build([{ if: { userInGroup: 31 }, show: ['Notes'] }]);
    expect(raw[0].conditionValue).toBe('31');
  });

  it.each([
    ['admin', '0'],
    ['power-user', '40'],
    ['moderator', '1'],
    ['contributor', '2'],
  ])('writes user level %s as %s', async (level, value) => {
    const { raw } = await build([{ if: { userAtLeast: level as 'admin' }, show: ['Notes'] }]);
    expect(raw).toEqual([{ conditionType: 'USER', conditionRule: 'TYPE', conditionValue: value, elements: [{ elementId: 6 }] }]);
  });

  it('adds a new condition alongside unchanged ones', async () => {
    const existing = rawElementCondition();
    const lookups = fakeLookups();
    const { baseline, conditionals } = await readConditionals([existing], ELEMENTS, lookups);
    const added: ContentTypeConditional = { if: { userAtLeast: 'moderator' }, show: ['Extras'] };
    const result = await buildRawConditionals([...conditionals, added], baseline, ELEMENTS, lookups);
    expect(result.raw[0]).toEqual(existing);
    expect(result.raw[1].conditionValue).toBe('1');
  });

  it('keeps a stored condition with an unresolvable group when other conditions change', async () => {
    const stored = rawUserCondition('IN_GROUP', '999');
    const lookups = fakeLookups();
    const { baseline, conditionals } = await readConditionals([stored], ELEMENTS, lookups);
    const added: ContentTypeConditional = { if: { userAtLeast: 'admin' }, show: ['Extras'] };
    const result = await buildRawConditionals([...conditionals, added], baseline, ELEMENTS, lookups);
    expect(result.raw[0]).toEqual(stored);
  });

  it('returns a baseline that reuses what was just written', async () => {
    const lookups = fakeLookups();
    const first = await build([{ if: { element: 'Title', isEmpty: true }, show: ['Notes'] }]);
    const conditionals: ContentTypeConditional[] = [{ if: { element: 'Title', isEmpty: true }, show: ['Notes'] }];
    const second = await buildRawConditionals(conditionals, first.baseline, ELEMENTS, lookups);
    expect(second.raw).toEqual(first.raw);
  });
});

describe('buildRawConditionals validation', () => {
  const noTarget = ['Notes'];

  it.each([
    ['no rule on an element condition', { if: { element: 'Title' }, show: noTarget }, 'Specify exactly one of isEmpty, isNotEmpty, contains, doesNotContain'],
    ['two rules on an element condition', { if: { element: 'Title', isEmpty: true, contains: 'x' }, show: noTarget }, 'Specify exactly one of isEmpty, isNotEmpty, contains, doesNotContain'],
    ['isEmpty set to false', { if: { element: 'Title', isEmpty: false }, show: noTarget }, '"isEmpty" must be true'],
    ['an empty if', { if: {}, show: noTarget }, 'must contain "element", "userInGroup" or "userAtLeast"'],
    ['a missing if', { show: noTarget }, 'must contain "element", "userInGroup" or "userAtLeast"'],
    ['mixed trigger kinds', { if: { element: 'Title', isEmpty: true, userInGroup: 'Research' }, show: noTarget }, 'Specify exactly one'],
    ['an unknown key on a group trigger', { if: { userInGroup: 'Research', contains: 'x' }, show: noTarget }, 'Specify exactly one'],
    ['a missing show', { if: { userAtLeast: 'admin' } }, '"show" must list at least one element'],
    ['an empty show', { if: { userAtLeast: 'admin' }, show: [] }, '"show" must list at least one element'],
    ['a non-array show', { if: { userAtLeast: 'admin' }, show: 'Notes' }, '"show" must list at least one element'],
  ])('rejects %s', async (_label, condition, message) => {
    await expect(build([condition as unknown as ContentTypeConditional])).rejects.toThrow(message);
  });

  it('rejects an unknown source element and lists the valid elements', async () => {
    const condition: ContentTypeConditional = { if: { element: 'Nope', isEmpty: true }, show: noTarget };
    await expect(build([condition])).rejects.toThrow('Element "Nope" does not exist on this content type. Valid elements: Name, Title, Body, Size, Published, Notes, Sport, Extras');
  });

  it('rejects an unknown target element and lists the valid elements', async () => {
    const condition: ContentTypeConditional = { if: { userAtLeast: 'admin' }, show: ['Nope'] };
    await expect(build([condition])).rejects.toThrow('Element "Nope" does not exist on this content type. Valid elements:');
  });

  it('rejects an element that is shown by its own condition', async () => {
    const condition: ContentTypeConditional = { if: { element: 'Title', isEmpty: true }, show: ['Title'] };
    await expect(build([condition])).rejects.toThrow('Element "Title" cannot be shown based on its own value');
  });

  it('rejects contains on an element type that only supports empty checks', async () => {
    const condition: ContentTypeConditional = { if: { element: 'Published', contains: 'x' }, show: noTarget };
    await expect(build([condition])).rejects.toThrow('Element "Published" is type "Date", which only supports isEmpty and isNotEmpty');
  });

  it('rejects a blank contains value', async () => {
    const condition: ContentTypeConditional = { if: { element: 'Title', contains: '  ' }, show: noTarget };
    await expect(build([condition])).rejects.toThrow('"contains" needs a value');
  });

  it('rejects a list value that is not in the list and lists the valid items', async () => {
    const condition: ContentTypeConditional = { if: { element: 'Size', contains: 'Huge' }, show: noTarget };
    await expect(build([condition])).rejects.toThrow('"Huge" is not an item of the list for element "Size". Valid items: Small, Large');
  });

  it('rejects an unknown group name and lists the valid groups', async () => {
    const condition: ContentTypeConditional = { if: { userInGroup: 'Nobody' }, show: noTarget };
    await expect(build([condition])).rejects.toThrow('Group "Nobody" not found. Valid groups: International Admissions, Research');
  });

  it('rejects an unknown group ID', async () => {
    const condition: ContentTypeConditional = { if: { userInGroup: 999 }, show: noTarget };
    await expect(build([condition])).rejects.toThrow('Group 999 not found');
  });

  it('rejects a group name that matches more than one group', async () => {
    const lookups = fakeLookups({ groups: vi.fn(async () => [{ id: 1, name: 'Dup' }, { id: 2, name: 'Dup' }]) });
    const condition: ContentTypeConditional = { if: { userInGroup: 'Dup' }, show: noTarget };
    await expect(build([condition], [], lookups)).rejects.toThrow('More than one group is named "Dup" (ids 1, 2). Use the group ID instead');
  });

  it('rejects an unknown user level and lists the valid levels', async () => {
    const condition = { if: { userAtLeast: 'visitor' }, show: noTarget } as unknown as ContentTypeConditional;
    await expect(build([condition])).rejects.toThrow('Unknown user level "visitor". Valid levels: contributor, moderator, power-user, admin');
  });

  it('wraps a failed group lookup and keeps the original error as the cause', async () => {
    const original = new Error('boom');
    const lookups = fakeLookups({ groups: vi.fn(async () => { throw original; }) });
    const condition: ContentTypeConditional = { if: { userInGroup: 'Research' }, show: noTarget };
    const failure = await rejectionOf(build([condition], [], lookups));
    expect(failure.message).toContain('Could not read the groups to resolve "Research"');
    expect(failure.cause).toBe(original);
  });

  it('wraps a failed list lookup and keeps the original error as the cause', async () => {
    const original = new Error('boom');
    const lookups = fakeLookups({ listItems: vi.fn(async () => { throw original; }) });
    const condition: ContentTypeConditional = { if: { element: 'Size', contains: 'Large' }, show: noTarget };
    const failure = await rejectionOf(build([condition], [], lookups));
    expect(failure.message).toContain('Could not read the list for element "Size"');
    expect(failure.cause).toBe(original);
  });

  it('does not validate a stored condition that was not changed', async () => {
    const stored = rawUserCondition('IN_GROUP', '999');
    const lookups = fakeLookups();
    const { baseline, conditionals } = await readConditionals([stored], ELEMENTS, lookups);
    await expect(buildRawConditionals(conditionals, baseline, ELEMENTS, lookups)).resolves.toBeDefined();
  });

  it('validates a stored condition once it is changed', async () => {
    const stored = rawUserCondition('IN_GROUP', '999');
    const lookups = fakeLookups();
    const { baseline } = await readConditionals([stored], ELEMENTS, lookups);
    const changed: ContentTypeConditional = { if: { userInGroup: 'unknown (999)' }, show: ['Extras'] };
    await expect(buildRawConditionals([changed], baseline, ELEMENTS, lookups)).rejects.toThrow('Group "unknown (999)" not found');
  });
});
