import { describe, expectTypeOf, it } from 'vitest';
import type { CurrentUser, UserGroup } from '../src/index.js';
import type { UserResource } from '../src/resources/user-resource.js';

describe('UserResource types', () => {
  it('types me() as a read-only current user whose groups may be unknown', () => {
    expectTypeOf<ReturnType<UserResource['me']>>().toEqualTypeOf<Promise<CurrentUser>>();
    expectTypeOf<CurrentUser['groups']>().toEqualTypeOf<readonly UserGroup[] | null>();
    expectTypeOf<Readonly<CurrentUser>>().toEqualTypeOf<CurrentUser>();
  });
});
