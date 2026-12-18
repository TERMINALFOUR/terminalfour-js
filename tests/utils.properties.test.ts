import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { suffixNameForUniqueness, assertMaxLength } from '../src/utils.js';

const SUFFIX_PATTERN = / \((\d+)\)$/;
const MAX_SUFFIX_TAKEN = 6;

/** Letters that differ only in case, plus spaces, so generated names often collide. */
const collidingCharacter = fc.constantFrom('a', 'A', 'b', 'B', ' ');
const collidingName = fc.string({ unit: collidingCharacter, maxLength: 4 });
/** An existing name built from `base`: itself, a case variant, or a suffixed copy. */
function existingVariantOf(base: string): fc.Arbitrary<string> {
  return fc.oneof(
    fc.constant(base),
    fc.constant(base.toUpperCase()),
    fc.constant(` ${base.toLowerCase()} `),
    fc.integer({ min: 1, max: MAX_SUFFIX_TAKEN }).map((index) => `${base} (${index})`),
  );
}
const nameAndExisting = collidingName.chain((name) =>
  fc.tuple(fc.constant(name), fc.array(fc.oneof(existingVariantOf(name.trim()), collidingName), { maxLength: 8 })),
);
const takenSet = (existing: string[]) => new Set(existing.map((name) => name.trim().toLowerCase()));

describe('suffixNameForUniqueness properties', () => {
  it('never returns a name that matches an existing one, ignoring case', () => {
    fc.assert(fc.property(nameAndExisting, ([name, existing]) => {
      expect(takenSet(existing).has(suffixNameForUniqueness(name, existing).toLowerCase())).toBe(false);
    }));
  });

  it('keeps the trimmed input with its casing, adding a suffix only on a collision', () => {
    fc.assert(fc.property(nameAndExisting, ([name, existing]) => {
      const base = name.trim();
      const result = suffixNameForUniqueness(name, existing);
      if (!takenSet(existing).has(base.toLowerCase())) {
        expect(result).toBe(base);
        return;
      }
      expect(result.startsWith(base)).toBe(true);
      expect(result.slice(base.length)).toMatch(SUFFIX_PATTERN);
    }));
  });

  it('uses the lowest free suffix index', () => {
    fc.assert(fc.property(nameAndExisting, ([name, existing]) => {
      const base = name.trim();
      const suffix = SUFFIX_PATTERN.exec(suffixNameForUniqueness(name, existing).slice(base.length));
      if (!suffix) return;
      const taken = takenSet(existing);
      for (let lower = 1; lower < Number(suffix[1]); lower++) {
        expect(taken.has(`${base} (${lower})`.toLowerCase())).toBe(true);
      }
    }));
  });
});

describe('assertMaxLength properties', () => {
  const maxLength = fc.integer({ min: 1, max: 64 });
  const anyText = fc.string({ unit: 'binary', maxLength: 80 });
  const passes = (value: string | null | undefined, max: number | undefined) => {
    try {
      assertMaxLength(value, max, 'Field');
      return true;
    } catch {
      return false;
    }
  };

  it('accepts exactly the strings whose UTF-16 length is at most the maximum, astral characters included', () => {
    fc.assert(fc.property(anyText, maxLength, (value, max) => {
      expect(passes(value, max)).toBe(value.length <= max);
    }));
  });

  it('counts each astral character as two units', () => {
    const astralCharacter = fc.integer({ min: 0x10000, max: 0x10ffff }).map((codePoint) => String.fromCodePoint(codePoint));
    fc.assert(fc.property(fc.array(astralCharacter, { minLength: 1, maxLength: 20 }), (characters) => {
      const value = characters.join('');
      expect(passes(value, characters.length * 2)).toBe(true);
      expect(passes(value, characters.length * 2 - 1)).toBe(false);
    }));
  });

  it('never rejects an empty value or a field with no known limit', () => {
    fc.assert(fc.property(fc.constantFrom('', null, undefined), maxLength, (value, max) => {
      expect(passes(value, max)).toBe(true);
    }));
    fc.assert(fc.property(anyText, (value) => {
      expect(passes(value, undefined)).toBe(true);
    }));
  });
});
