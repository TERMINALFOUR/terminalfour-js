import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ChannelResource, Channel, CHANNEL_UPDATE_OPTIONS } from '../src/resources/channel-resource.js';
import type { CreateChannelData, CreateMicrositeData } from '../src/resources/channel-resource.js';
import { HttpClient } from '../src/http-client.js';
import { T4ApiError } from '../src/errors.js';

interface RecordedRequest {
  method: string;
  path: string;
  body?: Record<string, unknown>;
}

const PARENT_ROOT = 8257;
const MICROSITE_ROOT = 8268;
const UNRELATED_ROOT = 9000;
const HOMEPAGE_LAYOUT_ID = 5;
const MICROSITE_LAYOUT_ID = 2309;
const ENGLISH = { code: 'en', name: 'English', charset: 'ISO-8859-15', disclaimer: '' };
const SPANISH = { code: 'es', name: 'Spanish', charset: 'UTF-8', disclaimer: '' };

const SECTION_PARENTS: Record<number, number> = {
  [PARENT_ROOT]: 1,
  [MICROSITE_ROOT]: PARENT_ROOT,
  [UNRELATED_ROOT]: 1,
  1: 0,
};

function rawChannel(overrides: Record<string, unknown> = {}) {
  return {
    id: 8,
    name: 'Dummy Channel',
    description: 'An example channel',
    type: 'text/html',
    defaultLanguage: 'en',
    secondaryPublishLanguage: '',
    rootSectionID: PARENT_ROOT,
    fileOutputPath: '/dev/null/',
    indexFileName: 'index.php',
    baseHref: '/',
    siteRoot: '/',
    channelPublishURL: 'https://example.com',
    fullTextType: 'text/fulltext',
    fullTextExtension: 'php',
    pathCaseModifier: 10,
    languages: [{ ...ENGLISH, modified: false, disclaimer: 'Kept disclaimer' }],
    microSites: [],
    permittedFileExtensions: [],
    mediaPublishRules: [{ channelID: 8, publishRule: 0, mediaTypeID: 1 }],
    channelFullTextDisplayPeriod: { id: 8, channelID: 8, enabled: true, filter: 'text/fulltext', period: 0 },
    appliedPageLayout: { channelID: 8, sectionID: PARENT_ROOT, pageLayoutID: HOMEPAGE_LAYOUT_ID, inheritablePageLayoutID: 0 },
    ...overrides,
  };
}

function rawMicrosite(overrides: Record<string, unknown> = {}) {
  return {
    id: 9,
    name: 'Example microsite',
    description: '',
    parentChannelID: 8,
    rootSectionID: MICROSITE_ROOT,
    fileOutputPath: '/dev/null/',
    indexFileName: 'index.html',
    baseHref: '',
    siteRoot: '/',
    channelPublishURL: '',
    fullTextType: 'text/full',
    fullTextExtension: 'php',
    languages: [],
    microSites: [],
    permittedFileExtensions: [],
    appliedPageLayout: { channelID: 8, sectionID: MICROSITE_ROOT, pageLayoutID: MICROSITE_LAYOUT_ID, inheritablePageLayoutID: 0 },
    ...overrides,
  };
}

const PAGE_LAYOUTS = [
  { id: HOMEPAGE_LAYOUT_ID, name: 'Homepage' },
  { id: MICROSITE_LAYOUT_ID, name: 'Campaign' },
  { id: 77, name: 'Duplicate' },
  { id: 78, name: 'Duplicate' },
];

function notFound(path: string): T4ApiError {
  return new T4ApiError({ statusCode: 404, statusText: 'Not Found', responseBody: {}, requestUrl: path, requestMethod: 'GET' });
}

interface Instance {
  channels: Record<number, unknown>;
  channelList?: unknown;
  createResponse?: unknown;
}

