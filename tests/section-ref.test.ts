import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SectionRef, SectionValidationRules } from '../src/section-ref.js';
import { SectionItem } from '../src/models/section-item.js';
import { rejectionOf } from './helpers.js';
import { HttpClient } from '../src/http-client.js';
import { assertSectionNotMirroredCached, invalidateAllCaches } from '../src/utils.js';
import { ELEMENT_TYPES, RecordedCall, RequestMock, nth, fetchesOf, delay, rejectionOf } from './helpers.js';
import { T4ApiError } from '../src/errors.js';

function mockHttpClient() {
  return { request: vi.fn() } as unknown as HttpClient;
}

/** Section length-validation rules from GET /validationrule/section (issue #49). */
const SECTION_VALIDATION_RULES = {
  name: [{ msgTemplate: 'notBlank', required: true }, { msgTemplate: 'maxLength', maxLength: 50 }],
  'file-name': [{ msgTemplate: 'maxLength', maxLength: 50, required: false }],
  'output-uri': [{ msgTemplate: 'maxLength', maxLength: 50, required: false }],
  seo: [{ msgTemplate: 'maxLength', maxLength: 600, required: false }],
};

const META_DATA_CONFIG_PATH = '/config/hierarchy.metaDataContentType';
/** The instance answer for sections without a metadata type of their own: none configured. */
const NO_INSTANCE_META_DATA_TYPE = { name: 'hierarchy.metaDataContentType', type: 'contentType', value: '0' };

const parentSection = {
  id: 233,
  name: 'Parent',
  parent: 100,
  channels: [{ id: 3, pageLayout: 0, inheritedPageLayout: 0 }],
  inheritedPageLayouts: { '3': 100 },
  accessControl: { id: 0, type: 38, enabled: false, active: false },
  metaData: { id: 1011, type: 75, enabled: true, active: true },
};

const createdSection = {
  id: 500,
  name: 'Child',
  parent: 233,
  channels: [{ id: 3, pageLayout: 0, inheritedPageLayout: 0 }],
};

