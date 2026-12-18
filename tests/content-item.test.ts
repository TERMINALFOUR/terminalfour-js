import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ContentItem, createContentItem } from '../src/models/content-item.js';
import { HttpClient } from '../src/http-client.js';
import { ElementResolver, TemplateElement } from '../src/element-resolver.js';
import { TypeRegistry } from '../src/type-registry.js';
import { ContentDTO } from '../src/types.js';
import { ELEMENT_TYPES, RecordedCall, RequestMock, nth, fetchesOf, delay, rejectionOf, WIRE_STATUS } from './helpers.js';
import { cacheSectionMirrorStatus, invalidateAllCaches } from '../src/utils.js';

/** Marks the section ids used in these tests as non-mirrors so the read-only
 * guard resolves from cache without issuing a GET /hierarchy request. */
function seedNonMirror(http: HttpClient): void {
  for (const id of [10, 100, 500]) {
    cacheSectionMirrorStatus(http as unknown as object, id, {});
  }
}

function mockHttpClient() {
  return { request: vi.fn() } as unknown as HttpClient;
}

const sizeList = {
  id: 1,
  items: [
    { id: 1, name: 'Large', value: 'large', listId: 1, sublist: 0 },
    { id: 2, name: 'Small', value: 'small', listId: 1, sublist: 0 },
  ],
};

const contentDTO: ContentDTO = {
  id: 100,
  contentTypeID: 44,
  name: 'Test',
  language: 'en',
  status: 1,
  elements: {
    'Title#2:1': 'Hello',
    'Name#1:1': 'Test',
    'Radio#12:9': '1:1',
  },
  version: '1.0',
  owner: { id: 0, type: 'USER' },
  channels: [1],
};

const templateElements: TemplateElement[] = [
  { id: 1, name: 'Name', alias: 'Name', type: 1, sequence: 1, listId: 0 },
  { id: 2, name: 'Title', alias: 'Title', type: 1, sequence: 2, listId: 0 },
  { id: 12, name: 'Radio', alias: 'Radio', type: 9, sequence: 3, listId: 1 },
];

/** A version whose minor part would be lost if it were read as a number (`1.10` → `1.1`). */
const TENTH_MINOR_VERSION = '1.10';

/** The DTO Terminalfour returns for content with no version in the requested language. */
function withoutVersion(dto: ContentDTO): ContentDTO {
  const copy = { ...dto };
  delete copy.version;
  return copy;
}

function savedContentBody(http: HttpClient): Record<string, unknown> {
  const saveCall = (http.request as RequestMock).mock.calls.find(
    ([opts]) => opts.method === 'POST' && opts.path.includes('/content/'),
  );
  return saveCall![0].body!;
}

