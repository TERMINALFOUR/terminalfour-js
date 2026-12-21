import { describe, expectTypeOf, it } from 'vitest';
import type { ContentType } from '../src/resources/content-type-resource.js';
import type { ContentTypeSummary } from '../src/types.js';

describe('ContentType system flags types', () => {
  it('types isSystem on listed summaries', () => {
    expectTypeOf<ContentTypeSummary['isSystem']>().toEqualTypeOf<boolean>();
  });

  it('types both flags on ContentType as read-only booleans', () => {
    type Flags = Pick<ContentType, 'isSystem' | 'canRemoveOrRenameElements'>;
    expectTypeOf<Flags>().toEqualTypeOf<{ readonly isSystem: boolean; readonly canRemoveOrRenameElements: boolean }>();
  });
});