describe('SectionRef', () => {
  let http: HttpClient;
  let ref: SectionRef;

  beforeEach(() => {
    http = mockHttpClient();
    ref = new SectionRef(http, 233, 'en');
    (SectionRef as unknown as { metaTagCache: unknown }).metaTagCache = null;
    invalidateAllCaches();
  });

  describe('get()', () => {
    it('maps API parent field to parentId', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        id: 233, name: 'My Section', parent: 100,
      });

      const node = await ref.get();
      expect(node.parentId).toBe(100);
      expect(node.id).toBe(233);
      expect(node.name).toBe('My Section');
    });

    it('uses language resolution', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        id: 233, name: 'Section', parent: null,
      });

      await ref.get({ language: 'fr' });

      const callArgs = (http.request as ReturnType<typeof vi.fn>).mock.calls[0][0];
      expect(callArgs.path).toBe('/hierarchy/233/fr');
    });
  });

  describe('channels()', () => {
    it('calls GET /section/{id}/channels', async () => {
      const channels = [{ id: 1, name: 'Channel 1' }];
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce(channels);

      const result = await ref.channels();

      const callArgs = (http.request as ReturnType<typeof vi.fn>).mock.calls[0][0];
      expect(callArgs.method).toBe('GET');
      expect(callArgs.path).toBe('/section/233/channels');
      expect(result).toEqual(channels);
    });
  });

  describe('pageLayouts()', () => {
    /**
     * Section where channel 1 has direct layout 4692 and descendant layout 100.
     * Channel 3 has no direct assignment and only inherits a layout from the parent through `inheritedPageLayouts`.
     */
    const sectionWithLayouts = {
      id: 233,
      name: 'Home',
      parent: 100,
      channels: [
        { id: 1, pageLayout: 4692, inheritedPageLayout: 100 },
      ],
      inheritedPageLayouts: { '1': 6, '3': 3446 },
    };

    const channelList = [
      { id: 1, name: 'Default Channel' },
      { id: 3, name: 'Preview Channel' },
    ];

    const allLayouts = [
      { id: 6, name: 'Parent Layout' },
      { id: 100, name: 'Descendant Layout' },
      { id: 3446, name: 'Preview Layout' },
      { id: 4692, name: 'Custom Layout' },
    ];

    function setupPageLayoutMocks(http: HttpClient, section = sectionWithLayouts) {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return section;
        if (opts.method === 'GET' && opts.path === '/section/233/channels') return channelList;
        if (opts.method === 'GET' && opts.path === '/pageLayout') return allLayouts;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });
    }

    it('returns direct pageLayout with inherited: false when explicitly set', async () => {
      setupPageLayoutMocks(http);
      const result = await ref.pageLayouts();
      const ch1 = result.find((r) => r.channel.id === 1)!;
      expect(ch1.pageLayout).toEqual({ id: 4692, name: 'Custom Layout', inherited: false });
    });

    it('returns inherited pageLayout with inherited: true when no direct assignment', async () => {
      setupPageLayoutMocks(http);
      const result = await ref.pageLayouts();
      const ch3 = result.find((r) => r.channel.id === 3)!;
      expect(ch3.pageLayout).toEqual({ id: 3446, name: 'Preview Layout', inherited: true });
    });

    it('returns childPageLayout from channels[].inheritedPageLayout', async () => {
      setupPageLayoutMocks(http);
      const result = await ref.pageLayouts();
      const ch1 = result.find((r) => r.channel.id === 1)!;
      expect(ch1.childPageLayout).toEqual({ id: 100, name: 'Descendant Layout' });
    });

    it('returns childPageLayout: null for channels only in inheritedPageLayouts', async () => {
      setupPageLayoutMocks(http);
      const result = await ref.pageLayouts();
      const ch3 = result.find((r) => r.channel.id === 3)!;
      expect(ch3.childPageLayout).toBeNull();
    });

    it('returns entries for channels from both channels array and inheritedPageLayouts', async () => {
      setupPageLayoutMocks(http);
      const result = await ref.pageLayouts();
      expect(result).toHaveLength(2);
      expect(result.find((r) => r.channel.id === 1)).toBeDefined();
      expect(result.find((r) => r.channel.id === 3)).toBeDefined();
    });

    it('returns full shape for a channel with direct layout and descendant layout', async () => {
      setupPageLayoutMocks(http);
      const result = await ref.pageLayouts();
      const ch1 = result.find((r) => r.channel.id === 1)!;
      expect(ch1).toEqual({
        channel: { id: 1, name: 'Default Channel' },
        pageLayout: { id: 4692, name: 'Custom Layout', inherited: false },
        childPageLayout: { id: 100, name: 'Descendant Layout' },
      });
    });

    it('returns full shape for a channel with only inherited layout', async () => {
      setupPageLayoutMocks(http);
      const result = await ref.pageLayouts();
      const ch3 = result.find((r) => r.channel.id === 3)!;
      expect(ch3).toEqual({
        channel: { id: 3, name: 'Preview Channel' },
        pageLayout: { id: 3446, name: 'Preview Layout', inherited: true },
        childPageLayout: null,
      });
    });

    it('returns pageLayout: null when no direct or inherited layout', async () => {
      const sectionNoLayout = {
        id: 233, name: 'Home', parent: 100,
        channels: [{ id: 1, pageLayout: 0, inheritedPageLayout: 0 }],
        inheritedPageLayouts: {},
      };
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return sectionNoLayout;
        if (opts.method === 'GET' && opts.path === '/section/233/channels') return channelList;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const result = await ref.pageLayouts();
      expect(result).toHaveLength(1);
      expect(result[0].pageLayout).toBeNull();
      expect(result[0].childPageLayout).toBeNull();
    });

    it('returns empty array when section has no channels and no inheritedPageLayouts', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return {
          id: 233, name: 'Home', parent: 100, channels: [], inheritedPageLayouts: {},
        };
        if (opts.method === 'GET' && opts.path === '/section/233/channels') return [];
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const result = await ref.pageLayouts();
      expect(result).toEqual([]);
    });

    it('handles channels only in inheritedPageLayouts (no channels array entries)', async () => {
      const sectionInheritedOnly = {
        id: 233, name: 'Home', parent: 100,
        channels: [],
        inheritedPageLayouts: { '1': 6, '3': 3446 },
      };
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return sectionInheritedOnly;
        if (opts.method === 'GET' && opts.path === '/section/233/channels') return channelList;
        if (opts.method === 'GET' && opts.path === '/pageLayout') return allLayouts;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const result = await ref.pageLayouts();
      expect(result).toHaveLength(2);
      expect(result.every((r) => r.pageLayout?.inherited === true)).toBe(true);
      expect(result.every((r) => r.childPageLayout === null)).toBe(true);
    });

    it('falls back to generic name when channel not in channel list', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return sectionWithLayouts;
        if (opts.method === 'GET' && opts.path === '/section/233/channels') return [];
        if (opts.method === 'GET' && opts.path === '/pageLayout') return allLayouts;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const result = await ref.pageLayouts();
      expect(result.find((r) => r.channel.id === 1)!.channel.name).toBe('Channel 1');
      expect(result.find((r) => r.channel.id === 3)!.channel.name).toBe('Channel 3');
    });

    it('falls back to generic name when page layout not in layout list', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return sectionWithLayouts;
        if (opts.method === 'GET' && opts.path === '/section/233/channels') return channelList;
        if (opts.method === 'GET' && opts.path === '/pageLayout') return [];
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const result = await ref.pageLayouts();
      expect(result.find((r) => r.channel.id === 1)!.pageLayout?.name).toBe('Page Layout 4692');
      expect(result.find((r) => r.channel.id === 3)!.pageLayout?.name).toBe('Page Layout 3446');
    });

    it('uses language override for section fetch', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/fr') return sectionWithLayouts;
        if (opts.method === 'GET' && opts.path === '/section/233/channels') return channelList;
        if (opts.method === 'GET' && opts.path === '/pageLayout') return allLayouts;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await ref.pageLayouts({ language: 'fr' });

      const hierarchyCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { path: string }).path.startsWith('/hierarchy/'),
      );
      expect((hierarchyCall![0] as { path: string }).path).toBe('/hierarchy/233/fr');
    });

    it('fetches section, channels, and pageLayout list', async () => {
      setupPageLayoutMocks(http);
      await ref.pageLayouts();

      const paths = (http.request as ReturnType<typeof vi.fn>).mock.calls.map(
        (c: unknown[]) => (c[0] as { path: string }).path,
      );
      expect(paths).toContain('/hierarchy/233/en');
      expect(paths).toContain('/section/233/channels');
      expect(paths).toContain('/pageLayout');
    });

    it('skips pageLayout fetch when all layout IDs are 0 or absent', async () => {
      const sectionAllZero = {
        id: 233, name: 'Home', parent: 100,
        channels: [{ id: 1, pageLayout: 0, inheritedPageLayout: 0 }],
        inheritedPageLayouts: {},
      };
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return sectionAllZero;
        if (opts.method === 'GET' && opts.path === '/section/233/channels') return channelList;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await ref.pageLayouts();

      const paths = (http.request as ReturnType<typeof vi.fn>).mock.calls.map(
        (c: unknown[]) => (c[0] as { path: string }).path,
      );
      expect(paths).not.toContain('/pageLayout');
    });
  });

  describe('setPageLayouts()', () => {
    const currentSection = {
      id: 233, name: 'Home', parent: 100, status: '0', show: true,
      channels: [
        { id: 1, pageLayout: 5, inheritedPageLayout: 10 },
        { id: 3, pageLayout: 0, inheritedPageLayout: 0 },
      ],
      inheritedPageLayouts: { '1': 6, '3': 3446 },
    };

    it('updates pageLayout on an existing channel entry', async () => {
      let putBody: unknown = null;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: unknown }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return currentSection;
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/en') { putBody = opts.body; return undefined; }
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await ref.setPageLayouts([{ channelId: 1, pageLayout: 99 }]);

      const body = putBody as { channels: Array<{ id: number; pageLayout: number; inheritedPageLayout: number }> };
      const ch1 = body.channels.find((c) => c.id === 1)!;
      expect(ch1.pageLayout).toBe(99);
      expect(ch1.inheritedPageLayout).toBe(10);
    });

    it('updates childPageLayout on an existing channel entry', async () => {
      let putBody: unknown = null;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: unknown }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return currentSection;
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/en') { putBody = opts.body; return undefined; }
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await ref.setPageLayouts([{ channelId: 3, childPageLayout: 200 }]);

      const body = putBody as { channels: Array<{ id: number; pageLayout: number; inheritedPageLayout: number }> };
      const ch3 = body.channels.find((c) => c.id === 3)!;
      expect(ch3.inheritedPageLayout).toBe(200);
      expect(ch3.pageLayout).toBe(0);
    });

    it('updates both pageLayout and childPageLayout at once', async () => {
      let putBody: unknown = null;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: unknown }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return currentSection;
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/en') { putBody = opts.body; return undefined; }
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await ref.setPageLayouts([{ channelId: 1, pageLayout: 50, childPageLayout: 60 }]);

      const body = putBody as { channels: Array<{ id: number; pageLayout: number; inheritedPageLayout: number }> };
      const ch1 = body.channels.find((c) => c.id === 1)!;
      expect(ch1.pageLayout).toBe(50);
      expect(ch1.inheritedPageLayout).toBe(60);
    });

    it('clears pageLayout when null is passed', async () => {
      let putBody: unknown = null;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: unknown }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return currentSection;
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/en') { putBody = opts.body; return undefined; }
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await ref.setPageLayouts([{ channelId: 1, pageLayout: null }]);

      const body = putBody as { channels: Array<{ id: number; pageLayout: number }> };
      expect(body.channels.find((c) => c.id === 1)!.pageLayout).toBe(0);
    });

    it('clears childPageLayout when null is passed', async () => {
      let putBody: unknown = null;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: unknown }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return currentSection;
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/en') { putBody = opts.body; return undefined; }
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await ref.setPageLayouts([{ channelId: 1, childPageLayout: null }]);

      const body = putBody as { channels: Array<{ id: number; inheritedPageLayout: number }> };
      expect(body.channels.find((c) => c.id === 1)!.inheritedPageLayout).toBe(0);
    });

    it('adds a new channel entry when channelId is not in existing channels', async () => {
      let putBody: unknown = null;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: unknown }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return currentSection;
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/en') { putBody = opts.body; return undefined; }
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await ref.setPageLayouts([{ channelId: 5, pageLayout: 77 }]);

      const body = putBody as { channels: Array<{ id: number; pageLayout: number; inheritedPageLayout: number }> };
      expect(body.channels).toHaveLength(3);
      const ch5 = body.channels.find((c) => c.id === 5)!;
      expect(ch5.pageLayout).toBe(77);
      expect(ch5.inheritedPageLayout).toBe(0);
    });

    it('preserves other channels when updating one', async () => {
      let putBody: unknown = null;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: unknown }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return currentSection;
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/en') { putBody = opts.body; return undefined; }
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await ref.setPageLayouts([{ channelId: 1, pageLayout: 99 }]);

      const body = putBody as { channels: Array<{ id: number; pageLayout: number; inheritedPageLayout: number }> };
      expect(body.channels).toHaveLength(2);
      const ch3 = body.channels.find((c) => c.id === 3)!;
      expect(ch3.pageLayout).toBe(0);
      expect(ch3.inheritedPageLayout).toBe(0);
    });

    it('updates multiple channels at once', async () => {
      let putBody: unknown = null;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: unknown }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return currentSection;
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/en') { putBody = opts.body; return undefined; }
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await ref.setPageLayouts([
        { channelId: 1, pageLayout: 50 },
        { channelId: 3, childPageLayout: 200 },
      ]);

      const body = putBody as { channels: Array<{ id: number; pageLayout: number; inheritedPageLayout: number }> };
      expect(body.channels.find((c) => c.id === 1)!.pageLayout).toBe(50);
      expect(body.channels.find((c) => c.id === 3)!.inheritedPageLayout).toBe(200);
    });

    it('sends PUT to /hierarchy/{id}/{language}', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return currentSection;
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/en') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await ref.setPageLayouts([{ channelId: 1, pageLayout: 99 }]);

      const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
      );
      expect(putCall).toBeDefined();
      expect((putCall![0] as { path: string }).path).toBe('/hierarchy/233/en');
    });

    it('uses language override', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/fr') return currentSection;
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/fr') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await ref.setPageLayouts([{ channelId: 1, pageLayout: 99 }], { language: 'fr' });

      const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
      );
      expect((putCall![0] as { path: string }).path).toBe('/hierarchy/233/fr');
    });

    it('throws when empty array provided', async () => {
      await expect(ref.setPageLayouts([])).rejects.toThrow('setPageLayouts requires at least one channel entry');
    });

    it('throws when neither pageLayout nor childPageLayout provided', async () => {
      await expect(ref.setPageLayouts([{ channelId: 1 }]))
        .rejects.toThrow('channel 1 requires at least one of pageLayout or childPageLayout');
    });

    it('preserves all other section properties in the PUT body', async () => {
      let putBody: unknown = null;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: unknown }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return currentSection;
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/en') { putBody = opts.body; return undefined; }
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await ref.setPageLayouts([{ channelId: 1, pageLayout: 99 }]);

      const body = putBody as Record<string, unknown>;
      expect(body.name).toBe('Home');
      expect(body.status).toBe('0');
      expect(body.inheritedPageLayouts).toEqual({ '1': 6, '3': 3446 });
    });
  });

  describe('owner()', () => {
    const ownerDto = { id: 30, type: 'USER' };
    const ADMIN_LEVEL = 0;
    const UNMAPPED_LEVEL = 7;
    const userDto = { id: 30, username: 'j.smith', firstName: 'Jane', lastName: 'Smith', emailAddress: 'jane@example.com', userLevel: ADMIN_LEVEL };

    it('fetches owner and resolves user details', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/section/233/en/owner') return ownerDto;
        if (opts.path === '/user/30') return userDto;
        throw new Error(`Unexpected: ${opts.path}`);
      });

      const result = await ref.owner();
      expect(result).toEqual({
        id: 30,
        type: 'admin',
        username: 'j.smith',
        firstName: 'Jane',
        lastName: 'Smith',
        emailAddress: 'jane@example.com',
      });
    });

    it('reads an unmapped user level as unknown', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/section/233/en/owner') return ownerDto;
        if (opts.path === '/user/30') return { ...userDto, userLevel: UNMAPPED_LEVEL };
        throw new Error(`Unexpected: ${opts.path}`);
      });
      const result = await ref.owner();
      expect(result?.type).toBe(`unknown (${UNMAPPED_LEVEL})`);
    });

    it('returns null for a section with no owner, without reading user 0', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/section/233/en/owner') return { id: 0, type: 'USER' };
        throw new Error(`Unexpected: ${opts.path}`);
      });
      expect(await ref.owner()).toBeNull();
      expect(http.request).toHaveBeenCalledTimes(1);
    });

    it('uses language override for owner endpoint', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/section/233/de/owner') return ownerDto;
        if (opts.path === '/user/30') return userDto;
        throw new Error(`Unexpected: ${opts.path}`);
      });

      await ref.owner({ language: 'de' });

      const ownerCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { path: string }).path.includes('/owner'),
      );
      expect((ownerCall![0] as { path: string }).path).toBe('/section/233/de/owner');
    });
  });

  describe('setOwner()', () => {
    const OWNER_ID = 30;
    const UNKNOWN_USER_ID = 999999;
    const NO_OWNER_ID = 0;
    const sectionDto = { id: 233, name: 'Parent', parent: 100, status: 0 };
    const userDto = { id: OWNER_ID, username: 'j.smith', firstName: 'Jane', lastName: 'Smith', emailAddress: 'jane@example.com', userLevel: 0 };

    function mockOwnerWrites(language = 'en', user: unknown = userDto) {
      (http.request as RequestMock).mockImplementation(async (opts: RecordedCall) => {
        if (opts.method === 'GET' && opts.path === `/hierarchy/233/${language}`) return sectionDto;
        if (opts.method === 'GET' && opts.path.startsWith('/user/')) return user;
        if (opts.method === 'PUT' && opts.path === `/section/233/${language}/owner`) return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });
    }

    function ownerWrites() {
      return (http.request as RequestMock).mock.calls
        .map(([call]) => call)
        .filter((call) => call.method === 'PUT');
    }

    it('checks the user exists, then sets them as owner', async () => {
      mockOwnerWrites();
      await ref.setOwner(OWNER_ID);
      expect(http.request).toHaveBeenCalledWith(expect.objectContaining({ method: 'GET', path: `/user/${OWNER_ID}` }));
      expect(ownerWrites()).toEqual([
        { method: 'PUT', path: '/section/233/en/owner', body: { id: OWNER_ID, type: 'USER' } },
      ]);
    });

    it('clears the owner with null, without looking up a user', async () => {
      mockOwnerWrites();
      await ref.setOwner(null);
      expect(ownerWrites()).toEqual([
        { method: 'PUT', path: '/section/233/en/owner', body: { id: NO_OWNER_ID, type: 'USER' } },
      ]);
      const userLookups = (http.request as RequestMock).mock.calls.filter(([call]) => call.path.startsWith('/user/'));
      expect(userLookups).toHaveLength(0);
    });

    it('sets the owner in the given language only', async () => {
      mockOwnerWrites('es');
      await ref.setOwner(OWNER_ID, { language: 'es' });
      expect(ownerWrites().map((call) => call.path)).toEqual(['/section/233/es/owner']);
    });

    it('throws when the section has no name in that language, before looking up the user', async () => {
      (http.request as RequestMock).mockImplementation(async (opts: RecordedCall) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/es') return { id: 233, status: 0 };
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });
      await expect(ref.setOwner(OWNER_ID, { language: 'es' })).rejects.toThrow(
        'Cannot set the owner of section 233 in "es": the section has no name in that language. ' +
        'Name it first with section(233).update({ name }, { language: \'es\' }).',
      );
      expect(http.request).toHaveBeenCalledTimes(1);
    });

    it('throws for a user that does not exist and makes no write', async () => {
      mockOwnerWrites('en', { errorText: 'COULD_NOT_FIND_USER' });
      await expect(ref.setOwner(UNKNOWN_USER_ID)).rejects.toThrow(
        `Cannot set the owner of section 233: user ${UNKNOWN_USER_ID} not found.`,
      );
      expect(ownerWrites()).toHaveLength(0);
    });

    it('keeps a failed user lookup as the cause and makes no write', async () => {
      const lookupFailure = new Error('Forbidden');
      (http.request as RequestMock).mockImplementation(async (opts: RecordedCall) => {
        if (opts.path === '/hierarchy/233/en') return sectionDto;
        if (opts.path === `/user/${OWNER_ID}`) throw lookupFailure;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });
      const error = await rejectionOf(ref.setOwner(OWNER_ID));
      expect(error.message).toBe(`Could not check that user ${OWNER_ID} exists before setting the owner of section 233`);
      expect(error.cause).toBe(lookupFailure);
      expect(ownerWrites()).toHaveLength(0);
    });

    it.each([0, -5, 1.5, Number.NaN])('rejects %s as an owner ID without making a request', async (invalidId) => {
      await expect(ref.setOwner(invalidId)).rejects.toThrow(
        `Owner must be a positive user ID, or null to clear it (received ${invalidId}).`,
      );
      expect(http.request).not.toHaveBeenCalled();
    });
  });

  describe('metaDatas()', () => {
    const sectionWithMeta = {
      id: 233, name: 'Home', parent: 100,
      metaDatas: [
        { id: 19, value: 'My Title', lang: 'en' },
        { id: 12, value: 'My Description', lang: 'en' },
      ],
    };

    const metaTags = [
      { id: 19, name: 'og:title' },
      { id: 12, name: 'description' },
      { id: 14, name: 'keywords' },
    ];

    it('returns meta data with friendly tag names', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/hierarchy/233/en') return sectionWithMeta;
        if (opts.path === '/meta') return metaTags;
        throw new Error(`Unexpected: ${opts.path}`);
      });

      const result = await ref.metaDatas();
      expect(result).toEqual({
        'og:title': 'My Title',
        'description': 'My Description',
      });
    });

    it('uses language override', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/hierarchy/233/fr') return { ...sectionWithMeta, metaDatas: [] };
        if (opts.path === '/meta') return metaTags;
        throw new Error(`Unexpected: ${opts.path}`);
      });

      const result = await ref.metaDatas({ language: 'fr' });
      expect(result).toEqual({});
    });

    it('falls back to ID string when meta tag name not found', async () => {
      const sectionWithUnknownMeta = {
        id: 233, name: 'Home', parent: 100,
        metaDatas: [{ id: 999, value: 'Unknown', lang: 'en' }],
      };

      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/hierarchy/233/en') return sectionWithUnknownMeta;
        if (opts.path === '/meta') return metaTags;
        throw new Error(`Unexpected: ${opts.path}`);
      });

      const result = await ref.metaDatas();
      expect(result).toEqual({ '999': 'Unknown' });
    });

    it('returns empty object when section has no metaDatas', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/hierarchy/233/en') return { id: 233, name: 'Home', parent: 100 };
        if (opts.path === '/meta') return metaTags;
        throw new Error(`Unexpected: ${opts.path}`);
      });

      const result = await ref.metaDatas();
      expect(result).toEqual({});
    });

    describe('meta tag cache invalidation', () => {
      const metaTagsV2 = metaTags.map((tag) => (tag.id === 19 ? { ...tag, name: 'twitter:title' } : tag));

      function mockMeta(metaResponses: unknown[]): RecordedCall[] {
        const calls: RecordedCall[] = [];
        (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method?: string; path: string; body?: Record<string, unknown> }) => {
          const method = opts.method ?? 'GET';
          calls.push({ method, path: opts.path, body: opts.body });
          if (opts.path === '/hierarchy/233/en') return sectionWithMeta;
          if (opts.path === '/meta') {
            return nth(metaResponses, fetchesOf(calls, '/meta').length - 1);
          }
          throw new Error(`Unexpected: ${method} ${opts.path}`);
        });
        return calls;
      }

      beforeEach(() => {
        invalidateAllCaches();
      });

      it('re-fetches GET /meta after invalidateAllCaches()', async () => {
        const calls = mockMeta([metaTags, metaTagsV2]);

        const first = await ref.metaDatas();
        invalidateAllCaches();
        const second = await ref.metaDatas();

        expect(first).toEqual({
          'og:title': 'My Title',
          description: 'My Description',
        });
        expect(second).toEqual({
          'twitter:title': 'My Title',
          description: 'My Description',
        });
        expect(fetchesOf(calls, '/meta')).toHaveLength(2);
      });

      it('does not keep meta tags whose request resolves after invalidateAllCaches()', async () => {
        const RESPONSE_DELAY_MS = 20;
        const calls: RecordedCall[] = [];
        (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method?: string; path: string }) => {
          calls.push({ method: opts.method ?? 'GET', path: opts.path });
          if (opts.path === '/hierarchy/233/en') return sectionWithMeta;
          if (opts.path === '/meta') {
            const response = nth([metaTags, metaTagsV2], fetchesOf(calls, '/meta').length - 1);
            await delay(RESPONSE_DELAY_MS);
            return response;
          }
          throw new Error(`Unexpected: ${opts.path}`);
        });
        const inFlight = ref.metaDatas();
        invalidateAllCaches();
        await inFlight;
        expect(await ref.metaDatas()).toHaveProperty('twitter:title');
        expect(fetchesOf(calls, '/meta')).toHaveLength(2);
      });

      it('reuses the cached meta tags on a second call', async () => {
        const calls = mockMeta([metaTags, metaTagsV2]);

        await ref.metaDatas();
        const second = await ref.metaDatas();

        expect(second).toHaveProperty('og:title', 'My Title');
        expect(fetchesOf(calls, '/meta')).toHaveLength(1);
      });

      it('keeps the newer meta tags when an older request resolves after them', async () => {
        const SLOW_RESPONSE_MS = 40;
        const calls: RecordedCall[] = [];
        (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method?: string; path: string }) => {
          calls.push({ method: opts.method ?? 'GET', path: opts.path });
          if (opts.path === '/hierarchy/233/en') return sectionWithMeta;
          if (opts.path === '/meta') {
            const isFirstFetch = fetchesOf(calls, '/meta').length === 1;
            if (isFirstFetch) await delay(SLOW_RESPONSE_MS);
            return isFirstFetch ? metaTags : metaTagsV2;
          }
          throw new Error(`Unexpected: ${opts.path}`);
        });

        const olderRequest = ref.metaDatas();
        invalidateAllCaches();
        await ref.metaDatas();
        await olderRequest;

        expect(await ref.metaDatas()).toHaveProperty('twitter:title', 'My Title');
        expect(fetchesOf(calls, '/meta')).toHaveLength(2);
      });
    });
  });

  describe('setMetaDatas()', () => {
    const sectionFull = {
      id: 233, name: 'Home', parent: 100, status: '0',
      channels: [{ id: 1, pageLayout: 5, inheritedPageLayout: 6 }],
      metaDatas: [
        { id: 19, value: 'Old Title', lang: 'en' },
        { id: 12, value: 'Old Description', lang: 'en' },
      ],
    };

    const metaTags = [
      { id: 19, name: 'og:title' },
      { id: 12, name: 'description' },
      { id: 34, name: 'article:author' },
    ];

    it('updates existing meta values and preserves others', async () => {
      let putBody: unknown = null;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: unknown }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return sectionFull;
        if (opts.path === '/meta') return metaTags;
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/en') {
          putBody = opts.body;
          return undefined;
        }
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await ref.setMetaDatas({ 'og:title': 'New Title' });

      const body = putBody as { metaDatas: Array<{ id: number; value: string }> };
      expect(body.metaDatas).toHaveLength(2);
      expect(body.metaDatas.find((m: { id: number }) => m.id === 19)?.value).toBe('New Title');
      expect(body.metaDatas.find((m: { id: number }) => m.id === 12)?.value).toBe('Old Description');
    });

    it('adds new meta values that did not exist before', async () => {
      let putBody: unknown = null;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: unknown }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return sectionFull;
        if (opts.path === '/meta') return metaTags;
        if (opts.method === 'PUT') { putBody = opts.body; return undefined; }
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await ref.setMetaDatas({ 'article:author': 'Jane Doe' });

      const body = putBody as { metaDatas: Array<{ id: number; value: string }> };
      expect(body.metaDatas).toHaveLength(3);
      expect(body.metaDatas.find((m: { id: number }) => m.id === 34)?.value).toBe('Jane Doe');
    });

    it('sends PUT to /hierarchy/{id}/{language}', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return sectionFull;
        if (opts.path === '/meta') return metaTags;
        if (opts.method === 'PUT') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await ref.setMetaDatas({ 'og:title': 'Test' });

      const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
      );
      expect(putCall).toBeDefined();
      const opts = putCall![0] as { method: string; path: string };
      expect(opts.path).toBe('/hierarchy/233/en');
    });

    it('throws for invalid meta tag name', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return sectionFull;
        if (opts.path === '/meta') return metaTags;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await expect(ref.setMetaDatas({ 'nonexistent:tag': 'value' }))
        .rejects.toThrow('Invalid meta tag "nonexistent:tag"');
    });

    it('uses language override', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/fr') return { ...sectionFull, metaDatas: [] };
        if (opts.path === '/meta') return metaTags;
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/fr') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await ref.setMetaDatas({ 'og:title': 'Titre' }, { language: 'fr' });

      const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
      );
      expect((putCall![0] as { path: string }).path).toBe('/hierarchy/233/fr');
    });
  });

  describe('addSection()', () => {
    const metaTemplate = {
      contentType: { id: 75, contentTypeElements: [
        { id: 1, name: 'Name', type: 1, sequence: 0 },
        { id: 2, name: 'Title', type: 1, sequence: 1 },
      ] },
      channels: [],
      canPublishNow: true,
      canSaveAndApprove: true,
    };

    /**
     * Mocks every request `addSection()` makes: the parent section fetch, the section creation,
     * the metadata content creation on the new section, and the fetch of the created child
     * section for the returned `SectionItem`.
     */
    function setupAddSectionMocks() {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: unknown }) => {
        if (opts.path === '/validationrule/section') return SECTION_VALIDATION_RULES;
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return parentSection;
        if (opts.method === 'POST' && opts.path === '/hierarchy/en') return createdSection;
        if (opts.method === 'GET' && opts.path === '/content/type/75/500') return metaTemplate;
        if (opts.method === 'GET' && opts.path === '/contenttype/75') return { id: 75, contentTypeElements: metaTemplate.contentType.contentTypeElements };
        if (opts.method === 'POST' && opts.path === '/content/500/en') {
          const body = opts.body as { name: string; elements: Record<string, unknown> };
          return {
            id: 12481, contentTypeID: 75, name: body.name, language: 'en',
            status: 1, elements: body.elements,
            version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
          };
        }
        if (opts.path === '/type/') return [];
        if (opts.method === 'GET' && opts.path === '/hierarchy/500/en') return createdSection;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });
    }

    it('rejects with empty name and sends no POST /hierarchy/', async () => {
      const calls: Array<{ method: string; path: string }> = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        calls.push(opts);
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return parentSection;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await expect(ref.addSection({ name: '' })).rejects.toThrow('Section name is required');

      const postCall = calls.find((c) => c.method === 'POST' && c.path.startsWith('/hierarchy/'));
      expect(postCall).toBeUndefined();
    });

    it('rejects with whitespace-only name and sends no POST /hierarchy/', async () => {
      const calls: Array<{ method: string; path: string }> = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        calls.push(opts);
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return parentSection;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await expect(ref.addSection({ name: '   ' })).rejects.toThrow('Section name is required');

      const postCall = calls.find((c) => c.method === 'POST' && c.path.startsWith('/hierarchy/'));
      expect(postCall).toBeUndefined();
    });

    it('fetches parent section details', async () => {
      setupAddSectionMocks();
      await ref.addSection({ name: 'Child' });

      const fetchParent = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'GET' && o.path === '/hierarchy/233/en';
        },
      );
      expect(fetchParent).toBeDefined();
    });

    it('reads accessControl.type and metaData.type from parent', async () => {
      setupAddSectionMocks();
      await ref.addSection({ name: 'Child' });

      const createCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/hierarchy/en';
        },
      );
      const body = (createCall![0] as { body: Record<string, unknown> }).body;
      expect(body.accessControlType).toBe(38);
      expect(body.metaDataType).toBe(75);
    });

    it('sends parent as string in body', async () => {
      setupAddSectionMocks();
      await ref.addSection({ name: 'Child' });

      const createCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/hierarchy/en';
        },
      );
      const body = (createCall![0] as { body: { parent: unknown } }).body;
      expect(body.parent).toBe('233');
      expect(typeof body.parent).toBe('string');
    });

    it('defaults show to true', async () => {
      setupAddSectionMocks();
      await ref.addSection({ name: 'Child' });

      const createCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/hierarchy/en';
        },
      );
      const body = (createCall![0] as { body: { show: boolean } }).body;
      expect(body.show).toBe(true);
    });

    it('accepts show: false', async () => {
      setupAddSectionMocks();
      await ref.addSection({ name: 'Child', show: false });

      const createCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/hierarchy/en';
        },
      );
      const body = (createCall![0] as { body: { show: boolean } }).body;
      expect(body.show).toBe(false);
    });

    it('returns a SectionItem for the created child', async () => {
      setupAddSectionMocks();
      const child = await ref.addSection({ name: 'Child' });
      expect(child).toBeInstanceOf(SectionItem);
      expect(child.id).toBe(500);
      expect(child.name).toBe('Child');
    });

    it('defaults status to approved (0)', async () => {
      setupAddSectionMocks();
      await ref.addSection({ name: 'Child' });

      const createCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/hierarchy/en';
        },
      );
      const body = (createCall![0] as { body: { status: string } }).body;
      expect(body.status).toBe('0');
    });

    it('accepts status: pending (1)', async () => {
      setupAddSectionMocks();
      await ref.addSection({ name: 'Child', status: 'pending' });

      const createCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/hierarchy/en';
        },
      );
      const body = (createCall![0] as { body: { status: string } }).body;
      expect(body.status).toBe('1');
    });

    it('accepts status: inactive (2)', async () => {
      setupAddSectionMocks();
      await ref.addSection({ name: 'Child', status: 'inactive' });

      const createCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/hierarchy/en';
        },
      );
      const body = (createCall![0] as { body: { status: string } }).body;
      expect(body.status).toBe('2');
    });

    it('returns customFields from metadata content when provided', async () => {
      const metaContentDTO = {
        id: -999, contentTypeID: 75, name: 'Child', language: 'en',
        status: 1, elements: { 'Name#1:1': 'Child', 'Title#2:1': 'My Section Title' },
        version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
      };
      const template = {
        contentType: { id: 75, contentTypeElements: [
          { id: 1, name: 'Name', type: 1, sequence: 0 },
          { id: 2, name: 'Title', type: 1, sequence: 1 },
        ] },
        channels: [],
        canPublishNow: true,
        canSaveAndApprove: true,
      };
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return parentSection;
        if (opts.method === 'POST' && opts.path === '/hierarchy/en') return createdSection;
        if (opts.method === 'GET' && opts.path === '/content/type/75/500') return template;
        if (opts.method === 'GET' && opts.path === '/contenttype/75') return { id: 75, contentTypeElements: template.contentType.contentTypeElements };
        if (opts.method === 'POST' && opts.path === '/content/500/en') return metaContentDTO;
        if (opts.method === 'GET' && opts.path === '/hierarchy/500/en') return createdSection;
        if (opts.path === '/type/') return [];
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const child = await ref.addSection({
        name: 'Child',
        customFields: { 'Title': 'My Section Title' },
      });

      expect(child.customFields).not.toBeNull();
      expect(child.customFields?.Title).toBe('My Section Title');
      expect(child.customFields).not.toHaveProperty('Name');
    });

    it('always creates a metadata content instance when parent has a metadata type', async () => {
      setupAddSectionMocks();
      await ref.addSection({ name: 'Child' });

      const metaCreate = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/500/en';
        },
      );
      expect(metaCreate).toBeDefined();
    });

    it('sets the metadata content Name element to the section name', async () => {
      setupAddSectionMocks();
      await ref.addSection({ name: 'My New Section' });

      const metaCreate = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/500/en';
        },
      );
      const body = (metaCreate![0] as { body: { name: string; elements: Record<string, unknown> } }).body;
      expect(body.name).toBe('My New Section');
      expect(body.elements['Name#1:1']).toBe('My New Section');
    });

    it('leaves non-Name metadata elements blank when no customFields provided', async () => {
      setupAddSectionMocks();
      await ref.addSection({ name: 'Child' });

      const metaCreate = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/500/en';
        },
      );
      const body = (metaCreate![0] as { body: { elements: Record<string, unknown> } }).body;
      expect(body.elements['Title#2:1']).toBeUndefined();
    });

    it('returns empty customFields when no customFields provided but metadata type exists', async () => {
      setupAddSectionMocks();
      const child = await ref.addSection({ name: 'Child' });
      expect(child.customFields).toEqual({});
    });

    it('does not create metadata content when no metadata type is configured system-wide', async () => {
      const parentNoMeta = { ...parentSection, metaData: { id: 0, type: 0, enabled: false, active: false } };
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return parentNoMeta;
        if (opts.method === 'POST' && opts.path === '/hierarchy/en') return createdSection;
        if (opts.method === 'GET' && opts.path === '/hierarchy/500/en') return createdSection;
        if (opts.path === '/config/hierarchy.metaDataContentType') return { name: 'hierarchy.metaDataContentType', type: 'contentType', value: '0' };
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const child = await ref.addSection({ name: 'Child' });

      const metaCreate = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path.startsWith('/content/');
        },
      );
      expect(metaCreate).toBeUndefined();
      expect(child.customFields).toBeNull();
    });

    it('falls back to the instance metadata type when the parent has none', async () => {
      const parentNoMeta = { ...parentSection, metaData: { id: 0, type: 0, enabled: false, active: false } };
      const template = {
        contentType: { id: 75, contentTypeElements: [
          { id: 1, name: 'Name', type: 1, sequence: 0 },
          { id: 2, name: 'Title', type: 1, sequence: 1 },
        ] },
        channels: [],
        canPublishNow: true,
        canSaveAndApprove: true,
      };
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: unknown }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return parentNoMeta;
        if (opts.method === 'POST' && opts.path === '/hierarchy/en') return createdSection;
        if (opts.path === '/config/hierarchy.metaDataContentType') return { name: 'hierarchy.metaDataContentType', type: 'contentType', value: '75' };
        if (opts.method === 'GET' && opts.path === '/content/type/75/500') return template;
        if (opts.method === 'GET' && opts.path === '/contenttype/75') return { id: 75, contentTypeElements: template.contentType.contentTypeElements };
        if (opts.method === 'POST' && opts.path === '/content/500/en') {
          const body = opts.body as { name: string; elements: Record<string, unknown> };
          return { id: 12481, contentTypeID: 75, name: body.name, elements: body.elements, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [] };
        }
        if (opts.path === '/type/') return [];
        if (opts.method === 'GET' && opts.path === '/hierarchy/500/en') return createdSection;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await ref.addSection({ name: 'Child' });

      const metaCreate = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { method: string; path: string };
          return o.method === 'POST' && o.path === '/content/500/en';
        },
      );
      expect(metaCreate).toBeDefined();
    });

    it('throws when customFields provided but no metadata type is configured system-wide', async () => {
      const parentNoMeta = { ...parentSection, metaData: { id: 0, type: 0, enabled: false, active: false } };
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return parentNoMeta;
        if (opts.method === 'POST' && opts.path === '/hierarchy/en') return createdSection;
        if (opts.method === 'GET' && opts.path === '/hierarchy/500/en') return createdSection;
        if (opts.path === '/config/hierarchy.metaDataContentType') return { name: 'hierarchy.metaDataContentType', type: 'contentType', value: '0' };
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await expect(ref.addSection({ name: 'Child', customFields: { Title: 'X' } }))
        .rejects.toThrow('no Section Meta Data content type is configured');
    });
  });

  describe('get() with customFields', () => {
    it('fetches custom fields when metaData is enabled with content ID', async () => {
      const sectionWithMeta = {
        id: 233, name: 'Home', parent: 100,
        metaData: { id: 42, type: 75, enabled: true, active: true },
      };
      const metaContentDTO = {
        id: 42, contentTypeID: 75, name: '', language: 'en',
        status: 1, elements: { 'Title#2:1': 'Section Title' },
        version: '1.0', owner: { id: 0, type: 'USER' }, channels: [],
      };
      const template = {
        contentType: { id: 75, contentTypeElements: [
          { id: 1, name: 'Name', type: 1, sequence: 0 },
          { id: 2, name: 'Title', type: 1, sequence: 1 },
        ] },
        channels: [],
        canPublishNow: true,
        canSaveAndApprove: true,
      };
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return sectionWithMeta;
        if (opts.method === 'GET' && opts.path === '/content/233/42/en') return metaContentDTO;
        if (opts.method === 'GET' && opts.path === '/content/type/75/233') return template;
        if (opts.method === 'GET' && opts.path === '/contenttype/75') return { id: 75, contentTypeElements: template.contentType.contentTypeElements };
        if (opts.path === '/type/') return [];
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const section = await ref.get();
      expect(section.customFields).not.toBeNull();
      expect(section.customFields?.Title).toBe('Section Title');
    });

    it('returns null customFields when metaData is not enabled', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        id: 233, name: 'Section', parent: null,
      });

      const section = await ref.get();
      expect(section.customFields).toBeNull();
    });

    it('returns null customFields when metaData.id is 0', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        id: 233, name: 'Section', parent: null,
        metaData: { id: 0, type: 75, enabled: true, active: true },
      });

      const section = await ref.get();
      expect(section.customFields).toBeNull();
    });

    it('returns null customFields when metadata content fetch fails', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return {
          id: 233, name: 'Section', parent: null,
          metaData: { id: 99, type: 75, enabled: true, active: true },
        };
        throw new Error('Not found');
      });

      const section = await ref.get();
      expect(section.customFields).toBeNull();
    });
  });

  describe('metaDataTypeId', () => {
    const CONFIG_PATH = '/config/hierarchy.metaDataContentType';
    const SECTION_META_DATA_TYPE_ID = 75;
    const INSTANCE_META_DATA_TYPE_ID = 81;
    const READ_FAILURE_MESSAGE = 'Could not read the Section Meta Data content type from the instance configuration';
    const sectionWithType = { id: 233, name: 'Typed', parent: 100, metaData: { id: 0, type: SECTION_META_DATA_TYPE_ID, enabled: true, active: true } };
    const sectionWithoutType = { id: 233, name: 'Untyped', parent: 100, metaData: { id: 0, type: 0, enabled: false, active: false } };
    const configOption = (value: string) => ({ name: 'hierarchy.metaDataContentType', type: 'contentType', value });
    const configOptionNotSet = () => new T4ApiError({
      statusCode: 409,
      statusText: 'Conflict',
      responseBody: { errorText: 'Config option not set: hierarchy.metaDataContentType' },
      requestUrl: CONFIG_PATH,
      requestMethod: 'GET',
    });

    /** Answers each request from `routes` keyed by `"METHOD path"`, records it, and fails on anything else. */
    function route(routes: Record<string, () => unknown>): RecordedCall[] {
      const calls: RecordedCall[] = [];
      (http.request as RequestMock).mockImplementation(async (opts: RecordedCall) => {
        calls.push(opts);
        const answer = routes[`${opts.method} ${opts.path}`];
        if (!answer) throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
        return answer();
      });
      return calls;
    }

    const writesIn = (calls: RecordedCall[]) => calls.filter((c) => c.method !== 'GET');

    describe('get()', () => {
      it("is the section's own metadata type, without reading the instance configuration", async () => {
        const calls = route({ 'GET /hierarchy/233/en': () => sectionWithType });
        const section = await ref.get();
        expect(section.metaDataTypeId).toBe(SECTION_META_DATA_TYPE_ID);
        expect(fetchesOf(calls, CONFIG_PATH)).toHaveLength(0);
      });

      it('falls back to the instance configuration when the section has no metadata type', async () => {
        route({
          'GET /hierarchy/233/en': () => sectionWithoutType,
          [`GET ${CONFIG_PATH}`]: () => configOption(String(INSTANCE_META_DATA_TYPE_ID)),
        });
        const section = await ref.get();
        expect(section.metaDataTypeId).toBe(INSTANCE_META_DATA_TYPE_ID);
      });

      it('is null when no metadata content type is configured', async () => {
        route({
          'GET /hierarchy/233/en': () => sectionWithoutType,
          [`GET ${CONFIG_PATH}`]: () => { throw configOptionNotSet(); },
        });
        const section = await ref.get();
        expect(section.metaDataTypeId).toBeNull();
      });

      it('is null when the instance configuration cannot be read', async () => {
        route({
          'GET /hierarchy/233/en': () => sectionWithoutType,
          [`GET ${CONFIG_PATH}`]: () => { throw new Error('config unavailable'); },
        });
        const section = await ref.get();
        expect(section.metaDataTypeId).toBeNull();
      });

      it('reads the instance configuration again on the next get() after a failed read', async () => {
        let configAnswers = 0;
        const calls = route({
          'GET /hierarchy/233/en': () => sectionWithoutType,
          [`GET ${CONFIG_PATH}`]: () => {
            configAnswers += 1;
            if (configAnswers === 1) throw new Error('config unavailable');
            return configOption(String(INSTANCE_META_DATA_TYPE_ID));
          },
        });
        await ref.get();
        const section = await ref.get();
        expect(section.metaDataTypeId).toBe(INSTANCE_META_DATA_TYPE_ID);
        expect(fetchesOf(calls, CONFIG_PATH)).toHaveLength(2);
      });

      it('leaves save() to raise the failed read before writing customFields', async () => {
        const configFailure = new Error('config unavailable');
        const calls = route({
          'GET /hierarchy/233/en': () => sectionWithoutType,
          [`GET ${CONFIG_PATH}`]: () => { throw configFailure; },
        });
        const section = await ref.get();
        section.customFields = { Title: 'X' };
        const error = await rejectionOf(section.save());
        expect(error.message).toBe(READ_FAILURE_MESSAGE);
        expect(error.cause).toBe(configFailure);
        expect(writesIn(calls)).toHaveLength(0);
      });

      it('reads the instance configuration once across sections on the same client', async () => {
        const calls = route({
          'GET /hierarchy/233/en': () => sectionWithoutType,
          'GET /hierarchy/234/en': () => ({ ...sectionWithoutType, id: 234 }),
          [`GET ${CONFIG_PATH}`]: () => configOption(String(INSTANCE_META_DATA_TYPE_ID)),
        });
        await new SectionRef(http, 233, 'en').get();
        await new SectionRef(http, 234, 'en').get();
        expect(fetchesOf(calls, CONFIG_PATH)).toHaveLength(1);
      });
    });

    describe('update()', () => {
      it('returns the section with its metadata content type', async () => {
        route({
          'GET /hierarchy/233/en': () => sectionWithType,
          'GET /validationrule/section': () => SECTION_VALIDATION_RULES,
          'PUT /hierarchy/233/en': () => undefined,
        });
        const section = await ref.update({ show: false });
        expect(section.metaDataTypeId).toBe(SECTION_META_DATA_TYPE_ID);
      });

      it('resolves with a null metadata content type when the configuration read fails after the write', async () => {
        const calls = route({
          'GET /hierarchy/233/en': () => sectionWithoutType,
          'GET /validationrule/section': () => SECTION_VALIDATION_RULES,
          'PUT /hierarchy/233/en': () => undefined,
          [`GET ${CONFIG_PATH}`]: () => { throw new Error('config unavailable'); },
        });
        const section = await ref.update({ show: false });
        expect(section.metaDataTypeId).toBeNull();
        expect(writesIn(calls)).toHaveLength(1);
      });
    });

    describe('addSection()', () => {
      const parentWithoutType = { ...parentSection, metaData: { id: 0, type: 0, enabled: false, active: false } };
      const childWithoutType = { ...createdSection, metaData: { id: 0, type: 0, enabled: false, active: false } };

      it("is the metadata content type the child's custom fields were created with", async () => {
        route({
          'GET /validationrule/section': () => SECTION_VALIDATION_RULES,
          'GET /hierarchy/233/en': () => parentWithoutType,
          [`GET ${CONFIG_PATH}`]: () => { throw configOptionNotSet(); },
          'POST /hierarchy/en': () => childWithoutType,
          'GET /hierarchy/500/en': () => childWithoutType,
        });
        const child = await ref.addSection({ name: 'Child' });
        expect(child.metaDataTypeId).toBeNull();
      });

      it('raises a failed configuration read before creating the section', async () => {
        const configFailure = new Error('config unavailable');
        const calls = route({
          'GET /validationrule/section': () => SECTION_VALIDATION_RULES,
          'GET /hierarchy/233/en': () => parentWithoutType,
          [`GET ${CONFIG_PATH}`]: () => { throw configFailure; },
        });
        const error = await rejectionOf(ref.addSection({ name: 'Child' }));
        expect(error.message).toBe(READ_FAILURE_MESSAGE);
        expect(error.cause).toBe(configFailure);
        expect(writesIn(calls)).toHaveLength(0);
      });

      it('rejects customFields before creating the section when no metadata content type is configured', async () => {
        const calls = route({
          'GET /validationrule/section': () => SECTION_VALIDATION_RULES,
          'GET /hierarchy/233/en': () => parentWithoutType,
          [`GET ${CONFIG_PATH}`]: () => { throw configOptionNotSet(); },
        });
        await expect(ref.addSection({ name: 'Child', customFields: { Title: 'X' } }))
          .rejects.toThrow('Cannot set customFields: no Section Meta Data content type is configured on this T4 instance');
        expect(writesIn(calls)).toHaveLength(0);
      });
    });

    describe('duplicate()', () => {
      const DUPLICATE_BODY = 'Duplicated section id: 795\nDUPLICATE_BRANCH_SUCCESS';
      const destinationSection = { id: 794, name: 'Dest', parent: 1 };

      it("is the copy's own metadata type", async () => {
        route({
          'GET /hierarchy/233/en': () => sectionWithType,
          'GET /hierarchy/794/en': () => destinationSection,
          'COPY /hierarchy/233/en': () => DUPLICATE_BODY,
          'GET /hierarchy/795/en': () => ({ ...sectionWithType, id: 795 }),
        });
        const copy = await ref.duplicate(794);
        expect(copy.metaDataTypeId).toBe(SECTION_META_DATA_TYPE_ID);
      });

      it('falls back to the instance configuration when the copy has no metadata type', async () => {
        const calls = route({
          'GET /hierarchy/233/en': () => sectionWithoutType,
          'GET /hierarchy/794/en': () => destinationSection,
          [`GET ${CONFIG_PATH}`]: () => configOption(String(INSTANCE_META_DATA_TYPE_ID)),
          'COPY /hierarchy/233/en': () => DUPLICATE_BODY,
          'GET /hierarchy/795/en': () => ({ ...sectionWithoutType, id: 795 }),
        });
        const copy = await ref.duplicate(794);
        expect(copy.metaDataTypeId).toBe(INSTANCE_META_DATA_TYPE_ID);
        expect(fetchesOf(calls, CONFIG_PATH)).toHaveLength(1);
      });

      it('raises a failed configuration read before copying the section', async () => {
        const configFailure = new Error('config unavailable');
        const calls = route({
          'GET /hierarchy/233/en': () => sectionWithoutType,
          'GET /hierarchy/794/en': () => destinationSection,
          [`GET ${CONFIG_PATH}`]: () => { throw configFailure; },
        });
        const error = await rejectionOf(ref.duplicate(794));
        expect(error.message).toBe(READ_FAILURE_MESSAGE);
        expect(writesIn(calls)).toHaveLength(0);
      });
    });
  });

  describe('update()', () => {
    const currentSection = {
      id: 233, name: 'Old Name', parent: 100, status: '0', show: true,
      channels: [{ id: 1, pageLayout: 5, inheritedPageLayout: 6 }],
    };

    it('rejects update({ name: "" }) with "cannot be empty" and sends no PUT', async () => {
      const calls: Array<{ method: string; path: string }> = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        calls.push(opts);
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return currentSection;
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/en') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await expect(ref.update({ name: '' })).rejects.toThrow('Section name cannot be empty');

      const putCall = calls.find((c) => c.method === 'PUT');
      expect(putCall).toBeUndefined();
    });

    it('rejects update({ name: "   " }) with "cannot be empty" and sends no PUT', async () => {
      const calls: Array<{ method: string; path: string }> = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        calls.push(opts);
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return currentSection;
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/en') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await expect(ref.update({ name: '   ' })).rejects.toThrow('Section name cannot be empty');

      const putCall = calls.find((c) => c.method === 'PUT');
      expect(putCall).toBeUndefined();
    });

    it('update({ status: "inactive" }) with no name still works (protects delete path)', async () => {
      let putBody: unknown = null;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: unknown }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return { ...currentSection, status: putBody ? '2' : '0' };
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/en') { putBody = opts.body; return undefined; }
        if (opts.path === META_DATA_CONFIG_PATH) return NO_INSTANCE_META_DATA_TYPE;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const result = await ref.update({ status: 'inactive' });

      expect((putBody as Record<string, unknown>).status).toBe('2');
      expect(result.status).toBe('inactive');
    });

    it('fetches current section, PUTs with merged updates, and returns SectionItem', async () => {
      let putBody: unknown = null;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: unknown }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return { ...currentSection, name: putBody ? 'New Name' : 'Old Name' };
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/en') { putBody = opts.body; return undefined; }
        if (opts.path === META_DATA_CONFIG_PATH) return NO_INSTANCE_META_DATA_TYPE;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const result = await ref.update({ name: 'New Name' });

      const body = putBody as Record<string, unknown>;
      expect(body.name).toBe('New Name');
      expect(body.channels).toEqual(currentSection.channels);
      expect(result.id).toBe(233);
      expect(result.name).toBe('New Name');
    });

    it('updates status to pending', async () => {
      let putBody: unknown = null;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: unknown }) => {
        if (opts.method === 'GET') return { ...currentSection, status: putBody ? '1' : '0' };
        if (opts.method === 'PUT') { putBody = opts.body; return undefined; }
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const result = await ref.update({ status: 'pending' });

      expect((putBody as Record<string, unknown>).status).toBe('1');
      expect(result.status).toBe('pending');
    });

    it('updates show to false', async () => {
      let putBody: unknown = null;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: unknown }) => {
        if (opts.method === 'GET') return { ...currentSection, show: putBody ? false : true };
        if (opts.method === 'PUT') { putBody = opts.body; return undefined; }
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const result = await ref.update({ show: false });

      expect((putBody as Record<string, unknown>).show).toBe(false);
      expect(result.show).toBe(false);
    });

    it('uses language override', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/fr') return currentSection;
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/fr') return undefined;
        if (opts.path === META_DATA_CONFIG_PATH) return NO_INSTANCE_META_DATA_TYPE;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await ref.update({ name: 'Nouveau' }, { language: 'fr' });

      const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
      );
      expect((putCall![0] as { path: string }).path).toBe('/hierarchy/233/fr');
    });

    it('should update existing metadata content when customFields provided', async () => {
      const sectionWithMeta = {
        id: 233, name: 'Home', parent: 100, status: '0', show: true,
        metaData: { id: 42, type: 75, enabled: true, active: true },
        channels: [{ id: 1, pageLayout: 5, inheritedPageLayout: 6 }],
      };
      const template = {
        contentType: { id: 75, contentTypeElements: [
          { id: 1, name: 'Name', type: 1, sequence: 0 },
          { id: 2, name: 'Title', type: 1, sequence: 1 },
        ] },
        channels: [],
        canPublishNow: true,
        canSaveAndApprove: true,
      };
      let contentUpdated = false;
      const calls: Array<{ method: string; path: string; body?: unknown }> = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: unknown }) => {
        calls.push(opts);
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return sectionWithMeta;
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/en') return undefined;
        if (opts.method === 'GET' && opts.path === '/content/233/42/en') {
          const title = contentUpdated ? 'Updated' : 'Old';
          return { id: 42, contentTypeID: 75, name: '', elements: { 'Title#2:1': title }, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [] };
        }
        if (opts.method === 'GET' && opts.path === '/content/type/75/233') return template;
        if (opts.method === 'GET' && opts.path === '/contenttype/75') return { id: 75, contentTypeElements: template.contentType.contentTypeElements };
        if (opts.method === 'POST' && opts.path === '/content/233/42/en') {
          contentUpdated = true;
          return { id: 42, contentTypeID: 75, name: '', elements: { 'Title#2:1': 'Updated' }, version: '2.0', owner: { id: 0, type: 'USER' }, channels: [] };
        }
        if (opts.path === '/type/') return [];
        return undefined;
      });

      const result = await ref.update({ customFields: { Title: 'Updated' } });

      const contentUpdate = calls.find((c) => c.method === 'POST' && c.path === '/content/233/42/en');
      expect(contentUpdate).toBeDefined();
      expect(result.customFields?.Title).toBe('Updated');
    });

    it('should write an empty Media customField as an empty string, never "null"', async () => {
      const sectionWithMeta = {
        id: 233, name: 'Home', parent: 100, status: '0', show: true,
        metaData: { id: 42, type: 75, enabled: true, active: true },
        channels: [{ id: 1, pageLayout: 5, inheritedPageLayout: 6 }],
      };
      const metaElements = [
        { id: 1, name: 'Name', type: 1, sequence: 0 },
        { id: 2, name: 'Title', type: 1, sequence: 1 },
        { id: 3, name: 'Media Test', type: 11, sequence: 2 },
      ];
      const calls: Array<{ method: string; path: string; body?: any }> = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: unknown }) => {
        calls.push(opts);
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return sectionWithMeta;
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/en') return undefined;
        if (opts.method === 'GET' && opts.path === '/content/233/42/en') {
          return { id: 42, contentTypeID: 75, name: '', elements: { 'Title#2:1': 'Old', 'Media Test#3:11': '' }, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [] };
        }
        if (opts.method === 'GET' && opts.path === '/content/type/75/233') {
          return { contentType: { id: 75, contentTypeElements: metaElements }, channels: [], canPublishNow: true, canSaveAndApprove: true };
        }
        if (opts.method === 'GET' && opts.path === '/contenttype/75') return { id: 75, contentTypeElements: metaElements };
        if (opts.method === 'POST' && opts.path === '/content/233/42/en') {
          return { id: 42, contentTypeID: 75, name: '', elements: { 'Title#2:1': 'Changed', 'Media Test#3:11': '' }, version: '2.0', owner: { id: 0, type: 'USER' }, channels: [] };
        }
        if (opts.path === '/type/') return ELEMENT_TYPES;
        return undefined;
      });
      await ref.update({ customFields: { Title: 'Changed', 'Media Test': null } });
      const contentUpdate = calls.find((c) => c.method === 'POST' && c.path === '/content/233/42/en');
      expect(contentUpdate?.body.elements['Media Test#3:11']).toBe('');
    });
    it('should create metadata content when metaData.id is 0 and customFields provided', async () => {
      const sectionNoContent = {
        id: 233, name: 'Home', parent: 100, status: '0', show: true,
        metaData: { id: 0, type: 75, enabled: true, active: true },
        channels: [{ id: 1, pageLayout: 5, inheritedPageLayout: 6 }],
      };
      const template = {
        contentType: { id: 75, contentTypeElements: [
          { id: 1, name: 'Name', type: 1, sequence: 0 },
          { id: 2, name: 'Title', type: 1, sequence: 1 },
        ] },
        channels: [],
        canPublishNow: true,
        canSaveAndApprove: true,
      };
      let getCount = 0;
      const calls: Array<{ method: string; path: string }> = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        calls.push(opts);
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') {
          getCount++;
          if (getCount === 1) return sectionNoContent;
          return { ...sectionNoContent, metaData: { id: 999, type: 75, enabled: true, active: true } };
        }
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/en') return undefined;
        if (opts.method === 'GET' && opts.path === '/content/type/75/233') return template;
        if (opts.method === 'GET' && opts.path === '/contenttype/75') return { id: 75, contentTypeElements: template.contentType.contentTypeElements };
        if (opts.method === 'POST' && opts.path === '/content/233/en') {
          return { id: 999, contentTypeID: 75, name: '', elements: { 'Title#2:1': 'New' }, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [] };
        }
        if (opts.method === 'GET' && opts.path === '/content/233/999/en') {
          return { id: 999, contentTypeID: 75, name: '', elements: { 'Title#2:1': 'New' }, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [] };
        }
        if (opts.path === '/type/') return [];
        return undefined;
      });

      const result = await ref.update({ customFields: { Title: 'New' } });

      const contentCreate = calls.find((c) => c.method === 'POST' && c.path === '/content/233/en');
      expect(contentCreate).toBeDefined();
      expect(result.customFields?.Title).toBe('New');
    });

    it('should throw when customFields provided but no metadata type is configured system-wide', async () => {
      const sectionNoMeta = {
        id: 233, name: 'Home', parent: 100, status: '0', show: true,
        channels: [{ id: 1, pageLayout: 5, inheritedPageLayout: 6 }],
      };
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return sectionNoMeta;
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/en') return undefined;
        if (opts.path === '/config/hierarchy.metaDataContentType') return { name: 'hierarchy.metaDataContentType', type: 'contentType', value: '0' };
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await expect(ref.update({ customFields: { Title: 'Test' } })).rejects.toThrow('Cannot save customFields');
    });

    it('falls back to the instance metadata type when the section has none', async () => {
      const sectionNoMeta = {
        id: 233, name: 'Home', parent: 100, status: '0', show: true,
        metaData: { id: 0, type: 0, enabled: false, active: false },
        channels: [{ id: 1, pageLayout: 5, inheritedPageLayout: 6 }],
      };
      const template = {
        contentType: { id: 75, contentTypeElements: [
          { id: 1, name: 'Name', type: 1, sequence: 0 },
          { id: 2, name: 'Title', type: 1, sequence: 1 },
        ] },
        channels: [],
        canPublishNow: true,
        canSaveAndApprove: true,
      };
      let created = false;
      const calls: Array<{ method: string; path: string; body?: unknown }> = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: unknown }) => {
        calls.push(opts);
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') {
          return created
            ? { ...sectionNoMeta, metaData: { id: 555, type: 75, enabled: true, active: true } }
            : sectionNoMeta;
        }
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/en') return undefined;
        if (opts.path === '/config/hierarchy.metaDataContentType') return { name: 'hierarchy.metaDataContentType', type: 'contentType', value: '75' };
        if (opts.method === 'GET' && opts.path === '/content/type/75/233') return template;
        if (opts.method === 'GET' && opts.path === '/contenttype/75') return { id: 75, contentTypeElements: template.contentType.contentTypeElements };
        if (opts.method === 'POST' && opts.path === '/content/233/en') {
          created = true;
          const body = opts.body as { name: string; elements: Record<string, unknown> };
          return { id: 555, contentTypeID: 75, name: body.name, elements: body.elements, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [] };
        }
        if (opts.method === 'GET' && opts.path === '/content/233/555/en') {
          return { id: 555, contentTypeID: 75, name: 'Home', elements: { 'Name#1:1': 'Home', 'Title#2:1': 'Test' }, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [] };
        }
        if (opts.path === '/type/') return [];
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const result = await ref.update({ customFields: { Title: 'Test' } });

      const contentCreate = calls.find((c) => c.method === 'POST' && c.path === '/content/233/en');
      const body = (contentCreate as { body: { name: string } }).body;
      expect(contentCreate).toBeDefined();
      expect(body.name).toBe('Home');
      expect(result.customFields?.Title).toBe('Test');
    });
  });

  describe('delete()', () => {
    it('calls DELETE /hierarchy/{id} (server delete endpoint)', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'DELETE' && opts.path === '/hierarchy/233') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await ref.delete();

      const call = (http.request as ReturnType<typeof vi.fn>).mock.calls[0][0];
      expect(call.method).toBe('DELETE');
      expect(call.path).toBe('/hierarchy/233');
    });

    it('appends ?mandatory=true when mandatory is set', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce(undefined);

      await ref.delete({ mandatory: true });

      const call = (http.request as ReturnType<typeof vi.fn>).mock.calls[0][0];
      expect(call.method).toBe('DELETE');
      expect(call.path).toBe('/hierarchy/233?mandatory=true');
    });
  });

  describe('purge()', () => {
    it('sends POST /hierarchy/purge with section ID', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return { id: 233, status: 2 };
        if (opts.method === 'POST' && opts.path === '/hierarchy/purge') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await ref.purge();

      const purgeCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { path: string }).path === '/hierarchy/purge',
      );
      expect(purgeCall).toBeDefined();
      const body = (purgeCall![0] as { body: { languageCode: string; contentIds: string[] } }).body;
      expect(body.languageCode).toBe('en');
      expect(body.contentIds).toEqual(['233']);
    });

    it('throws if section is not inactive (approved)', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return { id: 233, status: 0 };
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await expect(ref.purge()).rejects.toThrow('Cannot purge section 233');
      await expect(ref.purge()).rejects.toThrow('currently "approved"');
    });

    it('throws if section is pending', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return { id: 233, status: 1 };
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await expect(ref.purge()).rejects.toThrow('currently "pending"');
    });

    it('names an unmapped status code and sends no purge request', async () => {
      const UNMAPPED_STATUS_CODE = 5;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return { id: 233, status: UNMAPPED_STATUS_CODE };
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await expect(ref.purge()).rejects.toThrow(`currently "unknown (${UNMAPPED_STATUS_CODE})"`);
      expect(http.request).toHaveBeenCalledTimes(1);
    });
  });

  describe('move()', () => {
    it('sends MOVE /hierarchy/{sectionId}/{newParentId} with empty body', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/8254/en') return { id: 8254, name: 'Dest', parent: 1 };
        if (opts.method === 'MOVE') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await ref.move(8254);

      const moveCall = (http.request as ReturnType<typeof vi.fn>).mock.calls
        .map((c: unknown[]) => c[0] as { method: string; path: string; body?: unknown })
        .find((o) => o.method === 'MOVE');
      expect(moveCall!.path).toBe('/hierarchy/233/8254');
      expect(moveCall!.body).toEqual({});
    });

    it('throws (and does not MOVE) when the destination is a mirror', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/8254/en') return { id: 8254, name: 'Dest', parent: 1, mirrorOf: 9000 };
        if (opts.method === 'MOVE') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await expect(ref.move(8254)).rejects.toThrow(/Cannot modify section 8254: it is a mirror of section 9000/);
      const moveCall = (http.request as ReturnType<typeof vi.fn>).mock.calls
        .map((c: unknown[]) => c[0] as { method: string })
        .find((o) => o.method === 'MOVE');
      expect(moveCall).toBeUndefined();
    });
  });

  describe('mirror()', () => {
    const mirroringEnabled = { name: 'hierarchy.enableMirroringOfSections', type: 'boolean', value: 'true' };
    const mirroringDisabled = { name: 'hierarchy.enableMirroringOfSections', type: 'boolean', value: 'false' };

    function mockConfig(http: HttpClient, config: unknown) {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(
        async (opts: { method: string; path: string }) => {
          if (opts.method === 'GET' && opts.path === '/config/hierarchy.enableMirroringOfSections') {
            return config;
          }
          if (opts.method === 'GET' && opts.path === '/hierarchy/8331/en') {
            return { id: 8331, name: 'Dest', parent: 1 };
          }
          if (opts.method === 'LINK') return undefined;
          throw new Error(`Unexpected request: ${opts.method} ${opts.path}`);
        },
      );
    }

    function linkCall(http: HttpClient) {
      return (http.request as ReturnType<typeof vi.fn>).mock.calls
        .map((c: unknown[]) => c[0] as { method: string; path: string; body?: Record<string, unknown> })
        .find((o) => o.method === 'LINK');
    }

    it('sends LINK /hierarchy/{sectionId} with destination and content MIRROR', async () => {
      mockConfig(http, mirroringEnabled);

      await ref.mirror(8331);

      const call = linkCall(http);
      expect(call!.path).toBe('/hierarchy/233');
      expect(call!.body).toEqual({ destination: 8331, content: 'MIRROR' });
    });

    it('includes retainLinkTargets: true only when set', async () => {
      mockConfig(http, mirroringEnabled);
      await ref.mirror(8331, { retainLinkTargets: true });
      expect(linkCall(http)!.body).toEqual({
        destination: 8331,
        content: 'MIRROR',
        retainLinkTargets: true,
      });
    });

    it('omits retainLinkTargets when false', async () => {
      mockConfig(http, mirroringEnabled);
      await ref.mirror(8331, { retainLinkTargets: false });
      expect(linkCall(http)!.body).not.toHaveProperty('retainLinkTargets');
    });

    it('throws (and does not LINK) when the destination is a mirror', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(
        async (opts: { method: string; path: string }) => {
          if (opts.method === 'GET' && opts.path === '/config/hierarchy.enableMirroringOfSections') return mirroringEnabled;
          if (opts.method === 'GET' && opts.path === '/hierarchy/8331/en') return { id: 8331, name: 'Dest', parent: 1, mirrorOf: 9000 };
          if (opts.method === 'LINK') return undefined;
          throw new Error(`Unexpected request: ${opts.method} ${opts.path}`);
        },
      );
      await expect(ref.mirror(8331)).rejects.toThrow(/Cannot modify section 8331: it is a mirror of section 9000/);
      expect(linkCall(http)).toBeUndefined();
    });

    it('throws (and does not call LINK) when mirroring is disabled', async () => {
      mockConfig(http, mirroringDisabled);
      await expect(ref.mirror(8331)).rejects.toThrow(/mirroring is not enabled/);
      expect(linkCall(http)).toBeUndefined();
    });

    it('throws on an invalid destination without any API call', async () => {
      await expect(ref.mirror(0)).rejects.toThrow(/positive section ID/);
      await expect(ref.mirror(-5)).rejects.toThrow(/positive section ID/);
      expect((http.request as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(0);
    });
  });

  describe('duplicate()', () => {
    const SUCCESS_BODY = [
      'Home>>samplesite.terminalfour.com>>Home>>Doc Example',
      'Duplicated section id: 795',
      'Updating Server Side Links...',
      'Server Side Links updated successfully',
      'DUPLICATE_BRANCH_SUCCESS',
    ].join('\n');

    const sourceSection = { id: 233, name: 'Source', parent: 1, status: 0 };
    const newSection = { id: 795, name: 'Source', parent: 794, status: 0 };

    function mockDuplicate(http: HttpClient, opts?: { source?: unknown; body?: string; dest?: unknown }) {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(
        async (o: { method: string; path: string }) => {
          if (o.method === 'GET' && o.path === '/hierarchy/233/en') return opts?.source ?? sourceSection;
          if (o.method === 'GET' && o.path === '/hierarchy/794/en') return opts?.dest ?? { id: 794, name: 'Dest', parent: 1 };
          if (o.method === 'COPY' && o.path === '/hierarchy/233/en') return opts?.body ?? SUCCESS_BODY;
          if (o.method === 'GET' && o.path === '/hierarchy/795/en') return newSection;
          if (o.path === META_DATA_CONFIG_PATH) return NO_INSTANCE_META_DATA_TYPE;
          throw new Error(`Unexpected: ${o.method} ${o.path}`);
        },
      );
    }

    function copyCall(http: HttpClient) {
      return (http.request as ReturnType<typeof vi.fn>).mock.calls
        .map((c: unknown[]) => c[0] as { method: string; path: string; body?: Record<string, unknown> })
        .find((o) => o.method === 'COPY');
    }

    it('sends COPY /hierarchy/{id}/{language} with defaults and returns the new SectionItem', async () => {
      mockDuplicate(http);

      const result = await ref.duplicate(794);

      const call = copyCall(http);
      expect(call!.path).toBe('/hierarchy/233/en');
      expect(call!.body).toEqual({
        destination: 794,
        content: 'IGNORE',
        pageLayouts: true,
        users: true,
        contentTypes: true,
      });
      expect(result).toBeInstanceOf(SectionItem);
      expect(result.id).toBe(795);
    });

    it('maps content and the copy flags, and includes retainLinkTargets only when set', async () => {
      mockDuplicate(http);

      await ref.duplicate(794, {
        content: 'duplicate',
        copyPageLayouts: false,
        copyUserAccess: false,
        copyContentTypeAccess: false,
        retainLinkTargets: true,
      });

      expect(copyCall(http)!.body).toEqual({
        destination: 794,
        content: 'DUPLICATE',
        pageLayouts: false,
        users: false,
        contentTypes: false,
        retainLinkTargets: true,
      });
    });

    it('maps content: mirror → MIRROR', async () => {
      mockDuplicate(http);
      await ref.duplicate(794, { content: 'mirror' });
      expect(copyCall(http)!.body).toMatchObject({ content: 'MIRROR' });
    });

    it('omits retainLinkTargets when not set', async () => {
      mockDuplicate(http);
      await ref.duplicate(794);
      expect(copyCall(http)!.body).not.toHaveProperty('retainLinkTargets');
    });

    it('blocks duplicating a mirrored source section and makes no COPY', async () => {
      mockDuplicate(http, { source: { ...sourceSection, mirrorOf: 8817 } });
      await expect(ref.duplicate(794)).rejects.toThrow(
        /Cannot modify section 233: it is a mirror of section 8817/,
      );
      expect(copyCall(http)).toBeUndefined();
    });

    it('blocks duplicating INTO a mirrored destination and makes no COPY', async () => {
      mockDuplicate(http, { dest: { id: 794, name: 'Dest', parent: 1, mirrorOf: 9000 } });
      await expect(ref.duplicate(794)).rejects.toThrow(
        /Cannot modify section 794: it is a mirror of section 9000/,
      );
      expect(copyCall(http)).toBeUndefined();
    });

    it('defaults the COPY request timeout to 10 minutes', async () => {
      mockDuplicate(http);
      await ref.duplicate(794);
      const call = copyCall(http) as { timeoutMs?: number };
      expect(call.timeoutMs).toBe(10 * 60 * 1000);
    });

    it('lets the caller override timeoutMs via options', async () => {
      mockDuplicate(http);
      await ref.duplicate(794, { timeoutMs: 30_000 });
      const call = copyCall(http) as { timeoutMs?: number };
      expect(call.timeoutMs).toBe(30_000);
    });

    it('accepts language via the single options bag', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(
        async (o: { method: string; path: string }) => {
          if (o.method === 'GET' && o.path === '/hierarchy/233/fr') return { id: 233, name: 'Source', parent: 1 };
          if (o.method === 'GET' && o.path === '/hierarchy/794/fr') return { id: 794, name: 'Dest', parent: 1 };
          if (o.method === 'COPY' && o.path === '/hierarchy/233/fr') {
            return 'Duplicated section id: 795\nDUPLICATE_BRANCH_SUCCESS';
          }
          if (o.method === 'GET' && o.path === '/hierarchy/795/fr') return { id: 795, name: 'Source', parent: 794 };
          if (o.path === META_DATA_CONFIG_PATH) return NO_INSTANCE_META_DATA_TYPE;
          throw new Error(`Unexpected: ${o.method} ${o.path}`);
        },
      );
      const result = await ref.duplicate(794, { language: 'fr' });
      expect(result.id).toBe(795);
      expect(copyCall(http)!.path).toBe('/hierarchy/233/fr');
    });

    it('throws when the response lacks the success marker', async () => {
      mockDuplicate(http, { body: 'Duplicated section id: 795\nUpdating Server Side Links...' });
      await expect(ref.duplicate(794)).rejects.toThrow(/did not report success/);
    });

    it('throws when the new section id cannot be parsed', async () => {
      mockDuplicate(http, { body: 'Updating Server Side Links...\nDUPLICATE_BRANCH_SUCCESS' });
      await expect(ref.duplicate(794)).rejects.toThrow(/could not be determined/);
    });

    it('throws on an invalid destination without any API call', async () => {
      mockDuplicate(http);
      await expect(ref.duplicate(0)).rejects.toThrow(/positive section ID/);
      await expect(ref.duplicate(-2)).rejects.toThrow(/positive section ID/);
      expect(copyCall(http)).toBeUndefined();
    });
  });

  describe('mirrors()', () => {
    const mirrorDtos = [
      { id: 1888, parent: 1408, name: 'Program Outline', mirrorOf: 233, sourceOfMirror: false },
      { id: 1999, parent: 1500, name: 'Program Outline', mirrorOf: 233, sourceOfMirror: false },
    ];

    it('returns SectionRefs for the mirror sections when sourceOfMirror is true', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(
        async (o: { method: string; path: string }) => {
          if (o.method === 'GET' && o.path === '/hierarchy/233/en') {
            return { id: 233, name: 'Source', parent: 1, sourceOfMirror: true };
          }
          if (o.method === 'GET' && o.path === '/hierarchy/233/mirrors/en') return mirrorDtos;
          throw new Error(`Unexpected: ${o.method} ${o.path}`);
        },
      );

      const result = await ref.mirrors();

      expect(result).toHaveLength(2);
      expect(result.every((r) => r instanceof SectionRef)).toBe(true);
      const mirrorsCall = (http.request as ReturnType<typeof vi.fn>).mock.calls
        .map((c: unknown[]) => c[0] as { method: string; path: string })
        .find((o) => o.path === '/hierarchy/233/mirrors/en');
      expect(mirrorsCall).toBeDefined();
    });

    it('returns refs that target the mirror section ids', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(
        async (o: { method: string; path: string }) => {
          if (o.method === 'GET' && o.path === '/hierarchy/233/en') {
            return { id: 233, name: 'Source', parent: 1, sourceOfMirror: true };
          }
          if (o.method === 'GET' && o.path === '/hierarchy/233/mirrors/en') return mirrorDtos;
          if (o.method === 'GET' && o.path === '/hierarchy/1888/en') return { id: 1888, name: 'Program Outline', parent: 1408 };
          if (o.path === META_DATA_CONFIG_PATH) return NO_INSTANCE_META_DATA_TYPE;
          throw new Error(`Unexpected: ${o.method} ${o.path}`);
        },
      );

      const [first] = await ref.mirrors();
      const item = await first.get();
      expect(item.id).toBe(1888);
    });

    it('seeds the mirror-status cache so a later guard reuses it (no extra GET)', async () => {
      let sectionGets = 0;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(
        async (o: { method: string; path: string }) => {
          if (o.method === 'GET' && o.path === '/hierarchy/233/en') {
            sectionGets++;
            return { id: 233, name: 'Source', parent: 1, sourceOfMirror: true, mirrorOf: null };
          }
          if (o.method === 'GET' && o.path === '/hierarchy/233/mirrors/en') return mirrorDtos;
          throw new Error(`Unexpected: ${o.method} ${o.path}`);
        },
      );

      await ref.mirrors();
      expect(sectionGets).toBe(1);

      await assertSectionNotMirroredCached(http, 233, 'en');
      expect(sectionGets).toBe(1);
    });

    it('throws clearly when the section is not a mirror source and does not call the mirrors endpoint', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(
        async (o: { method: string; path: string }) => {
          if (o.method === 'GET' && o.path === '/hierarchy/233/en') {
            return { id: 233, name: 'Source', parent: 1, sourceOfMirror: false };
          }
          throw new Error(`Unexpected: ${o.method} ${o.path}`);
        },
      );

      await expect(ref.mirrors()).rejects.toThrow(
        /Section 233 is not the source of any mirror \(sourceOfMirror is false\)/,
      );
      const mirrorsCall = (http.request as ReturnType<typeof vi.fn>).mock.calls
        .map((c: unknown[]) => c[0] as { path: string })
        .find((o) => o.path.includes('/mirrors/'));
      expect(mirrorsCall).toBeUndefined();
    });

    it('treats a missing sourceOfMirror as not a source', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(
        async (o: { method: string; path: string }) => {
          if (o.method === 'GET' && o.path === '/hierarchy/233/en') {
            return { id: 233, name: 'Source', parent: 1 };
          }
          throw new Error(`Unexpected: ${o.method} ${o.path}`);
        },
      );
      await expect(ref.mirrors()).rejects.toThrow(/is not the source of any mirror/);
    });
  });

  describe('content.list() works via content property', () => {
    it('content.list() works', async () => {
      const contentDTO = {
        id: 50, contentTypeID: 44, name: 'Test', language: 'en',
        status: 1, elements: {}, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [1],
      };
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path.includes('/contents')) return { children: [{ id: 50, content: contentDTO, printSequence: 1, sortLock: 'UNLOCKED' }], sortType: 0 };
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const items = await ref.content.list();
      expect(items).toHaveLength(1);
      expect(items[0].id).toBe(50);
    });
  });

  describe('tree()', () => {
    const treeResponse = [
      {
        id: 233,
        name: 'Home',
        hasChildren: true,
        isOpen: true,
        subsections: [
          {
            id: 6758,
            name: 'samplesite.terminalfour.com',
            hasChildren: true,
            isOpen: false,
            subsections: [
              { id: 246, name: 'About', hasChildren: false, isOpen: false, subsections: [] },
            ],
          },
          { id: 8257, name: 'alternate-site.com', hasChildren: false, isOpen: false, subsections: [] },
        ],
      },
    ];

    it('returns the section tree with children', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce(treeResponse);

      const tree = await ref.tree();

      expect(tree.id).toBe(233);
      expect(tree.name).toBe('Home');
      expect(tree.children).toHaveLength(2);
      expect(tree.children![0].name).toBe('samplesite.terminalfour.com');
      expect(tree.children![0].children![0].name).toBe('About');
    });

    it('omits children key on leaf nodes', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce(treeResponse);

      const tree = await ref.tree();

      expect(tree.children![1].children).toBeUndefined();
    });

    it('sends POST /hierarchy/section with correct body', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce(treeResponse);

      await ref.tree();

      const callArgs = (http.request as ReturnType<typeof vi.fn>).mock.calls[0][0];
      expect(callArgs.method).toBe('POST');
      expect(callArgs.path).toBe('/hierarchy/section');
      expect(callArgs.body.read.section).toEqual({ id: 233, language: 'en' });
      expect(callArgs.body.read.recursionDepth).toBe(1);
      expect(callArgs.body.read.showFullTree).toBe(true);
      expect(callArgs.body.read.showAllSections).toBe(true);
      expect(callArgs.body.read.explode).toBe(true);
      expect(callArgs.body.read.openNodes).toEqual([233]);
    });

    it('uses language override', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce(treeResponse);

      await ref.tree({ language: 'fr' });

      const callArgs = (http.request as ReturnType<typeof vi.fn>).mock.calls[0][0];
      expect(callArgs.body.read.section.language).toBe('fr');
    });

    it('maps show, link, mirrorType and archive onto the tree nodes', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce([
        {
          id: 233, name: 'Home', status: 0, hasChildren: false, subsections: [],
          visible: false, link: true, 'mirror-type': 'source', archive: true,
        },
      ]);

      const tree = await ref.tree();

      expect(tree).toMatchObject({ show: false, link: true, mirrorType: 'source', archive: true });
    });

    it('returns minimal node when response is empty', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce([]);

      const tree = await ref.tree();

      expect(tree).toEqual({ id: 233, name: '' });
    });
  });

  describe('subsections()', () => {
    it('calls GET /hierarchy/{id}/{language}/subsections', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        children: [
          { id: 246, name: 'Child A', description: 'Desc A', lastModified: 1452597488000, sortLock: 'TOP' },
          { id: 247, name: 'Child B', description: 'Desc B', lastModified: 1452597517000, sortLock: 'TOP' },
        ],
        sortType: 0,
      });

      const subs = await ref.subsections();

      const call = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { path: string };
          return o.path.includes('/subsections');
        },
      );
      expect(call).toBeDefined();
      const opts = call![0] as { method: string; path: string };
      expect(opts.method).toBe('GET');
      expect(opts.path).toContain('/hierarchy/233/en/subsections');
    });

    it('returns mapped subsection objects with Date lastModified', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        children: [
          { id: 246, name: 'Child A', description: 'Desc A', lastModified: 1452597488000, sortLock: 'TOP' },
        ],
        sortType: 0,
      });

      const subs = await ref.subsections();
      expect(subs).toHaveLength(1);
      expect(subs[0].id).toBe(246);
      expect(subs[0].name).toBe('Child A');
      expect(subs[0].lastModified).toBeInstanceOf(Date);
      expect(subs[0].lastModified!.getTime()).toBe(1452597488000);
    });
  });

  describe('editRights()', () => {
    it('returns users and groups with inherited flag', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/hierarchy/233/en') return {
          ...parentSection,
          userIDs: [30],
          inheritedUserIDs: [61],
          groupIDs: [2],
          inheritedGroupIDs: [1],
        };
        if (opts.path === '/user/30') return { id: 30, username: 'admin', firstName: 'Admin', lastName: 'User', emailAddress: 'admin@example.com' };
        if (opts.path === '/user/61') return { id: 61, username: 'editor', firstName: 'Editor', lastName: 'Person', emailAddress: 'editor@example.com' };
        if (opts.path === '/group/topLevelGroups') return [
          { id: 1, name: 'Sample Site', groupChildren: [{ id: 2, name: 'Editors', groupChildren: [] }] },
        ];
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const rights = await ref.editRights();

      expect(rights.users).toHaveLength(2);
      expect(rights.users[0]).toEqual({ id: 30, username: 'admin', firstName: 'Admin', lastName: 'User', emailAddress: 'admin@example.com', inherited: false });
      expect(rights.users[1]).toEqual({ id: 61, username: 'editor', firstName: 'Editor', lastName: 'Person', emailAddress: 'editor@example.com', inherited: true });

      expect(rights.groups).toHaveLength(2);
      expect(rights.groups[0]).toEqual({ id: 2, name: 'Editors', inherited: false });
      expect(rights.groups[1]).toEqual({ id: 1, name: 'Sample Site', inherited: true });
    });

    it('handles empty user/group lists', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/hierarchy/233/en') return { ...parentSection, userIDs: [], inheritedUserIDs: [], groupIDs: [], inheritedGroupIDs: [] };
        if (opts.path === '/group/topLevelGroups') return [];
        throw new Error(`Unexpected: ${opts.path}`);
      });

      const rights = await ref.editRights();
      expect(rights.users).toEqual([]);
      expect(rights.groups).toEqual([]);
    });

    it('falls back gracefully when user lookup fails', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/hierarchy/233/en') return { ...parentSection, userIDs: [99], inheritedUserIDs: [], groupIDs: [], inheritedGroupIDs: [] };
        if (opts.path === '/user/99') throw new Error('Not found');
        if (opts.path === '/group/topLevelGroups') return [];
        throw new Error(`Unexpected: ${opts.path}`);
      });

      const rights = await ref.editRights();
      expect(rights.users).toHaveLength(1);
      expect(rights.users[0].id).toBe(99);
      expect(rights.users[0].username).toBe('User 99');
      expect(rights.users[0].inherited).toBe(false);
    });

    it('falls back to placeholder group names when the group lookup fails', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/hierarchy/233/en') return { ...parentSection, userIDs: [], inheritedUserIDs: [], groupIDs: [2], inheritedGroupIDs: [1] };
        if (opts.path === '/group/topLevelGroups') throw new Error('500 Internal Server Error');
        throw new Error(`Unexpected: ${opts.path}`);
      });

      const rights = await ref.editRights();

      expect(rights.groups).toEqual([
        { id: 2, name: 'Group 2', inherited: false },
        { id: 1, name: 'Group 1', inherited: true },
      ]);
    });

    it('uses a placeholder name for a group missing from the group tree', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/hierarchy/233/en') return { ...parentSection, userIDs: [], inheritedUserIDs: [], groupIDs: [2, 77], inheritedGroupIDs: [] };
        if (opts.path === '/group/topLevelGroups') return [{ id: 2, name: 'Editors', groupChildren: [] }];
        throw new Error(`Unexpected: ${opts.path}`);
      });

      const rights = await ref.editRights();

      expect(rights.groups).toEqual([
        { id: 2, name: 'Editors', inherited: false },
        { id: 77, name: 'Group 77', inherited: false },
      ]);
    });
  });

  describe('setEditRights()', () => {
    it('merges new users into existing userIDs', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return { ...parentSection, userIDs: [30], groupIDs: [1] };
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/en') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await ref.setEditRights({ users: [61] });

      const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
      );
      const body = (putCall![0] as { body: { userIDs: number[]; groupIDs: number[] } }).body;
      expect(body.userIDs).toEqual([30, 61]);
      expect(body.groupIDs).toEqual([1]);
    });

    it('merges new groups into existing groupIDs', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return { ...parentSection, userIDs: [30], groupIDs: [1] };
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/en') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await ref.setEditRights({ groups: [2, 3] });

      const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
      );
      const body = (putCall![0] as { body: { userIDs: number[]; groupIDs: number[] } }).body;
      expect(body.groupIDs).toEqual([1, 2, 3]);
      expect(body.userIDs).toEqual([30]);
    });

    it('deduplicates when adding existing IDs', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return { ...parentSection, userIDs: [30], groupIDs: [] };
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/en') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await ref.setEditRights({ users: [30, 61] });

      const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
      );
      const body = (putCall![0] as { body: { userIDs: number[] } }).body;
      expect(body.userIDs).toEqual([30, 61]);
    });

    it('throws when neither users nor groups provided', async () => {
      await expect(ref.setEditRights({})).rejects.toThrow('setEditRights requires at least one of users or groups');
    });
  });

  describe('removeEditRights()', () => {
    it('removes specified users from userIDs', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return { ...parentSection, userIDs: [30, 61], groupIDs: [1, 2] };
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/en') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await ref.removeEditRights({ users: [30] });

      const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
      );
      const body = (putCall![0] as { body: { userIDs: number[]; groupIDs: number[] } }).body;
      expect(body.userIDs).toEqual([61]);
      expect(body.groupIDs).toEqual([1, 2]);
    });

    it('removes specified groups from groupIDs', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return { ...parentSection, userIDs: [30], groupIDs: [1, 2] };
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/en') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await ref.removeEditRights({ groups: [1] });

      const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
      );
      const body = (putCall![0] as { body: { userIDs: number[]; groupIDs: number[] } }).body;
      expect(body.groupIDs).toEqual([2]);
      expect(body.userIDs).toEqual([30]);
    });

    it('throws when neither users nor groups provided', async () => {
      await expect(ref.removeEditRights({})).rejects.toThrow('removeEditRights requires at least one of users or groups');
    });
  });

  describe('contentTypes()', () => {
    it('returns content types with name, description, and scope', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/hierarchy/233/en') return {
          ...parentSection,
          contentTypeScopes: [
            { id: 44, scope: 1, inherited: true },
            { id: 343, scope: 0, inherited: false },
          ],
        };
        if (opts.path === '/contenttype') return [
          { id: 44, name: 'Article', description: 'A news article' },
          { id: 343, name: 'All Elements', description: 'Content type with all element types' },
        ];
        throw new Error(`Unexpected: ${opts.path}`);
      });

      const types = await ref.contentTypes();
      expect(types).toHaveLength(2);
      expect(types[0]).toEqual({ id: 44, name: 'Article', description: 'A news article', scope: 'branch', inherited: true });
      expect(types[1]).toEqual({ id: 343, name: 'All Elements', description: 'Content type with all element types', scope: 'section', inherited: false });
    });

    it('returns empty array when no content type scopes', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/hierarchy/233/en') return { ...parentSection, contentTypeScopes: [] };
        throw new Error(`Unexpected: ${opts.path}`);
      });

      const types = await ref.contentTypes();
      expect(types).toEqual([]);
    });

    it('falls back to generic name when content type not found', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/hierarchy/233/en') return {
          ...parentSection,
          contentTypeScopes: [{ id: 999, scope: 0, inherited: false }],
        };
        if (opts.path === '/contenttype') return [];
        throw new Error(`Unexpected: ${opts.path}`);
      });

      const types = await ref.contentTypes();
      expect(types).toHaveLength(1);
      expect(types[0].name).toBe('Content Type 999');
      expect(types[0].description).toBe('');
    });
  });

  describe('setContentTypes()', () => {
    it('adds new content types to the section\'s own and leaves inherited ones out of the PUT', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return {
          ...parentSection,
          contentTypeScopes: [{ id: 44, scope: 1, inherited: true }],
        };
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/en') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await ref.setContentTypes([{ id: 343, scope: 'section' }]);

      const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
      );
      expect(putCall).toBeDefined();
      const body = (putCall![0] as { body: { contentTypeScopes: Array<{ id: number; scope: number }> } }).body;
      expect(body.contentTypeScopes).toEqual([{ id: 343, scope: 0, inherited: false }]);
    });

    it('updates scope of existing content type', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return {
          ...parentSection,
          contentTypeScopes: [{ id: 44, scope: 0, inherited: false }],
        };
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/en') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await ref.setContentTypes([{ id: 44, scope: 'branch' }]);

      const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
      );
      const body = (putCall![0] as { body: { contentTypeScopes: Array<{ id: number; scope: number }> } }).body;
      expect(body.contentTypeScopes).toHaveLength(1);
      expect(body.contentTypeScopes[0]).toEqual({ id: 44, scope: 1, inherited: false });
    });

    it('throws when empty array provided', async () => {
      await expect(ref.setContentTypes([])).rejects.toThrow('setContentTypes requires at least one content type');
    });
  });

  describe('removeContentTypes()', () => {
    it('removes specified content types and PUTs', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return {
          ...parentSection,
          contentTypeScopes: [
            { id: 44, scope: 1, inherited: false },
            { id: 343, scope: 0, inherited: false },
            { id: 43, scope: 1, inherited: false },
          ],
        };
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/en') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await ref.removeContentTypes([44, 343]);

      const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
      );
      const body = (putCall![0] as { body: { contentTypeScopes: Array<{ id: number }> } }).body;
      expect(body.contentTypeScopes).toHaveLength(1);
      expect(body.contentTypeScopes[0].id).toBe(43);
    });

    it('throws when empty array provided', async () => {
      await expect(ref.removeContentTypes([])).rejects.toThrow('removeContentTypes requires at least one content type ID');
    });
  });

  describe('publish()', () => {
    const singleChannel = [{ id: 1, name: 'Sample Site', description: '' }];
    const multipleChannels = [
      { id: 1, name: 'Sample Site', description: '' },
      { id: 3, name: 'Example Channel', description: '' },
    ];

    it('auto-selects channel when section has only one', async () => {
      let postBody: unknown = null;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: unknown }) => {
        if (opts.method === 'GET' && opts.path.includes('/channel/publishables/')) return singleChannel;
        if (opts.method === 'POST' && opts.path === '/task/repository') { postBody = opts.body; return undefined; }
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await ref.publish();

      const body = postBody as Record<string, unknown>;
      expect(body.channel).toBe(1);
      expect(body.taskType).toBe('channelPublish');
      expect(body.sections).toEqual([233]);
      expect(body.branch).toBe(false);
      expect(body.taskLevel).toBe('section');
    });

    it('publishes branch when branch: true', async () => {
      let postBody: unknown = null;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: unknown }) => {
        if (opts.method === 'GET' && opts.path.includes('/channel/publishables/')) return singleChannel;
        if (opts.method === 'POST' && opts.path === '/task/repository') { postBody = opts.body; return undefined; }
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await ref.publish({ branch: true });

      const body = postBody as Record<string, unknown>;
      expect(body.branch).toBe(true);
      expect(body.taskLevel).toBe('branch');
    });

    it('uses explicit channelId when provided', async () => {
      let postBody: unknown = null;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: unknown }) => {
        if (opts.method === 'GET' && opts.path.includes('/channel/publishables/')) return multipleChannels;
        if (opts.method === 'POST' && opts.path === '/task/repository') { postBody = opts.body; return undefined; }
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await ref.publish({ channelId: 3 });

      expect((postBody as Record<string, unknown>).channel).toBe(3);
    });

    it('throws when section has multiple channels and no channelId provided', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path.includes('/channel/publishables/')) return multipleChannels;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await expect(ref.publish()).rejects.toThrow('belongs to multiple channels');
      await expect(ref.publish()).rejects.toThrow('Sample Site (1)');
      await expect(ref.publish()).rejects.toThrow('Example Channel (3)');
    });

    it('throws when channelId is not in publishable channels', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path.includes('/channel/publishables/')) return singleChannel;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await expect(ref.publish({ channelId: 99 })).rejects.toThrow('Channel 99 is not a publishable channel');
      await expect(ref.publish({ channelId: 99 })).rejects.toThrow('Sample Site (1)');
    });

    it('throws when section has no publishable channels', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path.includes('/channel/publishables/')) return [];
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await expect(ref.publish()).rejects.toThrow('no publishable channels');
    });

    it('sends correct body shape', async () => {
      let postBody: unknown = null;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: unknown }) => {
        if (opts.method === 'GET' && opts.path.includes('/channel/publishables/')) return singleChannel;
        if (opts.method === 'POST' && opts.path === '/task/repository') { postBody = opts.body; return undefined; }
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await ref.publish();

      const body = postBody as Record<string, unknown>;
      expect(body).toEqual({
        taskType: 'channelPublish',
        channel: 1,
        sections: [233],
        branch: false,
        publishCompleteChannel: false,
        publishOptions: { publishArchiveSections: true },
        taskLevel: 'section',
        selectedLanguage: 'en',
      });
    });

    it('uses language override', async () => {
      let postBody: unknown = null;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: unknown }) => {
        if (opts.method === 'GET' && opts.path.includes('/channel/publishables/')) return singleChannel;
        if (opts.method === 'POST' && opts.path === '/task/repository') { postBody = opts.body; return undefined; }
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await ref.publish({ language: 'fr' });

      expect((postBody as Record<string, unknown>).selectedLanguage).toBe('fr');
    });

    it('calls GET /channel/publishables/{sectionId}/publish', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/channel/publishables/233/publish') return singleChannel;
        if (opts.method === 'POST' && opts.path === '/task/repository') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await ref.publish();

      const getCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'GET',
      );
      expect((getCall![0] as { path: string }).path).toBe('/channel/publishables/233/publish');
    });
  });
});

