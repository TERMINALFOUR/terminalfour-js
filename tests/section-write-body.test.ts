import { describe, it, expect, vi, beforeEach } from 'vitest';
import { toSectionWriteBody } from '../src/section-write-body.js';
import { SectionRef } from '../src/section-ref.js';
import { HttpClient } from '../src/http-client.js';
import { invalidateAllCaches } from '../src/utils.js';
import { RecordedCall, RequestMock, rejectionOf } from './helpers.js';
import type { ApiSectionDTO } from '../src/types.js';

const SECTION_ID = 233;
const SECTION_PATH = `/hierarchy/${SECTION_ID}/en`;
const OWN_TYPE_ID = 363;
const INHERITED_TYPE_ID = 44;
const SECOND_INHERITED_TYPE_ID = 43;
const NEW_TYPE_ID = 343;
const TYPE_NOT_ON_SECTION_ID = 396;
const BRANCH_SCOPE = 1;
const SECTION_SCOPE = 0;
const EDITOR_USER_ID = 30;
const DESCRIPTION_TAG = { id: 12, name: 'description' };

const ownScope = { id: OWN_TYPE_ID, scope: SECTION_SCOPE, inherited: false };
const inheritedScope = { id: INHERITED_TYPE_ID, scope: BRANCH_SCOPE, inherited: true };
const secondInheritedScope = { id: SECOND_INHERITED_TYPE_ID, scope: SECTION_SCOPE, inherited: true };

const sectionWithInheritedTypes: ApiSectionDTO = {
  id: SECTION_ID,
  name: 'Child',
  parent: 100,
  status: 0,
  channels: [{ id: 1, pageLayout: 5, inheritedPageLayout: 0 }],
  metaDatas: [{ id: DESCRIPTION_TAG.id, value: 'Old', lang: 'en' }],
  userIDs: [EDITOR_USER_ID],
  groupIDs: [],
  contentTypeScopes: [inheritedScope, ownScope, secondInheritedScope],
};

function mockSectionApi(): { http: HttpClient; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const request: RequestMock = vi.fn(async (options: RecordedCall) => {
    calls.push(options);
    if (options.method === 'GET' && options.path === SECTION_PATH) return structuredClone(sectionWithInheritedTypes);
    if (options.path === '/meta') return [DESCRIPTION_TAG];
    if (options.path === '/validationrule/section') return {};
    if (options.method === 'PUT' && options.path === SECTION_PATH) return undefined;
    throw new Error(`Unexpected: ${options.method} ${options.path}`);
  });
  return { http: { request } as unknown as HttpClient, calls };
}

function sectionWritesOf(calls: RecordedCall[]): RecordedCall[] {
  return calls.filter((call) => call.method === 'PUT' && call.path === SECTION_PATH);
}

function sentScopes(write: RecordedCall): ApiSectionDTO['contentTypeScopes'] {
  return (write.body as ApiSectionDTO).contentTypeScopes;
}

function withoutContentTypes(section: Record<string, unknown>): Record<string, unknown> {
  const copy = { ...section };
  delete copy.contentTypeScopes;
  return copy;
}

beforeEach(() => {
  invalidateAllCaches();
});

describe('toSectionWriteBody()', () => {
  it('leaves out the content types the section inherits', () => {
    const body = toSectionWriteBody(sectionWithInheritedTypes);
    expect(body.contentTypeScopes).toEqual([ownScope]);
  });

  it('keeps every other field of the section', () => {
    const body = toSectionWriteBody(sectionWithInheritedTypes);
    expect(withoutContentTypes(body)).toEqual(withoutContentTypes(sectionWithInheritedTypes));
  });

  it('applies the changes over the section', () => {
    const body = toSectionWriteBody(sectionWithInheritedTypes, { name: 'Renamed', status: '1' });
    expect(body.name).toBe('Renamed');
    expect(body.status).toBe('1');
  });

  it('leaves inherited entries out of changed content types too', () => {
    const body = toSectionWriteBody(sectionWithInheritedTypes, { contentTypeScopes: [inheritedScope, ownScope] });
    expect(body.contentTypeScopes).toEqual([ownScope]);
  });

  it('does not add content types to a section read without them', () => {
    const sectionWithoutTypes = withoutContentTypes(sectionWithInheritedTypes) as ApiSectionDTO;
    expect(toSectionWriteBody(sectionWithoutTypes)).not.toHaveProperty('contentTypeScopes');
  });

  it('does not change the section it was given', () => {
    const section = structuredClone(sectionWithInheritedTypes);
    toSectionWriteBody(section, { name: 'Renamed' });
    expect(section).toEqual(sectionWithInheritedTypes);
  });
});

