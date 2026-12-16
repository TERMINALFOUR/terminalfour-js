import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
  ConditionalElement,
  ConditionalLookups,
  RawConditional,
  buildRawConditionals,
  readConditionals,
} from '../src/content-type-conditionals.js';

const SIZE_LIST_ID = 10;
const ELEMENTS: ConditionalElement[] = [
  { id: 1, name: 'Name', type: 'Plain Text', listId: 0 },
  { id: 2, name: 'Title', type: 'Plain Text', listId: 0 },
  { id: 3, name: 'Body', type: 'HTML', listId: 0 },
  { id: 4, name: 'Size', type: 'Select Box', listId: SIZE_LIST_ID },
  { id: 5, name: 'Published', type: 'Date', listId: 0 },
];
const SIZE_ITEMS = [{ id: 100, name: 'Small' }, { id: 101, name: 'Large' }];
const GROUPS = [{ id: 31, name: 'Research' }, { id: 32, name: 'Research' }, { id: 33, name: 'Staff' }];
const DELETED_ELEMENT_ID = 99;
const DELETED_LIST_ITEM_ID = '199';
const DELETED_GROUP_ID = '39';
const UNKNOWN_USER_LEVEL = '7';

const workingLookups: ConditionalLookups = {
  listItems: async () => SIZE_ITEMS,
  groups: async () => GROUPS,
};
const failingLookups: ConditionalLookups = {
  listItems: async () => { throw new Error('list unavailable'); },
  groups: async () => { throw new Error('groups unavailable'); },
};

const elementId = fc.constantFrom(...ELEMENTS.map((element) => element.id), DELETED_ELEMENT_ID);
const conditionValue = fc.oneof(
  fc.string(),
  fc.constantFrom(...SIZE_ITEMS.map((item) => String(item.id)), DELETED_LIST_ITEM_ID),
);
const shownElements = fc.array(
  fc.record({ id: fc.integer({ min: 1, max: 1000 }), elementId }, { requiredKeys: ['elementId'] }),
  { maxLength: 3 },
);
const storedFields = { id: fc.integer({ min: 1, max: 1000 }), contentType: fc.constant(542), elements: shownElements };

const elementCondition = fc.record({
  ...storedFields,
  conditionType: fc.constant('ELEMENT'),
  conditionRule: fc.constantFrom('EMPTY', 'NOT_EMPTY', 'CONTAINS', 'NOT_CONTAINS'),
  conditionElement: elementId,
  conditionValue,
}, { requiredKeys: ['conditionType', 'conditionRule', 'elements'] });
const groupCondition = fc.record({
  ...storedFields,
  conditionType: fc.constant('USER'),
  conditionRule: fc.constant('IN_GROUP'),
  conditionValue: fc.constantFrom(...GROUPS.map((group) => String(group.id)), DELETED_GROUP_ID),
}, { requiredKeys: ['conditionType', 'conditionRule', 'elements'] });
const userLevelCondition = fc.record({
  ...storedFields,
  conditionType: fc.constant('USER'),
  conditionRule: fc.constant('TYPE'),
  conditionValue: fc.constantFrom('0', '1', '2', '3', '4', UNKNOWN_USER_LEVEL),
}, { requiredKeys: ['conditionType', 'conditionRule', 'elements'] });
/** Conditionals the SDK can't represent: an unknown type, or an unknown rule for a known type. */
const unrepresentableCondition = fc.record({
  ...storedFields,
  conditionType: fc.constantFrom('ELEMENT', 'USER', 'WORKFLOW'),
  conditionRule: fc.constantFrom('MATCHES_REGEX', 'BEFORE_DATE'),
  conditionElement: elementId,
  conditionValue,
}, { requiredKeys: ['conditionType', 'conditionRule', 'elements'] });
const storedConditionals: fc.Arbitrary<RawConditional[]> = fc.array(
  fc.oneof(elementCondition, groupCondition, userLevelCondition, unrepresentableCondition),
  { maxLength: 6 },
);

/** Conditionals combine with OR, so the order they are written in carries no meaning. */
const asUnorderedList = (conditionals: RawConditional[]) => conditionals.map((conditional) => JSON.stringify(conditional)).sort();

async function readAndWriteBackUnchanged(stored: RawConditional[], lookups: ConditionalLookups) {
  const { conditionals, baseline } = await readConditionals(stored, ELEMENTS, lookups);
  const { raw } = await buildRawConditionals(conditionals, baseline, ELEMENTS, lookups);
  return raw;
}

describe('conditionals preservation properties', () => {
  it('writes back exactly the stored conditionals when nothing changed, including ones the SDK cannot represent', async () => {
    await fc.assert(fc.asyncProperty(storedConditionals, async (stored) => {
      const written = await readAndWriteBackUnchanged(stored, workingLookups);
      expect(asUnorderedList(written)).toEqual(asUnorderedList(stored));
    }));
  });

  it('writes back exactly the stored conditionals when the list and group lookups fail', async () => {
    await fc.assert(fc.asyncProperty(storedConditionals, async (stored) => {
      const written = await readAndWriteBackUnchanged(stored, failingLookups);
      expect(asUnorderedList(written)).toEqual(asUnorderedList(stored));
    }));
  });

  it('keeps the stored conditionals when the friendly list is written back in reverse order', async () => {
    await fc.assert(fc.asyncProperty(storedConditionals, async (stored) => {
      const { conditionals, baseline } = await readConditionals(stored, ELEMENTS, workingLookups);
      const { raw } = await buildRawConditionals([...conditionals].reverse(), baseline, ELEMENTS, workingLookups);
      expect(asUnorderedList(raw)).toEqual(asUnorderedList(stored));
    }));
  });
});