describe('SectionRef — read-only guard for a mirrored section', () => {
  let http: HttpClient;
  let ref: SectionRef;

  const mirrorSection = { id: 233, name: 'Mirror', parent: 1, status: 0, mirrorOf: 8817 };

  beforeEach(() => {
    http = mockHttpClient();
    (SectionRef as unknown as { metaTagCache: unknown }).metaTagCache = null;
    ref = new SectionRef(http, 233, 'en');
  });

  function allMock(result: unknown) {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return result;
      if (opts.method === 'GET' && opts.path === '/meta') return [];
      throw new Error(`Blocked path should not be reached: ${opts.method} ${opts.path}`);
    });
  }

  function writeCalls() {
    return (http.request as ReturnType<typeof vi.fn>).mock.calls
      .map((c: unknown[]) => c[0] as { method: string })
      .filter((o) => o.method === 'PUT' || o.method === 'POST');
  }

  const err = /Cannot modify section 233: it is a mirror of section 8817/;

  it('update() throws and makes no write', async () => {
    allMock(mirrorSection);
    await expect(ref.update({ name: 'New' })).rejects.toThrow(err);
    expect(writeCalls()).toHaveLength(0);
  });

  it('setPageLayouts() throws and makes no write', async () => {
    allMock(mirrorSection);
    await expect(ref.setPageLayouts([{ channelId: 1, pageLayout: 5 }])).rejects.toThrow(err);
    expect(writeCalls()).toHaveLength(0);
  });

  it('setMetaDatas() throws and makes no write', async () => {
    allMock(mirrorSection);
    await expect(ref.setMetaDatas({ 'og:title': 'x' })).rejects.toThrow(err);
    expect(writeCalls()).toHaveLength(0);
  });

  it('setEditRights() throws and makes no write', async () => {
    allMock(mirrorSection);
    await expect(ref.setEditRights({ users: [30] })).rejects.toThrow(err);
    expect(writeCalls()).toHaveLength(0);
  });

  it('removeEditRights() throws and makes no write', async () => {
    allMock(mirrorSection);
    await expect(ref.removeEditRights({ users: [30] })).rejects.toThrow(err);
    expect(writeCalls()).toHaveLength(0);
  });

  it('setOwner() throws and makes no write', async () => {
    allMock(mirrorSection);
    await expect(ref.setOwner(30)).rejects.toThrow(err);
    expect(writeCalls()).toHaveLength(0);
  });

  it('setContentTypes() throws and makes no write', async () => {
    allMock(mirrorSection);
    await expect(ref.setContentTypes([{ id: 44, scope: 'section' }])).rejects.toThrow(err);
    expect(writeCalls()).toHaveLength(0);
  });

  it('removeContentTypes() throws and makes no write', async () => {
    allMock(mirrorSection);
    await expect(ref.removeContentTypes([44])).rejects.toThrow(err);
    expect(writeCalls()).toHaveLength(0);
  });

  it('addSection() throws and makes no write', async () => {
    allMock(mirrorSection);
    await expect(ref.addSection({ name: 'Child' })).rejects.toThrow(err);
    expect(writeCalls()).toHaveLength(0);
  });

  it('delete() is ALLOWED on a mirrored section (uses the server DELETE endpoint)', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.method === 'DELETE' && opts.path === '/hierarchy/233') return undefined;
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });
    await expect(ref.delete()).resolves.toBeUndefined();
    const del = (http.request as ReturnType<typeof vi.fn>).mock.calls
      .map((c: unknown[]) => c[0] as { method: string; path: string })
      .find((o) => o.method === 'DELETE');
    expect(del).toBeDefined();
    expect(del!.path).toBe('/hierarchy/233');
  });

  it('purge() is ALLOWED on a mirrored (inactive) section', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return { ...mirrorSection, status: 2 };
      if (opts.method === 'POST' && opts.path === '/hierarchy/purge') return undefined;
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });
    await expect(ref.purge()).resolves.toBeUndefined();
    const purge = (http.request as ReturnType<typeof vi.fn>).mock.calls
      .map((c: unknown[]) => c[0] as { method: string; path: string })
      .find((o) => o.method === 'POST' && o.path === '/hierarchy/purge');
    expect(purge).toBeDefined();
  });

  it('move() is ALLOWED on a mirrored section (destination is not a mirror)', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.method === 'GET' && opts.path === '/hierarchy/500/en') return { id: 500, name: 'Dest', parent: 1 };
      if (opts.method === 'MOVE') return undefined;
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });
    await expect(ref.move(500)).resolves.toBeUndefined();
    const moveCall = (http.request as ReturnType<typeof vi.fn>).mock.calls
      .map((c: unknown[]) => c[0] as { method: string })
      .find((o) => o.method === 'MOVE');
    expect(moveCall).toBeDefined();
  });
});

