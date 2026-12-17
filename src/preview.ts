import { HttpClient } from './http-client.js';
import { LanguageOption } from './types.js';
import { ChannelDetail, ChannelOption, parentChannelIdOf, readChannel, resolveSectionChannel } from './section-channels.js';

/**
 * Preview accepts only an HTML or wildcard `Accept`; the SDK's default
 * `application/json` makes every preview fail.
 */
const PREVIEW_ACCEPT = 'text/html, */*';

/** A rendered preview of a section's page or a content item's fulltext page. */
export interface Preview {
  /**
   * The page as the channel renders it: HTML for an HTML channel, the
   * channel's own output (such as JSON) otherwise.
   */
  html: string;
  /**
   * `true` when this is the content item's fulltext page, `false` when it is
   * the section's page (always for a section, and for a content item whose
   * content type has no fulltext layout for the channel).
   */
  isFulltext: boolean;
}

/** Options for a section or content item preview. */
export interface PreviewOptions extends ChannelOption, LanguageOption {}

/** What to preview. The language is already resolved. */
export interface PreviewTarget extends ChannelOption {
  sectionId: number;
  language: string;
}

/** What is already known about a content item, so its preview can skip reading it. */
export interface KnownContent {
  contentTypeId: number;
  /** The sections the item is in, when known. */
  sectionIds?: number[];
}

/** A content item to preview. `content` skips reading the item when it is already loaded. */
export interface ContentPreviewTarget extends PreviewTarget {
  contentId: number;
  content?: KnownContent;
}

interface ApiContentSummary {
  contentTypeID: number;
  sectionIDs?: number[];
}

interface ApiLayoutName {
  name: string;
}

/**
 * Renders a section's page.
 *
 * The section's channel is resolved first (an ID or exact name, optional when
 * there is only one), and a microsite is rendered through its top-level
 * parent channel. The language must be one that channel publishes. Preview
 * answers a wrong channel or section with an unexplained server error, and a
 * wrong language with a broken page, so these are checked before rendering.
 */
export async function fetchSectionPreview(httpClient: HttpClient, target: PreviewTarget): Promise<Preview> {
  const channel = await resolveRenderChannel(httpClient, target);
  return { html: await requestPreview(httpClient, channel.id, target), isFulltext: false };
}

/**
 * Renders a content item's fulltext page: the whole page with only that item,
 * through the content layout the channel uses for fulltext pages. When the
 * item's content type has no such layout, the section's page is returned
 * instead, with `isFulltext: false`.
 *
 * The item is read first unless `content` is given, and an item that is not
 * in the section throws, because preview would silently render the section's
 * page around it. A missing item rejects with the API's 404 error.
 */
export async function fetchContentPreview(httpClient: HttpClient, target: ContentPreviewTarget): Promise<Preview> {
  const [channel, content] = await Promise.all([
    resolveRenderChannel(httpClient, target),
    target.content ?? readContent(httpClient, target),
  ]);
  assertContentInSection(target.contentId, target.sectionId, content.sectionIds);
  const fulltextLayout = await findFulltextLayout(httpClient, channel, content.contentTypeId);
  if (fulltextLayout === null) {
    return { html: await requestPreview(httpClient, channel.id, target), isFulltext: false };
  }
  const contentPath = `/${target.contentId}/${encodeLayoutName(fulltextLayout)}`;
  return { html: await requestPreview(httpClient, channel.id, target, contentPath), isFulltext: true };
}

/**
 * Resolves the channel to render in: the section's chosen channel, or for a
 * microsite its top-level parent, because preview fails on a microsite's own
 * channel. Throws when the language is not one that channel publishes.
 */
async function resolveRenderChannel(httpClient: HttpClient, target: PreviewTarget): Promise<ChannelDetail> {
  const sectionChannel = await resolveSectionChannel(httpClient, target.sectionId, target.channel);
  const channel = await readTopLevelChannel(httpClient, sectionChannel.id);
  assertChannelPublishesLanguage(channel, target.language);
  return channel;
}

/** Reads a channel and climbs its parents to the top level, stopping at a parent already read. */
async function readTopLevelChannel(
  httpClient: HttpClient,
  channelId: number,
  readChannelIds: Set<number> = new Set(),
): Promise<ChannelDetail> {
  const channel = await readChannel(httpClient, channelId, 'to preview in it');
  readChannelIds.add(channelId);
  const parentId = parentChannelIdOf(channel);
  if (parentId === null || readChannelIds.has(parentId)) return channel;
  return readTopLevelChannel(httpClient, parentId, readChannelIds);
}

function assertChannelPublishesLanguage(channel: ChannelDetail, language: string): void {
  const codes = (channel.languages ?? []).map((channelLanguage) => channelLanguage.code);
  if (codes.includes(language)) return;
  throw new Error(
    `Channel ${channel.name} (${channel.id}) does not publish language "${language}". Available languages: ${codes.join(', ') || 'none'}`,
  );
}

async function readContent(httpClient: HttpClient, target: ContentPreviewTarget): Promise<KnownContent> {
  const content = await httpClient.request<ApiContentSummary>({
    method: 'GET',
    path: `/content/${target.sectionId}/${target.contentId}/${target.language}`,
  });
  return { contentTypeId: content.contentTypeID, sectionIds: content.sectionIDs };
}

function assertContentInSection(contentId: number, sectionId: number, sectionIds: number[] | undefined): void {
  if (sectionIds === undefined || sectionIds.includes(sectionId)) return;
  const where = sectionIds.length === 1 ? `section ${sectionIds[0]}` : `sections ${sectionIds.join(', ')}`;
  throw new Error(`Content item ${contentId} is not in section ${sectionId}. It is in ${where}.`);
}

/** Returns the channel's fulltext layout name when the content type has a layout of that name, otherwise `null`. */
async function findFulltextLayout(httpClient: HttpClient, channel: ChannelDetail, contentTypeId: number): Promise<string | null> {
  const fulltextLayout = channel.fullTextType;
  if (!fulltextLayout) return null;
  const layouts = await httpClient.request<ApiLayoutName[]>({
    method: 'GET',
    path: `/layout/contenttype/${contentTypeId}/en`,
  });
  return layouts.some((layout) => layout.name === fulltextLayout) ? fulltextLayout : null;
}

/** Encodes each `/`-separated part of a layout name, keeping the separators the path expects. */
function encodeLayoutName(layoutName: string): string {
  return layoutName.split('/').map(encodeURIComponent).join('/');
}

async function requestPreview(httpClient: HttpClient, channelId: number, target: PreviewTarget, contentPath = ''): Promise<string> {
  return httpClient.request<string>({
    method: 'GET',
    path: `/preview/${channelId}/${encodeURIComponent(target.language)}/${target.sectionId}${contentPath}`,
    headers: { Accept: PREVIEW_ACCEPT },
    responseType: 'text',
  });
}
