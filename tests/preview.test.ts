import { describe, it, expect, vi } from 'vitest';
import { fetchContentPreview, fetchSectionPreview } from '../src/preview.js';
import { SectionRef } from '../src/section-ref.js';
import { ContentResource } from '../src/resources/content-resource.js';
import { ContentItem } from '../src/models/content-item.js';
import { HttpClient } from '../src/http-client.js';
import { T4ApiError } from '../src/errors.js';
import { ContentDTO } from '../src/types.js';
import { RecordedCall, RequestMock, rejectionOf } from './helpers.js';

const SECTION_ID = 233;
const OTHER_SECTION_ID = 8463;
const CONTENT_ID = 171;
const CONTENT_TYPE_ID = 50;
const SPANISH = 'es';
const FULLTEXT_LAYOUT = 'text/fulltext';
const JSON_FULLTEXT_LAYOUT = 'text/foo-fulltext';

const SAMPLE_SITE = { id: 1, name: 'Sample Site' };
const JSON_SITE = { id: 7, name: 'Sample Site - JSON' };
const MICROSITE = { id: 6, name: 'Microsite Test' };
const NESTED_MICROSITE = { id: 8, name: 'Nested Microsite' };

const ENGLISH_AND_SPANISH = [{ code: 'en' }, { code: SPANISH }];
const CHANNEL_NAMES: Record<number, string> = Object.fromEntries(
  [SAMPLE_SITE, JSON_SITE, MICROSITE, NESTED_MICROSITE].map((channel) => [channel.id, channel.name]),
);

interface ChannelDetail {
  parentChannelID?: number;
  fullTextType?: string;
  languages?: Array<{ code: string }>;
}

const CHANNEL_DETAILS: Record<number, ChannelDetail> = {
  [SAMPLE_SITE.id]: { fullTextType: FULLTEXT_LAYOUT, languages: ENGLISH_AND_SPANISH },
  [JSON_SITE.id]: { fullTextType: JSON_FULLTEXT_LAYOUT, languages: [{ code: 'en' }] },
  [MICROSITE.id]: { parentChannelID: SAMPLE_SITE.id, fullTextType: JSON_FULLTEXT_LAYOUT, languages: [] },
  [NESTED_MICROSITE.id]: { parentChannelID: MICROSITE.id, fullTextType: JSON_FULLTEXT_LAYOUT, languages: [] },
};

interface PreviewApiSetup {
  sectionChannels?: Array<{ id: number; name: string }>;
  channelDetails?: Record<number, ChannelDetail>;
  content?: unknown;
  layouts?: Array<{ name: string }>;
  failChannelRead?: Error;
  failContentRead?: Error;
}

function mockPreviewApi(setup: PreviewApiSetup = {}) {
  const calls: RecordedCall[] = [];
  const channelDetails = setup.channelDetails ?? CHANNEL_DETAILS;
  const request = vi.fn(async (options: RecordedCall) => {
    calls.push(options);
    const { path } = options;
    if (path === `/section/${SECTION_ID}/channels`) return setup.sectionChannels ?? [SAMPLE_SITE];
    if (path.startsWith('/preview/')) return `<html>${path}</html>`;
    const channelMatch = /^\/channel\/(\d+)$/.exec(path);
    if (channelMatch) {
      if (setup.failChannelRead) throw setup.failChannelRead;
      const id = Number(channelMatch[1]);
      return { id, name: CHANNEL_NAMES[id], ...channelDetails[id] };
    }
    if (path.startsWith(`/content/${SECTION_ID}/${CONTENT_ID}/`)) {
      if (setup.failContentRead) throw setup.failContentRead;
      return setup.content ?? { id: CONTENT_ID, contentTypeID: CONTENT_TYPE_ID, sectionIDs: [SECTION_ID] };
    }
    if (path === `/layout/contenttype/${CONTENT_TYPE_ID}/en`) return setup.layouts ?? [{ name: 'text/html' }, { name: FULLTEXT_LAYOUT }];
    throw new Error(`Unexpected request: ${options.method} ${path}`);
  }) as RequestMock;
  return { http: { request } as unknown as HttpClient, calls };
}