describe('ContentItem', () => {
  let http: HttpClient;
  let resolver: ElementResolver;
  let typeRegistry: TypeRegistry;

  beforeEach(() => {
    http = mockHttpClient();
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path.startsWith('/list/1/')) return sizeList;
      throw new Error(`Unexpected request: ${opts.path}`);
    });
    seedNonMirror(http);
    typeRegistry = new TypeRegistry(http);
    resolver = new ElementResolver(http, 'en', typeRegistry);
  });

  describe('constructor', () => {
    it('sets readonly properties from ContentDTO', () => {
      const item = new ContentItem(contentDTO, http, 10);
      expect(item.id).toBe(100);
      expect(item.name).toBe('Test');
      expect(item.contentTypeID).toBe(44);
      expect(item.language).toBe('en');
      expect(item.status).toBe('pending');
      expect(item.version).toBe('1.0');
      expect(item.archiveSection).toBeNull();
    });

    it('reads archiveSection from DTO', () => {
      const dto: ContentDTO = { ...contentDTO, archiveSection: 236 };
      const item = new ContentItem(dto, http, 10);
      expect(item.archiveSection).toBe(236);
    });

    it('keeps the version string exactly as Terminalfour returns it', () => {
      const item = new ContentItem({ ...contentDTO, version: TENTH_MINOR_VERSION }, http, 10);
      expect(item.version).toBe(TENTH_MINOR_VERSION);
    });

    it('sets version to null when the response has no version', () => {
      const item = new ContentItem(withoutVersion(contentDTO), http, 10);
      expect(item.version).toBeNull();
    });

    it('reports that the item exists in its language when the response has a version', () => {
      const item = new ContentItem(contentDTO, http, 10);
      expect(item.existsInLanguage).toBe(true);
    });

    it('reports that the item does not exist in its language when the response has no version', () => {
      const item = new ContentItem(withoutVersion(contentDTO), http, 10);
      expect(item.existsInLanguage).toBe(false);
    });

    it('includes existsInLanguage in its JSON', () => {
      const item = new ContentItem(withoutVersion(contentDTO), http, 10);
      expect(item.toJSON().existsInLanguage).toBe(false);
    });

    it('keeps existsInLanguage in a spread and in JSON.stringify output', () => {
      const item = new ContentItem(withoutVersion(contentDTO), http, 10);
      expect({ ...item }.existsInLanguage).toBe(false);
      expect(JSON.parse(JSON.stringify(item)).existsInLanguage).toBe(false);
    });
  });

  describe('owner', () => {
    const savedBody = () => {
      const saveCall = (http.request as RequestMock).mock.calls.find(
        ([opts]) => opts.method === 'POST' && opts.path.includes('/content/'),
      );
      return saveCall![0].body as { owner: { id: number; type: string } };
    };

    it('is initialised from the owner that was read', () => {
      const item = new ContentItem({ ...contentDTO, owner: { id: 38, type: 'USER' } }, http, 10);
      expect(item.owner).toBe(38);
    });

    it('is written back unchanged when untouched', async () => {
      const item = await createContentItem({ ...contentDTO, owner: { id: 38, type: 'USER' } }, http, 10, resolver, templateElements, typeRegistry);
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ...contentDTO, owner: { id: 38, type: 'USER' } });
      await item.save();
      expect(savedBody().owner).toEqual({ id: 38, type: 'USER' });
    });

    it('can be changed through save() and is written as a user', async () => {
      const dto = { ...contentDTO, owner: { id: 38, type: 'USER' } };
      const item = await createContentItem(dto, http, 10, resolver, templateElements, typeRegistry);
      item.owner = 41;
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ...dto, owner: { id: 41, type: 'USER' } });
      await item.save();
      expect(savedBody().owner).toEqual({ id: 41, type: 'USER' });
      expect(item.owner).toBe(41);
    });
  });

  describe('dates', () => {
    const PUBLISH_TIMESTAMP = Date.parse('2026-12-01T00:00:00Z');
    const savedBody = () => {
      const saveCall = (http.request as RequestMock).mock.calls.find(
        ([opts]) => opts.method === 'POST' && opts.path.includes('/content/'),
      );
      return (saveCall![0] as { body: Record<string, number | null> }).body;
    };

    it.each([
      ['a Date', new Date(PUBLISH_TIMESTAMP)],
      ['a number', PUBLISH_TIMESTAMP],
      ['a string', '2026-12-01T00:00:00Z'],
    ])('reads back a Date after assigning %s', (_label, input) => {
      const item = new ContentItem(contentDTO, http, 10);
      item.publishDate = input;
      expect(item.publishDate).toEqual(new Date(PUBLISH_TIMESTAMP));
    });

    it('clears a date assigned null', () => {
      const item = new ContentItem({ ...contentDTO, expiryDate: PUBLISH_TIMESTAMP }, http, 10);
      item.expiryDate = null;
      expect(item.expiryDate).toBeNull();
    });

    it.each(['publishDate', 'expiryDate', 'reviewDate'] as const)('rejects an invalid value for %s', (property) => {
      const item = new ContentItem(contentDTO, http, 10);
      expect(() => { item[property] = 'not a date'; }).toThrow(`Invalid ${property}`);
    });

    it('keeps the previous date when an invalid one is rejected', () => {
      const item = new ContentItem({ ...contentDTO, publishDate: PUBLISH_TIMESTAMP }, http, 10);
      expect(() => { item.publishDate = 'not a date'; }).toThrow();
      expect(item.publishDate).toEqual(new Date(PUBLISH_TIMESTAMP));
    });

    it('writes string, number and Date dates as timestamps from save()', async () => {
      const item = await createContentItem(contentDTO, http, 10, resolver, templateElements, typeRegistry);
      item.publishDate = '2026-12-01T00:00:00Z';
      item.expiryDate = PUBLISH_TIMESTAMP + 1000;
      item.reviewDate = new Date(PUBLISH_TIMESTAMP + 2000);
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce(contentDTO);
      await item.save();
      expect(savedBody()).toMatchObject({
        publishDate: PUBLISH_TIMESTAMP,
        expiryDate: PUBLISH_TIMESTAMP + 1000,
        reviewDate: PUBLISH_TIMESTAMP + 2000,
      });
    });

    it('includes the dates and owner in JSON output', () => {
      const item = new ContentItem({ ...contentDTO, publishDate: PUBLISH_TIMESTAMP, owner: { id: 7, type: 'USER' } }, http, 10);
      const json = item.toJSON();
      expect(json.publishDate).toEqual(new Date(PUBLISH_TIMESTAMP));
      expect(json.owner).toBe(7);
    });
  });

  describe('save() name validation', () => {
    it('allows saving unchanged content that is stored with an empty name', async () => {
      const unnamedDTO: ContentDTO = { ...contentDTO, name: '' };
      const item = await createContentItem(unnamedDTO, http, 10, resolver, templateElements, typeRegistry);
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce(unnamedDTO);
      await expect(item.save()).resolves.toBeUndefined();
    });

    it('rejects renaming content to an empty name', async () => {
      const item = await createContentItem(contentDTO, http, 10, resolver, templateElements, typeRegistry);
      item.name = '';
      await expect(item.save()).rejects.toThrow('Content name is required');
    });
  });

  describe('created without resolving fields', () => {
    const respondToContentWriteWith = (dto: ContentDTO) => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'POST') return dto;
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path.startsWith('/list/1/')) return sizeList;
        throw new Error(`Unexpected request: ${opts.path}`);
      });
    };

    it('saves an assigned field and writes every other value back as it was read', async () => {
      const item = await createContentItem(contentDTO, http, 10, resolver, templateElements, typeRegistry, { resolveFields: false });
      item.fields.Title = 'Changed';
      respondToContentWriteWith(contentDTO);
      await item.save();
      const saveCall = (http.request as RequestMock).mock.calls.find(
        ([opts]) => opts.method === 'POST',
      );
      const { elements } = saveCall![0].body as { elements: Record<string, unknown> };
      expect(elements['Title#2:1']).toBe('Changed');
      expect(elements['Radio#12:9']).toBe('1:1');
    });

    it('makes no lookup requests while being created', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockClear();
      await createContentItem(contentDTO, http, 10, resolver, templateElements, typeRegistry, { resolveFields: false });
      expect(http.request).not.toHaveBeenCalled();
    });

    it('accepts a field the server left out of the elements', async () => {
      const dtoWithoutTitle: ContentDTO = { ...contentDTO, elements: { 'Name#1:1': 'Test' } };
      const item = await createContentItem(dtoWithoutTitle, http, 10, resolver, templateElements, typeRegistry, { resolveFields: false });
      item.fields.Title = 'Added';
      respondToContentWriteWith(contentDTO);
      await expect(item.save()).resolves.toBeUndefined();
    });

    it('still rejects an unknown field', async () => {
      const item = await createContentItem(contentDTO, http, 10, resolver, templateElements, typeRegistry, { resolveFields: false });
      item.fields.Nope = 'x';
      await expect(item.save()).rejects.toThrow('Unknown field "Nope"');
    });

    describe('when one element alias equals another element raw name', () => {
      const SHORT_MAX_SIZE = 3;
      const elementNamedTitle: TemplateElement = { id: 5, name: 'Title', alias: 'Headline', type: 1, sequence: 2, listId: 0, maxSize: SHORT_MAX_SIZE };
      const elementAliasedTitle: TemplateElement = { id: 6, name: 'Summary', alias: 'Title', type: 1, sequence: 3, listId: 0 };
      const collidingElements: TemplateElement[] = [templateElements[0], elementNamedTitle, elementAliasedTitle];
      const NAMED_TITLE_KEY = 'Title#5:1';
      const ALIASED_TITLE_KEY = 'Summary#6:1';

      const savedElements = () => {
        const saveCall = (http.request as RequestMock).mock.calls.find(
          ([opts]) => opts.method === 'POST',
        );
        return (saveCall![0].body as { elements: Record<string, unknown> }).elements;
      };

      it('writes to the element whose alias matches, using that element rules', async () => {
        const dto: ContentDTO = { ...contentDTO, elements: { 'Name#1:1': 'Test', [NAMED_TITLE_KEY]: 'a', [ALIASED_TITLE_KEY]: 'b' } };
        const item = await createContentItem(dto, http, 10, resolver, collidingElements, typeRegistry, { resolveFields: false });
        item.fields.Title = 'Longer than the other element allows';
        respondToContentWriteWith(dto);
        await item.save();
        expect(savedElements()[ALIASED_TITLE_KEY]).toBe('Longer than the other element allows');
        expect(savedElements()[NAMED_TITLE_KEY]).toBe('a');
      });

      it('prefers the alias when neither element key was returned by the server', async () => {
        const dto: ContentDTO = { ...contentDTO, elements: { 'Name#1:1': 'Test' } };
        const item = await createContentItem(dto, http, 10, resolver, collidingElements, typeRegistry, { resolveFields: false });
        item.fields.Title = 'Added';
        respondToContentWriteWith(dto);
        await item.save();
        expect(savedElements()[ALIASED_TITLE_KEY]).toBe('Added');
        expect(savedElements()).not.toHaveProperty(NAMED_TITLE_KEY);
      });
    });
  });

  describe('_init', () => {
    it('parses element keys into friendly names using alias', async () => {
      const item = await createContentItem(contentDTO, http, 10, resolver, templateElements, typeRegistry);
      expect(item.fields).toHaveProperty('Name');
      expect(item.fields).toHaveProperty('Title');
      expect(item.fields).toHaveProperty('Radio');
    });

    it('sorts fields by template element sequence', async () => {
      const item = await createContentItem(contentDTO, http, 10, resolver, templateElements, typeRegistry);
      const keys = Object.keys(item.fields);
      expect(keys).toEqual(['Name', 'Title', 'Radio']);
    });

    it('reverse-resolves list values to friendly names', async () => {
      const item = await createContentItem(contentDTO, http, 10, resolver, templateElements, typeRegistry);
      expect(item.fields.Radio).toBe('Large');
    });
  });

  describe('toRawElements', () => {
    it('converts friendly names back to raw keys', async () => {
      const item = await createContentItem(contentDTO, http, 10, resolver, templateElements, typeRegistry);
      item.fields.Title = 'Updated';

      const updatedDTO: ContentDTO = {
        ...contentDTO,
        elements: { 'Title#2:1': 'Updated', 'Name#1:1': 'Test', 'Radio#12:9': '1:1' },
        version: '2.0',
      };
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce(updatedDTO);

      await item.save();

      const saveCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { path: string }).path.includes('/content/'),
      );
      expect(saveCall).toBeDefined();
      const body = (saveCall![0] as { body: { elements: Record<string, unknown> } }).body;
      expect(body.elements).toHaveProperty('Title#2:1');
      expect(body.elements).toHaveProperty('Name#1:1');
      expect(body.elements).toHaveProperty('Radio#12:9');
    });
  });

  describe('save()', () => {
    it('sends POST with full body and raw element keys', async () => {
      const item = await createContentItem(contentDTO, http, 10, resolver, templateElements, typeRegistry);

      const updatedDTO: ContentDTO = { ...contentDTO, version: '2.0' };
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce(updatedDTO);

      await item.save();

      const saveCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const opts = c[0] as { method: string; path: string };
          return opts.method === 'POST' && opts.path.includes('/content/');
        },
      );
      expect(saveCall).toBeDefined();
      const opts = saveCall![0] as { method: string; path: string; body: Record<string, unknown> };
      expect(opts.method).toBe('POST');
      expect(opts.path).toBe('/content/10/100/en');
      expect(opts.body.id).toBe(100);
      expect(opts.body.contentTypeID).toBe(44);
      expect(opts.body.channels).toEqual([1]);
      expect(opts.body.canPublishNow).toBe(true);
      expect(opts.body.canSaveAndApprove).toBe(true);
      expect(opts.body.excludedMirrorSectionIds).toEqual([]);
    });

    it('sends updated name in body and Name element', async () => {
      const item = await createContentItem(contentDTO, http, 10, resolver, templateElements, typeRegistry);
      item.name = 'Renamed Content';

      const updatedDTO: ContentDTO = { ...contentDTO, name: 'Renamed Content', version: '2.0' };
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce(updatedDTO);

      await item.save();

      const saveCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const opts = c[0] as { method: string; path: string };
          return opts.method === 'POST' && opts.path.includes('/content/');
        },
      );
      const body = (saveCall![0] as { body: { name: string; elements: Record<string, unknown> } }).body;
      expect(body.name).toBe('Renamed Content');
      expect(body.elements['Name#1:1']).toBe('Renamed Content');
    });

    it('sends updated status as numeric code', async () => {
      const item = await createContentItem(contentDTO, http, 10, resolver, templateElements, typeRegistry);
      item.status = 'approved';

      const updatedDTO: ContentDTO = { ...contentDTO, status: 0, version: '2.0' };
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce(updatedDTO);

      await item.save();

      const saveCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const opts = c[0] as { method: string; path: string };
          return opts.method === 'POST' && opts.path.includes('/content/');
        },
      );
      const body = (saveCall![0] as { body: { status: number } }).body;
      expect(body.status).toBe(WIRE_STATUS.approved);
    });

    it('defaults to pending (status 1) when status not explicitly changed', async () => {
      const approvedDTO: ContentDTO = { ...contentDTO, status: 0 };
      const item = await createContentItem(approvedDTO, http, 10, resolver, templateElements, typeRegistry);

      const updatedDTO: ContentDTO = { ...contentDTO, version: '2.0' };
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce(updatedDTO);

      await item.save();

      const saveCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const opts = c[0] as { method: string; path: string };
          return opts.method === 'POST' && opts.path.includes('/content/');
        },
      );
      const body = (saveCall![0] as { body: { status: number } }).body;
      expect(body.status).toBe(WIRE_STATUS.pending);
    });

    it('updates local state from response', async () => {
      const item = await createContentItem(contentDTO, http, 10, resolver, templateElements, typeRegistry);

      const updatedDTO: ContentDTO = {
        ...contentDTO,
        name: 'Updated Name',
        version: '2.0',
        status: 0,
      };
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce(updatedDTO);

      await item.save();

      expect(item.name).toBe('Updated Name');
      expect(item.version).toBe('2.0');
      expect(item.status).toBe('approved');
    });

    it('sends the version string back unchanged', async () => {
      const item = await createContentItem({ ...contentDTO, version: TENTH_MINOR_VERSION }, http, 10, resolver, templateElements, typeRegistry);
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ...contentDTO, version: '1.11' });
      await item.save();
      expect(savedContentBody(http).version).toBe(TENTH_MINOR_VERSION);
      expect(item.version).toBe('1.11');
    });

    it('sends no version for content with no version in its language', async () => {
      const item = await createContentItem(withoutVersion(contentDTO), http, 10, resolver, templateElements, typeRegistry);
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ...contentDTO, version: '0.1' });
      await item.save();
      expect(savedContentBody(http).version).toBeUndefined();
      expect(item.version).toBe('0.1');
    });

    it('reports that the item exists in its language once saving creates the version', async () => {
      const item = await createContentItem(withoutVersion(contentDTO), http, 10, resolver, templateElements, typeRegistry);
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ...contentDTO, version: '0.1' });
      await item.save();
      expect(item.existsInLanguage).toBe(true);
    });

    it('preserves field order after save', async () => {
      const item = await createContentItem(contentDTO, http, 10, resolver, templateElements, typeRegistry);

      const updatedDTO: ContentDTO = { ...contentDTO, version: '2.0' };
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce(updatedDTO);

      await item.save();

      const keys = Object.keys(item.fields);
      expect(keys).toEqual(['Name', 'Title', 'Radio']);
    });

    it('sends archiveSection from mutable property', async () => {
      const item = await createContentItem(contentDTO, http, 10, resolver, templateElements, typeRegistry);
      item.archiveSection = 236;

      const updatedDTO: ContentDTO = { ...contentDTO, version: '2.0', archiveSection: 236 };
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce(updatedDTO);

      await item.save();

      const saveCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'POST',
      );
      const body = (saveCall![0] as { body: { archiveSection: number | null } }).body;
      expect(body.archiveSection).toBe(236);
      expect(item.archiveSection).toBe(236);
    });

    it('sends sectionIDs as only the current section', async () => {
      const dtoWithMultipleSections: ContentDTO = { ...contentDTO, sectionIDs: [10, 20, 30] };
      const item = await createContentItem(dtoWithMultipleSections, http, 10, resolver, templateElements, typeRegistry);

      const updatedDTO: ContentDTO = { ...contentDTO, version: '2.0' };
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce(updatedDTO);

      await item.save();

      const saveCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'POST',
      );
      const body = (saveCall![0] as { body: { sectionIDs: number[] } }).body;
      expect(body.sectionIDs).toEqual([10]);
    });

    it('re-resolves list values on dirty fields (friendly name → API format)', async () => {
      const item = await createContentItem(contentDTO, http, 10, resolver, templateElements, typeRegistry);
      expect(item.fields.Radio).toBe('Large');
      item.fields.Radio = 'Small';

      const updatedDTO: ContentDTO = { ...contentDTO, elements: { ...contentDTO.elements, 'Radio#12:9': '1:2' }, version: '2.0' };
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce(updatedDTO);

      await item.save();

      const saveCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const opts = c[0] as { method: string; path: string };
          return opts.method === 'POST' && opts.path.includes('/content/');
        },
      );
      const body = (saveCall![0] as { body: { elements: Record<string, unknown> } }).body;
      expect(body.elements['Radio#12:9']).toBe('1:2');
    });

    it('leaves untouched fields in their original raw format', async () => {
      const item = await createContentItem(contentDTO, http, 10, resolver, templateElements, typeRegistry);
      item.fields.Title = 'New Title';

      const updatedDTO: ContentDTO = { ...contentDTO, elements: { ...contentDTO.elements, 'Title#2:1': 'New Title' }, version: '2.0' };
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce(updatedDTO);

      await item.save();

      const saveCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const opts = c[0] as { method: string; path: string };
          return opts.method === 'POST' && opts.path.includes('/content/');
        },
      );
      const body = (saveCall![0] as { body: { elements: Record<string, unknown> } }).body;
      expect(body.elements['Radio#12:9']).toBe('1:1');
      expect(body.elements['Title#2:1']).toBe('New Title');
    });
  });

  describe('save() repeater resolution (regression)', () => {
    /** Repeater sub-content type with `Name` and `Heading` plain text elements. */
    const repeaterSubElements: TemplateElement[] = [
      { id: 1, name: 'Name', alias: 'Name', type: 1, sequence: 1, listId: 0 },
      { id: 2, name: 'Heading', alias: 'Heading', type: 1, sequence: 2, listId: 0 },
    ];

    /** Content type with `Name` and a repeater element `Slides` (type 19) built from `repeaterSubElements`. */
    const repeaterTemplate: TemplateElement[] = [
      { id: 1, name: 'Name', alias: 'Name', type: 1, sequence: 1, listId: 0 },
      {
        id: 5, name: 'Slides', alias: 'Slides', type: 19, sequence: 2, listId: 0,
        contentTypeElementConfiguration: {
          contentTypeId: 99,
          contentTypeDTO: { id: 99, contentTypeElements: repeaterSubElements },
          minRepeats: 0,
          maxRepeats: 10,
        },
      },
    ];

    /** Content DTO holding one existing repeater item in raw API form. */
    const repeaterDTO: ContentDTO = {
      id: 200,
      contentTypeID: 77,
      name: 'Deck',
      language: 'en',
      status: 1,
      elements: {
        'Name#1:1': 'Deck',
        'Slides#5:19': [
          {
            repeaterId: -50,
            repeaterContent: {
              name: 'Slide 1',
              elements: { 'Name#1:1': 'Slide 1', 'Heading#2:1': 'Old heading' },
            },
          },
        ],
      },
      version: '1.0',
      owner: { id: 0, type: 'USER' },
      channels: [1],
    };

    const findSaveBody = () => {
      const saveCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const opts = c[0] as { method: string; path: string };
          return opts.method === 'POST' && opts.path.includes('/content/');
        },
      );
      return (saveCall![0] as { body: { elements: Record<string, unknown> } }).body;
    };

    it('reads a repeater field into friendly { id, name, fields } items', async () => {
      const item = await createContentItem(repeaterDTO, http, 10, resolver, repeaterTemplate, typeRegistry);
      expect(item.fields.Slides).toEqual([
        { id: -50, name: 'Slide 1', fields: { Name: 'Slide 1', Heading: 'Old heading' } },
      ]);
    });

    it('re-resolves a modified repeater field into repeaterId/repeaterContent with element keys on save', async () => {
      const item = await createContentItem(repeaterDTO, http, 10, resolver, repeaterTemplate, typeRegistry);

      item.fields.Slides = [
        { name: 'Slide 1', fields: { Heading: 'New heading' } },
        { name: 'Slide 2', fields: { Heading: 'Second' } },
      ];

      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ...repeaterDTO, version: '2.0' });
      await item.save();

      const body = findSaveBody();
      const slides = body.elements['Slides#5:19'] as Array<{
        repeaterId: number;
        repeaterContent: { name: string; elements: Record<string, unknown> };
      }>;

      expect(Array.isArray(slides)).toBe(true);
      expect(slides).toHaveLength(2);

      for (const slide of slides) {
        expect(typeof slide.repeaterId).toBe('number');
        expect(slide.repeaterId).toBeLessThan(0);
        expect(slide.repeaterContent).toBeDefined();
        expect(slide.repeaterContent.elements).toHaveProperty('Heading#2:1');
        expect(slide.repeaterContent.elements).toHaveProperty('Name#1:1');
        expect(slide.repeaterContent.elements).not.toHaveProperty('Heading');
      }

      expect(slides[0].repeaterContent.name).toBe('Slide 1');
      expect(slides[0].repeaterContent.elements['Heading#2:1']).toBe('New heading');
      expect(slides[1].repeaterContent.name).toBe('Slide 2');
      expect(slides[1].repeaterContent.elements['Heading#2:1']).toBe('Second');
    });

    it('matches the structure ContentResource.update produces for the same repeater input', async () => {
      const expected = await resolver.buildRepeaterValue(
        [{ name: 'Slide A', fields: { Heading: 'HA' } }],
        repeaterTemplate[1],
        'en',
        10,
      ) as Array<{ repeaterContent: { elements: Record<string, unknown> } }>;

      const item = await createContentItem(repeaterDTO, http, 10, resolver, repeaterTemplate, typeRegistry);
      item.fields.Slides = [{ name: 'Slide A', fields: { Heading: 'HA' } }];
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ...repeaterDTO, version: '2.0' });
      await item.save();

      const body = findSaveBody();
      const slides = body.elements['Slides#5:19'] as Array<{ repeaterContent: { elements: Record<string, unknown> } }>;

      expect(Object.keys(slides[0].repeaterContent.elements).sort())
        .toEqual(Object.keys(expected[0].repeaterContent.elements).sort());
      expect(slides[0].repeaterContent.elements['Heading#2:1']).toBe('HA');
    });
  });

  describe('files inside Repeater items', () => {
    const PLAIN_TEXT_TYPE = 1;
    const IMAGE_TYPE = 2;
    const FILE_TYPE = 4;
    const REPEATER_TYPE = 19;
    const SECTION_ID = 10;
    const CONTENT_ID = 12758;
    const CONTENT_VERSION = '0.1';
    const FIRST_ITEM_ID = 12759;
    const FIRST_ITEM_VERSION = '5.0';
    const SECOND_ITEM_ID = 12760;
    const TEXT_ONLY_ITEM_ID = 12761;
    const ATTACHMENT_ELEMENT_ID = 3;
    const PICTURE_ELEMENT_ID = 4;
    const TOP_FILE_ELEMENT_ID = 2;
    const FIRST_ATTACHMENT_LINK = 'https://example.com/download/one';
    const FIRST_PICTURE_LINK = 'https://example.com/download/pixel';
    const TOP_FILE_LINK = 'https://example.com/download/top';
    const slideElements: TemplateElement[] = [
      { id: 1, name: 'Name', alias: 'Name', type: PLAIN_TEXT_TYPE, sequence: 1, listId: 0 },
      { id: 2, name: 'Text', alias: 'Text', type: PLAIN_TEXT_TYPE, sequence: 2, listId: 0 },
      { id: ATTACHMENT_ELEMENT_ID, name: 'Attachment', alias: 'Attachment', type: FILE_TYPE, sequence: 3, listId: 0 },
      { id: PICTURE_ELEMENT_ID, name: 'Picture', alias: 'Picture', type: IMAGE_TYPE, sequence: 4, listId: 0 },
    ];
    const deckTemplate: TemplateElement[] = [
      { id: 1, name: 'Name', alias: 'Name', type: PLAIN_TEXT_TYPE, sequence: 1, listId: 0 },
      { id: TOP_FILE_ELEMENT_ID, name: 'Top File', alias: 'Top File', type: FILE_TYPE, sequence: 2, listId: 0 },
      {
        id: 3, name: 'Slides', alias: 'Slides', type: REPEATER_TYPE, sequence: 3, listId: 0,
        contentTypeElementConfiguration: {
          contentTypeId: 582,
          contentTypeDTO: { id: 582, contentTypeElements: slideElements },
          minRepeats: 0,
          maxRepeats: 10,
        },
      },
    ];
    const storedFile = (preferredFilename: string, fileSize: number) => ({ code: '', preferredFilename, fileSize, existingFile: true });
    const storedEmptyFile = { code: '', preferredFilename: null, fileSize: 0, existingFile: false };
    const storedFirstAttachment = storedFile('probe-one.txt', 15);
    const storedFirstPicture = storedFile('probe-pixel.png', 69);
    const storedSecondAttachment = storedFile('probe-two.txt', 15);
    const storedTopFile = storedFile('probe-top.txt', 15);
    const deckDTO: ContentDTO = {
      id: CONTENT_ID,
      contentTypeID: 583,
      name: 'Deck',
      language: 'en',
      status: 1,
      elements: {
        'Name#1:1': 'Deck',
        'Top File#2:4': storedTopFile,
        'Slides#3:19': [
          { repeaterId: FIRST_ITEM_ID, repeaterContent: { name: 'One', elements: { 'Name#1:1': 'One', 'Text#2:1': 'first', 'Attachment#3:4': storedFirstAttachment, 'Picture#4:2': storedFirstPicture } } },
          { repeaterId: SECOND_ITEM_ID, repeaterContent: { name: 'Two', elements: { 'Name#1:1': 'Two', 'Text#2:1': 'second', 'Attachment#3:4': storedSecondAttachment, 'Picture#4:2': storedEmptyFile } } },
        ],
      },
      version: CONTENT_VERSION,
      owner: { id: 0, type: 'USER' },
      channels: [1],
    } as unknown as ContentDTO;
    type FriendlySlide = { id?: number; name: string; fields: Record<string, unknown> };
    type SentSlide = { repeaterId: number; repeaterContent: { name: string; elements: Record<string, unknown> } };

    function mockDeckReads(overrides: Record<string, () => unknown> = {}) {
      const downloads: Record<string, string> = {
        [`/download/file/${CONTENT_ID}/en/${CONTENT_VERSION}/${TOP_FILE_ELEMENT_ID}`]: TOP_FILE_LINK,
        [`/download/file/${FIRST_ITEM_ID}/en/${FIRST_ITEM_VERSION}/${ATTACHMENT_ELEMENT_ID}`]: FIRST_ATTACHMENT_LINK,
        [`/download/file/${FIRST_ITEM_ID}/en/${FIRST_ITEM_VERSION}/${PICTURE_ELEMENT_ID}`]: FIRST_PICTURE_LINK,
        [`/download/file/${SECOND_ITEM_ID}/en/1.0/${ATTACHMENT_ELEMENT_ID}`]: 'https://example.com/download/two',
      };
      const itemVersions: Record<string, string> = {
        [`/content/${SECTION_ID}/${FIRST_ITEM_ID}/en`]: FIRST_ITEM_VERSION,
        [`/content/${SECTION_ID}/${SECOND_ITEM_ID}/en`]: '1.0',
      };
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (overrides[opts.path]) return overrides[opts.path]();
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.method === 'GET' && itemVersions[opts.path]) return { version: itemVersions[opts.path] };
        if (opts.method === 'GET' && downloads[opts.path]) return { name: 'file', fileLocation: downloads[opts.path] };
        if (opts.method === 'POST' && opts.path === `/content/${SECTION_ID}/${CONTENT_ID}/en`) return deckDTO;
        throw new Error(`Unexpected request: ${opts.method} ${opts.path}`);
      });
    }

    const loadDeck = (dto: ContentDTO = deckDTO) => createContentItem(dto, http, SECTION_ID, resolver, deckTemplate, typeRegistry);
    const slidesOf = (item: ContentItem) => item.fields.Slides as FriendlySlide[];
    const recordedCalls = () => (http.request as RequestMock).mock.calls.map(([opts]) => opts);
    const requestsTo = (path: string) => fetchesOf(recordedCalls(), path);
    const postCount = () => recordedCalls().filter((opts) => opts.method === 'POST').length;
    const sentSlides = () => recordedCalls().find((opts) => opts.method === 'POST')!.body!.elements as Record<string, unknown>;

    it('reads each Repeater item with its stored id', async () => {
      mockDeckReads();
      const item = await loadDeck();
      expect(slidesOf(item).map((slide) => slide.id)).toEqual([FIRST_ITEM_ID, SECOND_ITEM_ID]);
    });

    it('includes a downloadLink for files inside Repeater items, using the item version', async () => {
      mockDeckReads();
      const item = await loadDeck();
      const [first] = slidesOf(item);
      expect(first.fields.Attachment).toEqual({ filename: 'probe-one.txt', fileSize: '15 B', downloadLink: FIRST_ATTACHMENT_LINK });
      expect(first.fields.Picture).toEqual({ filename: 'probe-pixel.png', fileSize: '69 B', downloadLink: FIRST_PICTURE_LINK });
      expect(requestsTo(`/content/${SECTION_ID}/${FIRST_ITEM_ID}/en`)).toHaveLength(1);
    });

    it('reads no item version for a Repeater item without a stored file', async () => {
      mockDeckReads();
      const textOnly = { repeaterId: TEXT_ONLY_ITEM_ID, repeaterContent: { name: 'Three', elements: { 'Name#1:1': 'Three', 'Text#2:1': 'third', 'Attachment#3:4': storedEmptyFile } } };
      await loadDeck({ ...deckDTO, elements: { ...deckDTO.elements, 'Slides#3:19': [textOnly] } });
      expect(requestsTo(`/content/${SECTION_ID}/${TEXT_ONLY_ITEM_ID}/en`)).toHaveLength(0);
    });

    it('reads a Repeater file without a downloadLink when the item version cannot be read', async () => {
      mockDeckReads({ [`/content/${SECTION_ID}/${FIRST_ITEM_ID}/en`]: () => { throw new Error('read failed'); } });
      const item = await loadDeck();
      expect(slidesOf(item)[0].fields.Attachment).toEqual({ filename: 'probe-one.txt', fileSize: '15 B' });
    });

    it('keeps the stored files when an item is added to the Repeater as read', async () => {
      mockDeckReads();
      const item = await loadDeck();
      item.fields.Slides = [...slidesOf(item), { name: 'Three', fields: { Text: 'third' } }];
      await item.save();
      const [first, second, added] = sentSlides()['Slides#3:19'] as SentSlide[];
      expect(first).toEqual({ repeaterId: FIRST_ITEM_ID, repeaterContent: { name: 'One', elements: { 'Name#1:1': 'One', 'Text#2:1': 'first', 'Attachment#3:4': storedFirstAttachment, 'Picture#4:2': storedFirstPicture } } });
      expect(second.repeaterId).toBe(SECOND_ITEM_ID);
      expect(second.repeaterContent.elements['Attachment#3:4']).toEqual(storedSecondAttachment);
      expect(added.repeaterId).toBeLessThan(0);
    });

    it('keeps the stored files when items are copied with a spread and edited', async () => {
      mockDeckReads();
      const item = await loadDeck();
      item.fields.Slides = slidesOf(item).map((slide) => ({ ...slide, fields: { ...slide.fields, Text: 'edited' } })).reverse();
      await item.save();
      const [second, first] = sentSlides()['Slides#3:19'] as SentSlide[];
      expect([second.repeaterId, first.repeaterId]).toEqual([SECOND_ITEM_ID, FIRST_ITEM_ID]);
      expect(first.repeaterContent.elements).toMatchObject({ 'Text#2:1': 'edited', 'Attachment#3:4': storedFirstAttachment, 'Picture#4:2': storedFirstPicture });
    });

    it('sends a top-level file written back as read as stored', async () => {
      mockDeckReads();
      const item = await loadDeck();
      item.fields['Top File'] = { ...(item.fields['Top File'] as object) };
      await item.save();
      expect(sentSlides()['Top File#2:4']).toEqual(storedTopFile);
    });

    it('throws before saving when a Repeater file as read is copied into a new item', async () => {
      mockDeckReads();
      const item = await loadDeck();
      const [first] = slidesOf(item);
      item.fields.Slides = [...slidesOf(item), { name: 'Copy', fields: { Attachment: first.fields.Attachment } }];
      await expect(item.save()).rejects.toThrow('The file "probe-one.txt" in field "Attachment" can only be written back to the field and Repeater item it was read from.');
      expect(postCount()).toBe(0);
    });

    it('throws before saving when a Repeater file as read is written to a top-level field', async () => {
      mockDeckReads();
      const item = await loadDeck();
      item.fields['Top File'] = slidesOf(item)[0].fields.Attachment;
      await expect(item.save()).rejects.toThrow('The file "probe-one.txt" in field "Top File" can only be written back');
      expect(postCount()).toBe(0);
    });

    it('throws before saving when a stored item is listed twice', async () => {
      mockDeckReads();
      const item = await loadDeck();
      const [first] = slidesOf(item);
      item.fields.Slides = [first, { ...first }];
      await expect(item.save()).rejects.toThrow(`Field "Slides" lists Repeater item ${FIRST_ITEM_ID} more than once.`);
      expect(postCount()).toBe(0);
    });
  });

  describe('approve()', () => {
    it('saves with approved status (code 0)', async () => {
      const item = await createContentItem(contentDTO, http, 10, resolver, templateElements, typeRegistry);

      const updatedDTO: ContentDTO = { ...contentDTO, status: 0, version: '2.0' };
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce(updatedDTO);

      await item.approve();

      const saveCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const opts = c[0] as { method: string; path: string };
          return opts.method === 'POST' && opts.path.includes('/content/');
        },
      );
      expect(saveCall).toBeDefined();
      const body = (saveCall![0] as { body: { status: number } }).body;
      expect(body.status).toBe(WIRE_STATUS.approved);
    });

    it('updates local status to approved after save', async () => {
      const item = await createContentItem(contentDTO, http, 10, resolver, templateElements, typeRegistry);
      expect(item.status).toBe('pending');

      const updatedDTO: ContentDTO = { ...contentDTO, status: 0, version: '2.0' };
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce(updatedDTO);

      await item.approve();

      expect(item.status).toBe('approved');
    });

    it('throws if content is already approved', async () => {
      const approvedDTO: ContentDTO = { ...contentDTO, status: 0 };
      const item = await createContentItem(approvedDTO, http, 10, resolver, templateElements, typeRegistry);
      expect(item.status).toBe('approved');

      await expect(item.approve()).rejects.toThrow('Content item 100 is already approved.');
    });

    it('includes field changes made before approve()', async () => {
      const item = await createContentItem(contentDTO, http, 10, resolver, templateElements, typeRegistry);
      item.fields.Title = 'Updated Title';

      const updatedDTO: ContentDTO = {
        ...contentDTO,
        status: 0,
        version: '2.0',
        elements: { ...contentDTO.elements, 'Title#2:1': 'Updated Title' },
      };
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce(updatedDTO);

      await item.approve();

      const saveCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const opts = c[0] as { method: string; path: string };
          return opts.method === 'POST' && opts.path.includes('/content/');
        },
      );
      const body = (saveCall![0] as { body: { status: number; elements: Record<string, unknown> } }).body;
      expect(body.status).toBe(WIRE_STATUS.approved);
      expect(body.elements['Title#2:1']).toBe('Updated Title');
    });
  });
});

