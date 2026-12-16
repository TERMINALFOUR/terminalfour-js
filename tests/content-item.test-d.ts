import { describe, expectTypeOf, it } from 'vitest';
import type { ContentItem } from '../src/models/content-item.js';
import type { ContentDTO } from '../src/types.js';

describe('ContentItem types', () => {
  it('types the version as a string, or null when the content has no version', () => {
    expectTypeOf<ContentItem['version']>().toEqualTypeOf<string | null>();
  });

  it('types the raw version as an optional string', () => {
    expectTypeOf<ContentDTO['version']>().toEqualTypeOf<string | undefined>();
  });
});