function mockInstance(http: HttpClient, instance: Instance): RecordedRequest[] {
  const requests: RecordedRequest[] = [];
  (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (options: RecordedRequest) => {
    requests.push(options);
    const { method, path } = options;
    if (method === 'GET' && path === '/language') return [ENGLISH, SPANISH];
    if (method === 'GET' && path === '/pageLayout') return PAGE_LAYOUTS;
    if (method === 'GET' && path === '/channel') return instance.channelList ?? [];
    if (method === 'GET' && path.startsWith('/channel/')) {
      const channel = instance.channels[Number(path.split('/')[2])];
      if (!channel) throw notFound(path);
      return channel;
    }
    if (method === 'GET' && path.startsWith('/hierarchy/')) {
      const sectionId = Number(path.split('/')[2]);
      if (!(sectionId in SECTION_PARENTS)) throw notFound(path);
      return { id: sectionId, parent: SECTION_PARENTS[sectionId] };
    }
    if (method === 'POST' && path === '/channel') return instance.createResponse;
    return undefined;
  });
  return requests;
}

const writesOf = (requests: RecordedRequest[]) => requests.filter((r) => r.method !== 'GET');
const bodyOf = (request: RecordedRequest) => request.body as Record<string, unknown>;

const validChannelData: CreateChannelData = {
  name: 'Intranet',
  defaultLayout: 'text/html',
  rootSection: PARENT_ROOT,
  languages: ['en'],
  defaultLanguage: 'en',
  fileOutputPath: '/dev/null/',
  indexFileName: 'index.php',
  siteRoot: '/',
  pageLayout: 'Homepage',
  defaultFullTextLayout: 'text/fulltext',
  fullTextExtension: 'php',
};

const validMicrositeData: CreateMicrositeData = {
  parent: 8,
  name: 'Campaign',
  rootSection: MICROSITE_ROOT,
  pageLayout: 'Campaign',
};

