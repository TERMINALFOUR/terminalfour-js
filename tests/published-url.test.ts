import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fetchPublishedUrl } from '../src/published-url.js';
import { SectionRef } from '../src/section-ref.js';
import { ContentResource } from '../src/resources/content-resource.js';
import { ContentItem } from '../src/models/content-item.js';
import { HttpClient } from '../src/http-client.js';
import { ContentDTO } from '../src/types.js';
import { RecordedCall, RequestMock, rejectionOf } from './helpers.js';

const SECTION_ID = 233;
const CONTENT_ID = 171;
const SAMPLE_SITE = { id: 1, name: 'Sample Site' };
const JSON_SITE = { id: 7, name: 'Sample Site - JSON' };
const DUPLICATE_NAMED_SITE = { id: 9, name: 'Sample Site' };
const MICROSITE = { id: 6, name: 'Microsite Test' };
const NESTED_MICROSITE = { id: 8, name: 'Nested Microsite' };
const UNKNOWN_CHANNEL_ID = 5;

const SECTION_URL_RESPONSE = {
  publishURL: 'https://example.org/',
  publishURLExists: true,
  name: 'Home',
  isFulltext: false,
};

const FULLTEXT_URL_RESPONSE = {
  publishURL: 'https://example.org/newsroom/2027/university-celebrates-record-graduation-numbers.php',
  publishURLExists: true,
  name: 'Dummy News Article 1',
  isFulltext: true,
};

const EMPTY_URL_RESPONSE = {
  publishURL: '',
  publishURLExists: false,
  name: '',
  isFulltext: false,
};

const MICROSITE_URL_RESPONSE = {
  publishURL: 'https://microsite.example.org/',
  publishURLExists: false,
  name: 'Microsite',
  isFulltext: false,
};

interface MicrositeSetup {
  urlsByChannel: Record<number, unknown>;
  parentByChannel: Record<number, number | undefined>;
  failChannelRead?: Error;
}

function mockMicrositeApi(channels: Array<{ id: number; name: string }>, setup: MicrositeSetup) {
  const calls: RecordedCall[] = [];
  const request = vi.fn(async (options: RecordedCall) => {
    calls.push(options);
    if (options.path === `/section/${SECTION_ID}/channels`) return channels;
    const urlMatch = /^\/channel\/publishUrl\/(\d+)\//.exec(options.path);
    if (urlMatch) return setup.urlsByChannel[Number(urlMatch[1])] ?? EMPTY_URL_RESPONSE;
    const channelMatch = /^\/channel\/(\d+)$/.exec(options.path);
    if (channelMatch) {
      if (setup.failChannelRead) throw setup.failChannelRead;
      const id = Number(channelMatch[1]);
      return { id, name: `Channel ${id}`, parentChannelID: setup.parentByChannel[id] };
    }
    throw new Error(`Unexpected request: ${options.method} ${options.path}`);
  }) as RequestMock;
  return { http: { request } as unknown as HttpClient, calls };
}

function mockApi(channels: Array<{ id: number; name: string }>, urlResponse: unknown = SECTION_URL_RESPONSE) {
  const calls: RecordedCall[] = [];
  const request = vi.fn(async (options: RecordedCall) => {
    calls.push(options);
    if (options.path === `/section/${SECTION_ID}/channels`) return channels;
    if (options.path.startsWith('/channel/publishUrl/')) return urlResponse;
    if (/^\/channel\/\d+$/.test(options.path)) return { id: SAMPLE_SITE.id, name: SAMPLE_SITE.name };
    throw new Error(`Unexpected request: ${options.method} ${options.path}`);
  }) as RequestMock;
  return { http: { request } as unknown as HttpClient, calls };
}

const urlRequestsOf = (calls: RecordedCall[]) => calls.filter((call) => call.path.startsWith('/channel/publishUrl/'));