const previewRequestsOf = (calls: RecordedCall[]) => calls.filter((call) => call.path.startsWith('/preview/'));
const previewPathsOf = (calls: RecordedCall[]) => previewRequestsOf(calls).map((call) => call.path);

const contentDTO: ContentDTO = {
  id: CONTENT_ID,
  contentTypeID: CONTENT_TYPE_ID,
  name: 'Dummy News Article 1',
  language: SPANISH,
  status: 0,
  elements: {},
  version: '1.0',
  owner: { id: 0, type: 'USER' },
  channels: [1],
  sectionIDs: [SECTION_ID],
};

describe('fetchSectionPreview()', () => {
  it('returns the rendered section page', async () => {
    const api = mockPreviewApi();

    const preview = await fetchSectionPreview(api.http, { sectionId: SECTION_ID, language: 'en', channel: 1 });

    expect(preview).toEqual({ html: `<html>/preview/1/en/${SECTION_ID}</html>`, isFulltext: false });
  });

  it('asks for the page as text with an HTML Accept header', async () => {
    const api = mockPreviewApi();

    await fetchSectionPreview(api.http, { sectionId: SECTION_ID, language: 'en' });

    expect(previewRequestsOf(api.calls)).toEqual([{
      method: 'GET',
      path: `/preview/1/en/${SECTION_ID}`,
      headers: { Accept: 'text/html, */*' },
      responseType: 'text',
    }]);
  });

  it('previews in the requested language', async () => {
    const api = mockPreviewApi();

    await fetchSectionPreview(api.http, { sectionId: SECTION_ID, language: SPANISH });

    expect(previewPathsOf(api.calls)).toEqual([`/preview/1/${SPANISH}/${SECTION_ID}`]);
  });

  it('chooses the channel by name from the section channels', async () => {
    const api = mockPreviewApi({ sectionChannels: [SAMPLE_SITE, JSON_SITE] });

    await fetchSectionPreview(api.http, { sectionId: SECTION_ID, language: 'en', channel: 'Sample Site - JSON' });

    expect(previewPathsOf(api.calls)).toEqual([`/preview/${JSON_SITE.id}/en/${SECTION_ID}`]);
  });

  it('throws listing the channels when the section has several and no channel is given', async () => {
    const api = mockPreviewApi({ sectionChannels: [SAMPLE_SITE, JSON_SITE] });

    const error = await rejectionOf(fetchSectionPreview(api.http, { sectionId: SECTION_ID, language: 'en' }));

    expect(error.message).toContain(`Section ${SECTION_ID} belongs to multiple channels`);
    expect(previewRequestsOf(api.calls)).toHaveLength(0);
  });

  it('throws listing the channel languages for a language the channel does not publish', async () => {
    const api = mockPreviewApi();

    const error = await rejectionOf(fetchSectionPreview(api.http, { sectionId: SECTION_ID, language: 'xx' }));

    expect(error.message).toBe('Channel Sample Site (1) does not publish language "xx". Available languages: en, es');
    expect(previewRequestsOf(api.calls)).toHaveLength(0);
  });

  it('says the channel publishes no languages when it lists none', async () => {
    const api = mockPreviewApi({ channelDetails: { [SAMPLE_SITE.id]: {} } });

    const error = await rejectionOf(fetchSectionPreview(api.http, { sectionId: SECTION_ID, language: 'en' }));

    expect(error.message).toBe('Channel Sample Site (1) does not publish language "en". Available languages: none');
  });

  it('matches the language code exactly', async () => {
    const api = mockPreviewApi();

    const error = await rejectionOf(fetchSectionPreview(api.http, { sectionId: SECTION_ID, language: 'EN' }));

    expect(error.message).toContain('does not publish language "EN"');
  });

  it('throws with the cause when the channel cannot be read', async () => {
    const failure = new Error('Network down');
    const api = mockPreviewApi({ failChannelRead: failure });

    const error = await rejectionOf(fetchSectionPreview(api.http, { sectionId: SECTION_ID, language: 'en' }));

    expect(error.message).toBe('Could not read channel 1 to preview in it');
    expect(error.cause).toBe(failure);
  });

  describe('microsite channels', () => {
    it('previews a microsite through its parent channel', async () => {
      const api = mockPreviewApi({ sectionChannels: [MICROSITE, SAMPLE_SITE] });

      const preview = await fetchSectionPreview(api.http, { sectionId: SECTION_ID, language: 'en', channel: MICROSITE.id });

      expect(preview.html).toBe(`<html>/preview/${SAMPLE_SITE.id}/en/${SECTION_ID}</html>`);
    });

    it('climbs through nested microsites to the top-level channel', async () => {
      const api = mockPreviewApi({ sectionChannels: [NESTED_MICROSITE] });

      await fetchSectionPreview(api.http, { sectionId: SECTION_ID, language: SPANISH });

      expect(api.calls.map((call) => call.path)).toEqual([
        `/section/${SECTION_ID}/channels`,
        `/channel/${NESTED_MICROSITE.id}`,
        `/channel/${MICROSITE.id}`,
        `/channel/${SAMPLE_SITE.id}`,
        `/preview/${SAMPLE_SITE.id}/${SPANISH}/${SECTION_ID}`,
      ]);
    });

    it('checks the language against the top-level channel', async () => {
      const api = mockPreviewApi({ sectionChannels: [MICROSITE] });

      const error = await rejectionOf(fetchSectionPreview(api.http, { sectionId: SECTION_ID, language: 'xx' }));

      expect(error.message).toBe('Channel Sample Site (1) does not publish language "xx". Available languages: en, es');
    });

    it('stops when the parent channels loop back on themselves', async () => {
      const looping = {
        [MICROSITE.id]: { parentChannelID: NESTED_MICROSITE.id, languages: [{ code: 'en' }] },
        [NESTED_MICROSITE.id]: { parentChannelID: MICROSITE.id, languages: [{ code: 'en' }] },
      };
      const api = mockPreviewApi({ sectionChannels: [MICROSITE], channelDetails: looping });

      await fetchSectionPreview(api.http, { sectionId: SECTION_ID, language: 'en' });

      expect(previewPathsOf(api.calls)).toEqual([`/preview/${NESTED_MICROSITE.id}/en/${SECTION_ID}`]);
    });
  });
});