describe('ContentItem – additional coverage', () => {
  let http: HttpClient;
  let resolver: ElementResolver;
  let typeRegistry: TypeRegistry;

  beforeEach(() => {
    http = mockHttpClient();
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path.startsWith('/list/1/')) return sizeList;
      if (opts.path.startsWith('/list/75/')) return {
        id: 75,
        items: [{ id: 311, name: 'Soccer', value: 'soccer', listId: 75, sublist: 74 }],
      };
      if (opts.path.startsWith('/list/74/')) return {
        id: 74,
        items: [{ id: 309, name: 'Liverpool', value: 'liverpool', listId: 74, sublist: 0 }],
      };
      throw new Error(`Unexpected request: ${opts.path}`);
    });
    seedNonMirror(http);
    typeRegistry = new TypeRegistry(http);
    resolver = new ElementResolver(http, 'en', typeRegistry);
  });

  describe('_init without template elements', () => {
    it('removes fields property when no template elements (list/summary view)', async () => {
      const dto: ContentDTO = {
        id: 1, contentTypeID: 44, name: 'Test', language: 'en',
        status: 1, elements: { 'Title#2:1': 'Hello' }, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
      };
      const item = await createContentItem(dto, http, 10, resolver, null, typeRegistry);
      expect(item.fields).toBeUndefined();
      expect('fields' in item).toBe(false);
    });

    it('includes status in JSON output for summary items', async () => {
      const dto: ContentDTO = {
        id: 1, contentTypeID: 44, name: 'Test', language: 'en',
        status: 0, elements: {}, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
      };
      const item = await createContentItem(dto, http, 10, resolver, null, typeRegistry);
      const json = JSON.parse(JSON.stringify(item));
      expect(json.status).toBe('approved');
      expect(json.id).toBe(1);
      expect(json.name).toBe('Test');
      expect(json.fields).toBeUndefined();
    });
  });

  describe('_init without resolver', () => {
    it('skips list resolution (radio value stays as raw)', async () => {
      const dto: ContentDTO = {
        id: 1, contentTypeID: 44, name: 'Test', language: 'en',
        status: 1, elements: { 'Radio#12:9': '1:1' }, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
      };
      const elems: TemplateElement[] = [
        { id: 12, name: 'Radio', alias: 'Radio', type: 9, sequence: 1, listId: 1 },
      ];
      const item = await createContentItem(dto, http, 10, null, elems, null);
      expect(item.fields.Radio).toBe('1:1');
    });
  });

  describe('checkbox reverse resolution', () => {
    it('"1:1, 2" (with space) → ["Large", "Small"]', async () => {
      const dto: ContentDTO = {
        id: 1, contentTypeID: 44, name: 'Test', language: 'en',
        status: 1, elements: { 'Check#5:6': '1:1, 2' }, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
      };
      const elems: TemplateElement[] = [
        { id: 5, name: 'Check', alias: 'Check', type: 6, sequence: 1, listId: 1 },
      ];
      const item = await createContentItem(dto, http, 10, resolver, elems, typeRegistry);
      expect(item.fields.Check).toEqual(['Large', 'Small']);
    });
  });

  describe('multi-select reverse resolution', () => {
    it('"1:1;1:2" → ["Large", "Small"]', async () => {
      const dto: ContentDTO = {
        id: 1, contentTypeID: 44, name: 'Test', language: 'en',
        status: 1, elements: { 'Multi#6:15': '1:1;1:2' }, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
      };
      const elems: TemplateElement[] = [
        { id: 6, name: 'Multi', alias: 'Multi', type: 15, sequence: 1, listId: 1 },
      ];
      const item = await createContentItem(dto, http, 10, resolver, elems, typeRegistry);
      expect(item.fields.Multi).toEqual(['Large', 'Small']);
    });
  });

  describe('cascading list reverse resolution', () => {
    it('"75:311, 74:309" → ["Soccer", "Liverpool"]', async () => {
      const dto: ContentDTO = {
        id: 1, contentTypeID: 44, name: 'Test', language: 'en',
        status: 1, elements: { 'Cascade#7:10': '75:311, 74:309' }, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
      };
      const elems: TemplateElement[] = [
        { id: 7, name: 'Cascade', alias: 'Cascade', type: 10, sequence: 1, listId: 75 },
      ];
      const item = await createContentItem(dto, http, 10, resolver, elems, typeRegistry);
      expect(item.fields.Cascade).toEqual(['Soccer', 'Liverpool']);
    });
  });

  describe('keyword selector reverse resolution', () => {
    it('"1:1,Custom,1:1&&1:2" → { or: ["Large", "Custom", { and: ["Large", "Small"] }] }', async () => {
      const dto: ContentDTO = {
        id: 1, contentTypeID: 44, name: 'Test', language: 'en',
        status: 1, elements: { 'KW#8:18': '1:1,Custom,1:1&&1:2' }, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
      };
      const elems: TemplateElement[] = [
        { id: 8, name: 'KW', alias: 'KW', type: 18, sequence: 1, listId: 1 },
      ];
      const item = await createContentItem(dto, http, 10, resolver, elems, typeRegistry);
      expect(item.fields.KW).toEqual({
        or: ['Large', 'Custom', { and: ['Large', 'Small'] }],
      });
    });
  });

  describe('SS link reverse resolution', () => {
    it('resolves T4 tag to friendly object with path', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path.startsWith('/list/')) return sizeList;
        if (opts.path === '/ssl/1/en/10/100') return {
          id: 1, toSection: 233, toContent: 0,
          linkText: 'Blog Section',
          path: 'Home &raquo; samplesite.terminalfour.com &raquo; Home',
        };
        throw new Error(`Unexpected request: ${opts.path}`);
      });

      const dto: ContentDTO = {
        id: 100, contentTypeID: 44, name: 'Test', language: 'en',
        status: 1, elements: { 'Link#17:14': '<t4 sslink_id="1" type="sslink" />' },
        version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
      };
      const elems: TemplateElement[] = [
        { id: 17, name: 'Link', alias: 'Link', type: 14, sequence: 1, listId: 0 },
      ];
      const item = await createContentItem(dto, http, 10, resolver, elems, typeRegistry);

      expect(item.fields.Link).toEqual({
        sectionId: 233,
        linkText: 'Blog Section',
        path: 'Home » samplesite.terminalfour.com » Home',
      });
    });

    it('includes contentId for content links', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path.startsWith('/list/')) return sizeList;
        if (opts.path === '/ssl/2/en/10/100') return {
          id: 2, toSection: 233, toContent: 171,
          linkText: 'My Article',
          path: 'Home &raquo; Blog &raquo; My Article',
        };
        throw new Error(`Unexpected request: ${opts.path}`);
      });

      const dto: ContentDTO = {
        id: 100, contentTypeID: 44, name: 'Test', language: 'en',
        status: 1, elements: { 'Link#17:14': '<t4 sslink_id="2" type="sslink" />' },
        version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
      };
      const elems: TemplateElement[] = [
        { id: 17, name: 'Link', alias: 'Link', type: 14, sequence: 1, listId: 0 },
      ];
      const item = await createContentItem(dto, http, 10, resolver, elems, typeRegistry);

      expect(item.fields.Link).toEqual({
        sectionId: 233,
        contentId: 171,
        linkText: 'My Article',
        path: 'Home » Blog » My Article',
      });
    });

    it('returns raw tag if SS lookup fails', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path.startsWith('/list/')) return sizeList;
        if (opts.path.startsWith('/ssl/')) throw new Error('Not found');
        throw new Error(`Unexpected request: ${opts.path}`);
      });

      const dto: ContentDTO = {
        id: 100, contentTypeID: 44, name: 'Test', language: 'en',
        status: 1, elements: { 'Link#17:14': '<t4 sslink_id="99" type="sslink" />' },
        version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
      };
      const elems: TemplateElement[] = [
        { id: 17, name: 'Link', alias: 'Link', type: 14, sequence: 1, listId: 0 },
      ];
      const item = await createContentItem(dto, http, 10, resolver, elems, typeRegistry);

      expect(item.fields.Link).toBe('<t4 sslink_id="99" type="sslink" />');
    });
  });

  describe('HTML SS link resolution (read)', () => {
    it('resolves T4 sslink tags in HTML to anchor elements', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path.startsWith('/list/')) return sizeList;
        if (opts.path === '/ssl/39/en/10/100') return {
          id: 39, toSection: 233, toContent: 0,
          linkText: 'courses cover',
          path: 'Home &raquo; Courses',
        };
        throw new Error(`Unexpected request: ${opts.path}`);
      });

      const dto: ContentDTO = {
        id: 100, contentTypeID: 44, name: 'Test', language: 'en',
        status: 1, elements: { 'Body#3:3': '<p>These <t4 type="sslink" sslink_id="39"/> a range of subjects.</p>' },
        version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
      };
      const elems: TemplateElement[] = [
        { id: 3, name: 'Body', alias: 'Body', type: 3, sequence: 1, listId: 0 },
      ];
      const item = await createContentItem(dto, http, 10, resolver, elems, typeRegistry);

      expect(item.fields.Body).toBe('<p>These <a href="#" data-t4-sslink="39" data-section-id="233" data-linktext="courses cover">courses cover</a> a range of subjects.</p>');
    });

    it('resolves multiple T4 sslink tags in one HTML field', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path.startsWith('/list/')) return sizeList;
        if (opts.path === '/ssl/10/en/10/100') return {
          id: 10, toSection: 100, toContent: 0,
          linkText: 'first link',
          path: 'Home',
        };
        if (opts.path === '/ssl/20/en/10/100') return {
          id: 20, toSection: 200, toContent: 50,
          linkText: 'second link',
          path: 'Home &raquo; Blog',
        };
        throw new Error(`Unexpected request: ${opts.path}`);
      });

      const dto: ContentDTO = {
        id: 100, contentTypeID: 44, name: 'Test', language: 'en',
        status: 1, elements: { 'Body#3:3': '<p>See <t4 type="sslink" sslink_id="10"/> and <t4 sslink_id="20" type="sslink" /></p>' },
        version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
      };
      const elems: TemplateElement[] = [
        { id: 3, name: 'Body', alias: 'Body', type: 3, sequence: 1, listId: 0 },
      ];
      const item = await createContentItem(dto, http, 10, resolver, elems, typeRegistry);

      expect(item.fields.Body).toBe('<p>See <a href="#" data-t4-sslink="10" data-section-id="100" data-linktext="first link">first link</a> and <a href="#" data-t4-sslink="20" data-section-id="200" data-content-id="50" data-linktext="second link">second link</a></p>');
    });

    it('includes data-content-id when SS link has a content target', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path.startsWith('/list/')) return sizeList;
        if (opts.path === '/ssl/5/en/10/100') return {
          id: 5, toSection: 300, toContent: 456,
          linkText: 'Article Title',
          path: 'Home &raquo; News',
        };
        throw new Error(`Unexpected request: ${opts.path}`);
      });

      const dto: ContentDTO = {
        id: 100, contentTypeID: 44, name: 'Test', language: 'en',
        status: 1, elements: { 'Body#3:3': '<p><t4 type="sslink" sslink_id="5"/></p>' },
        version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
      };
      const elems: TemplateElement[] = [
        { id: 3, name: 'Body', alias: 'Body', type: 3, sequence: 1, listId: 0 },
      ];
      const item = await createContentItem(dto, http, 10, resolver, elems, typeRegistry);

      expect(item.fields.Body).toBe('<p><a href="#" data-t4-sslink="5" data-section-id="300" data-content-id="456" data-linktext="Article Title">Article Title</a></p>');
    });

    it('leaves HTML unchanged when no sslink tags present', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path.startsWith('/list/')) return sizeList;
        throw new Error(`Unexpected request: ${opts.path}`);
      });

      const dto: ContentDTO = {
        id: 100, contentTypeID: 44, name: 'Test', language: 'en',
        status: 1, elements: { 'Body#3:3': '<p>Just plain HTML</p>' },
        version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
      };
      const elems: TemplateElement[] = [
        { id: 3, name: 'Body', alias: 'Body', type: 3, sequence: 1, listId: 0 },
      ];
      const item = await createContentItem(dto, http, 10, resolver, elems, typeRegistry);

      expect(item.fields.Body).toBe('<p>Just plain HTML</p>');
    });

    it('preserves original tag when SS link resolution fails', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path.startsWith('/list/')) return sizeList;
        if (opts.path.startsWith('/ssl/')) throw new Error('Not found');
        throw new Error(`Unexpected request: ${opts.path}`);
      });

      const dto: ContentDTO = {
        id: 100, contentTypeID: 44, name: 'Test', language: 'en',
        status: 1, elements: { 'Body#3:3': '<p>Link: <t4 type="sslink" sslink_id="999"/></p>' },
        version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
      };
      const elems: TemplateElement[] = [
        { id: 3, name: 'Body', alias: 'Body', type: 3, sequence: 1, listId: 0 },
      ];
      const item = await createContentItem(dto, http, 10, resolver, elems, typeRegistry);

      expect(item.fields.Body).toBe('<p>Link: <t4 type="sslink" sslink_id="999"/></p>');
    });
  });

  describe('Content Owner reverse resolution', () => {
    it('resolves user ID to user object', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/user/38') return {
          id: 38, username: 't4.admin', firstName: 'Admin', lastName: 'User', emailAddress: 'admin@example.com', authLevel: 0,
        };
        throw new Error(`Unexpected request: ${opts.path}`);
      });

      const dto: ContentDTO = {
        id: 100, contentTypeID: 44, name: 'Test', language: 'en',
        status: 1, elements: { 'Owner#18:16': '38' }, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
      };
      const elems: TemplateElement[] = [
        { id: 18, name: 'Owner', alias: 'Content Owner', type: 16, sequence: 1, listId: 0 },
      ];
      const item = await createContentItem(dto, http, 10, resolver, elems, typeRegistry);

      expect(item.fields['Content Owner']).toEqual({
        id: 38,
        type: 'admin',
        username: 't4.admin',
        firstName: 'Admin',
        lastName: 'User',
        emailAddress: 'admin@example.com',
      });
    });

    it('returns raw value if user lookup fails', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path.startsWith('/user/')) throw new Error('Not found');
        throw new Error(`Unexpected request: ${opts.path}`);
      });

      const dto: ContentDTO = {
        id: 100, contentTypeID: 44, name: 'Test', language: 'en',
        status: 1, elements: { 'Owner#18:16': '999' }, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
      };
      const elems: TemplateElement[] = [
        { id: 18, name: 'Owner', alias: 'Content Owner', type: 16, sequence: 1, listId: 0 },
      ];
      const item = await createContentItem(dto, http, 10, resolver, elems, typeRegistry);

      expect(item.fields['Content Owner']).toBe('999');
    });

    it('returns raw value for zero/empty owner', async () => {
      const dto: ContentDTO = {
        id: 100, contentTypeID: 44, name: 'Test', language: 'en',
        status: 1, elements: { 'Owner#18:16': '0' }, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
      };
      const elems: TemplateElement[] = [
        { id: 18, name: 'Owner', alias: 'Content Owner', type: 16, sequence: 1, listId: 0 },
      ];
      const item = await createContentItem(dto, http, 10, resolver, elems, typeRegistry);

      expect(item.fields['Content Owner']).toBe('0');
    });
  });

  describe('Group Select reverse resolution', () => {
    const mockGroups = [
      { id: 1, name: 'Sample Site', groupChildren: [] },
      { id: 31, name: 'CSV Redirects', groupChildren: [
        { id: 41, name: 'Other Sub Group', groupChildren: [] },
        { id: 34, name: 'Sub Group', groupChildren: [
          { id: 40, name: 'Sub-Sub Group', groupChildren: [] },
        ] },
      ] },
    ];

    it('resolves comma-separated IDs to array of group objects', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/group/topLevelGroups') return mockGroups;
        throw new Error(`Unexpected request: ${opts.path}`);
      });

      const dto: ContentDTO = {
        id: 100, contentTypeID: 44, name: 'Test', language: 'en',
        status: 1, elements: { 'Groups#19:17': '41,34,40' }, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
      };
      const elems: TemplateElement[] = [
        { id: 19, name: 'Groups', alias: 'Group Select', type: 17, sequence: 1, listId: 0 },
      ];
      const item = await createContentItem(dto, http, 10, resolver, elems, typeRegistry);

      expect(item.fields['Group Select']).toEqual([
        { id: 41, name: 'Other Sub Group', selected: true },
        { id: 34, name: 'Sub Group', selected: true },
        { id: 40, name: 'Sub-Sub Group', selected: true },
      ]);
    });

    it('handles nested groups in the tree', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/group/topLevelGroups') return mockGroups;
        throw new Error(`Unexpected request: ${opts.path}`);
      });

      const dto: ContentDTO = {
        id: 100, contentTypeID: 44, name: 'Test', language: 'en',
        status: 1, elements: { 'Groups#19:17': '40' }, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
      };
      const elems: TemplateElement[] = [
        { id: 19, name: 'Groups', alias: 'Group Select', type: 17, sequence: 1, listId: 0 },
      ];
      const item = await createContentItem(dto, http, 10, resolver, elems, typeRegistry);

      expect(item.fields['Group Select']).toEqual([
        { id: 40, name: 'Sub-Sub Group', selected: true },
      ]);
    });

    describe('group tree cache invalidation', () => {
      const renamedGroups = [
        { id: 1, name: 'Sample Site', groupChildren: [] },
        {
          id: 31,
          name: 'CSV Redirects',
          groupChildren: [
            { id: 41, name: 'Renamed Group', groupChildren: [] },
            { id: 34, name: 'Sub Group', groupChildren: [{ id: 40, name: 'Sub-Sub Group', groupChildren: [] }] },
          ],
        },
      ];

      function mockGroupTree(groupResponses: unknown[]): RecordedCall[] {
        const calls: RecordedCall[] = [];
        let groupCalls = 0;
        (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: Record<string, unknown> }) => {
          calls.push({ method: opts.method, path: opts.path, body: opts.body });
          if (opts.path === '/type/') return ELEMENT_TYPES;
          if (opts.path === '/group/topLevelGroups') return nth(groupResponses, groupCalls++);
          throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
        });
        return calls;
      }

      const dto: ContentDTO = {
        id: 100,
        contentTypeID: 44,
        name: 'Test',
        language: 'en',
        status: 1,
        elements: { 'Groups#19:17': '41' },
        version: '1.0',
        owner: { id: 0, type: 'USER' },
        channels: [],
      };
      const elems: TemplateElement[] = [{ id: 19, name: 'Groups', alias: 'Group Select', type: 17, sequence: 1, listId: 0 }];

      beforeEach(() => {
        invalidateAllCaches();
      });

      it('re-fetches GET /group/topLevelGroups after invalidateAllCaches()', async () => {
        const calls = mockGroupTree([mockGroups, renamedGroups]);

        const first = await createContentItem(dto, http, 10, resolver, elems, typeRegistry);
        expect(first.fields['Group Select']).toEqual([{ id: 41, name: 'Other Sub Group', selected: true }]);
        expect(fetchesOf(calls, '/group/topLevelGroups')).toHaveLength(1);

        invalidateAllCaches();

        const second = await createContentItem(dto, http, 10, resolver, elems, typeRegistry);
        expect(second.fields['Group Select']).toEqual([{ id: 41, name: 'Renamed Group', selected: true }]);
        expect(fetchesOf(calls, '/group/topLevelGroups')).toHaveLength(2);
      });

      it('does not keep a group tree whose request resolves after invalidateAllCaches()', async () => {
        const RESPONSE_DELAY_MS = 20;
        const calls: RecordedCall[] = [];
        (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: RecordedCall) => {
          calls.push({ method: opts.method, path: opts.path });
          if (opts.path === '/type/') return ELEMENT_TYPES;
          if (opts.path === '/group/topLevelGroups') {
            const response = nth([mockGroups, renamedGroups], fetchesOf(calls, '/group/topLevelGroups').length - 1);
            await delay(RESPONSE_DELAY_MS);
            return response;
          }
          throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
        });
        const inFlight = createContentItem(dto, http, 10, resolver, elems, typeRegistry);
        await vi.waitFor(() => expect(fetchesOf(calls, '/group/topLevelGroups')).toHaveLength(1), { interval: 1 });
        invalidateAllCaches();
        await inFlight;
        const afterInvalidation = await createContentItem(dto, http, 10, resolver, elems, typeRegistry);
        expect(afterInvalidation.fields['Group Select']).toEqual([{ id: 41, name: 'Renamed Group', selected: true }]);
        expect(fetchesOf(calls, '/group/topLevelGroups')).toHaveLength(2);
      });
    });
  });

  describe('save() clearing field values', () => {
    const clearableTemplate: TemplateElement[] = [
      { id: 1, name: 'Name', alias: 'Name', type: 1, sequence: 1, listId: 0 },
      { id: 4, name: 'Published', alias: 'Published', type: 5, sequence: 2, listId: 0 },
      { id: 9, name: 'Hero', alias: 'Hero', type: 2, sequence: 3, listId: 0 },
      { id: 7, name: 'Cover', alias: 'Cover', type: 11, sequence: 4, listId: 0 },
      {
        id: 5, name: 'Slides', alias: 'Slides', type: 19, sequence: 5, listId: 0,
        contentTypeElementConfiguration: {
          contentTypeId: 99,
          contentTypeDTO: { id: 99, contentTypeElements: [] },
          minRepeats: 1,
          maxRepeats: 10,
        },
      },
    ];
    const clearableDTO: ContentDTO = {
      id: 300,
      contentTypeID: 78,
      name: 'Item',
      language: 'en',
      status: 1,
      elements: {
        'Name#1:1': 'Item',
        'Published#4:5': 1754006400000,
        'Hero#9:2': { code: '', preferredFilename: 'hero.png', existingFile: true },
        'Cover#7:11': '10928',
        'Slides#5:19': [],
      },
      version: '1.0',
      owner: { id: 0, type: 'USER' },
      channels: [1],
    };
    const savedBody = () => {
      const saveCall = (http.request as RequestMock).mock.calls.find(
        ([opts]) => opts.method === 'POST' && opts.path.includes('/content/'),
      );
      return saveCall![0].body as { elements: Record<string, unknown> };
    };

    it('writes the cleared value for Date, Image and Media set to null', async () => {
      const item = await createContentItem(clearableDTO, http, 10, resolver, clearableTemplate, typeRegistry);
      item.fields.Published = null;
      item.fields.Hero = null;
      item.fields.Cover = null;
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ...clearableDTO, version: '2.0' });
      await item.save();
      const { elements } = savedBody();
      expect(elements['Published#4:5']).toBeNull();
      expect(elements['Hero#9:2']).toEqual({ existingFile: false, code: '' });
      expect(elements['Cover#7:11']).toBe('');
    });

    it.each([null, ''])('refuses to clear the Name field with %j', async (emptyInput) => {
      const item = await createContentItem(clearableDTO, http, 10, resolver, clearableTemplate, typeRegistry);
      item.fields.Name = emptyInput;
      await expect(item.save()).rejects.toThrow('Name cannot be empty');
      expect(http.request).not.toHaveBeenCalledWith(expect.objectContaining({ method: 'POST' }));
    });

    it('clears an Image with a small maxSize', async () => {
      const SMALL_MAX_SIZE = 5;
      const template = clearableTemplate.map((el) => (el.name === 'Hero' ? { ...el, maxSize: SMALL_MAX_SIZE } : el));
      const item = await createContentItem(clearableDTO, http, 10, resolver, template, typeRegistry);
      item.fields.Hero = null;
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ...clearableDTO, version: '2.0' });
      await item.save();
      expect(savedBody().elements['Hero#9:2']).toEqual({ existingFile: false, code: '' });
    });

    it('leaves a field assigned undefined out of the request', async () => {
      const item = await createContentItem(clearableDTO, http, 10, resolver, clearableTemplate, typeRegistry);
      item.fields.Cover = undefined;
      item.fields.Published = null;
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ...clearableDTO, version: '2.0' });
      await item.save();
      expect(savedBody().elements['Cover#7:11']).toBe('10928');
    });

    it.each([[null], [''], [[]]])('refuses to clear a repeater whose minimum is 1 with %j', async (emptyInput) => {
      const item = await createContentItem(clearableDTO, http, 10, resolver, clearableTemplate, typeRegistry);
      item.fields.Slides = emptyInput;
      await expect(item.save()).rejects.toThrow('needs at least 1 item');
    });
  });

  describe('save() preserves local fields on failure', () => {
    it('fields remain unchanged when save rejects', async () => {
      const dto: ContentDTO = {
        id: 1, contentTypeID: 44, name: 'Test', language: 'en',
        status: 1, elements: { 'Title#2:1': 'Original' }, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
      };
      const elems: TemplateElement[] = [
        { id: 2, name: 'Title', alias: 'Title', type: 1, sequence: 1, listId: 0 },
      ];
      const item = await createContentItem(dto, http, 10, resolver, elems, typeRegistry);
      item.fields.Title = 'Modified';

      (http.request as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('Server error'));

      await expect(item.save()).rejects.toThrow('Server error');
      expect(item.fields.Title).toBe('Modified');
    });

    it('throws descriptive error when saving with an unknown field name', async () => {
      const dto: ContentDTO = {
        id: 1, contentTypeID: 44, name: 'Test', language: 'en',
        status: 1, elements: { 'Title#2:1': 'Hello' }, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
      };
      const elems: TemplateElement[] = [
        { id: 2, name: 'Title', alias: 'Title', type: 1, sequence: 1, listId: 0 },
      ];
      const item = await createContentItem(dto, http, 10, resolver, elems, typeRegistry);

      item.fields['Nonexistent'] = 'bad value';

      await expect(item.save()).rejects.toThrow('Unknown field "Nonexistent"');
      await expect(item.save()).rejects.toThrow('Valid fields are:');
    });

    it('throws when saving a field value that exceeds maxSize', async () => {
      const dto: ContentDTO = {
        id: 1, contentTypeID: 44, name: 'Test', language: 'en',
        status: 1, elements: { 'Title#2:1': 'Hello' }, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
      };
      const elems: TemplateElement[] = [
        { id: 2, name: 'Title', alias: 'Title', type: 1, sequence: 1, listId: 0, maxSize: 10 },
      ];
      const item = await createContentItem(dto, http, 10, resolver, elems, typeRegistry);

      item.fields['Title'] = 'This is way too long for the field';

      await expect(item.save()).rejects.toThrow('exceeds max size');
      await expect(item.save()).rejects.toThrow('max 10');
    });
  });

  describe('wholesale fields replacement', () => {
    it('throws Unknown field when the replacement object has a field not on the content type', async () => {
      const item = await createContentItem(contentDTO, http, 10, resolver, templateElements, typeRegistry);

      item.fields = { Title: 'Updated', Nonexistent: 'ghost value' };

      await expect(item.save()).rejects.toThrow('Unknown field "Nonexistent"');
      await expect(item.save()).rejects.toThrow('Valid fields are:');
    });

    it('persists every valid field in the replacement object (no silent drop)', async () => {
      const item = await createContentItem(contentDTO, http, 10, resolver, templateElements, typeRegistry);

      item.fields = { Title: 'Wholesale Title' };

      const updatedDTO: ContentDTO = {
        ...contentDTO,
        elements: { ...contentDTO.elements, 'Title#2:1': 'Wholesale Title' },
        version: '2.0',
      };
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce(updatedDTO);

      await item.save();

      const saveCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const opts = c[0] as { method: string; path: string };
          return opts.method === 'POST' && opts.path.includes('/content/');
        },
      );
      expect(saveCall).toBeDefined();
      const body = (saveCall![0] as { body: { elements: Record<string, unknown> } }).body;
      expect(body.elements['Title#2:1']).toBe('Wholesale Title');
    });

    it('re-resolves list values assigned through a wholesale replacement', async () => {
      const item = await createContentItem(contentDTO, http, 10, resolver, templateElements, typeRegistry);

      item.fields = { Radio: 'Small' };

      const updatedDTO: ContentDTO = {
        ...contentDTO,
        elements: { ...contentDTO.elements, 'Radio#12:9': '1:2' },
        version: '2.0',
      };
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce(updatedDTO);

      await item.save();

      const saveCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const opts = c[0] as { method: string; path: string };
          return opts.method === 'POST' && opts.path.includes('/content/');
        },
      );
      const body = (saveCall![0] as { body: { elements: Record<string, unknown> } }).body;
      expect(body.elements['Radio#12:9']).toBe('1:2');
    });

    it('re-establishes dirty tracking so property-level mutation after replacement is persisted', async () => {
      const item = await createContentItem(contentDTO, http, 10, resolver, templateElements, typeRegistry);

      item.fields = { Title: 'From wholesale' };
      item.fields.Radio = 'Small';

      const updatedDTO: ContentDTO = {
        ...contentDTO,
        elements: { ...contentDTO.elements, 'Title#2:1': 'From wholesale', 'Radio#12:9': '1:2' },
        version: '2.0',
      };
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce(updatedDTO);

      await item.save();

      const saveCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const opts = c[0] as { method: string; path: string };
          return opts.method === 'POST' && opts.path.includes('/content/');
        },
      );
      const body = (saveCall![0] as { body: { elements: Record<string, unknown> } }).body;
      expect(body.elements['Title#2:1']).toBe('From wholesale');
      expect(body.elements['Radio#12:9']).toBe('1:2');
    });

    it('does not silently drop valid changes when a replacement object is assigned', async () => {
      const item = await createContentItem(contentDTO, http, 10, resolver, templateElements, typeRegistry);

      item.fields = { Title: 'Must Persist' };

      const updatedDTO: ContentDTO = {
        ...contentDTO,
        elements: { ...contentDTO.elements, 'Title#2:1': 'Must Persist' },
        version: '2.0',
      };
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce(updatedDTO);

      await item.save();

      const saveCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const opts = c[0] as { method: string; path: string };
          return opts.method === 'POST' && opts.path.includes('/content/');
        },
      );
      const body = (saveCall![0] as { body: { elements: Record<string, unknown> } }).body;
      expect(body.elements['Title#2:1']).toBe('Must Persist');
      expect(body.elements['Title#2:1']).not.toBe('Hello');
    });
  });

  describe('file size formatting', () => {
    it('formats bytes for small files', async () => {
      const dto: ContentDTO = {
        id: 1, contentTypeID: 44, name: 'Test', language: 'en',
        status: 1, elements: { 'File#8:4': { code: 'abc', preferredFilename: 'test.txt', fileSize: 512, existingFile: false } },
        version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
      };
      const elems: TemplateElement[] = [
        { id: 8, name: 'File', alias: 'File', type: 4, sequence: 1, listId: 0 },
      ];
      const item = await createContentItem(dto, http, 10, null, elems, typeRegistry);
      expect((item.fields.File as Record<string, unknown>).fileSize).toBe('512 B');
    });

    it('formats KB for medium files', async () => {
      const dto: ContentDTO = {
        id: 1, contentTypeID: 44, name: 'Test', language: 'en',
        status: 1, elements: { 'Image#9:2': { code: 'abc', preferredFilename: 'photo.jpg', fileSize: 15360, existingFile: false } },
        version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
      };
      const elems: TemplateElement[] = [
        { id: 9, name: 'Image', alias: 'Image', type: 2, sequence: 1, listId: 0 },
      ];
      const item = await createContentItem(dto, http, 10, null, elems, typeRegistry);
      expect((item.fields.Image as Record<string, unknown>).fileSize).toBe('15.0 KB');
    });

    it('formats MB for large files', async () => {
      const dto: ContentDTO = {
        id: 1, contentTypeID: 44, name: 'Test', language: 'en',
        status: 1, elements: { 'File#8:4': { code: 'abc', preferredFilename: 'video.mp4', fileSize: 5242880, existingFile: false } },
        version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
      };
      const elems: TemplateElement[] = [
        { id: 8, name: 'File', alias: 'File', type: 4, sequence: 1, listId: 0 },
      ];
      const item = await createContentItem(dto, http, 10, null, elems, typeRegistry);
      expect((item.fields.File as Record<string, unknown>).fileSize).toBe('5.0 MB');
    });

    it('formats 0 bytes', async () => {
      const dto: ContentDTO = {
        id: 1, contentTypeID: 44, name: 'Test', language: 'en',
        status: 1, elements: { 'File#8:4': { code: '', preferredFilename: null, fileSize: 0, existingFile: false } },
        version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
      };
      const elems: TemplateElement[] = [
        { id: 8, name: 'File', alias: 'File', type: 4, sequence: 1, listId: 0 },
      ];
      const item = await createContentItem(dto, http, 10, null, elems, typeRegistry);
      expect((item.fields.File as Record<string, unknown>).fileSize).toBe('0 B');
    });
  });

  describe('file download link', () => {
    it('adds downloadLink from download endpoint', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/download/file/100/en/1.0/8') return {
          name: 'test.txt',
          fileLocation: 'https://example.com/download/file/abc/100/en/1.0/8',
        };
        throw new Error(`Unexpected request: ${opts.path}`);
      });

      const dto: ContentDTO = {
        id: 100, contentTypeID: 44, name: 'Test', language: 'en',
        status: 1, elements: { 'File#8:4': { code: 'abc', preferredFilename: 'test.txt', fileSize: 1024, existingFile: false } },
        version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
      };
      const elems: TemplateElement[] = [
        { id: 8, name: 'File', alias: 'File', type: 4, sequence: 1, listId: 0 },
      ];
      const item = await createContentItem(dto, http, 10, null, elems, typeRegistry);

      const file = item.fields.File as Record<string, unknown>;
      expect(file.downloadLink).toBe('https://example.com/download/file/abc/100/en/1.0/8');
      expect(file.fileSize).toBe('1.0 KB');
    });

    it('skips downloadLink when file has no code (empty)', async () => {
      const dto: ContentDTO = {
        id: 100, contentTypeID: 44, name: 'Test', language: 'en',
        status: 1, elements: { 'File#8:4': { code: '', preferredFilename: null, fileSize: 0, existingFile: false } },
        version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
      };
      const elems: TemplateElement[] = [
        { id: 8, name: 'File', alias: 'File', type: 4, sequence: 1, listId: 0 },
      ];
      const item = await createContentItem(dto, http, 10, null, elems, typeRegistry);

      const file = item.fields.File as Record<string, unknown>;
      expect(file.downloadLink).toBeUndefined();
    });

    it('skips the download request when the item has no version', async () => {
      const dto: ContentDTO = withoutVersion({
        id: 100, contentTypeID: 44, name: '', language: 'es',
        status: 3, elements: { 'File#8:4': { code: 'abc', preferredFilename: 'test.txt', fileSize: 1024, existingFile: false } },
        owner: { id: 0, type: 'USER' }, channels: [],
      });
      const elems: TemplateElement[] = [
        { id: 8, name: 'File', alias: 'File', type: 4, sequence: 1, listId: 0 },
      ];
      const item = await createContentItem(dto, http, 10, null, elems, typeRegistry);
      const downloadRequests = (http.request as RequestMock).mock.calls.filter(([opts]) => opts.path.startsWith('/download/'));
      expect(downloadRequests).toEqual([]);
      expect((item.fields.File as Record<string, unknown>).downloadLink).toBeUndefined();
    });
  });

  describe('Media reverse resolution', () => {
    const mediaResponse = {
      id: 10928,
      name: 'Cat Photo',
      fileName: 'cat-image.jpg',
      description: 'A cat running through grass',
      typeName: 'Image',
      mediaURL: 'https://example.com/download/media/10928',
      mediaPath: 'Media Library &raquo; Images &raquo; Cats\n',
      mediaSize: 29359,
      elements: {
        'Media#4:4': { lastModified: 1710170149908, preferredFilename: 'cat-image.jpg' },
      },
    };

    it('resolves media ID to enriched object', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/media/10928/en') return mediaResponse;
        throw new Error(`Unexpected request: ${opts.path}`);
      });

      const dto: ContentDTO = {
        id: 100, contentTypeID: 44, name: 'Test', language: 'en',
        status: 1, elements: { 'Media#7:11': '10928' }, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
      };
      const elems: TemplateElement[] = [
        { id: 7, name: 'Media', alias: 'Media', type: 11, sequence: 1, listId: 0 },
      ];
      const item = await createContentItem(dto, http, 10, resolver, elems, typeRegistry);

      const media = item.fields.Media as Record<string, unknown>;
      expect(media.id).toBe(10928);
      expect(media.name).toBe('Cat Photo');
      expect(media.filename).toBe('cat-image.jpg');
      expect(media.description).toBe('A cat running through grass');
      expect(media.mediaType).toBe('Image');
      expect(media.downloadLink).toBe('https://example.com/download/media/10928');
      expect(media.path).toBe('Media Library » Images » Cats');
      expect(media.fileSize).toBe('28.7 KB');
    });

    it('returns lastModified as Date object', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/media/10928/en') return mediaResponse;
        throw new Error(`Unexpected request: ${opts.path}`);
      });

      const dto: ContentDTO = {
        id: 100, contentTypeID: 44, name: 'Test', language: 'en',
        status: 1, elements: { 'Media#7:11': '10928' }, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
      };
      const elems: TemplateElement[] = [
        { id: 7, name: 'Media', alias: 'Media', type: 11, sequence: 1, listId: 0 },
      ];
      const item = await createContentItem(dto, http, 10, resolver, elems, typeRegistry);

      const media = item.fields.Media as Record<string, unknown>;
      expect(media.lastModified).toBeInstanceOf(Date);
      expect((media.lastModified as Date).getTime()).toBe(1710170149908);
    });

    it('falls back to raw ID when media fetch fails', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path.startsWith('/media/')) throw new Error('Not found');
        throw new Error(`Unexpected request: ${opts.path}`);
      });

      const dto: ContentDTO = {
        id: 100, contentTypeID: 44, name: 'Test', language: 'en',
        status: 1, elements: { 'Media#7:11': '10928' }, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
      };
      const elems: TemplateElement[] = [
        { id: 7, name: 'Media', alias: 'Media', type: 11, sequence: 1, listId: 0 },
      ];
      const item = await createContentItem(dto, http, 10, resolver, elems, typeRegistry);

      expect(item.fields.Media).toBe(10928);
    });

    it('returns raw value for empty media string', async () => {
      const dto: ContentDTO = {
        id: 100, contentTypeID: 44, name: 'Test', language: 'en',
        status: 1, elements: { 'Media#7:11': '' }, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
      };
      const elems: TemplateElement[] = [
        { id: 7, name: 'Media', alias: 'Media', type: 11, sequence: 1, listId: 0 },
      ];
      const item = await createContentItem(dto, http, 10, resolver, elems, typeRegistry);

      expect(item.fields.Media).toBe('');
    });
  });

  describe('duplicate()', () => {
    const SOURCE_SECTION = 10;
    const OTHER_SECTION = 500;
    const SOURCE_NAME = 'Test Content Item';
    const sourceDto: ContentDTO = {
      id: 100, contentTypeID: 44, name: SOURCE_NAME, language: 'en',
      status: 0, elements: {}, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
    };
    type Entry = { id: number; name: string };
    const asChildren = (entries: Entry[]) => ({
      children: entries.map((entry) => ({ content: entry })),
    });
    const copyDto = (entry: Entry): ContentDTO => ({ ...sourceDto, id: entry.id, name: entry.name });
    const SOURCE_CONTENT_TYPE = 44;
    const UNRELATED_ITEM_ID = 999;
    let sectionOwnedContent: { metaData?: { id: number; type?: number }; accessControl?: { id: number; type?: number } };
    let configuredMetaDataType: number;
    let firstListingResponse: unknown;
    beforeEach(() => {
      sectionOwnedContent = {};
      configuredMetaDataType = 0;
      firstListingResponse = undefined;
    });
    const requestsWithMethod = (method: string) => (http.request as ReturnType<typeof vi.fn>).mock.calls
      .map((c: unknown[]) => c[0] as { method: string; path: string })
      .filter((call) => call.method === method);

    function mockSection(sectionId: number, before: Entry[], after: Entry[]) {
      let copied = false;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.method === 'COPY') {
          copied = true;
          return undefined;
        }
        if (opts.method === 'GET' && opts.path === '/config/hierarchy.metaDataContentType') {
          return { name: 'hierarchy.metaDataContentType', type: 'INTEGER', value: String(configuredMetaDataType) };
        }
        if (opts.method === 'GET' && opts.path.startsWith(`/hierarchy/${sectionId}/en/contents`)) {
          if (!copied && firstListingResponse !== undefined) return firstListingResponse;
          return asChildren(copied ? after : before);
        }
        const contentMatch = opts.path.match(/^\/content\/(\d+)\/(\d+)\/en$/);
        if (opts.method === 'GET' && contentMatch) {
          const entry = after.find((candidate) => candidate.id === Number(contentMatch[2]));
          if (entry) return copyDto(entry);
        }
        if (opts.method === 'GET' && opts.path.startsWith('/hierarchy/')) {
          return { id: Number(opts.path.split('/')[2]), name: 'Section', parent: 1, ...sectionOwnedContent };
        }
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });
    }

    function copyRequestBody() {
      const copyCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'COPY',
      );
      return (copyCall![0] as { body: { source: number; destination: number; contents: Record<string, Array<{ name: string; language: string }>> } }).body;
    }

    async function sourceItem() {
      return createContentItem(sourceDto, http, SOURCE_SECTION, resolver, templateElements, typeRegistry);
    }

    it('returns the new item named with a (1) suffix for a same-section duplicate', async () => {
      const original = { id: 100, name: SOURCE_NAME };
      const copy = { id: 101, name: `${SOURCE_NAME} (1)` };
      mockSection(SOURCE_SECTION, [original], [original, copy]);
      const result = await (await sourceItem()).duplicate();
      expect(result.id).toBe(101);
      expect(result.name).toBe(`${SOURCE_NAME} (1)`);
      expect(copyRequestBody().source).toBe(SOURCE_SECTION);
      expect(copyRequestBody().destination).toBe(SOURCE_SECTION);
      expect(copyRequestBody().contents['100'][0].name).toBe(`${SOURCE_NAME} (1)`);
    });

    it('increments the suffix when (1) already exists', async () => {
      const original = { id: 100, name: SOURCE_NAME };
      const firstCopy = { id: 101, name: `${SOURCE_NAME} (1)` };
      const secondCopy = { id: 102, name: `${SOURCE_NAME} (2)` };
      mockSection(SOURCE_SECTION, [original, firstCopy], [original, firstCopy, secondCopy]);
      const result = await (await sourceItem()).duplicate();
      expect(copyRequestBody().contents['100'][0].name).toBe(`${SOURCE_NAME} (2)`);
      expect(result.id).toBe(102);
    });

    it('returns the new item with the original name for a duplicate into another section', async () => {
      const copy = { id: 700, name: SOURCE_NAME };
      mockSection(OTHER_SECTION, [], [copy]);
      const result = await (await sourceItem()).duplicate(OTHER_SECTION);
      expect(result.id).toBe(700);
      expect(result.name).toBe(SOURCE_NAME);
      expect(copyRequestBody().destination).toBe(OTHER_SECTION);
      expect(copyRequestBody().contents['100'][0].name).toBe(SOURCE_NAME);
    });

    it('returns an item that saves into the destination section', async () => {
      const copy = { id: 700, name: SOURCE_NAME };
      mockSection(OTHER_SECTION, [], [copy]);
      const result = await (await sourceItem()).duplicate(OTHER_SECTION);
      (http.request as ReturnType<typeof vi.fn>).mockClear();
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValue({ ...copyDto(copy), version: '2.0' });
      result.name = 'Renamed copy';
      await result.save();
      const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls
        .map((c: unknown[]) => c[0] as { method: string; path: string })
        .find((call) => call.method === 'POST');
      expect(putCall?.path).toContain(`/content/${OTHER_SECTION}/700/`);
    });

    it('picks the id with the expected name when several new items appear', async () => {
      const original = { id: 100, name: SOURCE_NAME };
      const expectedCopy = { id: 102, name: `${SOURCE_NAME} (1)` };
      const unrelated = { id: 103, name: 'Created by someone else' };
      mockSection(SOURCE_SECTION, [original], [original, unrelated, expectedCopy]);
      const result = await (await sourceItem()).duplicate();
      expect(result.id).toBe(102);
    });
    it('throws naming the item and destination when no new item appears', async () => {
      const original = { id: 100, name: SOURCE_NAME };
      mockSection(OTHER_SECTION, [original], [original]);
      await expect((await sourceItem()).duplicate(OTHER_SECTION)).rejects.toThrow(
        /content item 100 \("Test Content Item"\) into section 500.*could not identify.*may already exist/,
      );
    });
    it('throws when a single new item has an unrelated name', async () => {
      mockSection(OTHER_SECTION, [], [{ id: 801, name: 'Created by someone else' }]);
      await expect((await sourceItem()).duplicate(OTHER_SECTION)).rejects.toThrow(/could not identify the new copy \(0 new items/);
    });
    it('throws when several new items have the expected name', async () => {
      const first = { id: 801, name: SOURCE_NAME };
      const second = { id: 802, name: SOURCE_NAME };
      mockSection(OTHER_SECTION, [], [first, second]);
      await expect((await sourceItem()).duplicate(OTHER_SECTION)).rejects.toThrow(/could not identify the new copy \(2 new items/);
    });
    it('throws when several new items appear and none has the expected name', async () => {
      mockSection(OTHER_SECTION, [], [{ id: 801, name: 'Other A' }, { id: 802, name: 'Other B' }]);
      await expect((await sourceItem()).duplicate(OTHER_SECTION)).rejects.toThrow(/section 500/);
    });
    it.each([
      ['metadata item id', { metaData: { id: 100 } }],
      ['access control item id', { accessControl: { id: 100 } }],
      ['metadata type of another item', { metaData: { id: UNRELATED_ITEM_ID, type: SOURCE_CONTENT_TYPE } }],
      ['access control type of another item', { accessControl: { id: UNRELATED_ITEM_ID, type: SOURCE_CONTENT_TYPE } }],
    ])('throws before COPY for the section %s', async (_label, owned) => {
      sectionOwnedContent = owned;
      mockSection(SOURCE_SECTION, [], []);
      await expect((await sourceItem()).duplicate()).rejects.toThrow(/metadata or access control content of section 10/);
      expect(requestsWithMethod('COPY')).toHaveLength(0);
    });
    it('throws before COPY when the instance metadata type applies because the section has none', async () => {
      configuredMetaDataType = SOURCE_CONTENT_TYPE;
      mockSection(SOURCE_SECTION, [], []);
      await expect((await sourceItem()).duplicate()).rejects.toThrow(/metadata or access control content of section 10/);
      expect(requestsWithMethod('COPY')).toHaveLength(0);
    });
    it('copies an item whose content type differs from the section metadata and access control types', async () => {
      const copy = { id: 700, name: SOURCE_NAME };
      sectionOwnedContent = {
        metaData: { id: UNRELATED_ITEM_ID, type: SOURCE_CONTENT_TYPE + 1 },
        accessControl: { id: UNRELATED_ITEM_ID + 1, type: SOURCE_CONTENT_TYPE + 2 },
      };
      mockSection(OTHER_SECTION, [], [copy]);
      const result = await (await sourceItem()).duplicate(OTHER_SECTION);
      expect(result.id).toBe(700);
    });
    it.each([
      ['has no children', {}],
      ['has children that is not an array', { children: 'none' }],
      ['has an entry without a content id', { children: [{ content: { name: SOURCE_NAME } }] }],
      ['has an entry without content', { children: [{}] }],
    ])('sends no COPY when the first destination listing %s', async (_label, response) => {
      mockSection(OTHER_SECTION, [], [{ id: 700, name: SOURCE_NAME }]);
      firstListingResponse = response;
      await expect((await sourceItem()).duplicate(OTHER_SECTION)).rejects.toThrow(/Unexpected content listing for section 500/);
      expect(requestsWithMethod('COPY')).toHaveLength(0);
    });
    it('keeps an invalid listing after COPY as the cause of the follow-up error', async () => {
      mockSection(OTHER_SECTION, [], [{ id: 700, name: SOURCE_NAME }]);
      const defaultMock = (http.request as RequestMock).getMockImplementation()!;
      let copied = false;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'COPY') copied = true;
        if (copied && opts.path.startsWith(`/hierarchy/${OTHER_SECTION}/en/contents`)) return {};
        return defaultMock(opts);
      });
      const error = await rejectionOf((await sourceItem()).duplicate(OTHER_SECTION));
      expect(error.message).toMatch(/could not list the destination/);
      expect((error.cause as Error).message).toMatch(/Unexpected content listing/);
    });
    it('keeps the listing error as cause when the destination cannot be read after COPY', async () => {
      const listingFailure = new Error('listing unavailable');
      let copied = false;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'COPY') {
          copied = true;
          return undefined;
        }
        if (opts.path.startsWith(`/hierarchy/${OTHER_SECTION}/en/contents`)) {
          if (copied) throw listingFailure;
          return asChildren([]);
        }
        return { id: OTHER_SECTION, name: 'Section', parent: 1 };
      });
      const error = await rejectionOf((await sourceItem()).duplicate(OTHER_SECTION));
      expect(error.message).toMatch(/content item 100 \("Test Content Item"\) into section 500.*could not list the destination.*check the destination before retrying/);
      expect(error.cause).toBe(listingFailure);
    });
    it('names the copy id and keeps the load error as cause when the copy cannot be loaded', async () => {
      const copy = { id: 700, name: SOURCE_NAME };
      const loadFailure = new Error('read failed');
      mockSection(OTHER_SECTION, [], [copy]);
      const defaultMock = (http.request as RequestMock).getMockImplementation()!;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === `/content/${OTHER_SECTION}/700/en`) throw loadFailure;
        return defaultMock(opts);
      });
      const error = await rejectionOf((await sourceItem()).duplicate(OTHER_SECTION));
      expect(error.message).toMatch(/could not load the new copy \(content item 700\)/);
      expect(error.cause).toBe(loadFailure);
    });
    it('loads the copy through the supplied loader instead of the source template', async () => {
      const copy = { id: 700, name: SOURCE_NAME };
      mockSection(OTHER_SECTION, [], [copy]);
      const loaded = await createContentItem(copyDto(copy), http, OTHER_SECTION);
      const loadContent = vi.fn().mockResolvedValue(loaded);
      const item = await createContentItem(sourceDto, http, SOURCE_SECTION, null, null, null, { loadContent });
      const result = await item.duplicate(OTHER_SECTION);
      expect(loadContent).toHaveBeenCalledWith(OTHER_SECTION, 700, 'en');
      expect(result).toBe(loaded);
    });
    it('uses the item language in the COPY request', async () => {
      const frenchDto: ContentDTO = { ...sourceDto, language: 'fr' };
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'COPY') return undefined;
        if (opts.path.startsWith('/hierarchy/500/fr/contents')) return asChildren([]);
        return ELEMENT_TYPES;
      });
      const item = await createContentItem(frenchDto, http, SOURCE_SECTION, resolver, templateElements, typeRegistry);
      await item.duplicate(OTHER_SECTION).catch(() => undefined);
      const copyCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'COPY',
      );
      expect((copyCall![0] as { path: string }).path).toBe('/content/fr');
      expect(copyRequestBody().contents['100'][0].language).toBe('fr');
    });
  });
  describe('move()', () => {
    it('sends MOVE /content/{language} with source, destination, and contents', async () => {
      const dto: ContentDTO = {
        id: 100, contentTypeID: 44, name: 'Test', language: 'en',
        status: 0, elements: {}, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
      };
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string }) => {
        if (opts.method === 'MOVE') return undefined;
        return ELEMENT_TYPES;
      });

      const item = await createContentItem(dto, http, 10, resolver, templateElements, typeRegistry);
      await item.move(500);

      const moveCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'MOVE',
      );
      expect(moveCall).toBeDefined();
      const body = (moveCall![0] as { body: { source: number; destination: number; contents: Record<string, unknown[]> } }).body;
      expect(body.source).toBe(10);
      expect(body.destination).toBe(500);
      expect(body.contents).toEqual({ '100': [] });
      expect((moveCall![0] as { path: string }).path).toBe('/content/en');
    });

    it('uses the item language in the MOVE request', async () => {
      const dto: ContentDTO = {
        id: 100, contentTypeID: 44, name: 'Test', language: 'fr',
        status: 0, elements: {}, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
      };
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string }) => {
        if (opts.method === 'MOVE') return undefined;
        return ELEMENT_TYPES;
      });

      const item = await createContentItem(dto, http, 10, resolver, templateElements, typeRegistry);
      await item.move(500);

      const moveCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'MOVE',
      );
      expect((moveCall![0] as { path: string }).path).toBe('/content/fr');
    });
  });

  describe('mirror()', () => {
    function mirrorDto(language = 'en'): ContentDTO {
      return {
        id: 100, contentTypeID: 44, name: 'Test', language,
        status: 0, elements: {}, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
      };
    }

    it('sends LINK /content/{language} with source, destination, and empty contents array', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string }) => {
        if (opts.method === 'LINK') return undefined;
        return ELEMENT_TYPES;
      });

      const item = await createContentItem(mirrorDto(), http, 10, resolver, templateElements, typeRegistry);
      await item.mirror(500);

      const linkCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'LINK',
      );
      expect(linkCall).toBeDefined();
      const body = (linkCall![0] as { body: { source: number; destination: number; contents: Record<string, unknown[]> } }).body;
      expect(body.source).toBe(10);
      expect(body.destination).toBe(500);
      expect(body.contents).toEqual({ '100': [] });
      expect((linkCall![0] as { path: string }).path).toBe('/content/en');
    });

    it('uses the item language in the LINK request', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string }) => {
        if (opts.method === 'LINK') return undefined;
        return ELEMENT_TYPES;
      });

      const item = await createContentItem(mirrorDto('fr'), http, 10, resolver, templateElements, typeRegistry);
      await item.mirror(500);

      const linkCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'LINK',
      );
      expect((linkCall![0] as { path: string }).path).toBe('/content/fr');
    });

    it('throws on an invalid target and makes no LINK request', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async () => ELEMENT_TYPES);
      const item = await createContentItem(mirrorDto(), http, 10, resolver, templateElements, typeRegistry);

      await expect(item.mirror(0)).rejects.toThrow(/positive section ID/);
      await expect(item.mirror(-3)).rejects.toThrow(/positive section ID/);
      const linkCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'LINK',
      );
      expect(linkCall).toBeUndefined();
    });

    it('throws when mirroring into the section it already lives in', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async () => ELEMENT_TYPES);
      const item = await createContentItem(mirrorDto(), http, 10, resolver, templateElements, typeRegistry);
      await expect(item.mirror(10)).rejects.toThrow(/already lives there/);
    });
  });
});