describe('fetchPublishedUrl()', () => {
  let api: ReturnType<typeof mockApi>;

  beforeEach(() => {
    api = mockApi([SAMPLE_SITE, JSON_SITE]);
  });

  it('returns the section URL with friendly property names', async () => {
    const result = await fetchPublishedUrl(api.http, { sectionId: SECTION_ID, language: 'en', channel: 1 });

    expect(result).toEqual({ url: 'https://example.org/', exists: true, name: 'Home', isFulltext: false });
    expect(urlRequestsOf(api.calls)).toEqual([{ method: 'GET', path: `/channel/publishUrl/1/${SECTION_ID}/en` }]);
  });

  it('adds the content ID to the request for a content item', async () => {
    api = mockApi([SAMPLE_SITE], FULLTEXT_URL_RESPONSE);

    const result = await fetchPublishedUrl(api.http, { sectionId: SECTION_ID, language: 'en', channel: 1, contentId: CONTENT_ID });

    expect(result).toEqual({
      url: 'https://example.org/newsroom/2027/university-celebrates-record-graduation-numbers.php',
      exists: true,
      name: 'Dummy News Article 1',
      isFulltext: true,
    });
    expect(urlRequestsOf(api.calls)[0].path).toBe(`/channel/publishUrl/1/${SECTION_ID}/en/${CONTENT_ID}`);
  });

  it('uses the requested language in the request', async () => {
    await fetchPublishedUrl(api.http, { sectionId: SECTION_ID, language: 'es', channel: 1 });

    expect(urlRequestsOf(api.calls)[0].path).toBe(`/channel/publishUrl/1/${SECTION_ID}/es`);
  });

  it('reads an empty URL and name as null', async () => {
    api = mockApi([SAMPLE_SITE], EMPTY_URL_RESPONSE);

    const result = await fetchPublishedUrl(api.http, { sectionId: SECTION_ID, language: 'en' });

    expect(result).toEqual({ url: null, exists: false, name: null, isFulltext: false });
  });

  it('reads missing response properties as null and false', async () => {
    api = mockApi([SAMPLE_SITE], {});

    const result = await fetchPublishedUrl(api.http, { sectionId: SECTION_ID, language: 'en' });

    expect(result).toEqual({ url: null, exists: false, name: null, isFulltext: false });
  });

  it('keeps a URL that has not been published yet', async () => {
    api = mockApi([SAMPLE_SITE], { publishURL: 'https://example.org/new-section/', publishURLExists: false, name: 'New section', isFulltext: false });

    const result = await fetchPublishedUrl(api.http, { sectionId: SECTION_ID, language: 'en' });

    expect(result).toEqual({ url: 'https://example.org/new-section/', exists: false, name: 'New section', isFulltext: false });
  });

  describe('microsite channels', () => {
    it('reads a microsite URL through its parent channel', async () => {
      const microsite = mockMicrositeApi([MICROSITE, SAMPLE_SITE], {
        urlsByChannel: { [SAMPLE_SITE.id]: MICROSITE_URL_RESPONSE },
        parentByChannel: { [MICROSITE.id]: SAMPLE_SITE.id },
      });

      const result = await fetchPublishedUrl(microsite.http, { sectionId: SECTION_ID, language: 'en', channel: 'Microsite Test' });

      expect(result).toEqual({ url: 'https://microsite.example.org/', exists: false, name: 'Microsite', isFulltext: false });
      expect(microsite.calls.map((call) => call.path)).toEqual([
        `/section/${SECTION_ID}/channels`,
        `/channel/publishUrl/${MICROSITE.id}/${SECTION_ID}/en`,
        `/channel/${MICROSITE.id}`,
        `/channel/publishUrl/${SAMPLE_SITE.id}/${SECTION_ID}/en`,
      ]);
    });

    it('keeps the content ID and language when reading through the parent channel', async () => {
      const microsite = mockMicrositeApi([MICROSITE, SAMPLE_SITE], {
        urlsByChannel: { [SAMPLE_SITE.id]: FULLTEXT_URL_RESPONSE },
        parentByChannel: { [MICROSITE.id]: SAMPLE_SITE.id },
      });

      await fetchPublishedUrl(microsite.http, { sectionId: SECTION_ID, language: 'es', channel: MICROSITE.id, contentId: CONTENT_ID });

      expect(urlRequestsOf(microsite.calls).map((call) => call.path)).toEqual([
        `/channel/publishUrl/${MICROSITE.id}/${SECTION_ID}/es/${CONTENT_ID}`,
        `/channel/publishUrl/${SAMPLE_SITE.id}/${SECTION_ID}/es/${CONTENT_ID}`,
      ]);
    });

    it('climbs through nested microsites to the first channel with a URL', async () => {
      const microsite = mockMicrositeApi([NESTED_MICROSITE, MICROSITE, SAMPLE_SITE], {
        urlsByChannel: { [SAMPLE_SITE.id]: MICROSITE_URL_RESPONSE },
        parentByChannel: { [NESTED_MICROSITE.id]: MICROSITE.id, [MICROSITE.id]: SAMPLE_SITE.id },
      });

      const result = await fetchPublishedUrl(microsite.http, { sectionId: SECTION_ID, language: 'en', channel: NESTED_MICROSITE.id });

      expect(result.url).toBe('https://microsite.example.org/');
      expect(urlRequestsOf(microsite.calls).map((call) => call.path)).toEqual([
        `/channel/publishUrl/${NESTED_MICROSITE.id}/${SECTION_ID}/en`,
        `/channel/publishUrl/${MICROSITE.id}/${SECTION_ID}/en`,
        `/channel/publishUrl/${SAMPLE_SITE.id}/${SECTION_ID}/en`,
      ]);
    });

    it('returns no URL when a top-level channel has none', async () => {
      const topLevel = mockMicrositeApi([SAMPLE_SITE], { urlsByChannel: {}, parentByChannel: {} });

      const result = await fetchPublishedUrl(topLevel.http, { sectionId: SECTION_ID, language: 'en' });

      expect(result).toEqual({ url: null, exists: false, name: null, isFulltext: false });
      expect(urlRequestsOf(topLevel.calls)).toHaveLength(1);
    });

    it('returns no URL when no channel up to the top level has one', async () => {
      const microsite = mockMicrositeApi([MICROSITE, SAMPLE_SITE], {
        urlsByChannel: {},
        parentByChannel: { [MICROSITE.id]: SAMPLE_SITE.id },
      });

      const result = await fetchPublishedUrl(microsite.http, { sectionId: SECTION_ID, language: 'en', channel: MICROSITE.id });

      expect(result.url).toBeNull();
      expect(urlRequestsOf(microsite.calls)).toHaveLength(2);
    });

    it('stops when the parent channels loop back on themselves', async () => {
      const looping = mockMicrositeApi([MICROSITE, NESTED_MICROSITE], {
        urlsByChannel: {},
        parentByChannel: { [MICROSITE.id]: NESTED_MICROSITE.id, [NESTED_MICROSITE.id]: MICROSITE.id },
      });

      const result = await fetchPublishedUrl(looping.http, { sectionId: SECTION_ID, language: 'en', channel: MICROSITE.id });

      expect(result.url).toBeNull();
      expect(urlRequestsOf(looping.calls)).toHaveLength(2);
    });

    it('does not read the channel when the URL comes back', async () => {
      await fetchPublishedUrl(api.http, { sectionId: SECTION_ID, language: 'en', channel: 1 });

      expect(api.calls.map((call) => call.path)).not.toContain('/channel/1');
    });

    it('throws with the cause when the channel cannot be read', async () => {
      const failure = new Error('Network down');
      const microsite = mockMicrositeApi([MICROSITE], { urlsByChannel: {}, parentByChannel: {}, failChannelRead: failure });

      const error = await rejectionOf(fetchPublishedUrl(microsite.http, { sectionId: SECTION_ID, language: 'en' }));

      expect(error.message).toBe(`Could not read channel ${MICROSITE.id} to look for its parent channel`);
      expect(error.cause).toBe(failure);
    });
  });

  describe('choosing the channel', () => {
    it('uses the only channel when the section has one and no channel is given', async () => {
      api = mockApi([JSON_SITE]);

      await fetchPublishedUrl(api.http, { sectionId: SECTION_ID, language: 'en' });

      expect(urlRequestsOf(api.calls)[0].path).toBe(`/channel/publishUrl/${JSON_SITE.id}/${SECTION_ID}/en`);
    });

    it('throws listing the channels when the section has several and no channel is given', async () => {
      const error = await rejectionOf(fetchPublishedUrl(api.http, { sectionId: SECTION_ID, language: 'en' }));

      expect(error.message).toBe(
        `Section ${SECTION_ID} belongs to multiple channels. Pass a channel to choose one. ` +
        'Available channels: Sample Site (1), Sample Site - JSON (7)',
      );
      expect(urlRequestsOf(api.calls)).toHaveLength(0);
    });

    it('throws when the section has no channels', async () => {
      api = mockApi([]);

      const error = await rejectionOf(fetchPublishedUrl(api.http, { sectionId: SECTION_ID, language: 'en', channel: 1 }));

      expect(error.message).toBe(`Section ${SECTION_ID} has no channels, or does not exist, so it has no published URL.`);
      expect(urlRequestsOf(api.calls)).toHaveLength(0);
    });

    it('accepts a channel ID from the section channels', async () => {
      await fetchPublishedUrl(api.http, { sectionId: SECTION_ID, language: 'en', channel: JSON_SITE.id });

      expect(urlRequestsOf(api.calls)[0].path).toBe(`/channel/publishUrl/${JSON_SITE.id}/${SECTION_ID}/en`);
    });

    it('accepts a channel name from the section channels', async () => {
      await fetchPublishedUrl(api.http, { sectionId: SECTION_ID, language: 'en', channel: 'Sample Site - JSON' });

      expect(urlRequestsOf(api.calls)[0].path).toBe(`/channel/publishUrl/${JSON_SITE.id}/${SECTION_ID}/en`);
    });

    it('throws listing the channels for a channel ID the section is not in', async () => {
      const error = await rejectionOf(fetchPublishedUrl(api.http, { sectionId: SECTION_ID, language: 'en', channel: UNKNOWN_CHANNEL_ID }));

      expect(error.message).toBe(
        `Channel ${UNKNOWN_CHANNEL_ID} is not a channel of section ${SECTION_ID}. ` +
        'Valid channels: Sample Site (1), Sample Site - JSON (7)',
      );
      expect(urlRequestsOf(api.calls)).toHaveLength(0);
    });

    it('throws listing the channels for a channel name the section is not in', async () => {
      const error = await rejectionOf(fetchPublishedUrl(api.http, { sectionId: SECTION_ID, language: 'en', channel: 'Intranet' }));

      expect(error.message).toBe(
        `Channel "Intranet" is not a channel of section ${SECTION_ID}. ` +
        'Valid channels: Sample Site (1), Sample Site - JSON (7)',
      );
    });

    it('matches a channel name exactly', async () => {
      const error = await rejectionOf(fetchPublishedUrl(api.http, { sectionId: SECTION_ID, language: 'en', channel: 'sample site' }));

      expect(error.message).toContain('Channel "sample site" is not a channel of section');
    });

    it('does not read a numeric string as a channel ID', async () => {
      const error = await rejectionOf(fetchPublishedUrl(api.http, { sectionId: SECTION_ID, language: 'en', channel: '1' }));

      expect(error.message).toContain('Channel "1" is not a channel of section');
    });

    it('throws when more than one section channel has the given name', async () => {
      api = mockApi([SAMPLE_SITE, DUPLICATE_NAMED_SITE]);

      const error = await rejectionOf(fetchPublishedUrl(api.http, { sectionId: SECTION_ID, language: 'en', channel: 'Sample Site' }));

      expect(error.message).toBe(
        `Section ${SECTION_ID} has more than one channel named "Sample Site": Sample Site (1), Sample Site (9). ` +
        'Pass the channel ID instead.',
      );
      expect(urlRequestsOf(api.calls)).toHaveLength(0);
    });

    it('reads the section channels fresh on every call', async () => {
      await fetchPublishedUrl(api.http, { sectionId: SECTION_ID, language: 'en', channel: 1 });
      await fetchPublishedUrl(api.http, { sectionId: SECTION_ID, language: 'en', channel: 1 });

      expect(api.calls.filter((call) => call.path === `/section/${SECTION_ID}/channels`)).toHaveLength(2);
    });
  });
});