describe('fetchContentPreview()', () => {
  it('renders the fulltext page when the content type has the channel fulltext layout', async () => {
    const api = mockPreviewApi();

    const preview = await fetchContentPreview(api.http, { sectionId: SECTION_ID, language: 'en', contentId: CONTENT_ID });

    expect(preview).toEqual({ html: `<html>/preview/1/en/${SECTION_ID}/${CONTENT_ID}/text/fulltext</html>`, isFulltext: true });
  });

  it('falls back to the section page when the content type has no fulltext layout', async () => {
    const api = mockPreviewApi({ layouts: [{ name: 'text/html' }] });

    const preview = await fetchContentPreview(api.http, { sectionId: SECTION_ID, language: 'en', contentId: CONTENT_ID });

    expect(preview).toEqual({ html: `<html>/preview/1/en/${SECTION_ID}</html>`, isFulltext: false });
  });

  it('falls back to the section page when the channel has no fulltext layout', async () => {
    const api = mockPreviewApi({ channelDetails: { [SAMPLE_SITE.id]: { languages: [{ code: 'en' }] } } });

    const preview = await fetchContentPreview(api.http, { sectionId: SECTION_ID, language: 'en', contentId: CONTENT_ID });

    expect(preview.isFulltext).toBe(false);
    expect(api.calls.map((call) => call.path)).not.toContain(`/layout/contenttype/${CONTENT_TYPE_ID}/en`);
  });

  it('uses the fulltext layout of the chosen channel', async () => {
    const api = mockPreviewApi({ sectionChannels: [SAMPLE_SITE, JSON_SITE], layouts: [{ name: JSON_FULLTEXT_LAYOUT }] });

    await fetchContentPreview(api.http, { sectionId: SECTION_ID, language: 'en', contentId: CONTENT_ID, channel: JSON_SITE.id });

    expect(previewPathsOf(api.calls)).toEqual([`/preview/${JSON_SITE.id}/en/${SECTION_ID}/${CONTENT_ID}/text/foo-fulltext`]);
  });

  it('uses the fulltext layout of the parent channel for a microsite', async () => {
    const api = mockPreviewApi({ sectionChannels: [MICROSITE] });

    const preview = await fetchContentPreview(api.http, { sectionId: SECTION_ID, language: 'en', contentId: CONTENT_ID });

    expect(preview.html).toBe(`<html>/preview/${SAMPLE_SITE.id}/en/${SECTION_ID}/${CONTENT_ID}/text/fulltext</html>`);
  });

  it('encodes each part of the layout name', async () => {
    const spacedLayout = 'text/full text';
    const api = mockPreviewApi({
      channelDetails: { [SAMPLE_SITE.id]: { fullTextType: spacedLayout, languages: [{ code: 'en' }] } },
      layouts: [{ name: spacedLayout }],
    });

    await fetchContentPreview(api.http, { sectionId: SECTION_ID, language: 'en', contentId: CONTENT_ID });

    expect(previewPathsOf(api.calls)).toEqual([`/preview/1/en/${SECTION_ID}/${CONTENT_ID}/text/full%20text`]);
  });

  it('reads the content item in the requested language', async () => {
    const api = mockPreviewApi();

    await fetchContentPreview(api.http, { sectionId: SECTION_ID, language: SPANISH, contentId: CONTENT_ID });

    expect(api.calls.map((call) => call.path)).toContain(`/content/${SECTION_ID}/${CONTENT_ID}/${SPANISH}`);
  });

  it('throws when the content item is not in the section', async () => {
    const api = mockPreviewApi({ content: { id: CONTENT_ID, contentTypeID: CONTENT_TYPE_ID, sectionIDs: [OTHER_SECTION_ID] } });

    const error = await rejectionOf(fetchContentPreview(api.http, { sectionId: SECTION_ID, language: 'en', contentId: CONTENT_ID }));

    expect(error.message).toBe(`Content item ${CONTENT_ID} is not in section ${SECTION_ID}. It is in section ${OTHER_SECTION_ID}.`);
    expect(previewRequestsOf(api.calls)).toHaveLength(0);
  });

  it('lists every section the content item is in', async () => {
    const api = mockPreviewApi({ content: { id: CONTENT_ID, contentTypeID: CONTENT_TYPE_ID, sectionIDs: [OTHER_SECTION_ID, 247] } });

    const error = await rejectionOf(fetchContentPreview(api.http, { sectionId: SECTION_ID, language: 'en', contentId: CONTENT_ID }));

    expect(error.message).toBe(`Content item ${CONTENT_ID} is not in section ${SECTION_ID}. It is in sections ${OTHER_SECTION_ID}, 247.`);
  });

  it('previews when the content response lists no sections', async () => {
    const api = mockPreviewApi({ content: { id: CONTENT_ID, contentTypeID: CONTENT_TYPE_ID } });

    const preview = await fetchContentPreview(api.http, { sectionId: SECTION_ID, language: 'en', contentId: CONTENT_ID });

    expect(preview.isFulltext).toBe(true);
  });

  it('rejects with the API error when the content item does not exist', async () => {
    const notFound = new T4ApiError({
      statusCode: 404,
      statusText: 'Not Found',
      responseBody: { errorText: 'The piece of content does not exist' },
      requestUrl: `/content/${SECTION_ID}/${CONTENT_ID}/en`,
      requestMethod: 'GET',
    });
    const api = mockPreviewApi({ failContentRead: notFound });

    const error = await rejectionOf(fetchContentPreview(api.http, { sectionId: SECTION_ID, language: 'en', contentId: CONTENT_ID }));

    expect(error).toBe(notFound);
    expect(previewRequestsOf(api.calls)).toHaveLength(0);
  });

  it('skips the content read when the content type and sections are already known', async () => {
    const api = mockPreviewApi();

    await fetchContentPreview(api.http, {
      sectionId: SECTION_ID,
      language: 'en',
      contentId: CONTENT_ID,
      content: { contentTypeId: CONTENT_TYPE_ID, sectionIds: [SECTION_ID] },
    });

    expect(api.calls.map((call) => call.path)).not.toContain(`/content/${SECTION_ID}/${CONTENT_ID}/en`);
  });
});

