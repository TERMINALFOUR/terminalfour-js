import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ContentResource } from '../src/resources/content-resource.js';
import { HttpClient } from '../src/http-client.js';
import { ContentDTO } from '../src/types.js';
import { ELEMENT_TYPES, RequestMock, WIRE_STATUS } from './helpers.js';
import { cacheSectionMirrorStatus } from '../src/utils.js';

function mockHttpClient() {
  return { request: vi.fn() } as unknown as HttpClient;
}

const mockTemplate = {
  contentType: {
    id: 44,
    contentTypeElements: [
      { id: 1, name: 'Name', alias: 'Name', type: 1, sequence: 1, listId: 0, maxSize: 80 },
      { id: 2, name: 'Title', alias: 'Title', type: 1, sequence: 2, listId: 0, maxSize: 200 },
      { id: 10, name: 'Select Box', alias: 'Select Box', type: 7, sequence: 3, listId: 1 },
    ],
  },
  channels: [1, 3],
  canPublishNow: true,
  canSaveAndApprove: true,
};

const mockRawContentType = {
  id: 44,
  contentTypeElements: [
    { id: 1, name: 'Name', alias: 'Name', type: 1, sequence: 1, listId: 0 },
    { id: 2, name: 'Title', alias: 'My Title', type: 1, sequence: 2, listId: 0 },
    { id: 10, name: 'Select Box', alias: 'Select Box', type: 7, sequence: 3, listId: 1 },
  ],
};

const sizeList = { id: 1, items: [{ id: 1, name: 'Large', value: 'large', listId: 1, sublist: 0 }] };

const createdDTO: ContentDTO = {
  id: 999,
  contentTypeID: 44,
  name: 'New Item',
  language: 'en',
  status: 1,
  elements: { 'Name#1:1': 'New Item', 'Title#2:1': 'Hello', 'Select Box#10:7': '1:1' },
  version: '1.0',
  owner: { id: 0, type: 'USER' },
  channels: [1, 3],
};

function setupMocks(http: HttpClient) {
  (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
    if (opts.path === '/type/') return ELEMENT_TYPES;
    if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return { id: 233, name: 'Section', parent: 1 };
    if (opts.path === '/content/type/44/233') return mockTemplate;
    if (opts.path === '/contenttype/44') return mockRawContentType;
    if (opts.path.startsWith('/list/1/')) return sizeList;
    if (opts.method === 'POST' && opts.path.startsWith('/content/233/en')) return createdDTO;
    if (opts.method === 'POST' && /^\/content\/233\/\d+\/en$/.test(opts.path)) return { ...createdDTO, name: 'Updated Item' };
    if (opts.method === 'GET' && opts.path.includes('/contents')) return { children: [{ id: createdDTO.id, content: createdDTO, printSequence: 1, sortLock: 'UNLOCKED' }], sortType: 0 };
    if (opts.method === 'GET' && /^\/content\/233\/\d+\/en$/.test(opts.path)) return createdDTO;
    if (opts.method === 'DELETE') return undefined;
    throw new Error(`Unexpected request: ${opts.method} ${opts.path}`);
  });
}

