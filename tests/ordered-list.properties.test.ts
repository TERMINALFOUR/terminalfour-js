import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { OrderedList } from '../src/models/ordered-list.js';

type Move = { id: number; index: number };

/** A minimal list that records each single-item move instead of calling the API. */
class RecordingList extends OrderedList<{ id: number }> {
  protected readonly entityLabel = 'item';
  protected readonly scopeLabel = 'the test list';
  protected readonly creationHint = 'new RecordingList()';
  readonly moves: Move[] = [];

  static withIds(ids: number[]): RecordingList {
    const list = new RecordingList();
    list.push(...ids.map((id) => ({ id })));
    return list;
  }

  get currentIds(): number[] {
    return this.map((item) => item.id);
  }

  protected async moveToIndex(id: number, index: number): Promise<void> {
    this.moves.push({ id, index });
  }
}

const MAX_LIST_LENGTH = 12;
const ids = fc.uniqueArray(fc.integer({ min: 1, max: 100_000 }), { minLength: 1, maxLength: MAX_LIST_LENGTH });
const idsWithOneOf = ids.chain((list) => fc.tuple(fc.constant(list), fc.constantFrom(...list)));
const idsWithTwoOf = ids
  .filter((list) => list.length >= 2)
  .chain((list) => fc.tuple(fc.constant(list), fc.shuffledSubarray(list, { minLength: 2, maxLength: 2 })));
const sortedCopy = (list: number[]) => [...list].sort((left, right) => left - right);
const without = (list: number[], id: number) => list.filter((candidate) => candidate !== id);

/** Checks the invariants every reorder() call keeps, and returns the final order. */
function expectSingleConsistentMove(list: RecordingList, original: number[], movedId: number): number[] {
  const final = list.currentIds;
  expect(sortedCopy(final)).toEqual(sortedCopy(original));
  expect(without(final, movedId)).toEqual(without(original, movedId));
  expect(list.moves).toEqual([{ id: movedId, index: final.indexOf(movedId) }]);
  return final;
}

describe('OrderedList.reorder properties', () => {
  it('places the item at its 1-based position, clamped to the end of the list', async () => {
    const position = fc.integer({ min: 1, max: MAX_LIST_LENGTH * 2 });
    await fc.assert(fc.asyncProperty(idsWithOneOf, position, async ([original, id], target) => {
      const list = RecordingList.withIds(original);
      await list.reorder(id, { position: target });
      const final = expectSingleConsistentMove(list, original, id);
      expect(final.indexOf(id)).toBe(Math.min(target, original.length) - 1);
    }));
  });

  it('places the item directly before or after its target', async () => {
    await fc.assert(fc.asyncProperty(idsWithTwoOf, fc.boolean(), async ([original, [id, targetId]], placeBefore) => {
      const list = RecordingList.withIds(original);
      await list.reorder(id, placeBefore ? { before: targetId } : { after: targetId });
      const final = expectSingleConsistentMove(list, original, id);
      expect(final.indexOf(id)).toBe(final.indexOf(targetId) + (placeBefore ? -1 : 1));
    }));
  });

  it('moves the item to the first or last position', async () => {
    await fc.assert(fc.asyncProperty(idsWithOneOf, fc.constantFrom('first' as const, 'last' as const), async ([original, id], to) => {
      const list = RecordingList.withIds(original);
      await list.reorder(id, { to });
      const final = expectSingleConsistentMove(list, original, id);
      expect(final.indexOf(id)).toBe(to === 'first' ? 0 : original.length - 1);
    }));
  });
});

describe('OrderedList.setOrder properties', () => {
  it('ends in the requested order, sending one move per item at ascending indices', async () => {
    const idsWithPermutation = ids.chain((list) =>
      fc.tuple(fc.constant(list), fc.shuffledSubarray(list, { minLength: list.length, maxLength: list.length })),
    );
    await fc.assert(fc.asyncProperty(idsWithPermutation, async ([original, requested]) => {
      const list = RecordingList.withIds(original);
      await list.setOrder(requested);
      expect(list.currentIds).toEqual(requested);
      expect(list.moves).toEqual(requested.map((id, index) => ({ id, index })));
    }));
  });
});