describe('ContentItem – read-only guard in a mirrored section', () => {
  let http: HttpClient;

  beforeEach(() => {
    http = mockHttpClient();
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(
      async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/10/en') {
          return { id: 10, name: 'Mirror', parent: 1, mirrorOf: 8817 };
        }
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path.startsWith('/list/1/')) return sizeList;
        throw new Error(`Blocked path should not be reached: ${opts.method} ${opts.path}`);
      },
    );
  });

  function mutatingCalls(client: HttpClient) {
    return (client.request as ReturnType<typeof vi.fn>).mock.calls
      .map((c: unknown[]) => c[0] as { method: string })
      .filter((o) => o.method === 'POST' || o.method === 'MOVE' || o.method === 'COPY' || o.method === 'LINK');
  }

  const expectedError = /Cannot modify content in section 10: it is a mirror of section 8817/;

  it('save() throws and makes no write', async () => {
    const item = new ContentItem(contentDTO, http, 10);
    item.name = 'Changed';
    await expect(item.save()).rejects.toThrow(expectedError);
    expect(mutatingCalls(http)).toHaveLength(0);
  });

  it('approve() throws and makes no write', async () => {
    const item = new ContentItem(contentDTO, http, 10);
    await expect(item.approve()).rejects.toThrow(expectedError);
    expect(mutatingCalls(http)).toHaveLength(0);
  });

  it('move() throws and makes no write', async () => {
    const item = new ContentItem(contentDTO, http, 10);
    await expect(item.move(500)).rejects.toThrow(expectedError);
    expect(mutatingCalls(http)).toHaveLength(0);
  });

  it('mirror() throws and makes no write', async () => {
    const item = new ContentItem(contentDTO, http, 10);
    await expect(item.mirror(500)).rejects.toThrow(expectedError);
    expect(mutatingCalls(http)).toHaveLength(0);
  });

  it('duplicate() throws and makes no write', async () => {
    const item = new ContentItem(contentDTO, http, 10);
    await expect(item.duplicate()).rejects.toThrow(expectedError);
    await expect(item.duplicate(500)).rejects.toThrow(expectedError);
    expect(mutatingCalls(http)).toHaveLength(0);
  });
});