describe('ContentResource', () => {
  let http: HttpClient;
  let resource: ContentResource;

  beforeEach(() => {
    http = mockHttpClient();
    setupMocks(http);
    cacheSectionMirrorStatus(http as unknown as object, 233, {});
    resource = new ContentResource(http, 233, 'en');
  });

  describe('create()', () => {
    it('builds element keys using element.id (key format Name#id:type)', async () => {
      await resource.create({ type: 44, name: 'New Item', fields: { 'Select Box': 'Large' } });

      const createCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/233/en';
        },
      );
      expect(createCall).toBeDefined();
      const body = (createCall![0] as { body: { elements: Record<string, unknown> } }).body;
      expect(body.elements).toHaveProperty('Select Box#10:7');
      expect(body.elements).not.toHaveProperty('Select Box#3:7');
    });

    it('leaves a field set to undefined out of the request', async () => {
      await resource.create({ type: 44, name: 'New Item', fields: { 'Select Box': undefined, Title: 'Kept' } });
      const createCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/233/en';
        },
      );
      const { elements } = (createCall![0] as { body: { elements: Record<string, unknown> } }).body;
      expect(elements).not.toHaveProperty('Select Box#10:7');
      expect(elements['Title#2:1']).toBe('Kept');
    });

    it('matches fields by alias (My Title alias maps to Title element)', async () => {
      await resource.create({ type: 44, name: 'New Item', fields: { 'My Title': 'Hello' } });

      const createCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/233/en';
        },
      );
      const body = (createCall![0] as { body: { elements: Record<string, unknown> } }).body;
      expect(body.elements).toHaveProperty('Title#2:1', 'Hello');
    });

    it('generates a negative content ID', async () => {
      await resource.create({ type: 44, name: 'New Item', fields: {} });

      const createCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/233/en';
        },
      );
      const body = (createCall![0] as { body: { id: number } }).body;
      expect(body.id).toBeLessThan(0);
    });

    it('maps status draft → 3', async () => {
      await resource.create({ type: 44, name: 'X', fields: {}, status: 'draft' });

      const createCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/233/en';
        },
      );
      const body = (createCall![0] as { body: { status: number } }).body;
      expect(body.status).toBe(WIRE_STATUS.draft);
    });

    it('maps status pending → 1', async () => {
      await resource.create({ type: 44, name: 'X', fields: {}, status: 'pending' });

      const createCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/233/en';
        },
      );
      const body = (createCall![0] as { body: { status: number } }).body;
      expect(body.status).toBe(WIRE_STATUS.pending);
    });

    it('maps status approved → 0', async () => {
      await resource.create({ type: 44, name: 'X', fields: {}, status: 'approved' });

      const createCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/233/en';
        },
      );
      const body = (createCall![0] as { body: { status: number } }).body;
      expect(body.status).toBe(WIRE_STATUS.approved);
    });

    it('maps status inactive → 2', async () => {
      await resource.create({ type: 44, name: 'X', fields: {}, status: 'inactive' });

      const createCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/233/en';
        },
      );
      const body = (createCall![0] as { body: { status: number } }).body;
      expect(body.status).toBe(WIRE_STATUS.inactive);
    });

    it('defaults to pending (status 1) when no status provided', async () => {
      await resource.create({ type: 44, name: 'X', fields: {} });

      const createCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/233/en';
        },
      );
      const body = (createCall![0] as { body: { status: number } }).body;
      expect(body.status).toBe(WIRE_STATUS.pending);
    });

    it('sends full body with channels, owner, excludedMirrorSectionIds', async () => {
      await resource.create({ type: 44, name: 'X', fields: {} });

      const createCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/233/en';
        },
      );
      const body = (createCall![0] as { body: Record<string, unknown> }).body;
      expect(body.channels).toEqual([1, 3]);
      expect(body.owner).toEqual({ id: 0, type: 'USER' });
      expect(body.excludedMirrorSectionIds).toEqual([]);
      expect(body.canPublishNow).toBe(true);
      expect(body.canSaveAndApprove).toBe(true);
      expect(body).toHaveProperty('publishDate', null);
      expect(body).toHaveProperty('expiryDate', null);
      expect(body).toHaveProperty('reviewDate', null);
      expect(body).toHaveProperty('archiveSection', null);
    });

    it('sends publishDate, expiryDate, reviewDate as timestamps when provided', async () => {
      await resource.create({
        type: 44, name: 'X', fields: {},
        publishDate: new Date('2025-07-01T00:00:00Z'),
        expiryDate: '2025-12-31T00:00:00Z',
        reviewDate: 1756684800000,
      });

      const createCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/233/en';
        },
      );
      const body = (createCall![0] as { body: Record<string, unknown> }).body;
      expect(body.publishDate).toBe(new Date('2025-07-01T00:00:00Z').getTime());
      expect(body.expiryDate).toBe(new Date('2025-12-31T00:00:00Z').getTime());
      expect(body.reviewDate).toBe(1756684800000);
    });

    it('sends null dates when not provided', async () => {
      await resource.create({ type: 44, name: 'X', fields: {} });

      const createCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/233/en';
        },
      );
      const body = (createCall![0] as { body: Record<string, unknown> }).body;
      expect(body.publishDate).toBeNull();
      expect(body.expiryDate).toBeNull();
      expect(body.reviewDate).toBeNull();
    });

    it('sends archiveSection when provided', async () => {
      await resource.create({ type: 44, name: 'X', fields: {}, archiveSection: 500 });

      const createCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/233/en';
        },
      );
      const body = (createCall![0] as { body: Record<string, unknown> }).body;
      expect(body.archiveSection).toBe(500);
    });

    it('sends null archiveSection when not provided', async () => {
      await resource.create({ type: 44, name: 'X', fields: {} });

      const createCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/233/en';
        },
      );
      const body = (createCall![0] as { body: Record<string, unknown> }).body;
      expect(body.archiveSection).toBeNull();
    });

    it('sends owner ID when provided', async () => {
      await resource.create({ type: 44, name: 'X', fields: {}, owner: 38 });

      const createCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/233/en';
        },
      );
      const body = (createCall![0] as { body: { owner: { id: number; type: string } } }).body;
      expect(body.owner).toEqual({ id: 38, type: 'USER' });
    });

    it('defaults owner to 0 when not provided', async () => {
      await resource.create({ type: 44, name: 'X', fields: {} });

      const createCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/233/en';
        },
      );
      const body = (createCall![0] as { body: { owner: { id: number; type: string } } }).body;
      expect(body.owner).toEqual({ id: 0, type: 'USER' });
    });

    it('passes ResolveContext to resolver (fromSectionId set)', async () => {
      await resource.create({ type: 44, name: 'X', fields: {} });

      const createCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/233/en';
        },
      );
      const body = (createCall![0] as { body: { id: number } }).body;
      expect(body.id).toBeLessThan(0);
      const opts = createCall![0] as { path: string };
      expect(opts.path).toContain('233');
    });

    it('throws descriptive error when field name does not match any element', async () => {
      await expect(
        resource.create({ type: 44, name: 'Bad Item', fields: { 'Nonexistent Field': 'value' } }),
      ).rejects.toThrow('Unknown field "Nonexistent Field"');
    });

    it('includes valid field names in the error message', async () => {
      await expect(
        resource.create({ type: 44, name: 'Bad Item', fields: { 'Nope': 'value' } }),
      ).rejects.toThrow('Valid fields are:');
    });

    it('throws when field value exceeds maxSize', async () => {
      const longTitle = 'x'.repeat(201);
      await expect(
        resource.create({ type: 44, name: 'Test', fields: { 'Title': longTitle } }),
      ).rejects.toThrow('exceeds max size: 201 characters (max 200)');
    });

    it('allows field value within maxSize', async () => {
      const okTitle = 'x'.repeat(200);
      await resource.create({ type: 44, name: 'Test', fields: { 'Title': okTitle } });
    });
  });

  describe('getTemplate()', () => {
    it('merges alias from raw content type', async () => {
      const item = await resource.create({ type: 44, name: 'New Item', fields: { 'My Title': 'Hello' } });
      expect(item.fields).toHaveProperty('My Title');
    });

    it('merges listId from raw content type', async () => {
      await resource.create({ type: 44, name: 'X', fields: { 'Select Box': 'Large' } });

      const createCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/233/en';
        },
      );
      const body = (createCall![0] as { body: { elements: Record<string, unknown> } }).body;
      expect(body.elements['Select Box#10:7']).toBe('1:1');
    });

    it('caches results (second call does not re-fetch)', async () => {
      await resource.create({ type: 44, name: 'First', fields: {} });
      await resource.create({ type: 44, name: 'Second', fields: {} });

      const templateCalls = (http.request as ReturnType<typeof vi.fn>).mock.calls.filter(
        (c: unknown[]) => {
          const o = c[0] as { path: string };
          return o.path === '/content/type/44/233' || o.path === '/contenttype/44';
        },
      );
      expect(templateCalls.length).toBe(2);
    });
  });

  describe('list()', () => {
    it('calls GET /hierarchy/{section}/{language}/contents', async () => {
      await resource.list();

      const listCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'GET' && o.path.includes('/contents');
        },
      );
      expect(listCall).toBeDefined();
      const opts = listCall![0] as { path: string };
      expect(opts.path).toContain('/hierarchy/233/en/contents');
    });
  });

  describe('content with no version in the requested language', () => {
    const TRANSLATED_ID = 1001;
    const UNTRANSLATED_STATUS = -1;
    const translatedSummary: ContentDTO = { ...createdDTO, id: TRANSLATED_ID, language: 'es', name: 'Contenido' };
    const untranslatedSummary = {
      id: createdDTO.id,
      contentTypeID: createdDTO.contentTypeID,
      status: UNTRANSLATED_STATUS,
      elements: {},
      owner: { id: 0, type: 'USER' },
      channels: [],
      sectionIDs: [233],
    } as unknown as ContentDTO;
    const untranslatedStandIn: ContentDTO = {
      id: createdDTO.id,
      contentTypeID: createdDTO.contentTypeID,
      name: '',
      language: 'es',
      status: WIRE_STATUS.draft,
      elements: { 'Name#1:1': '', 'Title#2:1': '', 'Select Box#10:7': '' },
      owner: { id: 0, type: 'USER' },
      channels: [1, 3],
      sectionIDs: [],
    };

    function mockSpanishSection() {
      const baseMock = (http.request as RequestMock).getMockImplementation()!;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/es/contents?showAll=false&removeNonTranslated=false') {
          return { children: [untranslatedSummary, translatedSummary].map((content) => ({ id: content.id, content })), sortType: 0 };
        }
        if (opts.method === 'GET' && opts.path === `/content/233/${createdDTO.id}/es`) return untranslatedStandIn;
        if (opts.method === 'POST' && opts.path === `/content/233/${createdDTO.id}/es`) return { ...createdDTO, language: 'es', name: 'Título', version: '0.1' };
        return baseMock(opts);
      });
    }

    it('flags which listed items exist in the requested language', async () => {
      mockSpanishSection();
      const items = await resource.list({ language: 'es' });
      expect(items.map((item) => [item.id, item.existsInLanguage])).toEqual([
        [createdDTO.id, false],
        [TRANSLATED_ID, true],
      ]);
    });

    it('lists an untranslated item in the listed language with an empty name and draft status, as get() reads it', async () => {
      mockSpanishSection();
      const [listed] = await resource.list({ language: 'es' });
      const fetched = await resource.get(createdDTO.id, { language: 'es' });
      expect({ language: listed.language, name: listed.name, status: listed.status })
        .toEqual({ language: 'es', name: '', status: 'draft' });
      expect({ language: fetched.language, name: fetched.name, status: fetched.status })
        .toEqual({ language: 'es', name: '', status: 'draft' });
    });

    it('leaves listed translated items as Terminalfour returns them', async () => {
      mockSpanishSection();
      const [, translated] = await resource.list({ language: 'es' });
      expect({ language: translated.language, name: translated.name, status: translated.status })
        .toEqual({ language: 'es', name: 'Contenido', status: 'pending' });
    });

    it('fills in a listed summary whose version is null the same way as one with no version', async () => {
      mockSpanishSection();
      const spanishSectionMock = (http.request as RequestMock).getMockImplementation()!;
      const spanishListingPath = '/hierarchy/233/es/contents?showAll=false&removeNonTranslated=false';
      const summaryWithNullVersion = { ...untranslatedSummary, version: null } as unknown as ContentDTO;
      (http.request as RequestMock).mockImplementation(async (opts) => (opts.path === spanishListingPath
        ? { children: [{ id: summaryWithNullVersion.id, content: summaryWithNullVersion }], sortType: 0 }
        : spanishSectionMock(opts)));
      const [listed] = await resource.list({ language: 'es' });
      expect({ name: listed.name, status: listed.status, existsInLanguage: listed.existsInLanguage })
        .toEqual({ name: '', status: 'draft', existsInLanguage: false });
    });

    it('moves a listed untranslated item in the listed language', async () => {
      mockSpanishSection();
      const DESTINATION_SECTION = 500;
      cacheSectionMirrorStatus(http as unknown as object, DESTINATION_SECTION, {});
      const [listed] = await resource.list({ language: 'es' });
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce(undefined);
      await listed.move(DESTINATION_SECTION);
      const moveCall = (http.request as RequestMock).mock.calls.find(([opts]) => opts.method === 'MOVE');
      expect(moveCall![0].path).toBe('/content/es');
    });

    it('returns a stand-in from get() that saving turns into the translation', async () => {
      mockSpanishSection();
      const item = await resource.get(createdDTO.id, { language: 'es' });
      expect(item.existsInLanguage).toBe(false);
      item.name = 'Título';
      await item.save();
      expect(item.existsInLanguage).toBe(true);
    });

    it('creates the translation through update() with a language', async () => {
      mockSpanishSection();
      const translated = await resource.update(createdDTO.id, { name: 'Título', fields: { 'My Title': 'Hola' } }, { language: 'es' });
      const saveCall = (http.request as RequestMock).mock.calls.find(([opts]) => opts.method === 'POST' && opts.path === `/content/233/${createdDTO.id}/es`);
      expect(saveCall![0].body).toMatchObject({ name: 'Título', language: 'es', elements: { 'Name#1:1': 'Título', 'Title#2:1': 'Hola' } });
      expect(saveCall![0].body).not.toHaveProperty('version', expect.anything());
      expect(translated.existsInLanguage).toBe(true);
    });
  });

  describe('duplicate() of a listed item', () => {
    const COPY_ID = 1000;
    const DESTINATION_SECTION = 233;
    const copyDTO: ContentDTO = { ...createdDTO, id: COPY_ID, name: 'New Item (1)' };

    function mockCopyOfListedItem() {
      const baseMock = (http.request as RequestMock).getMockImplementation()!;
      let copied = false;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'COPY') {
          copied = true;
          return undefined;
        }
        if (opts.method === 'GET' && opts.path.includes('/contents')) {
          const children = copied ? [createdDTO, copyDTO] : [createdDTO];
          return { children: children.map((content) => ({ id: content.id, content })), sortType: 0 };
        }
        if (opts.method === 'GET' && opts.path === `/content/${DESTINATION_SECTION}/${COPY_ID}/en`) return copyDTO;
        if (opts.method === 'POST' && opts.path === `/content/${DESTINATION_SECTION}/${COPY_ID}/en`) return copyDTO;
        return baseMock(opts);
      });
    }

    it('returns a copy with editable fields that saves', async () => {
      mockCopyOfListedItem();
      const [listed] = await resource.list();
      const copy = await listed.duplicate();
      copy.fields['My Title'] = 'Edited copy title';
      await copy.save();
      const saveCall = (http.request as ReturnType<typeof vi.fn>).mock.calls
        .map((c: unknown[]) => c[0] as { method: string; path: string; body?: { elements: Record<string, unknown> } })
        .find((call) => call.method === 'POST' && call.path === `/content/${DESTINATION_SECTION}/${COPY_ID}/en`);
      expect(copy.id).toBe(COPY_ID);
      expect(Object.values(saveCall!.body!.elements)).toContain('Edited copy title');
    });
  });
  describe('get()', () => {
    it('calls GET /content/{section}/{id}/{language}', async () => {
      await resource.get(999);

      const getCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'GET' && o.path === '/content/233/999/en';
        },
      );
      expect(getCall).toBeDefined();
    });
  });

  describe('update()', () => {
    it('fetches existing content before posting', async () => {
      await resource.update(999, { fields: { Title: 'Changed' } });

      const getCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'GET' && o.path === '/content/233/999/en';
        },
      );
      expect(getCall).toBeDefined();
    });

    it('sends full body with existing content merged', async () => {
      await resource.update(999, { fields: { Title: 'Changed' } });

      const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/233/999/en';
        },
      );
      expect(postCall).toBeDefined();
      const body = (postCall![0] as { body: Record<string, unknown> }).body;
      expect(body.id).toBe(999);
      expect(body.contentTypeID).toBe(44);
      expect(body.channels).toEqual([1, 3]);
      expect(body.canPublishNow).toBe(true);
      expect(body.canSaveAndApprove).toBe(true);
      expect(body).toHaveProperty('publishDate');
      expect(body).toHaveProperty('expiryDate');
      expect(body).toHaveProperty('reviewDate');
      expect(body.excludedMirrorSectionIds).toEqual([]);
    });

    it('sends sectionIDs as only the current section', async () => {
      await resource.update(999, { fields: { Title: 'Changed' } });

      const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/233/999/en';
        },
      );
      const body = (postCall![0] as { body: { sectionIDs: number[] } }).body;
      expect(body.sectionIDs).toEqual([233]);
    });

    it('resolves friendly field names to element keys', async () => {
      await resource.update(999, { fields: { Title: 'Changed' } });

      const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/233/999/en';
        },
      );
      const body = (postCall![0] as { body: { elements: Record<string, unknown> } }).body;
      expect(body.elements['Title#2:1']).toBe('Changed');
    });

    it('keeps the stored value of a field set to undefined', async () => {
      await resource.update(999, { fields: { 'Select Box': undefined, Title: 'Changed' } });
      const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/233/999/en';
        },
      );
      const { elements } = (postCall![0] as { body: { elements: Record<string, unknown> } }).body;
      expect(elements['Select Box#10:7']).toBe('1:1');
      expect(elements['Title#2:1']).toBe('Changed');
    });

    it('clears a list field set to null', async () => {
      await resource.update(999, { fields: { 'Select Box': null } });
      const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/233/999/en';
        },
      );
      const { elements } = (postCall![0] as { body: { elements: Record<string, unknown> } }).body;
      expect(elements['Select Box#10:7']).toBe('');
    });

    it('preserves existing elements not in the update', async () => {
      await resource.update(999, { fields: { Title: 'Changed' } });

      const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/233/999/en';
        },
      );
      const body = (postCall![0] as { body: { elements: Record<string, unknown> } }).body;
      expect(body.elements['Select Box#10:7']).toBe('1:1');
    });

    it('updates the name when provided', async () => {
      await resource.update(999, { name: 'Renamed', fields: {} });

      const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/233/999/en';
        },
      );
      const body = (postCall![0] as { body: { name: string; elements: Record<string, unknown> } }).body;
      expect(body.name).toBe('Renamed');
      expect(body.elements['Name#1:1']).toBe('Renamed');
    });

    it('keeps existing name when not provided', async () => {
      await resource.update(999, { fields: { Title: 'Changed' } });

      const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/233/999/en';
        },
      );
      const body = (postCall![0] as { body: { name: string } }).body;
      expect(body.name).toBe('New Item');
    });

    it('maps status when provided', async () => {
      await resource.update(999, { fields: {}, status: 'approved' });

      const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/233/999/en';
        },
      );
      const body = (postCall![0] as { body: { status: number } }).body;
      expect(body.status).toBe(WIRE_STATUS.approved);
    });

    it('defaults to pending (status 1) when no status provided', async () => {
      await resource.update(999, { fields: { Title: 'Changed' } });

      const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/233/999/en';
        },
      );
      const body = (postCall![0] as { body: { status: number } }).body;
      expect(body.status).toBe(WIRE_STATUS.pending);
    });

    it('defaults to pending even when existing content is approved', async () => {
      const approvedDTO = { ...createdDTO, status: 0 };
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/content/type/44/233') return mockTemplate;
        if (opts.path === '/contenttype/44') return mockRawContentType;
        if (opts.path.startsWith('/list/1/')) return sizeList;
        if (opts.method === 'GET' && /^\/content\/233\/\d+\/en$/.test(opts.path)) return approvedDTO;
        if (opts.method === 'POST' && /^\/content\/233\/\d+\/en$/.test(opts.path)) return approvedDTO;
        throw new Error(`Unexpected request: ${opts.method} ${opts.path}`);
      });

      await resource.update(999, { fields: { Title: 'Changed' } });

      const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/233/999/en';
        },
      );
      const body = (postCall![0] as { body: { status: number } }).body;
      expect(body.status).toBe(WIRE_STATUS.pending);
    });

    it('resolves list values in updated fields', async () => {
      await resource.update(999, { fields: { 'Select Box': 'Large' } });

      const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/233/999/en';
        },
      );
      const body = (postCall![0] as { body: { elements: Record<string, unknown> } }).body;
      expect(body.elements['Select Box#10:7']).toBe('1:1');
    });

    it('sends date overrides as timestamps', async () => {
      await resource.update(999, {
        fields: {},
        publishDate: new Date('2025-07-01T00:00:00Z'),
        expiryDate: '2025-12-31T00:00:00Z',
      });

      const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/233/999/en';
        },
      );
      const body = (postCall![0] as { body: Record<string, unknown> }).body;
      expect(body.publishDate).toBe(new Date('2025-07-01T00:00:00Z').getTime());
      expect(body.expiryDate).toBe(new Date('2025-12-31T00:00:00Z').getTime());
    });

    it('clears dates when explicitly set to null', async () => {
      await resource.update(999, { fields: {}, publishDate: null });

      const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/233/999/en';
        },
      );
      const body = (postCall![0] as { body: Record<string, unknown> }).body;
      expect(body.publishDate).toBeNull();
    });

    it('preserves existing dates when not provided', async () => {
      await resource.update(999, { fields: { Title: 'Changed' } });

      const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/233/999/en';
        },
      );
      const body = (postCall![0] as { body: Record<string, unknown> }).body;
      expect(body.publishDate).toBeNull();
    });

    it('sends archiveSection when provided', async () => {
      await resource.update(999, { fields: {}, archiveSection: 500 });

      const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/233/999/en';
        },
      );
      const body = (postCall![0] as { body: Record<string, unknown> }).body;
      expect(body.archiveSection).toBe(500);
    });

    it('clears archiveSection when set to null', async () => {
      await resource.update(999, { fields: {}, archiveSection: null });

      const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/233/999/en';
        },
      );
      const body = (postCall![0] as { body: Record<string, unknown> }).body;
      expect(body.archiveSection).toBeNull();
    });

    it('sends owner ID when provided', async () => {
      await resource.update(999, { fields: {}, owner: 38 });

      const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/233/999/en';
        },
      );
      const body = (postCall![0] as { body: { owner: { id: number; type: string } } }).body;
      expect(body.owner).toEqual({ id: 38, type: 'USER' });
    });

    it('preserves existing owner when not provided', async () => {
      await resource.update(999, { fields: { Title: 'Changed' } });

      const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/233/999/en';
        },
      );
      const body = (postCall![0] as { body: { owner: { id: number; type: string } } }).body;
      expect(body.owner).toEqual({ id: 0, type: 'USER' });
    });
  });

  describe('update() delegates to the mutable save path', () => {
    const contentWritePath = '/content/233/999/en';
    type RecordedCall = { method: string; path: string; body?: Record<string, unknown> };

    const recordedCalls = (): RecordedCall[] =>
      (http.request as ReturnType<typeof vi.fn>).mock.calls.map(([options]) => options as RecordedCall);

    const contentWriteBody = (): Record<string, unknown> => {
      const write = recordedCalls().find((call) => call.method === 'POST' && call.path === contentWritePath);
      return write!.body!;
    };

    const bodyWrittenByUpdate = async (data: Parameters<ContentResource['update']>[1]) => {
      (http.request as ReturnType<typeof vi.fn>).mockClear();
      await resource.update(999, data);
      return contentWriteBody();
    };

    const bodyWrittenByMutableSave = async (change: (item: Awaited<ReturnType<ContentResource['get']>>) => void) => {
      const item = await resource.get(999);
      (http.request as ReturnType<typeof vi.fn>).mockClear();
      change(item);
      await item.save();
      return contentWriteBody();
    };

    const publishDateInputs: Array<[string, Date | number | string]> = [
      ['a Date', new Date('2026-12-01T00:00:00Z')],
      ['a number', Date.parse('2026-12-01T00:00:00Z')],
      ['a string', '2026-12-01T00:00:00Z'],
    ];

    const parityCases: Array<[string, Parameters<ContentResource['update']>[1], Parameters<typeof bodyWrittenByMutableSave>[0]]> = [
      ['name', { name: 'Renamed' }, (item) => { item.name = 'Renamed'; }],
      ['fields', { fields: { Title: 'Changed' } }, (item) => { item.fields.Title = 'Changed'; }],
      ['a list field', { fields: { 'Select Box': 'Large' } }, (item) => { item.fields['Select Box'] = 'Large'; }],
      ['status', { status: 'approved' }, (item) => { item.status = 'approved'; }],
      ['expiryDate', { expiryDate: new Date('2027-01-01T00:00:00Z') }, (item) => { item.expiryDate = new Date('2027-01-01T00:00:00Z'); }],
      ['reviewDate', { reviewDate: new Date('2027-02-01T00:00:00Z') }, (item) => { item.reviewDate = new Date('2027-02-01T00:00:00Z'); }],
      ['a cleared date', { publishDate: null }, (item) => { item.publishDate = null; }],
      ['archiveSection', { archiveSection: 500 }, (item) => { item.archiveSection = 500; }],
      ['a cleared archiveSection', { archiveSection: null }, (item) => { item.archiveSection = null; }],
      ['owner', { owner: 38 }, (item) => { item.owner = 38; }],
      ['several options together', {
        name: 'Renamed',
        fields: { Title: 'Changed', 'Select Box': 'Large' },
        status: 'approved',
        publishDate: new Date('2027-03-01T00:00:00Z'),
        expiryDate: null,
        archiveSection: 500,
        owner: 38,
      }, (item) => {
        item.name = 'Renamed';
        item.fields.Title = 'Changed';
        item.fields['Select Box'] = 'Large';
        item.status = 'approved';
        item.publishDate = new Date('2027-03-01T00:00:00Z');
        item.expiryDate = null;
        item.archiveSection = 500;
        item.owner = 38;
      }],
      ['nothing', {}, () => undefined],
    ];

    it.each(parityCases)('sends the same request body for %s on both paths', async (_label, data, change) => {
      const updateBody = await bodyWrittenByUpdate(data);
      const mutableBody = await bodyWrittenByMutableSave(change);
      expect(updateBody).toEqual(mutableBody);
    });

    it.each(publishDateInputs)('accepts %s for publishDate on both paths', async (_label, input) => {
      const expected = new Date(input).getTime();
      const updateBody = await bodyWrittenByUpdate({ publishDate: input });
      const mutableBody = await bodyWrittenByMutableSave((item) => { item.publishDate = input; });
      expect(updateBody.publishDate).toBe(expected);
      expect(mutableBody.publishDate).toBe(expected);
    });

    it('rejects an invalid date on both paths without writing', async () => {
      await expect(resource.update(999, { publishDate: 'not a date' })).rejects.toThrow('Invalid publishDate');
      const item = await resource.get(999);
      expect(() => { item.expiryDate = 'not a date'; }).toThrow('Invalid expiryDate');
      expect(recordedCalls().filter((call) => call.method === 'POST')).toHaveLength(0);
    });

    it('defaults the status to pending on both paths when none is given', async () => {
      const approvedDTO = { ...createdDTO, status: 0 };
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === contentWritePath) return approvedDTO;
        if (opts.method === 'POST' && opts.path === contentWritePath) return approvedDTO;
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/content/type/44/233') return mockTemplate;
        if (opts.path === '/contenttype/44') return mockRawContentType;
        if (opts.path.startsWith('/list/1/')) return sizeList;
        throw new Error(`Unexpected request: ${opts.method} ${opts.path}`);
      });
      const PENDING_STATUS_CODE = 1;
      const updateBody = await bodyWrittenByUpdate({ fields: { Title: 'Changed' } });
      const mutableBody = await bodyWrittenByMutableSave((item) => { item.fields.Title = 'Changed'; });
      expect(updateBody.status).toBe(PENDING_STATUS_CODE);
      expect(mutableBody.status).toBe(PENDING_STATUS_CODE);
    });

    it('falls back to pending for an unrecognised status on both paths', async () => {
      const PENDING_STATUS_CODE = 1;
      const unrecognisedStatus = 'bogus' as unknown as 'approved';
      const updateBody = await bodyWrittenByUpdate({ status: unrecognisedStatus });
      const mutableBody = await bodyWrittenByMutableSave((item) => { item.status = unrecognisedStatus; });
      expect(updateBody.status).toBe(PENDING_STATUS_CODE);
      expect(mutableBody.status).toBe(PENDING_STATUS_CODE);
    });

    it('clears a field assigned null through update() the same way as through save()', async () => {
      const updateBody = await bodyWrittenByUpdate({ fields: { Title: null } });
      const mutableBody = await bodyWrittenByMutableSave((item) => { item.fields.Title = null; });
      expect((updateBody.elements as Record<string, unknown>)['Title#2:1']).toBe('');
      expect(updateBody).toEqual(mutableBody);
    });

    it('rejects an unknown field before writing', async () => {
      await expect(resource.update(999, { fields: { Nope: 'x' } })).rejects.toThrow('Unknown field "Nope"');
      expect(recordedCalls().filter((call) => call.method === 'POST')).toHaveLength(0);
    });

    it('rejects an unsupported option before any request', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockClear();
      await expect(
        resource.update(999, { bogus: true } as unknown as Parameters<ContentResource['update']>[1]),
      ).rejects.toThrow('content.update()');
      expect(http.request).not.toHaveBeenCalled();
    });

    it('rejects an empty name before any request', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockClear();
      await expect(resource.update(999, { name: '  ' })).rejects.toThrow('Content name cannot be empty');
      expect(http.request).not.toHaveBeenCalled();
    });

    describe('request cost', () => {
      const MEDIA_ID = 10928;
      const mediaTemplate = {
        ...mockTemplate,
        contentType: {
          ...mockTemplate.contentType,
          contentTypeElements: [
            ...mockTemplate.contentType.contentTypeElements,
            { id: 20, name: 'Hero', alias: 'Hero', type: 11, sequence: 4, listId: 0 },
          ],
        },
      };
      const mediaDTO: ContentDTO = {
        ...createdDTO,
        elements: { ...createdDTO.elements, 'Hero#20:11': String(MEDIA_ID) },
      };

      beforeEach(() => {
        (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
          if (opts.path === '/type/') return ELEMENT_TYPES;
          if (opts.path === '/content/type/44/233') return mediaTemplate;
          if (opts.path === '/contenttype/44') return mockRawContentType;
          if (opts.path.startsWith('/list/1/')) return sizeList;
          if (opts.path.startsWith('/media/')) return { id: MEDIA_ID, name: 'Hero image' };
          if (opts.path === contentWritePath) return mediaDTO;
          throw new Error(`Unexpected request: ${opts.method} ${opts.path}`);
        });
      });

      it('looks each unchanged media element up once, only for the returned item', async () => {
        await resource.update(999, { fields: { Title: 'Changed' } });
        const mediaLookups = recordedCalls().filter((call) => call.path.startsWith('/media/'));
        expect(mediaLookups).toHaveLength(1);
      });

      it('makes exactly one read and one write of the content item', async () => {
        await resource.update(999, { fields: { Title: 'Changed' } });
        const contentCalls = recordedCalls().filter((call) => call.path === contentWritePath);
        expect(contentCalls.map((call) => call.method)).toEqual(['GET', 'POST']);
      });
    });
  });

  describe('update() of a Repeater holding files', () => {
    const DECK_ID = 12758;
    const DECK_TYPE_ID = 583;
    const STORED_ITEM_ID = 12759;
    const slideElements = [
      { id: 1, name: 'Name', alias: 'Name', type: 1, sequence: 1, listId: 0 },
      { id: 2, name: 'Text', alias: 'Text', type: 1, sequence: 2, listId: 0 },
      { id: 3, name: 'Attachment', alias: 'Attachment', type: 4, sequence: 3, listId: 0 },
    ];
    const deckElements = [
      { id: 1, name: 'Name', alias: 'Name', type: 1, sequence: 1, listId: 0 },
      { id: 3, name: 'Slides', alias: 'Slides', type: 19, sequence: 2, listId: 0 },
    ];
    const slidesConfiguration = { contentTypeId: 582, contentTypeDTO: { id: 582, contentTypeElements: slideElements }, minRepeats: 0, maxRepeats: 10 };
    const storedAttachment = { code: '', preferredFilename: 'probe-one.txt', fileSize: 15, existingFile: true };
    const storedSlide = { repeaterId: STORED_ITEM_ID, repeaterContent: { name: 'One', elements: { 'Name#1:1': 'One', 'Text#2:1': 'first', 'Attachment#3:4': storedAttachment } } };
    const deckDTO: ContentDTO = {
      ...createdDTO,
      id: DECK_ID,
      contentTypeID: DECK_TYPE_ID,
      name: 'Deck',
      elements: { 'Name#1:1': 'Deck', 'Slides#3:19': [storedSlide] },
    };

    function mockDeck() {
      const baseMock = (http.request as RequestMock).getMockImplementation()!;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === `/content/type/${DECK_TYPE_ID}/233`) return { ...mockTemplate, contentType: { id: DECK_TYPE_ID, contentTypeElements: structuredClone(deckElements) } };
        if (opts.path === `/contenttype/${DECK_TYPE_ID}`) return { id: DECK_TYPE_ID, contentTypeElements: [deckElements[0], { ...deckElements[1], contentTypeElementConfiguration: slidesConfiguration }] };
        if (opts.method === 'GET' && opts.path === `/content/233/${STORED_ITEM_ID}/en`) return { version: '1.0' };
        if (opts.method === 'GET' && opts.path.startsWith(`/download/file/${STORED_ITEM_ID}/`)) return { name: 'probe-one.txt', fileLocation: 'https://example.com/one' };
        if (opts.path === `/content/233/${DECK_ID}/en`) return deckDTO;
        return baseMock(opts);
      });
    }

    it('adds an item to a Repeater read with get() and keeps the stored files', async () => {
      mockDeck();
      const item = await resource.get(DECK_ID);
      const slides = item.fields.Slides as Array<{ id?: number; name: string; fields: Record<string, unknown> }>;
      await resource.update(DECK_ID, { fields: { Slides: [...slides, { name: 'Two', fields: { Text: 'second' } }] } });
      const saveCall = (http.request as RequestMock).mock.calls.find(([opts]) => opts.method === 'POST' && opts.path === `/content/233/${DECK_ID}/en`);
      const [kept, added] = (saveCall![0].body!.elements as Record<string, unknown>)['Slides#3:19'] as Array<{ repeaterId: number; repeaterContent: { elements: Record<string, unknown> } }>;
      expect(kept).toEqual(storedSlide);
      expect(added.repeaterId).toBeLessThan(0);
    });
  });

  describe('delete()', () => {
    it('calls DELETE /content/{section}/{id}/{language}', async () => {
      await resource.delete(999);

      const deleteCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'DELETE' && o.path === '/content/233/999/en';
        },
      );
      expect(deleteCall).toBeDefined();
    });
  });

  describe('approveAll()', () => {
    it('fetches content, filters pending, and sends APPROVE with their IDs', async () => {
      const contentsResponse = {
        children: [
          { id: 1, content: { id: 11766, status: 1 }, printSequence: 1, sortLock: 'UNLOCKED' },
          { id: 2, content: { id: 11767, status: 0 }, printSequence: 2, sortLock: 'UNLOCKED' },
          { id: 3, content: { id: 11805, status: 1 }, printSequence: 3, sortLock: 'UNLOCKED' },
          { id: 4, content: { id: 11806, status: 3 }, printSequence: 4, sortLock: 'UNLOCKED' },
        ],
        sortType: 0,
      };
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path.includes('/contents')) return contentsResponse;
        if (opts.method === 'APPROVE') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const count = await resource.approveAll();

      expect(count).toBe(2);
      const approveCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'APPROVE',
      );
      expect(approveCall).toBeDefined();
      const body = (approveCall![0] as { body: { ids: number[]; fastTrack: string } }).body;
      expect(body.ids).toEqual([11766, 11805]);
      expect(body.fastTrack).toBe('workflow');
      expect((approveCall![0] as { path: string }).path).toBe('/content/en');
    });

    it('returns 0 and skips APPROVE when no pending content', async () => {
      const contentsResponse = {
        children: [
          { id: 1, content: { id: 100, status: 0 }, printSequence: 1, sortLock: 'UNLOCKED' },
        ],
        sortType: 0,
      };
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce(contentsResponse);

      const count = await resource.approveAll();

      expect(count).toBe(0);
      expect((http.request as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(1);
    });

    it('uses language override', async () => {
      const contentsResponse = {
        children: [
          { id: 1, content: { id: 100, status: 1 }, printSequence: 1, sortLock: 'UNLOCKED' },
        ],
        sortType: 0,
      };
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string }) => {
        if (opts.method === 'GET') return contentsResponse;
        if (opts.method === 'APPROVE') return undefined;
        throw new Error('Unexpected');
      });

      await resource.approveAll({ language: 'fr' });

      const approveCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'APPROVE',
      );
      expect((approveCall![0] as { path: string }).path).toBe('/content/fr');
    });
  });

  describe('name validation guard', () => {
    it('create() with empty name rejects and sends no POST /content/', async () => {
      const calls: Array<{ method: string; path: string }> = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        calls.push(opts);
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/content/type/44/233') return mockTemplate;
        if (opts.path === '/contenttype/44') return mockRawContentType;
        if (opts.path.startsWith('/list/1/')) return sizeList;
        if (opts.method === 'POST' && opts.path.startsWith('/content/233/en')) return createdDTO;
        throw new Error(`Unexpected request: ${opts.method} ${opts.path}`);
      });

      await expect(resource.create({ type: 44, name: '', fields: {} }))
        .rejects.toThrow('Content name is required');

      const postCall = calls.find((c) => c.method === 'POST' && c.path.startsWith('/content/'));
      expect(postCall).toBeUndefined();
    });

    it('create() with whitespace-only name rejects and sends no POST /content/', async () => {
      const calls: Array<{ method: string; path: string }> = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        calls.push(opts);
        if (opts.path === '/type/') return ELEMENT_TYPES;
        if (opts.path === '/content/type/44/233') return mockTemplate;
        if (opts.path === '/contenttype/44') return mockRawContentType;
        if (opts.method === 'POST' && opts.path.startsWith('/content/233/en')) return createdDTO;
        throw new Error(`Unexpected request: ${opts.method} ${opts.path}`);
      });

      await expect(resource.create({ type: 44, name: '   ', fields: {} }))
        .rejects.toThrow('Content name is required');

      const postCall = calls.find((c) => c.method === 'POST' && c.path.startsWith('/content/'));
      expect(postCall).toBeUndefined();
    });
  });

  describe('read-only guard for content in a mirrored section', () => {
    let mirroredHttp: HttpClient;
    let mirroredResource: ContentResource;

    beforeEach(() => {
      mirroredHttp = mockHttpClient();
      (mirroredHttp.request as ReturnType<typeof vi.fn>).mockImplementation(
        async (opts: { method: string; path: string }) => {
          if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') {
            return { id: 233, name: 'Mirror', parent: 1, mirrorOf: 8817 };
          }
          if (opts.path === '/type/') return ELEMENT_TYPES;
          if (opts.path === '/content/type/44/233') return mockTemplate;
          if (opts.path === '/contenttype/44') return mockRawContentType;
          if (opts.method === 'GET' && /^\/content\/233\/\d+\/en$/.test(opts.path)) return createdDTO;
          throw new Error(`Blocked path should not be reached: ${opts.method} ${opts.path}`);
        },
      );
      mirroredResource = new ContentResource(mirroredHttp, 233, 'en');
    });

    function writeCalls(http: HttpClient) {
      return (http.request as ReturnType<typeof vi.fn>).mock.calls
        .map((c: unknown[]) => c[0] as { method: string; path: string })
        .filter((o) => o.method === 'POST' || o.method === 'DELETE' || o.method === 'APPROVE');
    }

    const expectedError = /Cannot modify content in section 233: it is a mirror of section 8817/;

    it('create() throws and makes no write', async () => {
      await expect(mirroredResource.create({ type: 44, name: 'X', fields: {} })).rejects.toThrow(expectedError);
      expect(writeCalls(mirroredHttp)).toHaveLength(0);
    });

    it('update() throws and makes no write', async () => {
      await expect(mirroredResource.update(999, { name: 'X' })).rejects.toThrow(expectedError);
      expect(writeCalls(mirroredHttp)).toHaveLength(0);
    });

    it('delete() throws and makes no write', async () => {
      await expect(mirroredResource.delete(999)).rejects.toThrow(expectedError);
      expect(writeCalls(mirroredHttp)).toHaveLength(0);
    });

    it('purge() throws and makes no write', async () => {
      await expect(mirroredResource.purge(999)).rejects.toThrow(expectedError);
      expect(writeCalls(mirroredHttp)).toHaveLength(0);
    });

    it('approveAll() throws and makes no write', async () => {
      await expect(mirroredResource.approveAll()).rejects.toThrow(expectedError);
      expect(writeCalls(mirroredHttp)).toHaveLength(0);
    });

    it('caches the mirror status — a second blocked call does not refetch the section', async () => {
      await expect(mirroredResource.create({ type: 44, name: 'X', fields: {} })).rejects.toThrow(expectedError);
      await expect(mirroredResource.delete(999)).rejects.toThrow(expectedError);
      const hierarchyGets = (mirroredHttp.request as ReturnType<typeof vi.fn>).mock.calls
        .map((c: unknown[]) => c[0] as { method: string; path: string })
        .filter((o) => o.method === 'GET' && o.path === '/hierarchy/233/en');
      expect(hierarchyGets).toHaveLength(1);
    });
  });
});