const sectionWrites: Array<[string, (ref: SectionRef) => Promise<unknown>]> = [
  ['update()', (ref) => ref.update({ name: 'Renamed' })],
  ['get() then save()', async (ref) => {
    const section = await ref.get();
    section.name = 'Renamed';
    await section.save();
  }],
  ['setPageLayouts()', (ref) => ref.setPageLayouts([{ channelId: 1, pageLayout: 6 }])],
  ['setMetaDatas()', (ref) => ref.setMetaDatas({ [DESCRIPTION_TAG.name]: 'New' })],
  ['setEditRights()', (ref) => ref.setEditRights({ users: [EDITOR_USER_ID + 1] })],
  ['removeEditRights()', (ref) => ref.removeEditRights({ users: [EDITOR_USER_ID] })],
  ['setContentTypes()', (ref) => ref.setContentTypes([{ id: NEW_TYPE_ID, scope: 'section' }])],
  ['removeContentTypes()', (ref) => ref.removeContentTypes([OWN_TYPE_ID])],
];

describe('section writes keep the content types a section inherits', () => {
  it.each(sectionWrites)('%s sends no inherited content types', async (_name, write) => {
    const { http, calls } = mockSectionApi();
    await write(new SectionRef(http, SECTION_ID, 'en'));
    const writes = sectionWritesOf(calls);
    expect(writes).toHaveLength(1);
    expect(sentScopes(writes[0])?.some((scope) => scope.inherited)).toBe(false);
  });

  it.each(sectionWrites.filter(([name]) => !name.includes('ContentTypes')))('%s sends the section\'s own content types unchanged', async (_name, write) => {
    const { http, calls } = mockSectionApi();
    await write(new SectionRef(http, SECTION_ID, 'en'));
    expect(sentScopes(sectionWritesOf(calls)[0])).toEqual([ownScope]);
  });
});

describe('setContentTypes() with an inherited content type', () => {
  it('makes the inherited content type the section\'s own', async () => {
    const { http, calls } = mockSectionApi();
    await new SectionRef(http, SECTION_ID, 'en').setContentTypes([{ id: INHERITED_TYPE_ID, scope: 'section' }]);
    expect(sentScopes(sectionWritesOf(calls)[0])).toEqual([
      ownScope,
      { id: INHERITED_TYPE_ID, scope: SECTION_SCOPE, inherited: false },
    ]);
  });

  it('adds a new content type next to the section\'s own', async () => {
    const { http, calls } = mockSectionApi();
    await new SectionRef(http, SECTION_ID, 'en').setContentTypes([{ id: NEW_TYPE_ID, scope: 'branch' }]);
    expect(sentScopes(sectionWritesOf(calls)[0])).toEqual([
      ownScope,
      { id: NEW_TYPE_ID, scope: BRANCH_SCOPE, inherited: false },
    ]);
  });
});

describe('removeContentTypes() with an inherited content type', () => {
  it('throws, saying where to remove it', async () => {
    const { http } = mockSectionApi();
    const error = await rejectionOf(new SectionRef(http, SECTION_ID, 'en').removeContentTypes([INHERITED_TYPE_ID]));
    expect(error.message).toBe(
      `Content type ${INHERITED_TYPE_ID} is inherited from a parent of section ${SECTION_ID}. Remove it from the section it is inherited from.`,
    );
  });

  it('lists every inherited content type in one error', async () => {
    const { http } = mockSectionApi();
    const error = await rejectionOf(
      new SectionRef(http, SECTION_ID, 'en').removeContentTypes([INHERITED_TYPE_ID, OWN_TYPE_ID, SECOND_INHERITED_TYPE_ID]),
    );
    expect(error.message).toBe(
      `Content types ${INHERITED_TYPE_ID}, ${SECOND_INHERITED_TYPE_ID} are inherited from a parent of section ${SECTION_ID}. Remove them from the section they are inherited from.`,
    );
  });

  it('writes nothing when one of the content types is inherited', async () => {
    const { http, calls } = mockSectionApi();
    await rejectionOf(new SectionRef(http, SECTION_ID, 'en').removeContentTypes([OWN_TYPE_ID, INHERITED_TYPE_ID]));
    expect(sectionWritesOf(calls)).toHaveLength(0);
  });

  it('removes the section\'s own content type', async () => {
    const { http, calls } = mockSectionApi();
    await new SectionRef(http, SECTION_ID, 'en').removeContentTypes([OWN_TYPE_ID]);
    expect(sentScopes(sectionWritesOf(calls)[0])).toEqual([]);
  });
});

describe('removeContentTypes() with content types not on the section', () => {
  it('writes nothing when none of them is on the section', async () => {
    const { http, calls } = mockSectionApi();
    await new SectionRef(http, SECTION_ID, 'en').removeContentTypes([TYPE_NOT_ON_SECTION_ID]);
    expect(sectionWritesOf(calls)).toHaveLength(0);
  });
});

describe('contentTypes() inherited flag', () => {
  it('marks each content type as inherited or set on the section', async () => {
    const { http } = mockSectionApi();
    const request = http.request as unknown as RequestMock;
    const defaultImplementation = request.getMockImplementation()!;
    request.mockImplementation(async (options) => (options.path === '/contenttype' ? [] : defaultImplementation(options)));
    const types = await new SectionRef(http, SECTION_ID, 'en').contentTypes();
    expect(types.map(({ id, inherited }) => ({ id, inherited }))).toEqual([
      { id: INHERITED_TYPE_ID, inherited: true },
      { id: OWN_TYPE_ID, inherited: false },
      { id: SECOND_INHERITED_TYPE_ID, inherited: true },
    ]);
  });
});