describe('SectionRef — length validation', () => {
  let http: HttpClient;
  let ref: SectionRef;

  const parent = {
    id: 233, name: 'Parent', parent: 100,
    channels: [{ id: 3, pageLayout: 0, inheritedPageLayout: 0 }],
    accessControl: { id: 0, type: 38, enabled: false, active: false },
    metaData: { id: 0, type: 0, enabled: false, active: false },
  };

  beforeEach(() => {
    http = mockHttpClient();
    ref = new SectionRef(http, 233, 'en');
    invalidateAllCaches();
  });

  describe('addSection()', () => {
    it('rejects an over-length name before creating and makes no POST', async () => {
      const calls: Array<{ method: string; path: string }> = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        calls.push(opts);
        if (opts.path === '/validationrule/section') return SECTION_VALIDATION_RULES;
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return parent;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await expect(ref.addSection({ name: 'x'.repeat(51) })).rejects.toThrow(
        'Section name is too long (51 characters). The maximum is 50.',
      );
      expect(calls.some((c) => c.method === 'POST')).toBe(false);
    });

    it('allows a name at the limit', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: unknown }) => {
        if (opts.path === '/validationrule/section') return SECTION_VALIDATION_RULES;
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return parent;
        if (opts.method === 'POST' && opts.path === '/hierarchy/en') return { id: 500, name: 'x'.repeat(50), parent: 233 };
        if (opts.method === 'GET' && opts.path === '/hierarchy/500/en') return { id: 500, name: 'x'.repeat(50), parent: 233 };
        if (opts.path === '/config/hierarchy.metaDataContentType') return { name: 'x', type: 'contentType', value: '0' };
        return undefined;
      });

      await expect(ref.addSection({ name: 'x'.repeat(50) })).resolves.toBeDefined();
    });
  });

  describe('update()', () => {
    const currentSection = { id: 233, name: 'Old', parent: 100, status: '0', show: true, channels: [] };

    it('rejects an over-length name before PUTting', async () => {
      const calls: Array<{ method: string; path: string }> = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        calls.push(opts);
        if (opts.path === '/validationrule/section') return SECTION_VALIDATION_RULES;
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return currentSection;
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/en') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await expect(ref.update({ name: 'x'.repeat(51) })).rejects.toThrow(
        'Section name is too long (51 characters). The maximum is 50.',
      );
      expect(calls.some((c) => c.method === 'PUT')).toBe(false);
    });

    it('does not validate length when name is omitted', async () => {
      const calls: Array<{ method: string; path: string }> = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: unknown }) => {
        calls.push(opts);
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return { ...currentSection };
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/en') return undefined;
        if (opts.path === META_DATA_CONFIG_PATH) return NO_INSTANCE_META_DATA_TYPE;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await expect(ref.update({ status: 'pending' })).resolves.toBeDefined();
      expect(calls.some((c) => c.path === '/validationrule/section')).toBe(false);
    });
  });

  describe('update() delegates to the mutable save path', () => {
    const MAX_LENGTH = 50;
    const overLength = 'x'.repeat(MAX_LENGTH + 1);
    const storedSection = {
      id: 233, name: 'Old', parent: 100, status: '0', show: true, channels: [],
      'output-uri': 'old-uri', 'file-name': 'old-file', archive: false,
    };
    const mirrorSection = { ...storedSection, mirrorOf: 8817, sourceOfMirror: false };
    type RecordedCall = { method: string; path: string; body?: Record<string, any> };

    let calls: RecordedCall[];
    let currentSection: Record<string, unknown>;

    beforeEach(() => {
      calls = [];
      currentSection = { ...storedSection };
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: RecordedCall) => {
        calls.push(opts);
        if (opts.path === '/validationrule/section') return SECTION_VALIDATION_RULES;
        if (opts.method === 'GET' && opts.path === '/hierarchy/233/en') return currentSection;
        if (opts.method === 'PUT' && opts.path === '/hierarchy/233/en') {
          currentSection = { ...currentSection, ...opts.body };
          return undefined;
        }
        if (opts.path === META_DATA_CONFIG_PATH) return NO_INSTANCE_META_DATA_TYPE;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });
    });

    const sectionWrite = () => calls.find((call) => call.method === 'PUT')!.body!;
    const writes = () => calls.filter((call) => call.method !== 'GET' && call.path !== '/validationrule/section');

    it('writes outputUri, filename and archive and returns an item that reflects them', async () => {
      const item = await ref.update({ outputUri: 'new-uri', filename: 'new-file', archive: true });
      expect(sectionWrite()).toMatchObject({ 'output-uri': 'new-uri', 'file-name': 'new-file', archive: true });
      expect(item.outputUri).toBe('new-uri');
      expect(item.filename).toBe('new-file');
      expect(item.archive).toBe(true);
    });

    it('keeps an unmapped stored status code when only the name changes', async () => {
      currentSection = { ...storedSection, status: '5' };
      await ref.update({ name: 'Renamed' });
      expect(sectionWrite()).toMatchObject({ name: 'Renamed', status: '5' });
    });

    it('keeps the stored values of omitted options', async () => {
      await ref.update({ name: 'Renamed' });
      expect(sectionWrite()).toMatchObject({
        name: 'Renamed', show: true, status: '0', 'output-uri': 'old-uri', 'file-name': 'old-file', archive: false,
      });
    });

    it('sends the same section body as the equivalent get(), assign and save()', async () => {
      await ref.update({ name: 'Renamed', show: false, status: 'pending', outputUri: 'u', filename: 'f', archive: true });
      const updateBody = sectionWrite();
      currentSection = { ...storedSection };
      calls.length = 0;
      const item = await ref.get();
      Object.assign(item, { name: 'Renamed', show: false, status: 'pending', outputUri: 'u', filename: 'f', archive: true });
      await item.save();
      expect(sectionWrite()).toEqual(updateBody);
    });

    it.each([
      ['name', { name: overLength }, 'Section name is too long (51 characters). The maximum is 50.'],
      ['outputUri', { outputUri: overLength }, 'Section output URI is too long (51 characters). The maximum is 50.'],
      ['filename', { filename: overLength }, 'Section filename is too long (51 characters). The maximum is 50.'],
    ])('rejects an over-length %s before any write', async (_label, data, message) => {
      await expect(ref.update(data)).rejects.toThrow(message);
      expect(writes()).toHaveLength(0);
    });

    it('rejects a blank name before any request', async () => {
      await expect(ref.update({ name: '  ' })).rejects.toThrow('Section name cannot be empty');
      expect(calls).toHaveLength(0);
    });

    it('rejects a mirrored section without a write', async () => {
      currentSection = { ...mirrorSection };
      await expect(ref.update({ name: 'Renamed' })).rejects.toThrow(
        'Cannot modify section 233: it is a mirror of section 8817 and is read-only.',
      );
      expect(writes()).toHaveLength(0);
    });

    it('rejects an unsupported key before any request and lists the supported ones', async () => {
      await expect(
        ref.update({ nmae: 'typo' } as unknown as Parameters<SectionRef['update']>[0]),
      ).rejects.toThrow('Unknown option "nmae" for section.update(). Supported options: name, show, status, outputUri, filename, archive, customFields');
      expect(calls).toHaveLength(0);
    });

    it('does not read the custom fields before writing when none are passed', async () => {
      currentSection = { ...storedSection, metaData: { id: 42, type: 75, enabled: true, active: true } };
      await ref.update({ name: 'Renamed' });
      const callsBeforeWrite = calls.slice(0, calls.findIndex((call) => call.method === 'PUT'));
      expect(callsBeforeWrite.some((call) => call.path.startsWith('/content'))).toBe(false);
    });

    describe('with customFields', () => {
      const metaElements = [
        { id: 1, name: 'Name', type: 1, sequence: 0 },
        { id: 2, name: 'Title', type: 1, sequence: 1 },
      ];
      const metaTemplate = {
        contentType: { id: 75, contentTypeElements: metaElements },
        channels: [], canPublishNow: true, canSaveAndApprove: true,
      };

      beforeEach(() => {
        const sectionHandler = (http.request as RequestMock).getMockImplementation()!;
        (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: RecordedCall) => {
          if (opts.path === '/type/') return ELEMENT_TYPES;
          if (opts.path === '/content/type/75/233') return metaTemplate;
          if (opts.path === '/contenttype/75') return { id: 75, contentTypeElements: metaElements };
          if (opts.method === 'POST' && opts.path === '/content/233/en') {
            calls.push(opts);
            return { id: 77, contentTypeID: 75, name: opts.body!.name, language: 'en', status: 1, elements: opts.body!.elements, version: '1.0', owner: { id: 0, type: 'USER' }, channels: [] };
          }
          return sectionHandler(opts);
        });
      });

      it('creates the metadata content with the new name when renaming and passing customFields together', async () => {
        currentSection = { ...storedSection, metaData: { id: 0, type: 75, enabled: true, active: true } };
        await ref.update({ name: 'Renamed', customFields: { Title: 'New Title' } });
        const create = calls.find((call) => call.method === 'POST' && call.path === '/content/233/en');
        expect(create!.body!.name).toBe('Renamed');
        expect(create!.body!.elements['Name#1:1']).toBe('Renamed');
        expect(create!.body!.elements['Title#2:1']).toBe('New Title');
      });

      it('throws when no metadata content type is configured', async () => {
        currentSection = { ...storedSection, metaData: { id: 0, type: 0, enabled: false, active: false } };
        const sectionHandler = (http.request as RequestMock).getMockImplementation()!;
        (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: RecordedCall) => {
          if (opts.path === '/config/hierarchy.metaDataContentType') return { name: 'x', type: 'contentType', value: '0' };
          return sectionHandler(opts);
        });
        await expect(ref.update({ customFields: { Title: 'x' } })).rejects.toThrow('no Section Meta Data content type is configured');
      });
    });
  });

  describe('caching', () => {
    const RULES_PATH = '/validationrule/section';
    const RULES_RESPONSE_DELAY_MS = 20;
    type RecordedCall = { method: string; path: string };

    function mockSectionEndpoints(client: HttpClient, rulesDelayMs = 0): RecordedCall[] {
      const calls: RecordedCall[] = [];
      (client.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: RecordedCall) => {
        calls.push(opts);
        if (opts.path === RULES_PATH) {
          if (rulesDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, rulesDelayMs));
          return SECTION_VALIDATION_RULES;
        }
        if (opts.method === 'GET') return { id: 233, name: 'Old', parent: 100, status: '0', show: true, channels: [] };
        if (opts.method === 'PUT') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });
      return calls;
    }

    const ruleFetches = (calls: RecordedCall[]) => calls.filter((c) => c.path === RULES_PATH);

    it('fetches GET /validationrule/section once across multiple operations', async () => {
      const calls = mockSectionEndpoints(http);

      await ref.update({ name: 'First' });
      await ref.update({ name: 'Second' });

      expect(ruleFetches(calls)).toHaveLength(1);
    });

    it('re-fetches GET /validationrule/section after the cache is invalidated', async () => {
      const calls = mockSectionEndpoints(http);

      await ref.update({ name: 'First' });
      invalidateAllCaches();
      await ref.update({ name: 'Second' });

      expect(ruleFetches(calls)).toHaveLength(2);
    });

    it('shares one in-flight rules fetch across concurrent operations', async () => {
      const calls = mockSectionEndpoints(http, RULES_RESPONSE_DELAY_MS);

      await Promise.all([ref.update({ name: 'A' }), ref.update({ name: 'B' })]);

      expect(ruleFetches(calls)).toHaveLength(1);
    });

    it('shares the cache across SectionRef instances on the same client', async () => {
      const calls: Array<{ method: string; path: string }> = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        calls.push(opts);
        if (opts.path === '/validationrule/section') return SECTION_VALIDATION_RULES;
        if (opts.method === 'GET') return { id: 1, name: 'Old', parent: 100, status: '0', show: true, channels: [] };
        if (opts.method === 'PUT') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await new SectionRef(http, 1, 'en').update({ name: 'A' });
      await new SectionRef(http, 2, 'en').update({ name: 'B' });

      const ruleFetches = calls.filter((c) => c.path === '/validationrule/section');
      expect(ruleFetches).toHaveLength(1);
    });
  });
});describe('section caches and stale responses', () => {
  const RESPONSE_DELAY_MS = 20;
  const SECTION_RULES_PATH = '/validationrule/section';
  const SECTION_PATH = '/hierarchy/233/en';
  const MIRRORED_SECTION = { id: 233, name: 'Mirror', parent: 1, mirrorOf: 8817, sourceOfMirror: false };
  const SOURCE_SECTION = { id: 233, name: 'Source', parent: 1, sourceOfMirror: true };
  let http: HttpClient;

  beforeEach(() => {
    invalidateAllCaches();
    http = { request: vi.fn() } as unknown as HttpClient;
  });

  const mockDelayedResponses = (responsesByPath: Record<string, unknown[]>): RecordedCall[] => {
    const calls: RecordedCall[] = [];
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: RecordedCall) => {
      const callIndex = fetchesOf(calls, opts.path).length;
      calls.push({ method: opts.method, path: opts.path });
      const responses = responsesByPath[opts.path];
      if (!responses) throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      await delay(RESPONSE_DELAY_MS);
      return nth(responses, callIndex);
    });
    return calls;
  };

  it('does not keep section validation rules whose request resolves after invalidateAllCaches()', async () => {
    const rulesV2 = { ...SECTION_VALIDATION_RULES, name: [{ msgTemplate: 'maxLength', maxLength: 80 }] };
    const calls = mockDelayedResponses({ [SECTION_RULES_PATH]: [SECTION_VALIDATION_RULES, rulesV2] });
    const rules = new SectionValidationRules(http);
    const inFlight = rules.section();
    invalidateAllCaches();
    await inFlight;
    expect(await rules.section()).toEqual(rulesV2);
    expect(fetchesOf(calls, SECTION_RULES_PATH)).toHaveLength(2);
  });
  it('does not share a pending section rules request with a lookup started after invalidateAllCaches()', async () => {
    const rulesV2 = { ...SECTION_VALIDATION_RULES, name: [{ msgTemplate: 'maxLength', maxLength: 80 }] };
    const calls = mockDelayedResponses({ [SECTION_RULES_PATH]: [SECTION_VALIDATION_RULES, rulesV2] });
    const rules = new SectionValidationRules(http);
    const beforeClear = rules.section();
    invalidateAllCaches();
    const afterClear = rules.section();
    expect(await afterClear).toEqual(rulesV2);
    expect(await beforeClear).toEqual(SECTION_VALIDATION_RULES);
    expect(fetchesOf(calls, SECTION_RULES_PATH)).toHaveLength(2);
  });

  it('does not keep a mirror status whose request resolves after invalidateAllCaches()', async () => {
    const calls = mockDelayedResponses({ [SECTION_PATH]: [{ id: 233, name: 'Home', parent: 1 }, MIRRORED_SECTION] });
    const inFlight = assertSectionNotMirroredCached(http, 233, 'en');
    invalidateAllCaches();
    await inFlight;
    await expect(assertSectionNotMirroredCached(http, 233, 'en')).rejects.toThrow('it is a mirror of section 8817');
    expect(fetchesOf(calls, SECTION_PATH)).toHaveLength(2);
  });

  it('does not keep a mirror status seeded by mirrors() after invalidateAllCaches()', async () => {
    const calls = mockDelayedResponses({
      [SECTION_PATH]: [SOURCE_SECTION, MIRRORED_SECTION],
      '/hierarchy/233/mirrors/en': [[]],
    });
    const ref = new SectionRef(http, 233, 'en');
    const inFlight = ref.mirrors();
    invalidateAllCaches();
    await inFlight;
    await expect(assertSectionNotMirroredCached(http, 233, 'en')).rejects.toThrow('it is a mirror of section 8817');
    expect(fetchesOf(calls, SECTION_PATH)).toHaveLength(2);
  });
});