describe('SectionRef.preview()', () => {
  it('previews in the client default language', async () => {
    const api = mockPreviewApi();

    const preview = await new SectionRef(api.http, SECTION_ID, SPANISH).preview();

    expect(preview).toEqual({ html: `<html>/preview/1/${SPANISH}/${SECTION_ID}</html>`, isFulltext: false });
  });

  it('passes the channel and language options through', async () => {
    const api = mockPreviewApi({ sectionChannels: [SAMPLE_SITE, JSON_SITE] });

    await new SectionRef(api.http, SECTION_ID, SPANISH).preview({ channel: 'Sample Site - JSON', language: 'en' });

    expect(previewPathsOf(api.calls)).toEqual([`/preview/${JSON_SITE.id}/en/${SECTION_ID}`]);
  });
});

describe('ContentResource.preview()', () => {
  it('previews the content item in the client default language', async () => {
    const api = mockPreviewApi();

    const preview = await new ContentResource(api.http, SECTION_ID, SPANISH).preview(CONTENT_ID);

    expect(preview).toEqual({ html: `<html>/preview/1/${SPANISH}/${SECTION_ID}/${CONTENT_ID}/text/fulltext</html>`, isFulltext: true });
  });

  it('passes the channel and language options through', async () => {
    const api = mockPreviewApi({ sectionChannels: [SAMPLE_SITE, JSON_SITE], layouts: [{ name: 'text/html' }] });

    await new ContentResource(api.http, SECTION_ID, SPANISH).preview(CONTENT_ID, { channel: JSON_SITE.id, language: 'en' });

    expect(previewPathsOf(api.calls)).toEqual([`/preview/${JSON_SITE.id}/en/${SECTION_ID}`]);
  });
});