const SPANISH = 'es';

const contentDTO: ContentDTO = {
  id: CONTENT_ID,
  contentTypeID: 50,
  name: 'Dummy News Article 1',
  language: SPANISH,
  status: 0,
  elements: {},
  version: '1.0',
  owner: { id: 0, type: 'USER' },
  channels: [1],
};

describe('SectionRef.url()', () => {
  it('returns the section URL in the client default language', async () => {
    const api = mockApi([SAMPLE_SITE]);

    const result = await new SectionRef(api.http, SECTION_ID, SPANISH).url();

    expect(result).toEqual({ url: 'https://example.org/', exists: true, name: 'Home', isFulltext: false });
    expect(urlRequestsOf(api.calls)[0].path).toBe(`/channel/publishUrl/1/${SECTION_ID}/${SPANISH}`);
  });

  it('passes the channel and language options through', async () => {
    const api = mockApi([SAMPLE_SITE, JSON_SITE]);

    await new SectionRef(api.http, SECTION_ID, 'en').url({ channel: 'Sample Site - JSON', language: SPANISH });

    expect(urlRequestsOf(api.calls)[0].path).toBe(`/channel/publishUrl/${JSON_SITE.id}/${SECTION_ID}/${SPANISH}`);
  });
});

describe('ContentResource.url()', () => {
  it('returns the content item URL in the client default language', async () => {
    const api = mockApi([SAMPLE_SITE], FULLTEXT_URL_RESPONSE);

    const result = await new ContentResource(api.http, SECTION_ID, SPANISH).url(CONTENT_ID);

    expect(result.isFulltext).toBe(true);
    expect(urlRequestsOf(api.calls)[0].path).toBe(`/channel/publishUrl/1/${SECTION_ID}/${SPANISH}/${CONTENT_ID}`);
  });

  it('passes the channel and language options through', async () => {
    const api = mockApi([SAMPLE_SITE, JSON_SITE]);

    await new ContentResource(api.http, SECTION_ID, 'en').url(CONTENT_ID, { channel: JSON_SITE.id, language: SPANISH });

    expect(urlRequestsOf(api.calls)[0].path).toBe(`/channel/publishUrl/${JSON_SITE.id}/${SECTION_ID}/${SPANISH}/${CONTENT_ID}`);
  });

  it('does not read the content item first', async () => {
    const api = mockApi([SAMPLE_SITE]);

    await new ContentResource(api.http, SECTION_ID, 'en').url(CONTENT_ID);

    expect(api.calls.map((call) => call.path)).toEqual([
      `/section/${SECTION_ID}/channels`,
      `/channel/publishUrl/1/${SECTION_ID}/en/${CONTENT_ID}`,
    ]);
  });
});

describe('ContentItem.url()', () => {
  it('uses the section the item was loaded from and the item language', async () => {
    const api = mockApi([SAMPLE_SITE], FULLTEXT_URL_RESPONSE);

    const result = await new ContentItem(contentDTO, api.http, SECTION_ID).url();

    expect(result.url).toBe(FULLTEXT_URL_RESPONSE.publishURL);
    expect(urlRequestsOf(api.calls)[0].path).toBe(`/channel/publishUrl/1/${SECTION_ID}/${SPANISH}/${CONTENT_ID}`);
  });

  it('passes the channel option through', async () => {
    const api = mockApi([SAMPLE_SITE, JSON_SITE]);

    await new ContentItem(contentDTO, api.http, SECTION_ID).url({ channel: 'Sample Site' });

    expect(urlRequestsOf(api.calls)[0].path).toBe(`/channel/publishUrl/1/${SECTION_ID}/${SPANISH}/${CONTENT_ID}`);
  });

  it('is not an enumerable property of the item', () => {
    const item = new ContentItem(contentDTO, mockApi([]).http, SECTION_ID);

    expect(Object.keys({ ...item })).not.toContain('url');
  });
});
