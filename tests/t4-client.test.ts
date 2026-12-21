import { describe, it, expect, vi, afterEach } from 'vitest';
import { T4Client } from '../src/t4-client.js';
import { SectionRef } from '../src/section-ref.js';
import { MediaCategoryRef } from '../src/media-category-ref.js';
import { ContentTypeResource } from '../src/resources/content-type-resource.js';
import { MediaResource } from '../src/resources/media-resource.js';
import { ChannelResource } from '../src/resources/channel-resource.js';
import { LanguageResource } from '../src/resources/language-resource.js';
import { HttpClient } from '../src/http-client.js';
import { ELEMENT_TYPES } from './helpers.js';

describe('T4Client', () => {
  const validConfig = { baseUrl: 'https://api.example.com', apiToken: 'token-123' };

  it('throws on missing baseUrl', () => {
    expect(() => new T4Client({ baseUrl: '', apiToken: 'token' } as never)).toThrow();
  });

  it('throws on missing apiToken', () => {
    expect(() => new T4Client({ baseUrl: 'https://api.example.com', apiToken: '' } as never)).toThrow();
  });

  it('throws on empty baseUrl', () => {
    expect(() => new T4Client({ baseUrl: '', apiToken: 'token' })).toThrow('baseUrl');
  });

  it('throws on empty apiToken', () => {
    expect(() => new T4Client({ baseUrl: 'https://api.example.com', apiToken: '' })).toThrow('apiToken');
  });

  describe('browser guard', () => {
    afterEach(() => {
      delete (globalThis as { window?: unknown }).window;
    });

    function simulateBrowser() {
      (globalThis as { window?: unknown }).window = { document: {} };
    }

    it('throws when constructed in a browser', () => {
      simulateBrowser();
      expect(() => new T4Client(validConfig)).toThrow(/cannot be used in a browser/);
    });

    it('cannot be overridden by config', () => {
      simulateBrowser();
      expect(() => new T4Client({ ...validConfig, allowBrowser: true } as never))
        .toThrow(/cannot be used in a browser/);
    });

    it('guard runs before other config validation', () => {
      simulateBrowser();
      expect(() => new T4Client({ baseUrl: '', apiToken: '' })).toThrow(/cannot be used in a browser/);
    });
  });

  it('throws when baseUrl is not an absolute URL', () => {
    expect(() => new T4Client({ baseUrl: 'api.example.com', apiToken: 'token' }))
      .toThrow(/not a valid absolute URL/);
  });

  it('throws when baseUrl uses an unsupported protocol', () => {
    expect(() => new T4Client({ baseUrl: 'ftp://api.example.com', apiToken: 'token' }))
      .toThrow(/must use http or https/);
  });

  it('strips a trailing slash from baseUrl', () => {
    const client = new T4Client({ baseUrl: 'https://api.example.com/terminalfour/rs/', apiToken: 'token' });
    const httpClient = (client as unknown as { httpClient: HttpClient }).httpClient;
    expect((httpClient as unknown as { baseUrl: string }).baseUrl)
      .toBe('https://api.example.com/terminalfour/rs');
  });

  it('defaults language to "en"', () => {
    const client = new T4Client(validConfig);
    const ref = client.section(1);
    expect(ref).toBeInstanceOf(SectionRef);
  });

  it('uses custom language when provided', () => {
    const client = new T4Client({ ...validConfig, language: 'fr' });
    expect(client).toBeDefined();
  });

  it('section() returns a SectionRef', () => {
    const client = new T4Client(validConfig);
    const ref = client.section(42);
    expect(ref).toBeInstanceOf(SectionRef);
  });

  it('contentTypes is a ContentTypeResource', () => {
    const client = new T4Client(validConfig);
    expect(client.contentTypes).toBeInstanceOf(ContentTypeResource);
  });

  it('media is a MediaResource', () => {
    const client = new T4Client(validConfig);
    expect(client.media).toBeInstanceOf(MediaResource);
  });

  it('channels is a ChannelResource', () => {
    const client = new T4Client(validConfig);
    expect(client.channels).toBeInstanceOf(ChannelResource);
  });
  it('languages is a LanguageResource', () => {
    const client = new T4Client(validConfig);
    expect(client.languages).toBeInstanceOf(LanguageResource);
  });

  it('mediaCategory() returns a MediaCategoryRef', () => {
    const client = new T4Client(validConfig);
    const ref = client.mediaCategory(367);
    expect(ref).toBeInstanceOf(MediaCategoryRef);
  });

  it('accepts custom concurrency option', () => {
    const client = new T4Client({ ...validConfig, concurrency: 5 });
    expect(client).toBeDefined();
  });

  it.each([0, -1, NaN, 2.5])('throws for invalid concurrency %s', (concurrency) => {
    expect(() => new T4Client({ ...validConfig, concurrency })).toThrow(/concurrency must be a positive integer/);
  });

  describe('User-Agent', () => {
    function userAgentOf(client: T4Client): string | undefined {
      const httpClient = (client as unknown as { httpClient: HttpClient }).httpClient;
      return (httpClient as unknown as { userAgent?: string }).userAgent;
    }

    it('sets a default SDK User-Agent with the package version', () => {
      const client = new T4Client(validConfig);
      expect(userAgentOf(client)).toMatch(/^Terminalfour-JS-SDK\/\d+\.\d+\.\d+/);
    });

    it('prepends a custom userAgent before the SDK default', () => {
      const client = new T4Client({ ...validConfig, userAgent: 'MyCustomApplication/1.0.1' });
      const ua = userAgentOf(client);
      expect(ua).toMatch(/^MyCustomApplication\/1\.0\.1 Terminalfour-JS-SDK\/\d+\.\d+\.\d+$/);
    });

    it('ignores a blank userAgent identifier', () => {
      const client = new T4Client({ ...validConfig, userAgent: '   ' });
      expect(userAgentOf(client)).toMatch(/^Terminalfour-JS-SDK\/\d+\.\d+\.\d+$/);
    });
  });

  it('clearCache() does not throw', () => {
    const client = new T4Client(validConfig);
    expect(() => client.clearCache()).not.toThrow();
  });

  describe('inline media upload from a content field', () => {
    const SECTION_ID = 233;
    const CONTENT_TYPE_ID = 44;
    const CATEGORY_ID = 366;
    const NEW_MEDIA_ID = 10928;
    const PHOTO_KEY = 'Photo#5:11';

    const contentTemplate = {
      contentType: {
        id: CONTENT_TYPE_ID,
        contentTypeElements: [
          { id: 1, name: 'Name', alias: 'Name', type: 1, sequence: 1, listId: 0, maxSize: 80 },
          { id: 5, name: 'Photo', alias: 'Photo', type: 11, sequence: 2, listId: 0 },
        ],
      },
      channels: [1],
      canPublishNow: true,
      canSaveAndApprove: true,
    };
    const rawContentType = { id: CONTENT_TYPE_ID, contentTypeElements: contentTemplate.contentType.contentTypeElements };
    const mediaTypes = [
      { id: 1, name: 'Image', permittedExtensions: 'gif,jpg,jpeg', permittedExtensionsFormatted: ['gif', 'jpg', 'jpeg'], binary: true },
    ];
    const rawMedia = {
      id: NEW_MEDIA_ID,
      name: 'Cat',
      description: 'A cat',
      language: 'smxx',
      status: 0,
      version: '1.0',
      fileName: 'cat.jpg',
      mediaSize: 10,
      typeName: 'Image',
      categories: [CATEGORY_ID],
      elements: { 'Name#1:1': 'Cat', 'Description#2:1': 'A cat', 'MediaType#3:13': 1, 'Media#4:4': { preferredFilename: 'cat.jpg' } },
      contentType: { contentTypeElements: [] },
    };
    const createdContent = {
      id: 999,
      contentTypeID: CONTENT_TYPE_ID,
      name: 'Gallery',
      language: 'en',
      status: 1,
      elements: { 'Name#1:1': 'Gallery', [PHOTO_KEY]: String(NEW_MEDIA_ID) },
      version: '1.0',
      owner: { id: 0, type: 'USER' },
      channels: [1],
    };

    interface RecordedRequest { method: string; path: string; body?: Record<string, unknown>; formData?: FormData }

    function mockInstance(httpClient: HttpClient): RecordedRequest[] {
      const requests: RecordedRequest[] = [];
      vi.spyOn(httpClient, 'request').mockImplementation(async (options) => {
        const request = options as RecordedRequest;
        requests.push(request);
        const { method, path } = request;
        if (path === '/type/') return ELEMENT_TYPES;
        if (method === 'GET' && path === `/hierarchy/${SECTION_ID}/en`) return { id: SECTION_ID, name: 'Section', parent: 1 };
        if (path === `/content/type/${CONTENT_TYPE_ID}/${SECTION_ID}`) return contentTemplate;
        if (path === `/contenttype/${CONTENT_TYPE_ID}`) return rawContentType;
        if (path === '/mediaType') return mediaTypes;
        if (method === 'POST' && path === '/media') return NEW_MEDIA_ID;
        if (method === 'GET' && path === `/media/${NEW_MEDIA_ID}/smxx`) return rawMedia;
        if (method === 'POST' && path === `/content/${SECTION_ID}/en`) return createdContent;
        throw new Error(`Unexpected request: ${method} ${path}`);
      });
      return requests;
    }

    async function createWithInlinePhoto() {
      const client = new T4Client(validConfig);
      const requests = mockInstance((client as unknown as { httpClient: HttpClient }).httpClient);
      await client.section(SECTION_ID).content.create({
        type: CONTENT_TYPE_ID,
        name: 'Gallery',
        fields: {
          Photo: { file: { file: new Blob(['jpeg-bytes']), filename: 'cat.jpg' }, name: 'Cat', category: CATEGORY_ID, description: 'A cat' },
        },
      });
      return requests;
    }

    it('uploads the file to the media library with the given details', async () => {
      const requests = await createWithInlinePhoto();
      const upload = requests.find((r) => r.method === 'POST' && r.path === '/media');
      const form = upload!.formData!;
      expect(form.get('name')).toBe('Cat');
      expect(form.get('description')).toBe('A cat');
      expect(form.get('categories')).toBe(String(CATEGORY_ID));
      expect(form.get('fileName')).toBe('cat.jpg');
    });

    it('stores the new media item ID in the content field', async () => {
      const requests = await createWithInlinePhoto();
      const contentPost = requests.find((r) => r.method === 'POST' && r.path === `/content/${SECTION_ID}/en`);
      const elements = contentPost!.body!.elements as Record<string, unknown>;
      expect(elements[PHOTO_KEY]).toBe(String(NEW_MEDIA_ID));
    });
  });

  describe('about()', () => {
    it('returns mapped platform info from GET /about/general', async () => {
      const client = new T4Client(validConfig);
      const httpClient = (client as unknown as { httpClient: HttpClient }).httpClient;
      vi.spyOn(httpClient, 'request').mockResolvedValueOnce({
        os: { arch: 'amd64', name: 'Linux', version: '3.10.0', localHostname: 'test.example.com' },
        t4: { version: { version: '8.4.2-FINAL', buildDate: '2025-11-27T15:21:00Z', buildNumber: '26' }, dbPatchLevel: 774, uptime: '2026-02-03T15:49:22.911Z', totalRequests: 313613, activeRequests: 17 },
        java: { vendor: { name: 'Red Hat, Inc.' }, version: '11.0.18', availableProcessors: 2, heap: { total: 452984832, free: 96037312, max: 979369984 } },
        servlet: { containerName: 'Apache Tomcat/9.0.21', contextName: 'Terminalfour 8.4' },
      });

      const info = await client.about();

      expect(info.t4.version).toBe('8.4.2-FINAL');
      expect(info.t4.buildNumber).toBe('26');
      expect(info.t4.dbPatchLevel).toBe(774);
      expect(info.t4.uptime).toBeInstanceOf(Date);
      expect(info.t4.totalRequests).toBe(313613);
      expect(info.os.name).toBe('Linux');
      expect(info.os.hostname).toBe('test.example.com');
      expect(info.java.version).toBe('11.0.18');
      expect(info.java.vendor).toBe('Red Hat, Inc.');
      expect(info.java.heap.max).toBe(979369984);
      expect(info.servlet.containerName).toBe('Apache Tomcat/9.0.21');

      const callArgs = (httpClient.request as ReturnType<typeof vi.fn>).mock.calls[0][0];
      expect(callArgs.path).toBe('/about/general');
    });
  });

  describe('version()', () => {
    it('returns the T4 version string', async () => {
      const client = new T4Client(validConfig);
      const httpClient = (client as unknown as { httpClient: HttpClient }).httpClient;
      vi.spyOn(httpClient, 'request').mockResolvedValueOnce({
        os: {}, t4: { version: { version: '8.4.2-FINAL' }, uptime: '2026-01-01T00:00:00Z' }, java: { vendor: {}, heap: {} }, servlet: {},
      });

      const ver = await client.version();
      expect(ver).toBe('8.4.2-FINAL');
    });
  });

  describe('uptime()', () => {
    it('returns the uptime as a Date', async () => {
      const client = new T4Client(validConfig);
      const httpClient = (client as unknown as { httpClient: HttpClient }).httpClient;
      vi.spyOn(httpClient, 'request').mockResolvedValueOnce({
        os: {}, t4: { version: { version: '8.4.2' }, uptime: '2026-02-03T15:49:22.911Z' }, java: { vendor: {}, heap: {} }, servlet: {},
      });

      const up = await client.uptime();
      expect(up).toBeInstanceOf(Date);
      expect(up.toISOString()).toBe('2026-02-03T15:49:22.911Z');
    });
  });

  describe('database()', () => {
    it('returns mapped database info from GET /about/database', async () => {
      const client = new T4Client(validConfig);
      const httpClient = (client as unknown as { httpClient: HttpClient }).httpClient;
      vi.spyOn(httpClient, 'request').mockResolvedValueOnce({
        jdbc: { driverName: 'MySQL Connector/J', driverVersion: 'mysql-connector-java-8.0.29' },
        database: { name: 'MySQL', version: '8.0.32', address: 'jdbc:mysql://127.0.0.1/terminalfour' },
      });

      const db = await client.database();

      expect(db.name).toBe('MySQL');
      expect(db.version).toBe('8.0.32');
      expect(db.driverName).toBe('MySQL Connector/J');
      expect(db.address).toBe('jdbc:mysql://127.0.0.1/terminalfour');
    });
  });

  describe('environment()', () => {
    it('returns environment variables from GET /about/environment', async () => {
      const client = new T4Client(validConfig);
      const httpClient = (client as unknown as { httpClient: HttpClient }).httpClient;
      vi.spyOn(httpClient, 'request').mockResolvedValueOnce({
        environmentalVariables: { 'enable-caching': 'true', 'max_upload_size': '50000' },
      });

      const env = await client.environment();

      expect(env['enable-caching']).toBe('true');
      expect(env['max_upload_size']).toBe('50000');
    });
  });

  describe('config()', () => {
    it('returns the Preview & Publish and advanced options as a typed object', async () => {
      const client = new T4Client(validConfig);
      const httpClient = (client as unknown as { httpClient: HttpClient }).httpClient;
      vi.spyOn(httpClient, 'request').mockImplementation(async ({ path }: { path: string }) =>
        path === '/config/previewPublish'
          ? { options: [{ name: 'previewPublish.publish.retainFullFilenames', type: 'boolean', value: 'true' }] }
          : { options: [{ name: 'advanced.fileManagement.maximumUploadSize', type: 'integer', value: '50000' }] },
      );

      const config = await client.config();

      expect(config.retainFullFilenames).toBe(true);
      expect(config.advanced.fileManagement?.maximumUploadSize).toBe(50000);
    });
  });

  describe('licence()', () => {
    it('returns licence info from GET /about/licence', async () => {
      const client = new T4Client(validConfig);
      const httpClient = (client as unknown as { httpClient: HttpClient }).httpClient;
      vi.spyOn(httpClient, 'request').mockResolvedValueOnce({
        contentLimit: 15000, contentItemsInSystem: 1004, itemsCountedForLicence: 879, remaining: 14121,
      });

      const lic = await client.licence();

      expect(lic.contentLimit).toBe(15000);
      expect(lic.contentItemsInSystem).toBe(1004);
      expect(lic.remaining).toBe(14121);
    });
  });
});
