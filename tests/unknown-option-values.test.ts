import { describe, it, expect, vi } from 'vitest';
import { HttpClient } from '../src/http-client.js';
import { SectionRef } from '../src/section-ref.js';
import { ContentResource } from '../src/resources/content-resource.js';
import { ContentItem } from '../src/models/content-item.js';
import { SectionItem } from '../src/models/section-item.js';
import { ContentTypeResource, ContentType } from '../src/resources/content-type-resource.js';
import { UserResource, User } from '../src/resources/user-resource.js';
import { ApiSectionDTO, ContentDTO } from '../src/types.js';
import { RequestMock } from './helpers.js';
import { isKnownOption, resolveKnownOption } from '../src/utils.js';

const SECTION_ID = 233;
const LANGUAGE = 'en';
const VALID_STATUSES = 'approved, pending, inactive, draft';
const VALID_USER_LEVELS = 'admin, power-user, moderator, contributor, visitor';
const MISSPELT_OR_INHERITED = ['aproved', 'constructor', 'toString'];
const MISSPELT_OR_INHERITED_LEVELS = ['moderater', 'constructor', 'toString'];

const storedContent: ContentDTO = {
  id: 100, contentTypeID: 44, name: 'Stored', language: LANGUAGE, status: 1,
  elements: {}, version: 1, owner: { id: 0, type: 'USER' }, channels: [1],
} as unknown as ContentDTO;
const storedSection: ApiSectionDTO = { id: SECTION_ID, name: 'Home', parent: 100, show: true, status: 0, channels: [] };
const storedContentTypeData = {
  id: 44, name: 'Article', description: '', minUserLevel: 'contributor', workflow: 0,
  directEdit: true, sharedGroups: [], primaryGroup: 0, fields: {}, conditionals: [],
  isSystem: false, canRemoveOrRenameElements: true,
} as never;
const storedUser = {
  id: 30, username: 'jdoe', firstName: 'Jane', lastName: 'Doe', emailAddress: 'jdoe@example.com',
  userLevel: 2, enabled: true, groupUser: [], authenticationMappingList: [],
} as never;
const newUser = { username: 'jdoe', firstName: 'Jane', lastName: 'Doe', emailAddress: 'jdoe@example.com', password: 'secret-password' };

interface OptionCall {
  label: string;
  message: (value: string) => string;
  values: string[];
  invoke: (http: HttpClient, value: string) => Promise<unknown>;
}

const statusMessage = (value: string) => `Unknown status "${value}". Valid options: ${VALID_STATUSES}`;
const userLevelMessage = (value: string) => `Unknown user level "${value}". Valid options: ${VALID_USER_LEVELS}`;

const calls: OptionCall[] = [
  {
    label: 'content.create() status',
    message: statusMessage,
    values: MISSPELT_OR_INHERITED,
    invoke: (http, status) => new ContentResource(http, SECTION_ID, LANGUAGE).create({ type: 44, name: 'New', fields: {}, status: status as never }),
  },
  {
    label: 'ContentItem.save() status',
    message: statusMessage,
    values: MISSPELT_OR_INHERITED,
    invoke: (http, status) => {
      const item = new ContentItem(storedContent, http, SECTION_ID);
      item.status = status;
      return item.save();
    },
  },
  {
    label: 'section.addSection() status',
    message: statusMessage,
    values: MISSPELT_OR_INHERITED,
    invoke: (http, status) => new SectionRef(http, SECTION_ID, LANGUAGE).addSection({ name: 'Child', status: status as never }),
  },
  {
    label: 'SectionItem.save() status',
    message: statusMessage,
    values: MISSPELT_OR_INHERITED,
    invoke: (http, status) => {
      const item = new SectionItem(storedSection, http, LANGUAGE);
      item.status = status;
      return item.save();
    },
  },
  {
    label: 'contentTypes.create() minUserLevel',
    message: userLevelMessage,
    values: MISSPELT_OR_INHERITED_LEVELS,
    invoke: (http, minUserLevel) => new ContentTypeResource(http).create({ name: 'New', elements: [{ name: 'Title', type: 'Plain Text' }], minUserLevel }),
  },
  {
    label: 'ContentType.save() minUserLevel',
    message: userLevelMessage,
    values: MISSPELT_OR_INHERITED_LEVELS,
    invoke: (http, minUserLevel) => {
      const contentType = new ContentType(storedContentTypeData, http, { id: 44, name: 'Article', minAuthLevel: 2 } as never);
      contentType.minUserLevel = minUserLevel;
      return contentType.save();
    },
  },
  {
    label: 'users.create() userLevel',
    message: userLevelMessage,
    values: MISSPELT_OR_INHERITED_LEVELS,
    invoke: (http, userLevel) => new UserResource(http).create({ ...newUser, userLevel }),
  },
  {
    label: 'users.list() userLevel',
    message: userLevelMessage,
    values: MISSPELT_OR_INHERITED_LEVELS,
    invoke: (http, userLevel) => new UserResource(http).list({ userLevel }),
  },
  {
    label: 'User.save() userLevel',
    message: userLevelMessage,
    values: MISSPELT_OR_INHERITED_LEVELS,
    invoke: (http, userLevel) => {
      const user = new User(storedUser, http);
      user.userLevel = userLevel;
      return user.save();
    },
  },
];

describe.each(calls)('$label', ({ message, values, invoke }) => {
  it.each(values)('rejects "%s", listing the valid options, before sending any request', async (value) => {
    const http = { request: vi.fn() } as unknown as HttpClient;
    await expect(invoke(http, value)).rejects.toThrow(message(value));
    expect((http.request as RequestMock).mock.calls).toHaveLength(0);
  });
});

describe('saving a stored value the SDK does not map, unchanged', () => {
  const UNMAPPED_LEVEL = 7;

  it('ContentType.save() sends the stored minimum user level back', async () => {
    const http = { request: vi.fn().mockResolvedValue({}) } as unknown as HttpClient;
    const contentType = new ContentType(
      { ...(storedContentTypeData as object), minUserLevel: `unknown (${UNMAPPED_LEVEL})` } as never,
      http,
      { id: 44, name: 'Article', minAuthLevel: UNMAPPED_LEVEL, contentTypeElements: [] } as never,
    );
    contentType.description = 'Edited';
    await contentType.save({ wait: false });
    const put = (http.request as RequestMock).mock.calls.find(([opts]) => opts.method === 'PUT');
    expect(put![0].body).toMatchObject({ minAuthLevel: String(UNMAPPED_LEVEL), description: 'Edited' });
  });
});

describe('known option lookups', () => {
  const SIZES = { small: 1, large: 2 } as const;

  it('maps one of the own keys to its value', () => {
    expect(resolveKnownOption(SIZES, 'large', 'size')).toBe(2);
    expect(isKnownOption(SIZES, 'small')).toBe(true);
  });

  it.each(['medium', 'constructor', 'toString', '__proto__', '', undefined, 1])('rejects %s, listing the valid options', (value) => {
    expect(isKnownOption(SIZES, value)).toBe(false);
    expect(() => resolveKnownOption(SIZES, value, 'size')).toThrow(`Unknown size "${String(value)}". Valid options: small, large`);
  });
});