describe('ContentItem – read-only guard on the DESTINATION section', () => {
  let http: HttpClient;

  beforeEach(() => {
    http = mockHttpClient();
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(
      async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/20/en') {
          return { id: 20, name: 'Source', parent: 1 };
        }
        if (opts.method === 'GET' && opts.path === '/hierarchy/30/en') {
          return { id: 30, name: 'Mirror Dest', parent: 1, mirrorOf: 8817 };
        }
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path.startsWith('/list/1/')) return sizeList;
        throw new Error(`Blocked path should not be reached: ${opts.method} ${opts.path}`);
      },
    );
  });

  function mutatingCalls(client: HttpClient) {
    return (client.request as ReturnType<typeof vi.fn>).mock.calls
      .map((c: unknown[]) => c[0] as { method: string })
      .filter((o) => o.method === 'POST' || o.method === 'MOVE' || o.method === 'COPY' || o.method === 'LINK');
  }

  const destError = /Cannot modify content in section 30: it is a mirror of section 8817/;

  it('move() into a mirror destination throws and makes no write', async () => {
    const item = new ContentItem(contentDTO, http, 20);
    await expect(item.move(30)).rejects.toThrow(destError);
    expect(mutatingCalls(http)).toHaveLength(0);
  });

  it('mirror() into a mirror destination throws and makes no write', async () => {
    const item = new ContentItem(contentDTO, http, 20);
    await expect(item.mirror(30)).rejects.toThrow(destError);
    expect(mutatingCalls(http)).toHaveLength(0);
  });

  it('duplicate() into a mirror destination throws and makes no write', async () => {
    const item = new ContentItem(contentDTO, http, 20);
    await expect(item.duplicate(30)).rejects.toThrow(destError);
    expect(mutatingCalls(http)).toHaveLength(0);
  });
});