describe('ContentItem.preview()', () => {
  it('uses the item language, section and content type without reading the item again', async () => {
    const api = mockPreviewApi();

    const preview = await new ContentItem(contentDTO, api.http, SECTION_ID).preview();

    expect(preview.isFulltext).toBe(true);
    expect(api.calls.map((call) => call.path)).toEqual([
      `/section/${SECTION_ID}/channels`,
      `/channel/${SAMPLE_SITE.id}`,
      `/layout/contenttype/${CONTENT_TYPE_ID}/en`,
      `/preview/1/${SPANISH}/${SECTION_ID}/${CONTENT_ID}/text/fulltext`,
    ]);
  });

  it('passes the channel option through', async () => {
    const api = mockPreviewApi({ sectionChannels: [SAMPLE_SITE, JSON_SITE], layouts: [{ name: 'text/html' }] });

    await new ContentItem({ ...contentDTO, language: 'en' }, api.http, SECTION_ID).preview({ channel: 'Sample Site - JSON' });

    expect(previewPathsOf(api.calls)).toEqual([`/preview/${JSON_SITE.id}/en/${SECTION_ID}`]);
  });

  it('throws when the item was loaded through a section it is not in', async () => {
    const api = mockPreviewApi();

    const error = await rejectionOf(new ContentItem({ ...contentDTO, sectionIDs: [OTHER_SECTION_ID] }, api.http, SECTION_ID).preview());

    expect(error.message).toBe(`Content item ${CONTENT_ID} is not in section ${SECTION_ID}. It is in section ${OTHER_SECTION_ID}.`);
  });

  it('is not an enumerable property of the item', () => {
    const item = new ContentItem(contentDTO, mockPreviewApi().http, SECTION_ID);

    expect(Object.keys({ ...item })).not.toContain('preview');
  });
});