describe('channel writes', () => {
  let http: HttpClient;
  let resource: ChannelResource;
  let instance: Instance;
  let requests: RecordedRequest[];

  beforeEach(() => {
    http = { request: vi.fn() } as unknown as HttpClient;
    resource = new ChannelResource(http);
    instance = { channels: { 8: rawChannel(), 9: rawMicrosite() }, createResponse: rawChannel() };
    requests = mockInstance(http, instance);
  });

  describe('reading the new properties', () => {
    it('resolves the page layout name', async () => {
      const channel = await resource.get(8);
      expect(channel.pageLayout).toBe('Homepage');
    });

    it('reads an unmapped page layout as unknown', async () => {
      instance.channels[8] = rawChannel({ appliedPageLayout: { sectionID: PARENT_ROOT, pageLayoutID: 999 } });
      const channel = await resource.get(8);
      expect(channel.pageLayout).toBe('unknown (999)');
    });

    it('has no parentId on a top-level channel', async () => {
      const channel = await resource.get(8);
      expect(channel.parentId).toBeUndefined();
    });

    it('exposes the parent channel on a microsite', async () => {
      const microsite = await resource.get(9);
      expect(microsite.parentId).toBe(8);
    });

    it('exposes the secondary publish language', async () => {
      instance.channels[8] = rawChannel({ secondaryPublishLanguage: 'en' });
      const channel = await resource.get(8);
      expect(channel.secondaryPublishLanguage).toBe('en');
    });
  });

  describe('create() a channel', () => {
    it('returns a Channel read back from the response', async () => {
      const channel = await resource.create(validChannelData);
      expect(channel).toBeInstanceOf(Channel);
      expect(channel.id).toBe(8);
    });

    it('posts the resolved page layout, languages and root section', async () => {
      await resource.create(validChannelData);
      const [write] = writesOf(requests);
      const body = bodyOf(write);
      expect(write).toMatchObject({ method: 'POST', path: '/channel' });
      expect(body.rootSectionID).toBe(PARENT_ROOT);
      expect(body.appliedPageLayout).toEqual({ sectionID: PARENT_ROOT, pageLayoutID: HOMEPAGE_LAYOUT_ID, inheritablePageLayoutID: '' });
      expect(body.languages).toEqual([ENGLISH]);
      expect(body.type).toBe('text/html');
      expect(body.defaultLanguage).toBe('en');
    });

    it('mirrors the fulltext layout in the display period filter', async () => {
      await resource.create(validChannelData);
      const body = bodyOf(writesOf(requests)[0]);
      expect(body.channelFullTextDisplayPeriod).toMatchObject({ filter: 'text/fulltext', enabled: true });
    });

    it('applies the Terminalfour UI defaults for optional settings', async () => {
      await resource.create(validChannelData);
      const body = bodyOf(writesOf(requests)[0]);
      expect(body).toMatchObject({
        description: '',
        baseHref: '',
        channelPublishURL: '',
        secondaryPublishLanguage: '',
        pathCaseModifier: 10,
        publishSectionsWithoutContent: true,
        allowScriptsInDirectEdit: 0,
        publishReportLevel: 0,
        mediaPublishRules: [],
        filePartSeparator: '-',
        enableConvertSpacesInOutputURI: true,
        enableChannelCleanup: true,
        accessControlConfigurationID: null,
      });
    });

    it('sends optional settings that are given', async () => {
      await resource.create({
        ...validChannelData,
        description: 'About',
        baseHref: 'https://example.com',
        publishUrl: 'https://example.com/live',
        languages: ['en', { code: 'es' }],
        secondaryPublishLanguage: 'es',
      });
      const body = bodyOf(writesOf(requests)[0]);
      expect(body).toMatchObject({
        description: 'About',
        baseHref: 'https://example.com',
        channelPublishURL: 'https://example.com/live',
        secondaryPublishLanguage: 'es',
      });
      expect(body.languages).toEqual([ENGLISH, SPANISH]);
    });

    it.each([
      ['name', 'Channel name is required'],
      ['defaultLayout', 'Default layout is required'],
      ['fileOutputPath', 'Output directory is required'],
      ['indexFileName', 'Default filename is required'],
      ['siteRoot', 'Site root is required'],
      ['defaultFullTextLayout', 'Fulltext layout is required'],
      ['fullTextExtension', 'Fulltext file extension is required'],
      ['pageLayout', 'Page layout is required'],
    ])('throws before any request when %s is blank', async (field, message) => {
      await expect(resource.create({ ...validChannelData, [field]: '  ' })).rejects.toThrow(message);
      expect(requests).toHaveLength(0);
    });

    it('throws when the root section is missing', async () => {
      const { rootSection: _omitted, ...withoutRoot } = validChannelData;
      await expect(resource.create(withoutRoot as CreateChannelData)).rejects.toThrow('Root section is required');
      expect(requests).toHaveLength(0);
    });

    it('throws when no language is given', async () => {
      await expect(resource.create({ ...validChannelData, languages: [] })).rejects.toThrow('At least one language is required');
      expect(writesOf(requests)).toHaveLength(0);
    });

    it('throws when the default language is not published', async () => {
      await expect(resource.create({ ...validChannelData, defaultLanguage: 'es' }))
        .rejects.toThrow('Default language "es" must be one of the published languages: en');
      expect(writesOf(requests)).toHaveLength(0);
    });

    it('throws when the secondary language is not published', async () => {
      await expect(resource.create({ ...validChannelData, secondaryPublishLanguage: 'es' }))
        .rejects.toThrow('Secondary publish language "es" must be one of the published languages: en');
    });

    it('throws listing the available languages for an unknown language', async () => {
      await expect(resource.create({ ...validChannelData, languages: ['xx'], defaultLanguage: 'xx' }))
        .rejects.toThrow('Language "xx" not found. Available languages: en, es');
      expect(writesOf(requests)).toHaveLength(0);
    });

    it('throws listing the available page layouts for an unknown page layout', async () => {
      await expect(resource.create({ ...validChannelData, pageLayout: 'Missing' }))
        .rejects.toThrow('Page layout "Missing" not found. Available page layouts: Homepage, Campaign, Duplicate, Duplicate');
      expect(writesOf(requests)).toHaveLength(0);
    });

    it('throws when two page layouts share the name', async () => {
      await expect(resource.create({ ...validChannelData, pageLayout: 'Duplicate' }))
        .rejects.toThrow('Page layout "Duplicate" is ambiguous. Matching page layout IDs: 77, 78');
    });

    it('throws when the root section does not exist', async () => {
      await expect(resource.create({ ...validChannelData, rootSection: 123456 }))
        .rejects.toThrow('Root section 123456 not found');
      expect(writesOf(requests)).toHaveLength(0);
    });

    it('does not hide lookup failures other than not found', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (options: RecordedRequest) => {
        if (options.path === '/language') return [ENGLISH];
        if (options.path === '/pageLayout') return PAGE_LAYOUTS;
        throw new T4ApiError({ statusCode: 500, statusText: 'Server Error', responseBody: {}, requestUrl: options.path, requestMethod: 'GET' });
      });
      await expect(resource.create(validChannelData)).rejects.toThrow('500');
    });
  });

  describe('create() a microsite', () => {
    beforeEach(() => {
      instance.createResponse = rawMicrosite();
    });

    it('posts the parent channel and an empty language list', async () => {
      await resource.create(validMicrositeData);
      const [write] = writesOf(requests);
      const body = bodyOf(write);
      expect(write).toMatchObject({ method: 'POST', path: '/channel' });
      expect(body.parentChannelID).toBe('8');
      expect(body.languages).toEqual([]);
      expect(body.rootSectionID).toBe(MICROSITE_ROOT);
      expect(body.appliedPageLayout).toEqual({ sectionID: MICROSITE_ROOT, pageLayoutID: MICROSITE_LAYOUT_ID, inheritablePageLayoutID: '' });
    });

    it('leaves out the settings a microsite inherits', async () => {
      await resource.create(validMicrositeData);
      const body = bodyOf(writesOf(requests)[0]);
      expect(body).not.toHaveProperty('type');
      expect(body).not.toHaveProperty('defaultLanguage');
    });

    it('returns a microsite with its parent id', async () => {
      const microsite = await resource.create(validMicrositeData);
      expect(microsite.parentId).toBe(8);
    });

    it('accepts a root section equal to the parent root section', async () => {
      await expect(resource.create({ ...validMicrositeData, rootSection: PARENT_ROOT })).resolves.toBeInstanceOf(Channel);
    });

    it('throws when the root section is not below the parent root section', async () => {
      await expect(resource.create({ ...validMicrositeData, rootSection: UNRELATED_ROOT }))
        .rejects.toThrow(`Root section ${UNRELATED_ROOT} must be at or below the parent channel's root section ${PARENT_ROOT}`);
      expect(writesOf(requests)).toHaveLength(0);
    });

    it('throws when the parent channel does not exist', async () => {
      await expect(resource.create({ ...validMicrositeData, parent: 999 })).rejects.toThrow('Parent channel 999 not found');
      expect(writesOf(requests)).toHaveLength(0);
    });

    it('throws when the root section does not exist', async () => {
      await expect(resource.create({ ...validMicrositeData, rootSection: 123456 })).rejects.toThrow('Root section 123456 not found');
    });

    it.each([
      ['name', 'Channel name is required'],
      ['pageLayout', 'Page layout is required'],
    ])('throws when %s is blank', async (field, message) => {
      await expect(resource.create({ ...validMicrositeData, [field]: '' })).rejects.toThrow(message);
      expect(requests).toHaveLength(0);
    });

    it.each(['defaultLayout', 'defaultLanguage', 'secondaryPublishLanguage', 'languages'])(
      'rejects %s because the microsite inherits it',
      async (option) => {
        const data = { ...validMicrositeData, [option]: option === 'languages' ? ['en'] : 'en' } as CreateMicrositeData;
        await expect(resource.create(data)).rejects.toThrow(`"${option}" is inherited from the parent channel`);
        expect(requests).toHaveLength(0);
      },
    );
  });

  describe('save()', () => {
    it('sends the whole raw channel with the edits applied', async () => {
      const channel = await resource.get(8);
      channel.description = 'Edited';
      await channel.save();
      const [write] = writesOf(requests);
      expect(write).toMatchObject({ method: 'PUT', path: '/channel/8' });
      expect(bodyOf(write)).toEqual({ ...rawChannel(), description: 'Edited' });
    });

    it('maps edited properties to their API fields', async () => {
      const channel = await resource.get(8);
      channel.defaultLayout = 'text/xml';
      channel.publishUrl = 'https://example.org';
      channel.defaultFullTextLayout = 'text/other';
      channel.fullTextExtension = 'json';
      await channel.save();
      const body = bodyOf(writesOf(requests)[0]);
      expect(body).toMatchObject({
        type: 'text/xml',
        channelPublishURL: 'https://example.org',
        fullTextType: 'text/other',
        fullTextExtension: 'json',
      });
    });

    it('keeps the display period filter in step with the fulltext layout', async () => {
      const channel = await resource.get(8);
      channel.defaultFullTextLayout = 'text/other';
      await channel.save();
      const body = bodyOf(writesOf(requests)[0]);
      expect(body.channelFullTextDisplayPeriod).toMatchObject({ id: 8, filter: 'text/other' });
    });

    it('makes no lookups when nothing validated has changed', async () => {
      const channel = await resource.get(8);
      requests.length = 0;
      channel.description = 'Edited';
      await channel.save();
      expect(requests.map((r) => r.method)).toEqual(['PUT']);
    });

    it('saves unrelated edits on a channel with an unmapped page layout', async () => {
      instance.channels[8] = rawChannel({ appliedPageLayout: { sectionID: PARENT_ROOT, pageLayoutID: 999 } });
      const channel = await resource.get(8);
      channel.description = 'Edited';
      await channel.save();
      expect(bodyOf(writesOf(requests)[0]).appliedPageLayout).toMatchObject({ pageLayoutID: 999 });
    });

    it('resolves a changed page layout by name', async () => {
      const channel = await resource.get(8);
      channel.pageLayout = 'Campaign';
      await channel.save();
      expect(bodyOf(writesOf(requests)[0]).appliedPageLayout).toMatchObject({ pageLayoutID: MICROSITE_LAYOUT_ID });
    });

    it('throws for an unknown page layout without writing', async () => {
      const channel = await resource.get(8);
      channel.pageLayout = 'Missing';
      await expect(channel.save()).rejects.toThrow('Page layout "Missing" not found');
      expect(writesOf(requests)).toHaveLength(0);
    });

    it('resolves new languages and keeps the disclaimer of existing ones', async () => {
      const channel = await resource.get(8);
      channel.languages = ['en', 'es'];
      await channel.save();
      const body = bodyOf(writesOf(requests)[0]);
      expect(body.languages).toEqual([{ ...ENGLISH, modified: false, disclaimer: 'Kept disclaimer' }, SPANISH]);
    });

    it('reads languages back with names after saving codes', async () => {
      const channel = await resource.get(8);
      channel.languages = ['en', 'es'];
      await channel.save();
      expect(channel.languages).toEqual([
        { code: 'en', name: 'English', charset: 'ISO-8859-15' },
        { code: 'es', name: 'Spanish', charset: 'UTF-8' },
      ]);
    });

    it('reads assigned language objects back with blank name and charset when they are not given', async () => {
      const channel = await resource.get(8);
      channel.languages = [{ code: 'en' }, { code: 'es', name: 'Spanish', charset: 'UTF-8' }];
      expect(channel.languages).toEqual([
        { code: 'en', name: '', charset: '' },
        { code: 'es', name: 'Spanish', charset: 'UTF-8' },
      ]);
    });

    it('resolves assigned language objects by code on save', async () => {
      const channel = await resource.get(8);
      channel.languages = [{ code: 'en' }, { code: 'es', name: 'Ignored name' }];
      await channel.save();
      const body = bodyOf(writesOf(requests)[0]);
      expect(body.languages).toEqual([{ ...ENGLISH, modified: false, disclaimer: 'Kept disclaimer' }, SPANISH]);
    });

    it('throws when the default language is removed from the published languages', async () => {
      const channel = await resource.get(8);
      channel.languages = ['es'];
      await expect(channel.save()).rejects.toThrow('Default language "en" must be one of the published languages: es');
      expect(writesOf(requests)).toHaveLength(0);
    });

    it('accepts a new default language that is published', async () => {
      const channel = await resource.get(8);
      channel.languages = ['en', 'es'];
      channel.defaultLanguage = 'es';
      channel.secondaryPublishLanguage = 'en';
      await channel.save();
      expect(bodyOf(writesOf(requests)[0])).toMatchObject({ defaultLanguage: 'es', secondaryPublishLanguage: 'en' });
    });

    it.each([
      ['name', 'Channel name is required'],
      ['defaultLayout', 'Default layout is required'],
      ['fileOutputPath', 'Output directory is required'],
      ['indexFileName', 'Default filename is required'],
      ['siteRoot', 'Site root is required'],
      ['defaultFullTextLayout', 'Fulltext layout is required'],
      ['fullTextExtension', 'Fulltext file extension is required'],
    ])('throws when %s is blank', async (field, message) => {
      const channel = await resource.get(8);
      (channel as unknown as Record<string, string>)[field] = '';
      await expect(channel.save()).rejects.toThrow(message);
      expect(writesOf(requests)).toHaveLength(0);
    });

    it('moves the page layout with a changed root section', async () => {
      const channel = await resource.get(8);
      channel.rootSectionId = UNRELATED_ROOT;
      await channel.save();
      const body = bodyOf(writesOf(requests)[0]);
      expect(body.rootSectionID).toBe(UNRELATED_ROOT);
      expect(body.appliedPageLayout).toMatchObject({ sectionID: UNRELATED_ROOT });
    });

    it('throws when the new root section does not exist', async () => {
      const channel = await resource.get(8);
      channel.rootSectionId = 123456;
      await expect(channel.save()).rejects.toThrow('Root section 123456 not found');
      expect(writesOf(requests)).toHaveLength(0);
    });

    describe('a channel read without a page layout', () => {
      const withoutPageLayout = () => {
        const { appliedPageLayout: _omitted, ...rest } = rawChannel();
        return rest;
      };

      it('reads an empty page layout', async () => {
        instance.channels[8] = withoutPageLayout();
        const channel = await resource.get(8);
        expect(channel.pageLayout).toBe('');
      });

      it('throws before any request when saved without one', async () => {
        instance.channels[8] = withoutPageLayout();
        const channel = await resource.get(8);
        requests.length = 0;
        channel.description = 'Edited';
        await expect(channel.save()).rejects.toThrow('Page layout is required');
        expect(requests).toHaveLength(0);
      });

      it('sends the page layout once one is set', async () => {
        instance.channels[8] = withoutPageLayout();
        const channel = await resource.get(8);
        channel.pageLayout = 'Campaign';
        await channel.save();
        expect(bodyOf(writesOf(requests)[0]).appliedPageLayout)
          .toEqual({ sectionID: PARENT_ROOT, pageLayoutID: MICROSITE_LAYOUT_ID });
      });

      it('sends the page layout through update()', async () => {
        instance.channels[8] = withoutPageLayout();
        await resource.update(8, { pageLayout: 'Homepage' });
        expect(bodyOf(writesOf(requests)[0]).appliedPageLayout)
          .toEqual({ sectionID: PARENT_ROOT, pageLayoutID: HOMEPAGE_LAYOUT_ID });
      });

      it('throws when the page layout is blanked on a channel that has one', async () => {
        const channel = await resource.get(8);
        channel.pageLayout = '';
        await expect(channel.save()).rejects.toThrow('Page layout is required');
        expect(writesOf(requests)).toHaveLength(0);
      });
    });

    it('looks up sections in the client default language', async () => {
      const frenchResource = new ChannelResource(http, 'fr');
      const channel = await frenchResource.get(8);
      requests.length = 0;
      channel.rootSectionId = UNRELATED_ROOT;
      await channel.save();
      const sectionLookups = requests.filter((r) => r.path.startsWith('/hierarchy/'));
      expect(sectionLookups.length).toBeGreaterThan(0);
      expect(sectionLookups.every((r) => r.path.endsWith('/fr'))).toBe(true);
    });

    it('can save again after a successful save', async () => {
      const channel = await resource.get(8);
      channel.description = 'First';
      await channel.save();
      requests.length = 0;
      channel.description = 'Second';
      await channel.save();
      expect(requests.map((r) => r.method)).toEqual(['PUT']);
    });
  });

  describe('save() moving the root of a channel that has microsites', () => {
    const MICROSITE_ID = 9;
    const NESTED_MICROSITE_ID = 10;

    const listWith = (microsites: unknown[]) => [{ id: 8, name: 'Dummy Channel', rootSectionID: PARENT_ROOT, microSites: microsites }];
    const micrositeNode = (id: number, rootSectionID: number, microSites: unknown[] = []) => ({ id, name: `Microsite ${id}`, rootSectionID, microSites });

    beforeEach(() => {
      instance.channels[8] = rawChannel({ microSites: [{ id: MICROSITE_ID, name: 'Microsite 9' }] });
      instance.channelList = listWith([micrositeNode(MICROSITE_ID, MICROSITE_ROOT)]);
    });

    it('throws when the new root leaves a microsite outside it', async () => {
      const channel = await resource.get(8);
      channel.rootSectionId = UNRELATED_ROOT;
      await expect(channel.save()).rejects.toThrow(
        `Root section ${UNRELATED_ROOT} must be at or above the root section of every microsite. Microsite "Microsite 9" (9) has root section ${MICROSITE_ROOT}`,
      );
      expect(writesOf(requests)).toHaveLength(0);
    });

    it('accepts a new root that is an ancestor of the microsite roots', async () => {
      const channel = await resource.get(8);
      channel.rootSectionId = 1;
      await expect(channel.save()).resolves.toBeUndefined();
    });

    it('accepts a new root equal to a microsite root', async () => {
      const channel = await resource.get(8);
      channel.rootSectionId = MICROSITE_ROOT;
      await expect(channel.save()).resolves.toBeUndefined();
    });

    it('checks microsites nested under other microsites', async () => {
      instance.channelList = listWith([micrositeNode(MICROSITE_ID, MICROSITE_ROOT, [micrositeNode(NESTED_MICROSITE_ID, UNRELATED_ROOT)])]);
      const channel = await resource.get(8);
      channel.rootSectionId = MICROSITE_ROOT;
      await expect(channel.save()).rejects.toThrow(`Microsite "Microsite ${NESTED_MICROSITE_ID}" (${NESTED_MICROSITE_ID}) has root section ${UNRELATED_ROOT}`);
    });

    it('makes no microsite lookup when the root is unchanged', async () => {
      const channel = await resource.get(8);
      requests.length = 0;
      channel.description = 'Edited';
      await channel.save();
      expect(requests.map((r) => r.method)).toEqual(['PUT']);
    });

    it('makes no microsite lookup for a channel without microsites', async () => {
      instance.channels[8] = rawChannel();
      const channel = await resource.get(8);
      requests.length = 0;
      channel.rootSectionId = UNRELATED_ROOT;
      await channel.save();
      expect(requests.some((r) => r.path === '/channel')).toBe(false);
    });

    it('applies through update()', async () => {
      await expect(resource.update(8, { rootSection: UNRELATED_ROOT })).rejects.toThrow('must be at or above the root section of every microsite');
      expect(writesOf(requests)).toHaveLength(0);
    });
  });

  describe('save() on a microsite', () => {
    it('does not send settings the microsite inherits', async () => {
      const microsite = await resource.get(9);
      microsite.description = 'Edited';
      await microsite.save();
      const body = bodyOf(writesOf(requests)[0]);
      expect(body).not.toHaveProperty('type');
      expect(body).not.toHaveProperty('defaultLanguage');
      expect(body.languages).toEqual([]);
    });

    it('only requires a name', async () => {
      const microsite = await resource.get(9);
      microsite.fileOutputPath = '';
      await expect(microsite.save()).resolves.toBeUndefined();
    });

    it.each([
      ['defaultLayout', 'text/xml'],
      ['defaultLanguage', 'es'],
      ['secondaryPublishLanguage', 'en'],
      ['languages', ['en']],
    ])('throws when %s is changed', async (option, value) => {
      const microsite = await resource.get(9);
      (microsite as unknown as Record<string, unknown>)[option] = value;
      await expect(microsite.save()).rejects.toThrow(`"${option}" is inherited from the parent channel`);
      expect(writesOf(requests)).toHaveLength(0);
    });

    it('checks a changed root section against the parent root section', async () => {
      const microsite = await resource.get(9);
      microsite.rootSectionId = UNRELATED_ROOT;
      await expect(microsite.save()).rejects.toThrow(`must be at or below the parent channel's root section ${PARENT_ROOT}`);
      expect(writesOf(requests)).toHaveLength(0);
    });

    it('accepts a changed root section below the parent root section', async () => {
      const microsite = await resource.get(9);
      microsite.rootSectionId = PARENT_ROOT;
      await expect(microsite.save()).resolves.toBeUndefined();
    });
  });

  describe('update()', () => {
    it('rejects unknown options before any request', async () => {
      await expect(resource.update(8, { nme: 'x' } as never)).rejects.toThrow('Unknown option "nme" for channels.update()');
      expect(requests).toHaveLength(0);
    });

    it('returns the saved channel', async () => {
      const channel = await resource.update(8, { description: 'Updated' });
      expect(channel).toBeInstanceOf(Channel);
      expect(channel.description).toBe('Updated');
    });

    it('sends the same request as the mutable pattern', async () => {
      await resource.update(8, { description: 'Same', siteRoot: '/site/' });
      const updateBody = bodyOf(writesOf(requests)[0]);
      requests.length = 0;
      const channel = await resource.get(8);
      channel.description = 'Same';
      channel.siteRoot = '/site/';
      await channel.save();
      expect(bodyOf(writesOf(requests)[0])).toEqual(updateBody);
    });

    it('maps rootSection to the root section', async () => {
      await resource.update(8, { rootSection: UNRELATED_ROOT });
      expect(bodyOf(writesOf(requests)[0]).rootSectionID).toBe(UNRELATED_ROOT);
    });

    it('accepts language codes', async () => {
      await resource.update(8, { languages: ['en', 'es'] });
      expect(bodyOf(writesOf(requests)[0]).languages).toEqual([{ ...ENGLISH, modified: false, disclaimer: 'Kept disclaimer' }, SPANISH]);
    });

    it('ignores options passed as undefined', async () => {
      await resource.update(8, { description: undefined, name: 'Renamed' });
      expect(bodyOf(writesOf(requests)[0])).toMatchObject({ name: 'Renamed', description: 'An example channel' });
    });

    it('applies the same validation as save()', async () => {
      await expect(resource.update(8, { pageLayout: 'Missing' })).rejects.toThrow('Page layout "Missing" not found');
      await expect(resource.update(8, { name: '' })).rejects.toThrow('Channel name is required');
      expect(writesOf(requests)).toHaveLength(0);
    });

    it('works on a microsite', async () => {
      const microsite = await resource.update(9, { description: 'Updated' });
      expect(microsite.parentId).toBe(8);
      expect(writesOf(requests)[0]).toMatchObject({ method: 'PUT', path: '/channel/9' });
    });

    it('lists every editable option', () => {
      expect([...CHANNEL_UPDATE_OPTIONS].sort()).toEqual([
        'baseHref', 'defaultFullTextLayout', 'defaultLanguage', 'defaultLayout', 'description',
        'fileOutputPath', 'fullTextExtension', 'indexFileName', 'languages', 'name', 'pageLayout',
        'publishUrl', 'rootSection', 'secondaryPublishLanguage', 'siteRoot',
      ]);
    });
  });

  describe('delete()', () => {
    it('sends DELETE /channel/{id}', async () => {
      await resource.delete(8);
      expect(requests).toEqual([{ method: 'DELETE', path: '/channel/8' }]);
    });
  });
});