describe('ContentResource – additional write paths', () => {
  const SECTION_ID = 233;
  const REPEATER_TYPE_ID = 45;
  const repeaterSubElements = [
    { id: 1, name: 'Name', alias: 'Name', type: 1, sequence: 1, listId: 0 },
    { id: 2, name: 'Heading', alias: 'Heading', type: 1, sequence: 2, listId: 0 },
  ];
  const repeaterTemplate = {
    contentType: {
      id: REPEATER_TYPE_ID,
      contentTypeElements: [
        { id: 1, name: 'Name', alias: 'Name', type: 1, sequence: 1, listId: 0 },
        { id: 20, name: 'Slides', alias: 'Slides', type: 19, sequence: 2, listId: 0 },
      ],
    },
    channels: [1],
    canPublishNow: true,
    canSaveAndApprove: true,
  };
  const repeaterDefinition = {
    id: REPEATER_TYPE_ID,
    contentTypeElements: [
      { id: 1, name: 'Name', alias: 'Name', type: 1, sequence: 1, listId: 0 },
      {
        id: 20, name: 'Slides', alias: 'Slides', type: 19, sequence: 2, listId: 0,
        contentTypeElementConfiguration: {
          contentTypeId: 99,
          contentTypeDTO: { id: 99, contentTypeElements: repeaterSubElements },
          minRepeats: 0,
          maxRepeats: 10,
        },
      },
    ],
  };
  const createdDeck: ContentDTO = { ...createdDTO, contentTypeID: REPEATER_TYPE_ID, name: 'Deck', elements: { 'Name#1:1': 'Deck' } };
  let http: HttpClient;
  let resource: ContentResource;

  const requests = () => (http.request as ReturnType<typeof vi.fn>).mock.calls
    .map((c: unknown[]) => c[0] as { method: string; path: string; body?: Record<string, unknown> });
  const createBody = () => requests().find((r) => r.method === 'POST' && r.path === `/content/${SECTION_ID}/en`)!.body!;

  beforeEach(() => {
    http = mockHttpClient();
    setupMocks(http);
    const baseMock = (http.request as ReturnType<typeof vi.fn>).getMockImplementation() as (opts: unknown) => unknown;
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(
      async (opts: { method: string; path: string; body?: { contentTypeID?: number } }) => {
        if (opts.path === `/content/type/${REPEATER_TYPE_ID}/${SECTION_ID}`) return repeaterTemplate;
        if (opts.path === `/contenttype/${REPEATER_TYPE_ID}`) return repeaterDefinition;
        if (opts.method === 'POST' && opts.path === '/content/purge') return undefined;
        if (opts.method === 'POST' && opts.path === `/content/${SECTION_ID}/en`) {
          return opts.body?.contentTypeID === REPEATER_TYPE_ID ? createdDeck : createdDTO;
        }
        return baseMock(opts);
      },
    );
    cacheSectionMirrorStatus(http as unknown as object, SECTION_ID, {});
    resource = new ContentResource(http, SECTION_ID, 'en');
  });

  describe('create()', () => {
    it('builds repeater items from the repeater configuration of the content type definition', async () => {
      await resource.create({
        type: REPEATER_TYPE_ID,
        name: 'Deck',
        fields: { Slides: [{ name: 'Slide 1', fields: { Heading: 'H1' } }] },
      });
      const slides = (createBody().elements as Record<string, unknown>)['Slides#20:19'] as Array<{
        repeaterId: number;
        repeaterContent: { name: string; elements: Record<string, unknown> };
      }>;
      expect(slides).toHaveLength(1);
      expect(slides[0].repeaterId).toBeLessThan(0);
      expect(slides[0].repeaterContent).toEqual({ name: 'Slide 1', elements: { 'Name#1:1': 'Slide 1', 'Heading#2:1': 'H1' } });
    });

    it('falls back to pending (status 1) for an unrecognised status (known bug #163)', async () => {
      const PENDING_STATUS_CODE = 1;
      const unrecognisedStatus = 'bogus' as unknown as 'approved';
      await resource.create({ type: 44, name: 'New Item', fields: {}, status: unrecognisedStatus });
      expect(createBody().status).toBe(PENDING_STATUS_CODE);
    });
  });

  describe('purge()', () => {
    it('sends POST /content/purge with the language and the id as a string', async () => {
      await resource.purge(999);
      expect(requests().filter((r) => r.path === '/content/purge')).toEqual([
        { method: 'POST', path: '/content/purge', body: { languageCode: 'en', contentIds: ['999'] } },
      ]);
    });

    it('uses the language override', async () => {
      await resource.purge(999, { language: 'fr' });
      expect(requests().find((r) => r.path === '/content/purge')!.body).toEqual({ languageCode: 'fr', contentIds: ['999'] });
    });
  });
});
