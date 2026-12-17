import { ApiSectionDTO } from './types.js';

/** One entry of a section's content type list, as `GET /hierarchy/{id}/{language}` returns it. */
export type SectionContentTypeScope = NonNullable<ApiSectionDTO['contentTypeScopes']>[number];

/** The body of a `PUT /hierarchy/{id}/{language}` section write. */
export interface SectionWriteBody {
  [field: string]: unknown;
  contentTypeScopes?: SectionContentTypeScope[];
}

/**
 * Returns only the content types set on the section itself, leaving out the
 * ones it inherits from an ancestor.
 */
export function ownContentTypeScopes(scopes: SectionContentTypeScope[]): SectionContentTypeScope[] {
  return scopes.filter((scope) => !scope.inherited);
}

/**
 * Builds the body of a section write from the section as it was read, with
 * `changes` applied over it.
 *
 * The content type list is reduced to the section's own entries. Terminalfour
 * stores every entry it is sent as the section's own, so sending the inherited
 * ones back would stop the section following its ancestors: a type later
 * removed from the ancestor would stay on the section. Leaving them out keeps
 * the inheritance as it is. Every section write goes through this so none of
 * them can send inherited entries. A section read without a content type list
 * gets none added.
 */
export function toSectionWriteBody(section: SectionWriteBody, changes: SectionWriteBody = {}): SectionWriteBody {
  const body: SectionWriteBody = { ...section, ...changes };
  if (body.contentTypeScopes) body.contentTypeScopes = ownContentTypeScopes(body.contentTypeScopes);
  return body;
}