describe('ContentItem – reading and saving edge cases', () => {
  const CONTENT_ID = 100;
  const SECTION_ID = 10;
  const SAVE_PATH = `POST /content/${SECTION_ID}/${CONTENT_ID}/en`;
  const cascadingOuter = { id: 75, items: [{ id: 311, name: 'Soccer', value: 'soccer', listId: 75, sublist: 74 }] };
  const cascadingInner = { id: 74, items: [{ id: 309, name: 'Liverpool', value: 'liverpool', listId: 74, sublist: 0 }] };
  const groupTree = [
    { id: 31, name: 'CSV Redirects', groupChildren: [{ id: 41, name: 'Other Sub Group', groupChildren: [] }] },
  ];
  let http: HttpClient;
  let resolver: ElementResolver;
  let typeRegistry: TypeRegistry;
  let calls: RecordedCall[];

  /** Builds a content DTO holding only the given raw elements. */
  const dtoWith = (elements: Record<string, unknown>, overrides: Partial<ContentDTO> = {}): ContentDTO => ({
    id: CONTENT_ID, contentTypeID: 44, name: 'Test', language: 'en', status: 1,
    elements, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [], ...overrides,
  });

  /**
   * Answers the element type and list lookups. `routes` is keyed by "METHOD path" and
   * checked first; a route that throws makes that request fail.
   */
  function mockRoutes(routes: Record<string, () => unknown> = {}): void {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: RecordedCall) => {
      calls.push({ method: opts.method, path: opts.path, body: opts.body });
      const route = routes[`${opts.method} ${opts.path}`];
      if (route) return route();
      if (opts.path === '/type/') return ELEMENT_TYPES;
      if (opts.path.startsWith('/list/1/')) return sizeList;
      if (opts.path.startsWith('/list/75/')) return cascadingOuter;
      if (opts.path.startsWith('/list/74/')) return cascadingInner;
      throw new Error(`Unexpected request: ${opts.method} ${opts.path}`);
    });
  }

  const readField = async (element: TemplateElement, rawValue: unknown): Promise<unknown> => {
    const rawKey = `${element.name}#${element.id}:${element.type}`;
    const item = await createContentItem(dtoWith({ [rawKey]: rawValue }), http, SECTION_ID, resolver, [element], typeRegistry);
    return item.fields[element.alias];
  };

  const savedBody = () => calls.find((call) => `${call.method} ${call.path}` === SAVE_PATH)!.body!;
  const listRequests = () => calls.filter((call) => call.path.startsWith('/list/'));
  const groupRequests = () => fetchesOf(calls, '/group/topLevelGroups');

  const selectBox: TemplateElement = { id: 13, name: 'Size', alias: 'Size', type: 7, sequence: 1, listId: 1 };
  const radio: TemplateElement = { id: 12, name: 'Pick', alias: 'Pick', type: 9, sequence: 1, listId: 1 };
  const checkbox: TemplateElement = { id: 5, name: 'Check', alias: 'Check', type: 6, sequence: 1, listId: 1 };
  const cascade: TemplateElement = { id: 7, name: 'Cascade', alias: 'Cascade', type: 10, sequence: 1, listId: 75 };
  const keywords: TemplateElement = { id: 8, name: 'KW', alias: 'KW', type: 18, sequence: 1, listId: 1 };
  const groups: TemplateElement = { id: 19, name: 'Groups', alias: 'Group Select', type: 17, sequence: 1, listId: 0 };
  const owner: TemplateElement = { id: 18, name: 'Owner', alias: 'Content Owner', type: 16, sequence: 1, listId: 0 };
  const htmlBody: TemplateElement = { id: 3, name: 'Body', alias: 'Body', type: 3, sequence: 1, listId: 0 };
  const published: TemplateElement = { id: 4, name: 'Published', alias: 'Published', type: 5, sequence: 1, listId: 0 };

  beforeEach(() => {
    http = mockHttpClient();
    calls = [];
    mockRoutes();
    seedNonMirror(http);
    typeRegistry = new TypeRegistry(http);
    resolver = new ElementResolver(http, 'en', typeRegistry);
  });

  describe('list values', () => {
    it.each([['Select Box', selectBox], ['Radio Button', radio]])('%s keeps the stored value when the list item no longer exists', async (_label, element) => {
      expect(await readField(element, '1:9')).toBe('1:9');
    });

    it('reads an empty Select Box as an empty string without fetching the list', async () => {
      expect(await readField(selectBox, '')).toBe('');
      expect(listRequests()).toHaveLength(0);
    });

    it('reads a Check Box item that no longer exists as its id', async () => {
      expect(await readField(checkbox, '1:1,9')).toEqual(['Large', '9']);
    });

    it('keeps the raw part of a Cascading List value whose item no longer exists', async () => {
      expect(await readField(cascade, '75:311, 74:999')).toEqual(['Soccer', '74:999']);
    });

    it('keeps the raw part of a Cascading List value whose list cannot be fetched', async () => {
      mockRoutes({ 'GET /list/75/en?override=false': () => { throw new Error('List unavailable'); } });
      expect(await readField(cascade, '75:311, 74:309')).toEqual(['75:311', 'Liverpool']);
    });
  });

  describe('keyword selector values', () => {
    it('reads an AND group followed by a single keyword', async () => {
      expect(await readField(keywords, '1:1&&1:2,1:2')).toEqual({ or: [{ and: ['Large', 'Small'] }, 'Small'] });
    });

    it('keeps free text inside an AND group', async () => {
      expect(await readField(keywords, '1:1&&Other')).toEqual({ or: [{ and: ['Large', 'Other'] }] });
    });

    it('keeps the raw value of keywords that no longer exist in the list', async () => {
      expect(await readField(keywords, '1:9,1:1&&1:8')).toEqual({ or: ['1:9', { and: ['Large', '1:8'] }] });
    });

    it('reads an empty value as an empty OR list', async () => {
      expect(await readField(keywords, '')).toEqual({ or: [] });
    });
  });

  describe('group select values', () => {
    const DELAYED_RESPONSE_MS = 40;
    const QUICK_RESPONSE_MS = 5;
    const renamedGroupTree = [
      { id: 31, name: 'CSV Redirects', groupChildren: [{ id: 41, name: 'Renamed Group', groupChildren: [] }] },
    ];

    beforeEach(() => {
      invalidateAllCaches();
    });

    it('reads an empty value as no groups without fetching the group tree', async () => {
      expect(await readField(groups, '')).toEqual([]);
      expect(groupRequests()).toHaveLength(0);
    });

    it('names a group that is not in the tree by its id', async () => {
      const MISSING_GROUP_ID = 99;
      mockRoutes({ 'GET /group/topLevelGroups': () => groupTree });
      expect(await readField(groups, `41,${MISSING_GROUP_ID}`)).toEqual([
        { id: 41, name: 'Other Sub Group', selected: true },
        { id: MISSING_GROUP_ID, name: `Group ${MISSING_GROUP_ID}`, selected: true },
      ]);
    });

    it('keeps the raw value when the group tree cannot be fetched', async () => {
      mockRoutes({ 'GET /group/topLevelGroups': () => { throw new Error('Forbidden'); } });
      expect(await readField(groups, '41,34')).toBe('41,34');
    });

    it('reuses the group tree for the next item instead of fetching it again', async () => {
      mockRoutes({ 'GET /group/topLevelGroups': () => groupTree });
      await readField(groups, '41');
      expect(await readField(groups, '41')).toEqual([{ id: 41, name: 'Other Sub Group', selected: true }]);
      expect(groupRequests()).toHaveLength(1);
    });

    it('keeps the newer group tree when a request started before invalidateAllCaches() finishes last', async () => {
      const responses = [
        { tree: groupTree, delayMs: DELAYED_RESPONSE_MS },
        { tree: renamedGroupTree, delayMs: QUICK_RESPONSE_MS },
      ];
      mockRoutes({
        'GET /group/topLevelGroups': async () => {
          const { tree, delayMs } = nth(responses, groupRequests().length - 1);
          await delay(delayMs);
          return tree;
        },
      });
      const startedBeforeClear = readField(groups, '41');
      await vi.waitFor(() => expect(groupRequests()).toHaveLength(1), { interval: 1 });
      invalidateAllCaches();
      const startedAfterClear = readField(groups, '41');
      expect(await startedAfterClear).toEqual([{ id: 41, name: 'Renamed Group', selected: true }]);
      expect(await startedBeforeClear).toEqual([{ id: 41, name: 'Other Sub Group', selected: true }]);
      expect(await readField(groups, '41')).toEqual([{ id: 41, name: 'Renamed Group', selected: true }]);
      expect(groupRequests()).toHaveLength(2);
    });
  });

  describe('content owner values', () => {
    const UNMAPPED_AUTH_LEVEL = 7;

    it.each([
      ['a missing auth level as a contributor (known bug #146)', undefined, 'contributor'],
      ['an unmapped auth level as unknown', UNMAPPED_AUTH_LEVEL, `unknown (${UNMAPPED_AUTH_LEVEL})`],
    ])('reads %s', async (_label, authLevel, expectedType) => {
      mockRoutes({
        'GET /user/38': () => ({
          id: 38, username: 'editor', firstName: 'Ed', lastName: 'Itor', emailAddress: 'ed@example.com', authLevel,
        }),
      });
      expect(await readField(owner, '38')).toMatchObject({ id: 38, type: expectedType, username: 'editor' });
    });
  });

  describe('HTML SS links', () => {
    it('reads a link with no link text as an anchor labelled "link"', async () => {
      mockRoutes({ [`GET /ssl/39/en/${SECTION_ID}/${CONTENT_ID}`]: () => ({ id: 39, toSection: 233, toContent: 0, linkText: '', path: 'Home' }) });
      expect(await readField(htmlBody, '<p><t4 type="sslink" sslink_id="39"/></p>'))
        .toBe('<p><a href="#" data-t4-sslink="39" data-section-id="233" data-linktext="">link</a></p>');
    });
  });

  describe('date values', () => {
    const TIMESTAMP = 1754006400000;
    const LATER_TIMESTAMP = TIMESTAMP + 1000;

    it('reads a Date element stored as a timestamp string as a Date', async () => {
      expect(await readField(published, String(TIMESTAMP))).toEqual(new Date(TIMESTAMP));
    });

    it('reads an empty Date element as null', async () => {
      expect(await readField(published, '')).toBeNull();
    });

    it('reads lastModified and reviewDate from the DTO as Dates', () => {
      const item = new ContentItem(dtoWith({}, { lastModified: TIMESTAMP, reviewDate: LATER_TIMESTAMP }), http, SECTION_ID);
      expect(item.lastModified).toEqual(new Date(TIMESTAMP));
      expect(item.reviewDate).toEqual(new Date(LATER_TIMESTAMP));
    });

    it('takes the dates returned by save() as the new local values', async () => {
      const saved = dtoWith({ 'Name#1:1': 'Test' }, {
        lastModified: TIMESTAMP, publishDate: TIMESTAMP, expiryDate: LATER_TIMESTAMP, reviewDate: LATER_TIMESTAMP,
      });
      mockRoutes({ [SAVE_PATH]: () => saved });
      const item = await createContentItem(dtoWith({ 'Name#1:1': 'Test' }), http, SECTION_ID, resolver, [templateElements[0]], typeRegistry);
      await item.save();
      expect(item.lastModified).toEqual(new Date(TIMESTAMP));
      expect(item.publishDate).toEqual(new Date(TIMESTAMP));
      expect(item.expiryDate).toEqual(new Date(LATER_TIMESTAMP));
      expect(item.reviewDate).toEqual(new Date(LATER_TIMESTAMP));
    });
  });

  describe('elements missing from the template', () => {
    const LEGACY_KEY = 'Legacy#40:1';
    const stored = dtoWith({ 'Name#1:1': 'Test', [LEGACY_KEY]: 'kept as read' });

    it('reads the element under its raw name with its raw value', async () => {
      const item = await createContentItem(stored, http, SECTION_ID, resolver, templateElements, typeRegistry);
      expect(item.fields.Legacy).toBe('kept as read');
    });

    it('writes an assigned value to the element exactly as given', async () => {
      mockRoutes({ [SAVE_PATH]: () => stored });
      const item = await createContentItem(stored, http, SECTION_ID, resolver, templateElements, typeRegistry);
      item.fields.Legacy = 'Large';
      await item.save();
      expect((savedBody().elements as Record<string, unknown>)[LEGACY_KEY]).toBe('Large');
    });
  });

  describe('save()', () => {
    it('writes assigned values unresolved when the item has no resolver', async () => {
      mockRoutes({ [SAVE_PATH]: () => contentDTO });
      const item = await createContentItem(contentDTO, http, SECTION_ID, null, templateElements, null);
      item.fields.Radio = 'Small';
      await item.save();
      expect((savedBody().elements as Record<string, unknown>)['Radio#12:9']).toBe('Small');
    });

    it('throws when the resolved value of a non-string field exceeds maxSize', async () => {
      const SHORT_MAX_SIZE = 3;
      const shortCheckbox = { ...checkbox, maxSize: SHORT_MAX_SIZE };
      const item = await createContentItem(dtoWith({ 'Check#5:6': '1:1' }), http, SECTION_ID, resolver, [shortCheckbox], typeRegistry);
      item.fields.Check = ['Large', 'Small'];
      await expect(item.save()).rejects.toThrow(`Field "Check" exceeds max size: 5 characters (max ${SHORT_MAX_SIZE})`);
      expect(calls.some((call) => call.method === 'POST')).toBe(false);
    });

    it('keeps the stored value of a field changed before a wholesale replacement that leaves it out', async () => {
      mockRoutes({ [SAVE_PATH]: () => contentDTO });
      const item = await createContentItem(contentDTO, http, SECTION_ID, resolver, templateElements, typeRegistry);
      item.fields.Radio = 'Small';
      item.fields = { Title: 'Replaced' };
      await item.save();
      const elements = savedBody().elements as Record<string, unknown>;
      expect(elements['Title#2:1']).toBe('Replaced');
      expect(elements['Radio#12:9']).toBe('1:1');
    });
  });
});
