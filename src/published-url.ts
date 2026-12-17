import { HttpClient } from './http-client.js';
import { LanguageOption, SectionChannel } from './types.js';

/**
 * The published URL of a section or content item in one channel and language.
 *
 * `name` is the content item's name when `isFulltext` is `true`, and the
 * section's name otherwise.
 */
export interface PublishedUrl {
  /** The URL, or `null` when Terminalfour has none for this channel and language. */
  url: string | null;
  /** `false` when the URL can't be reached, usually because the page hasn't been published yet. */
  exists: boolean;
  /** The content item's name for a fulltext page, otherwise the section's name. `null` when there is none in this language. */
  name: string | null;
  /** `true` when the URL is the content item's own fulltext page, `false` when it is the section's page. */
  isFulltext: boolean;
}

/** Selects the channel of a published URL. */
export interface PublishedUrlChannelOption {
  /**
   * The channel ID or exact channel name. Optional when the section belongs
   * to only one channel.
   */
  channel?: number | string;
}

/** Options for a section's or content item's published URL. */
export interface PublishedUrlOptions extends PublishedUrlChannelOption, LanguageOption {}

/** What to look up a published URL for. The language is already resolved. */
export interface PublishedUrlTarget extends PublishedUrlChannelOption {
  sectionId: number;
  language: string;
  contentId?: number;
}

interface ApiPublishedUrl {
  publishURL?: string;
  publishURLExists?: boolean;
  name?: string;
  isFulltext?: boolean;
}

/**
 * Reads the published URL of a section, or of a content item within it.
 *
 * The channel is checked against the section's channels first, because the
 * URL endpoint answers a channel or section that doesn't apply with a
 * plausible-looking result instead of an error. Neither the channels nor the
 * URL is cached: both change when sections move or are published.
 */
export async function fetchPublishedUrl(httpClient: HttpClient, target: PublishedUrlTarget): Promise<PublishedUrl> {
  const channel = await resolveSectionChannel(httpClient, target.sectionId, target.channel);
  const contentSegment = target.contentId === undefined ? '' : `/${target.contentId}`;
  const raw = await httpClient.request<ApiPublishedUrl>({
    method: 'GET',
    path: `/channel/publishUrl/${channel.id}/${target.sectionId}/${target.language}${contentSegment}`,
  });
  return toPublishedUrl(raw);
}

function toPublishedUrl(raw: ApiPublishedUrl): PublishedUrl {
  return {
    url: raw.publishURL || null,
    exists: raw.publishURLExists === true,
    name: raw.name || null,
    isFulltext: raw.isFulltext === true,
  };
}

/**
 * Picks the channel to read a URL in from the section's channels: the given
 * ID or exact name, or the only channel when none is given. Throws listing
 * the section's channels when the choice is missing, unknown or ambiguous.
 */
async function resolveSectionChannel(
  httpClient: HttpClient,
  sectionId: number,
  channel: number | string | undefined,
): Promise<SectionChannel> {
  const channels = await httpClient.request<SectionChannel[]>({
    method: 'GET',
    path: `/section/${sectionId}/channels`,
  });
  if (channels.length === 0) {
    throw new Error(`Section ${sectionId} has no channels, or does not exist, so it has no published URL.`);
  }
  if (channel === undefined) {
    return onlyChannel(sectionId, channels);
  }
  const matches = channels.filter((candidate) =>
    typeof channel === 'number' ? candidate.id === channel : candidate.name === channel,
  );
  if (matches.length === 0) {
    const label = typeof channel === 'number' ? `${channel}` : `"${channel}"`;
    throw new Error(`Channel ${label} is not a channel of section ${sectionId}. Valid channels: ${describeChannels(channels)}`);
  }
  if (matches.length > 1) {
    throw new Error(
      `Section ${sectionId} has more than one channel named "${channel}": ${describeChannels(matches)}. Pass the channel ID instead.`,
    );
  }
  return matches[0];
}

function onlyChannel(sectionId: number, channels: SectionChannel[]): SectionChannel {
  if (channels.length > 1) {
    throw new Error(
      `Section ${sectionId} belongs to multiple channels. Pass a channel to choose one. Available channels: ${describeChannels(channels)}`,
    );
  }
  return channels[0];
}

function describeChannels(channels: SectionChannel[]): string {
  return channels.map((channel) => `${channel.name} (${channel.id})`).join(', ');
}
