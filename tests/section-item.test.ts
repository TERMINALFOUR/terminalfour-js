import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SectionItem } from '../src/models/section-item.js';
import { HttpClient } from '../src/http-client.js';
import { invalidateAllCaches } from '../src/utils.js';
import { ELEMENT_TYPES, RecordedCall, rejectionOf } from './helpers.js';
import type { ApiSectionDTO } from '../src/types.js';

function mockHttpClient() {
  return { request: vi.fn() } as unknown as HttpClient;
}

/**
 * Finds the `PUT /hierarchy/...` section-write call among the mocked requests.
 * `save()` first fetches `GET /validationrule/section` (issue #49), so the PUT
 * is no longer guaranteed to be the first call — locate it by predicate.
 */
function findPut(http: HttpClient): { method: string; path: string; body: Record<string, any> } {
  const calls = (http.request as ReturnType<typeof vi.fn>).mock.calls;
  const put = calls.map((c) => c[0]).find((o) => o.method === 'PUT' && String(o.path).startsWith('/hierarchy/'));
  if (!put) throw new Error('No PUT /hierarchy request was made');
  return put;
}

beforeEach(() => {
  invalidateAllCaches();
});

const rawSection: ApiSectionDTO = {
  id: 233,
  name: 'Home',
  parent: 100,
  show: true,
  status: 0,
  channels: [{ id: 1, pageLayout: 5, inheritedPageLayout: 0 }],
};

