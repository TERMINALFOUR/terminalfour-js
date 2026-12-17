import { HttpClient } from './http-client.js';
import { SectionChannel } from './types.js';

/** Selects one of a section's channels. */
export interface ChannelOption {
  /**
   * The channel ID or exact channel name. Optional when the section belongs
   * to only one channel.
   */
  channel?: number | string;
}

/** The parts of `GET /channel/{id}` that the published URL and preview read. */
export interface ChannelDetail {
  id: number;
  name: string;
  /** Set on a microsite: the channel it belongs to. */
  parentChannelID?: number;
  /** The name of the content layout the channel renders fulltext pages with, such as `text/fulltext`. */
  fullTextType?: string;
  /** The languages the channel publishes. Empty on a microsite, which uses its parent's. */
  languages?: Array<{ code: string }>;
}

/**
 * Picks one of the section's channels: the given ID or exact name, or the
 * only channel when none is given. Throws listing the section's channels when
 * the choice is missing, unknown or ambiguous, and when the section has no
 * channels (which is also what an unknown section returns). Not cached,
 * because a section's channels change when it moves.
 */
export async function resolveSectionChannel(
  httpClient: HttpClient,
  sectionId: number,
  channel: number | string | undefined,
): Promise<SectionChannel> {
  const channels = await httpClient.request<SectionChannel[]>({
    method: 'GET',
    path: `/section/${sectionId}/channels`,
  });
  if (channels.length === 0) {
    throw new Error(`Section ${sectionId} has no channels, or does not exist.`);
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

/**
 * Reads a channel. A failed read is surfaced with the original error as
 * `cause` and `purpose` in the message (for example `to preview in it`),
 * because the caller can't give a correct answer without it.
 */
export async function readChannel(httpClient: HttpClient, channelId: number, purpose: string): Promise<ChannelDetail> {
  try {
    return await httpClient.request<ChannelDetail>({ method: 'GET', path: `/channel/${channelId}` });
  } catch (cause) {
    throw new Error(`Could not read channel ${channelId} ${purpose}`, { cause });
  }
}

/** Returns a microsite's parent channel ID, or `null` for a top-level channel. */
export function parentChannelIdOf(channel: ChannelDetail): number | null {
  const parentId = channel.parentChannelID;
  return parentId !== undefined && parentId > 0 ? parentId : null;
}

/** Formats channels as `Name (id), Name (id)` for error messages. */
export function describeChannels(channels: Array<{ id: number; name: string }>): string {
  return channels.map((channel) => `${channel.name} (${channel.id})`).join(', ');
}

function onlyChannel(sectionId: number, channels: SectionChannel[]): SectionChannel {
  if (channels.length > 1) {
    throw new Error(
      `Section ${sectionId} belongs to multiple channels. Pass a channel to choose one. Available channels: ${describeChannels(channels)}`,
    );
  }
  return channels[0];
}