describe('SectionItem', () => {
  it('sets properties from raw API data', () => {
    const http = mockHttpClient();
    const item = new SectionItem(rawSection, http, 'en');

    expect(item.id).toBe(233);
    expect(item.parentId).toBe(100);
    expect(item.name).toBe('Home');
    expect(item.show).toBe(true);
    expect(item.status).toBe('approved');
  });

  it('maps status codes to friendly strings', () => {
    const http = mockHttpClient();

    expect(new SectionItem({ ...rawSection, status: 0 }, http, 'en').status).toBe('approved');
    expect(new SectionItem({ ...rawSection, status: 1 }, http, 'en').status).toBe('pending');
    expect(new SectionItem({ ...rawSection, status: 2 }, http, 'en').status).toBe('inactive');
  });

  it('mirrorOf and mirrorOfPath are null for a non-mirror section', () => {
    const http = mockHttpClient();
    const item = new SectionItem(rawSection, http, 'en');
    expect(item.mirrorOf).toBeNull();
    expect(item.mirrorOfPath).toBeNull();
  });

  it('exposes mirrorOf and decoded mirrorOfPath for a mirror section', () => {
    const http = mockHttpClient();
    const item = new SectionItem(
      {
        ...rawSection,
        id: 8820,
        mirrorOf: 8817,
        sourceOfMirror: false,
        mirrorOfPath: 'Home &raquo; samplesite.terminalfour.com &raquo; Doc Example',
      },
      http,
      'en',
    );
    expect(item.mirrorOf).toBe(8817);
    expect(item.mirrorOfPath).toBe('Home \u00BB samplesite.terminalfour.com \u00BB Doc Example');
  });

  it('decodes &raquo; separators and trims the breadcrumb path', () => {
    const http = mockHttpClient();
    const item = new SectionItem(
      { ...rawSection, path: ' Home &raquo; Sample Site &raquo; About ' },
      http,
      'en',
    );
    expect(item.path).toBe('Home \u00BB Sample Site \u00BB About');
  });

  it('converts a lastModified timestamp to a Date', () => {
    const LAST_MODIFIED_MS = 1_700_000_000_000;
    const http = mockHttpClient();
    const item = new SectionItem({ ...rawSection, lastModified: LAST_MODIFIED_MS }, http, 'en');
    expect(item.lastModified).toEqual(new Date(LAST_MODIFIED_MS));
  });

  it('leaves path and lastModified null when the API omits them', () => {
    const http = mockHttpClient();
    const item = new SectionItem(rawSection, http, 'en');
    expect(item.path).toBeNull();
    expect(item.lastModified).toBeNull();
  });

  it('treats mirrorOf of 0 as not a mirror', () => {
    const http = mockHttpClient();
    const item = new SectionItem({ ...rawSection, mirrorOf: 0, mirrorOfPath: '' }, http, 'en');
    expect(item.mirrorOf).toBeNull();
    expect(item.mirrorOfPath).toBeNull();
  });

  it('allows mutable name', () => {
    const http = mockHttpClient();
    const item = new SectionItem(rawSection, http, 'en');

    item.name = 'New Name';
    expect(item.name).toBe('New Name');
  });

  it('allows mutable show', () => {
    const http = mockHttpClient();
    const item = new SectionItem(rawSection, http, 'en');

    item.show = false;
    expect(item.show).toBe(false);
  });

  it('allows mutable status', () => {
    const http = mockHttpClient();
    const item = new SectionItem(rawSection, http, 'en');

    item.status = 'pending';
    expect(item.status).toBe('pending');
  });

  describe('save()', () => {
    it('rejects when name is empty and sends no request', async () => {
      const http = mockHttpClient();

      const item = new SectionItem(rawSection, http, 'en');
      item.name = '';
      await expect(item.save()).rejects.toThrow('Section name is required');

      expect(http.request).not.toHaveBeenCalled();
    });

    it('rejects when name is whitespace-only and sends no request', async () => {
      const http = mockHttpClient();

      const item = new SectionItem(rawSection, http, 'en');
      item.name = '   ';
      await expect(item.save()).rejects.toThrow('Section name is required');

      expect(http.request).not.toHaveBeenCalled();
    });

    it('sends PUT with full section body and updated name', async () => {
      const http = mockHttpClient();
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);

      const item = new SectionItem(rawSection, http, 'en');
      item.name = 'Updated';
      await item.save();

      const put = findPut(http);
      expect(put.method).toBe('PUT');
      expect(put.path).toBe('/hierarchy/233/en');
      expect(put.body.name).toBe('Updated');
      expect(put.body.channels).toEqual(rawSection.channels);
    });

    it('maps status back to code on save', async () => {
      const http = mockHttpClient();
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);

      const item = new SectionItem(rawSection, http, 'en');
      item.status = 'pending';
      await item.save();

      expect(findPut(http).body.status).toBe('1');
    });

    it('preserves all other section properties', async () => {
      const http = mockHttpClient();
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);

      const item = new SectionItem(rawSection, http, 'en');
      item.show = false;
      await item.save();

      const body = findPut(http).body;
      expect(body.show).toBe(false);
      expect(body.id).toBe(233);
      expect(body.parent).toBe(100);
    });
  });

  describe('customFields', () => {
    it('defaults to null when not provided', () => {
      const http = mockHttpClient();
      const item = new SectionItem(rawSection, http, 'en');
      expect(item.customFields).toBeNull();
    });

    it('stores custom fields when provided', () => {
      const http = mockHttpClient();
      const item = new SectionItem(rawSection, http, 'en', { Title: 'Hello' });
      expect(item.customFields).toEqual({ Title: 'Hello' });
    });

    it('stores null when explicitly passed null', () => {
      const http = mockHttpClient();
      const item = new SectionItem(rawSection, http, 'en', null);
      expect(item.customFields).toBeNull();
    });
  });

  describe('metaDataTypeId', () => {
    const SECTION_META_DATA_TYPE_ID = 75;
    const INSTANCE_META_DATA_TYPE_ID = 81;
    const rawWithMetaDataType: ApiSectionDTO = {
      ...rawSection,
      metaData: { id: 0, type: SECTION_META_DATA_TYPE_ID, enabled: true, active: true },
    };

    it('uses the resolved metadata content type it was given', () => {
      const item = new SectionItem(rawSection, mockHttpClient(), 'en', null, null, INSTANCE_META_DATA_TYPE_ID);
      expect(item.metaDataTypeId).toBe(INSTANCE_META_DATA_TYPE_ID);
    });

    it('is null when it was resolved as not configured', () => {
      const item = new SectionItem(rawWithMetaDataType, mockHttpClient(), 'en', null, null, null);
      expect(item.metaDataTypeId).toBeNull();
    });

    it("defaults to the section's own metadata type", () => {
      const item = new SectionItem(rawWithMetaDataType, mockHttpClient(), 'en');
      expect(item.metaDataTypeId).toBe(SECTION_META_DATA_TYPE_ID);
    });

    it('defaults to null when the section has no metadata type', () => {
      const item = new SectionItem(rawSection, mockHttpClient(), 'en');
      expect(item.metaDataTypeId).toBeNull();
    });

    it('survives spreads and JSON.stringify()', () => {
      const item = new SectionItem(rawWithMetaDataType, mockHttpClient(), 'en');
      expect({ ...item }.metaDataTypeId).toBe(SECTION_META_DATA_TYPE_ID);
      expect(JSON.parse(JSON.stringify(item)).metaDataTypeId).toBe(SECTION_META_DATA_TYPE_ID);
    });
  });

  describe('save() length validation', () => {
    const storedLongName = 'x'.repeat(60);
    const rulesPath = '/validationrule/section';
    const rules = {
      name: [{ msgTemplate: 'maxLength', maxLength: 50 }],
      'file-name': [{ msgTemplate: 'maxLength', maxLength: 50 }],
      'output-uri': [{ msgTemplate: 'maxLength', maxLength: 50 }],
    };

    const mockSectionWrites = (http: HttpClient) => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === rulesPath) return rules;
        return undefined;
      });
    };

    it('does not fetch the length rules when nothing validated has changed', async () => {
      const http = mockHttpClient();
      mockSectionWrites(http);
      const item = new SectionItem({ ...rawSection, name: storedLongName }, http, 'en');
      item.show = false;
      await item.save();
      const paths = (http.request as ReturnType<typeof vi.fn>).mock.calls.map(([opts]) => opts.path);
      expect(paths).not.toContain(rulesPath);
    });

    it('still saves a section whose stored name is already over the limit', async () => {
      const http = mockHttpClient();
      mockSectionWrites(http);
      const item = new SectionItem({ ...rawSection, name: storedLongName }, http, 'en');
      item.archive = true;
      await expect(item.save()).resolves.toBeUndefined();
    });

    it('rejects a changed name that is over the limit', async () => {
      const http = mockHttpClient();
      mockSectionWrites(http);
      const item = new SectionItem(rawSection, http, 'en');
      item.name = storedLongName;
      await expect(item.save()).rejects.toThrow('Section name is too long (60 characters). The maximum is 50.');
    });

    it('rejects a changed filename that is over the limit', async () => {
      const http = mockHttpClient();
      mockSectionWrites(http);
      const item = new SectionItem(rawSection, http, 'en');
      item.filename = storedLongName;
      await expect(item.save()).rejects.toThrow('Section filename is too long (60 characters). The maximum is 50.');
    });

    it('rejects a changed outputUri that is over the limit', async () => {
      const http = mockHttpClient();
      mockSectionWrites(http);
      const item = new SectionItem(rawSection, http, 'en');
      item.outputUri = storedLongName;
      await expect(item.save()).rejects.toThrow('Section output URI is too long (60 characters). The maximum is 50.');
    });

    it('still saves a section whose stored filename and outputUri are already over the limit', async () => {
      const http = mockHttpClient();
      mockSectionWrites(http);
      const rawWithLongValues = { ...rawSection, 'file-name': storedLongName, 'output-uri': storedLongName };
      const item = new SectionItem(rawWithLongValues, http, 'en');
      item.show = false;
      await item.save();
      const paths = (http.request as ReturnType<typeof vi.fn>).mock.calls.map(([opts]) => opts.path);
      expect(paths).not.toContain(rulesPath);
    });

    it('treats a missing filename and outputUri as unchanged', async () => {
      const http = mockHttpClient();
      mockSectionWrites(http);
      const item = new SectionItem(rawSection, http, 'en');
      item.show = false;
      await item.save();
      const paths = (http.request as ReturnType<typeof vi.fn>).mock.calls.map(([opts]) => opts.path);
      expect(paths).not.toContain(rulesPath);
    });
  });

  describe('save() with a status code the SDK does not map', () => {
    const UNMAPPED_STATUS_CODE = 5;

    it('keeps the stored status code when the status is not touched', async () => {
      const http = mockHttpClient();
      const item = new SectionItem({ ...rawSection, status: UNMAPPED_STATUS_CODE }, http, 'en');
      item.show = false;
      await item.save();
      expect(findPut(http).body.status).toBe(String(UNMAPPED_STATUS_CODE));
    });

    it('never writes NaN when the stored status is not a number', async () => {
      const http = mockHttpClient();
      const item = new SectionItem({ ...rawSection, status: 'not-a-number' } as unknown as ApiSectionDTO, http, 'en');
      item.show = false;
      await item.save();
      expect(findPut(http).body.status).toBe('0');
    });

    it('never writes NaN when an unrecognised status is assigned and none is stored', async () => {
      const http = mockHttpClient();
      const { status: _omitted, ...rawWithoutStatus } = rawSection;
      const item = new SectionItem(rawWithoutStatus, http, 'en');
      item.status = 'not-a-status';
      await item.save();
      expect(findPut(http).body.status).toBe('0');
    });
  });

  describe('save() with customFields', () => {
    const rawWithMeta = {
      ...rawSection,
      metaData: { id: 42, type: 75, enabled: true, active: true },
    };

    it('should update existing metadata content when customFields change', async () => {
      const http = mockHttpClient();
      const calls: Array<{ method: string; path: string; body?: unknown }> = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: unknown }) => {
        calls.push(opts);
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/en') return undefined;
        if (opts.method === 'GET' && opts.path === '/content/233/42/en') {
          return { id: 42, contentTypeID: 75, name: '', elements: { 'Title#2:1': 'Old' }, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [] };
        }
        if (opts.method === 'GET' && opts.path === '/content/type/75/233') {
          return { contentType: { id: 75, contentTypeElements: [{ id: 1, name: 'Name', type: 1, sequence: 0 }, { id: 2, name: 'Title', type: 1, sequence: 1 }] }, channels: [], canPublishNow: true, canSaveAndApprove: true };
        }
        if (opts.method === 'GET' && opts.path === '/contenttype/75') {
          return { id: 75, contentTypeElements: [{ id: 1, name: 'Name', type: 1, sequence: 0 }, { id: 2, name: 'Title', type: 1, sequence: 1 }] };
        }
        if (opts.method === 'POST' && opts.path === '/content/233/42/en') {
          return { id: 42, contentTypeID: 75, name: '', elements: { 'Title#2:1': 'Updated' }, version: '2.0', owner: { id: 0, type: 'USER' }, channels: [] };
        }
        if (opts.path === '/type/') return [];
        return undefined;
      });

      const item = new SectionItem(rawWithMeta, http, 'en', { Title: 'Old' });
      item.customFields!['Title'] = 'Updated';
      await item.save();

      const contentUpdate = calls.find((c) => c.method === 'POST' && c.path === '/content/233/42/en');
      expect(contentUpdate).toBeDefined();
    });

    it('should send only the changed customFields and leave an empty Media field untouched', async () => {
      const http = mockHttpClient();
      const metaElements = [
        { id: 1, name: 'Name', type: 1, sequence: 0 },
        { id: 2, name: 'Title', type: 1, sequence: 1 },
        { id: 3, name: 'Media Test', type: 11, sequence: 2 },
      ];
      const storedElements = { 'Title#2:1': 'Old', 'Media Test#3:11': '' };
      type RecordedRequest = { method: string; path: string; body?: { elements: Record<string, unknown> } };
      const calls: RecordedRequest[] = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: RecordedRequest) => {
        calls.push(opts);
        if (opts.method === 'GET' && opts.path === '/content/233/42/en') {
          return { id: 42, contentTypeID: 75, name: '', elements: storedElements, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [] };
        }
        if (opts.method === 'GET' && opts.path === '/content/type/75/233') {
          return { contentType: { id: 75, contentTypeElements: metaElements }, channels: [], canPublishNow: true, canSaveAndApprove: true };
        }
        if (opts.method === 'GET' && opts.path === '/contenttype/75') return { id: 75, contentTypeElements: metaElements };
        if (opts.method === 'POST' && opts.path === '/content/233/42/en') {
          return { id: 42, contentTypeID: 75, name: '', elements: { ...storedElements, 'Title#2:1': 'Changed' }, version: '2.0', owner: { id: 0, type: 'USER' }, channels: [] };
        }
        if (opts.path === '/type/') return ELEMENT_TYPES;
        return undefined;
      });
      const item = new SectionItem(rawWithMeta, http, 'en', { Title: 'Old', 'Media Test': null });
      item.customFields!['Title'] = 'Changed';
      await item.save();
      const contentUpdate = calls.find((c) => c.method === 'POST' && c.path === '/content/233/42/en');
      expect(contentUpdate?.body?.elements['Media Test#3:11']).toBe('');
      expect(contentUpdate?.body?.elements['Title#2:1']).toBe('Changed');
    });
    describe('in-place edits to list and date customFields', () => {
      const listElements = [
        { id: 1, name: 'Name', type: 1, sequence: 0 },
        { id: 2, name: 'Title', type: 1, sequence: 1 },
        { id: 3, name: 'Tags', type: 1, sequence: 2 },
      ];

      function mockMetaContent(http: HttpClient, calls: Array<{ method: string; path: string; body?: { elements: Record<string, unknown> } }>) {
        (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: { elements: Record<string, unknown> } }) => {
          calls.push(opts);
          const content = { id: 42, contentTypeID: 75, name: '', elements: {}, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [] };
          if (opts.method === 'GET' && opts.path === '/content/233/42/en') return content;
          if (opts.method === 'GET' && opts.path === '/content/type/75/233') {
            return { contentType: { id: 75, contentTypeElements: listElements }, channels: [], canPublishNow: true, canSaveAndApprove: true };
          }
          if (opts.method === 'GET' && opts.path === '/contenttype/75') return { id: 75, contentTypeElements: listElements };
          if (opts.method === 'POST' && opts.path === '/content/233/42/en') return content;
          if (opts.path === '/type/') return ELEMENT_TYPES;
          return undefined;
        });
      }

      function findContentUpdate(calls: Array<{ method: string; path: string; body?: { elements: Record<string, unknown> } }>) {
        return calls.find((c) => c.method === 'POST' && c.path === '/content/233/42/en');
      }

      it('should save a list field changed by push without reassigning it', async () => {
        const http = mockHttpClient();
        const calls: Array<{ method: string; path: string; body?: { elements: Record<string, unknown> } }> = [];
        mockMetaContent(http, calls);
        const item = new SectionItem(rawWithMeta, http, 'en', { Title: 'Old', Tags: ['News'] });
        (item.customFields!['Tags'] as string[]).push('Events');
        await item.save();
        expect(findContentUpdate(calls)?.body?.elements['Tags#3:1']).toEqual(['News', 'Events']);
      });

      it('should send only the pushed list field when another field is untouched', async () => {
        const http = mockHttpClient();
        const calls: Array<{ method: string; path: string; body?: { elements: Record<string, unknown> } }> = [];
        mockMetaContent(http, calls);
        const item = new SectionItem(rawWithMeta, http, 'en', { Title: 'Old', Tags: ['News'] });
        (item.customFields!['Tags'] as string[]).push('Events');
        await item.save();
        expect(findContentUpdate(calls)?.body?.elements).not.toHaveProperty('Title#2:1');
      });

      it('should save a Date field mutated in place', async () => {
        const http = mockHttpClient();
        const calls: Array<{ method: string; path: string; body?: { elements: Record<string, unknown> } }> = [];
        mockMetaContent(http, calls);
        const item = new SectionItem(rawWithMeta, http, 'en', { Title: new Date(0) });
        (item.customFields!['Title'] as Date).setTime(86_400_000);
        await item.save();
        expect(findContentUpdate(calls)).toBeDefined();
      });

      it('should not save when a list field is replaced with an equal list', async () => {
        const http = mockHttpClient();
        const calls: Array<{ method: string; path: string; body?: { elements: Record<string, unknown> } }> = [];
        mockMetaContent(http, calls);
        const item = new SectionItem(rawWithMeta, http, 'en', { Title: 'Old', Tags: ['News'] });
        item.customFields!['Tags'] = ['News'];
        await item.save();
        expect(findContentUpdate(calls)).toBeUndefined();
      });

      it('should not treat the saved list as changed on a second save', async () => {
        const http = mockHttpClient();
        const calls: Array<{ method: string; path: string; body?: { elements: Record<string, unknown> } }> = [];
        mockMetaContent(http, calls);
        const item = new SectionItem(rawWithMeta, http, 'en', { Title: 'Old', Tags: ['News'] });
        (item.customFields!['Tags'] as string[]).push('Events');
        await item.save();
        calls.length = 0;
        await item.save();
        expect(findContentUpdate(calls)).toBeUndefined();
      });
    });

    it('should not update metadata content when customFields are unchanged', async () => {
      const http = mockHttpClient();
      const calls: Array<{ method: string; path: string }> = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        calls.push(opts);
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/en') return undefined;
        return undefined;
      });

      const item = new SectionItem(rawWithMeta, http, 'en', { Title: 'Same' });
      await item.save();

      const contentCalls = calls.filter((c) => c.path.startsWith('/content'));
      expect(contentCalls).toHaveLength(0);
    });

    it('should create metadata content when metaData.id is 0 and customFields are set', async () => {
      const rawWithMetaNoContent = {
        ...rawSection,
        metaData: { id: 0, type: 75, enabled: true, active: true },
      };
      const http = mockHttpClient();
      const calls: Array<{ method: string; path: string; body?: unknown }> = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: unknown }) => {
        calls.push(opts);
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/en') return undefined;
        if (opts.method === 'GET' && opts.path === '/content/type/75/233') {
          return { contentType: { id: 75, contentTypeElements: [{ id: 1, name: 'Name', type: 1, sequence: 0 }, { id: 2, name: 'Title', type: 1, sequence: 1 }] }, channels: [], canPublishNow: true, canSaveAndApprove: true };
        }
        if (opts.method === 'GET' && opts.path === '/contenttype/75') {
          return { id: 75, contentTypeElements: [{ id: 1, name: 'Name', type: 1, sequence: 0 }, { id: 2, name: 'Title', type: 1, sequence: 1 }] };
        }
        if (opts.method === 'POST' && opts.path === '/content/233/en') {
          return { id: 999, contentTypeID: 75, name: '', elements: { 'Title#2:1': 'New' }, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [] };
        }
        if (opts.path === '/type/') return [];
        return undefined;
      });

      const item = new SectionItem(rawWithMetaNoContent, http, 'en', null);
      item.customFields = { Title: 'New' };
      await item.save();

      const contentCreate = calls.find((c) => c.method === 'POST' && c.path === '/content/233/en');
      expect(contentCreate).toBeDefined();
    });

    it('should set the created metadata content Name to the section name', async () => {
      const rawWithMetaNoContent = {
        ...rawSection,
        metaData: { id: 0, type: 75, enabled: true, active: true },
      };
      const http = mockHttpClient();
      const calls: Array<{ method: string; path: string; body?: unknown }> = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: unknown }) => {
        calls.push(opts);
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/en') return undefined;
        if (opts.method === 'GET' && opts.path === '/content/type/75/233') {
          return { contentType: { id: 75, contentTypeElements: [{ id: 1, name: 'Name', type: 1, sequence: 0 }, { id: 2, name: 'Title', type: 1, sequence: 1 }] }, channels: [], canPublishNow: true, canSaveAndApprove: true };
        }
        if (opts.method === 'GET' && opts.path === '/contenttype/75') {
          return { id: 75, contentTypeElements: [{ id: 1, name: 'Name', type: 1, sequence: 0 }, { id: 2, name: 'Title', type: 1, sequence: 1 }] };
        }
        if (opts.method === 'POST' && opts.path === '/content/233/en') {
          const body = opts.body as { name: string; elements: Record<string, unknown> };
          return { id: 999, contentTypeID: 75, name: body.name, elements: body.elements, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [] };
        }
        if (opts.path === '/type/') return [];
        return undefined;
      });

      const item = new SectionItem(rawWithMetaNoContent, http, 'en', null);
      item.customFields = { Title: 'New' };
      await item.save();

      const contentCreate = calls.find((c) => c.method === 'POST' && c.path === '/content/233/en');
      const body = (contentCreate as { body: { name: string; elements: Record<string, unknown> } }).body;
      expect(body.name).toBe('Home');
      expect(body.elements['Name#1:1']).toBe('Home');
    });

    it('should exclude the Name element from customFields after save', async () => {
      const http = mockHttpClient();
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/en') return undefined;
        if (opts.method === 'GET' && opts.path === '/content/233/42/en') {
          return { id: 42, contentTypeID: 75, name: 'Home', elements: { 'Name#1:1': 'Home', 'Title#2:1': 'Old' }, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [] };
        }
        if (opts.method === 'GET' && opts.path === '/content/type/75/233') {
          return { contentType: { id: 75, contentTypeElements: [{ id: 1, name: 'Name', type: 1, sequence: 0 }, { id: 2, name: 'Title', type: 1, sequence: 1 }] }, channels: [], canPublishNow: true, canSaveAndApprove: true };
        }
        if (opts.method === 'GET' && opts.path === '/contenttype/75') {
          return { id: 75, contentTypeElements: [{ id: 1, name: 'Name', type: 1, sequence: 0 }, { id: 2, name: 'Title', type: 1, sequence: 1 }] };
        }
        if (opts.method === 'POST' && opts.path === '/content/233/42/en') {
          return { id: 42, contentTypeID: 75, name: 'Home', elements: { 'Name#1:1': 'Home', 'Title#2:1': 'Updated' }, version: '2.0', owner: { id: 0, type: 'USER' }, channels: [] };
        }
        if (opts.path === '/type/') return [];
        return undefined;
      });

      const item = new SectionItem(rawWithMeta, http, 'en', { Title: 'Old' });
      item.customFields!['Title'] = 'Updated';
      await item.save();

      expect(item.customFields).not.toHaveProperty('Name');
      expect(item.customFields?.Title).toBe('Updated');
    });

    it('throws before writing the section when no metadata type is configured system-wide', async () => {
      const rawNoMeta = { ...rawSection };
      const http = mockHttpClient();
      const calls: RecordedCall[] = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: RecordedCall) => {
        calls.push(opts);
        if (opts.path === '/config/hierarchy.metaDataContentType') return { name: 'hierarchy.metaDataContentType', type: 'contentType', value: '0' };
        return undefined;
      });
      const item = new SectionItem(rawNoMeta, http, 'en', null);
      item.name = 'Renamed';
      item.customFields = { Title: 'Test' };
      await expect(item.save()).rejects.toThrow(
        'Cannot save customFields: no Section Meta Data content type is configured on this T4 instance',
      );
      expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(0);
    });

    it('raises a failed metadata config read before writing the section', async () => {
      const http = mockHttpClient();
      const calls: RecordedCall[] = [];
      const configFailure = new Error('config unavailable');
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: RecordedCall) => {
        calls.push(opts);
        if (opts.path === '/config/hierarchy.metaDataContentType') throw configFailure;
        return undefined;
      });
      const item = new SectionItem(rawSection, http, 'en', null);
      item.name = 'Renamed';
      item.customFields = { Title: 'Test' };
      const error = await rejectionOf(item.save());
      expect(error.message).toBe('Could not read the Section Meta Data content type from the instance configuration');
      expect(error.cause).toBe(configFailure);
      expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(0);
      expect(calls.filter((c) => c.path.startsWith('/content'))).toHaveLength(0);
    });

    it('does not read the metadata config when customFields are unchanged', async () => {
      const http = mockHttpClient();
      const calls: RecordedCall[] = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: RecordedCall) => {
        calls.push(opts);
        if (opts.path === '/config/hierarchy.metaDataContentType') throw new Error('config unavailable');
        return undefined;
      });
      const item = new SectionItem(rawSection, http, 'en', { Title: 'Same' });
      item.show = false;
      await item.save();
      expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
      expect(calls.filter((c) => c.path === '/config/hierarchy.metaDataContentType')).toHaveLength(0);
    });

    it('should fall back to the instance metadata type when the section has none', async () => {
      const rawNoMeta = { ...rawSection };
      const http = mockHttpClient();
      const calls: Array<{ method: string; path: string; body?: unknown }> = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: unknown }) => {
        calls.push(opts);
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/en') return undefined;
        if (opts.path === '/config/hierarchy.metaDataContentType') return { name: 'hierarchy.metaDataContentType', type: 'contentType', value: '75' };
        if (opts.method === 'GET' && opts.path === '/content/type/75/233') {
          return { contentType: { id: 75, contentTypeElements: [{ id: 1, name: 'Name', type: 1, sequence: 0 }, { id: 2, name: 'Title', type: 1, sequence: 1 }] }, channels: [], canPublishNow: true, canSaveAndApprove: true };
        }
        if (opts.method === 'GET' && opts.path === '/contenttype/75') {
          return { id: 75, contentTypeElements: [{ id: 1, name: 'Name', type: 1, sequence: 0 }, { id: 2, name: 'Title', type: 1, sequence: 1 }] };
        }
        if (opts.method === 'POST' && opts.path === '/content/233/en') {
          const body = opts.body as { name: string; elements: Record<string, unknown> };
          return { id: 555, contentTypeID: 75, name: body.name, elements: body.elements, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [] };
        }
        if (opts.path === '/type/') return [];
        return undefined;
      });

      const item = new SectionItem(rawNoMeta, http, 'en', null);
      item.customFields = { Title: 'Test' };
      await item.save();

      const contentCreate = calls.find((c) => c.method === 'POST' && c.path === '/content/233/en');
      expect(contentCreate).toBeDefined();
      expect(item.customFields?.Title).toBe('Test');
    });

    it('should not persist customFields when they are null', async () => {
      const http = mockHttpClient();
      const calls: Array<{ method: string; path: string }> = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        calls.push(opts);
        return undefined;
      });

      const item = new SectionItem(rawWithMeta, http, 'en', null);
      await item.save();

      const contentCalls = calls.filter((c) => c.path.startsWith('/content'));
      expect(contentCalls).toHaveLength(0);
    });
  });
});

describe('SectionItem — read-only guard', () => {
  it('save() throws on a mirrored section and makes no write', async () => {
    const http = mockHttpClient();
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      throw new Error('No request should be made');
    });
    const item = new SectionItem(
      { ...rawSection, mirrorOf: 8817 },
      http,
      'en',
    );
    item.name = 'Changed';
    await expect(item.save()).rejects.toThrow(
      /Cannot modify section 233: it is a mirror of section 8817/,
    );
    expect((http.request as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(0);
  });

  it('save() is allowed on a non-mirror section', async () => {
    const http = mockHttpClient();
    (http.request as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
    const item = new SectionItem(rawSection, http, 'en');
    item.name = 'Changed';
    await expect(item.save()).resolves.toBeUndefined();
  });
});

describe('SectionItem — length validation', () => {
  const SECTION_RULES = {
    name: [{ msgTemplate: 'notBlank', required: true }, { msgTemplate: 'maxLength', maxLength: 50 }],
    'file-name': [{ msgTemplate: 'maxLength', maxLength: 50, required: false }],
    'output-uri': [{ msgTemplate: 'maxLength', maxLength: 50, required: false }],
    seo: [{ msgTemplate: 'maxLength', maxLength: 600, required: false }],
  };

  /** Mocks GET /validationrule/section; everything else resolves undefined. */
  function withRules(http: HttpClient, rules: unknown = SECTION_RULES): Array<{ method: string; path: string }> {
    const calls: Array<{ method: string; path: string }> = [];
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      calls.push(opts);
      if (opts.path === '/validationrule/section') return rules;
      return undefined;
    });
    return calls;
  }

  it('rejects an over-length name before writing', async () => {
    const http = mockHttpClient();
    const calls = withRules(http);
    const item = new SectionItem(rawSection, http, 'en');
    item.name = 'x'.repeat(51);

    await expect(item.save()).rejects.toThrow(
      'Section name is too long (51 characters). The maximum is 50.',
    );
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('rejects an over-length filename before writing', async () => {
    const http = mockHttpClient();
    const calls = withRules(http);
    const item = new SectionItem(rawSection, http, 'en');
    item.filename = 'f'.repeat(51);

    await expect(item.save()).rejects.toThrow(
      'Section filename is too long (51 characters). The maximum is 50.',
    );
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('rejects an over-length output URI before writing', async () => {
    const http = mockHttpClient();
    const calls = withRules(http);
    const item = new SectionItem(rawSection, http, 'en');
    item.outputUri = 'o'.repeat(51);

    await expect(item.save()).rejects.toThrow(
      'Section output URI is too long (51 characters). The maximum is 50.',
    );
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('allows values exactly at the limit', async () => {
    const http = mockHttpClient();
    withRules(http);
    const item = new SectionItem(rawSection, http, 'en');
    item.name = 'n'.repeat(50);
    item.filename = 'f'.repeat(50);
    item.outputUri = 'o'.repeat(50);

    await expect(item.save()).resolves.toBeUndefined();
  });

  it('measures length in UTF-16 units (an emoji counts as 2)', async () => {
    const http = mockHttpClient();
    withRules(http);
    const item = new SectionItem(rawSection, http, 'en');
    item.name = '\u{1F600}'.repeat(25);
    await expect(item.save()).resolves.toBeUndefined();

    item.name = '\u{1F600}'.repeat(26);
    await expect(item.save()).rejects.toThrow(
      'Section name is too long (52 characters). The maximum is 50.',
    );
  });

  it('skips validation when the rules fetch fails (server is the backstop)', async () => {
    const http = mockHttpClient();
    const calls: Array<{ method: string; path: string }> = [];
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      calls.push(opts);
      if (opts.path === '/validationrule/section') throw new Error('500');
      return undefined;
    });
    const item = new SectionItem(rawSection, http, 'en');
    item.name = 'x'.repeat(100);

    await expect(item.save()).resolves.toBeUndefined();
    expect(calls.some((c) => c.method === 'PUT')).toBe(true);
  });

  it('skips a field with no maxLength rule', async () => {
    const http = mockHttpClient();
    withRules(http, { name: [{ msgTemplate: 'notBlank', required: true }] });
    const item = new SectionItem(rawSection, http, 'en');
    item.name = 'x'.repeat(100);

    await expect(item.save()).resolves.toBeUndefined();
  });
});
