import { describe, expectTypeOf, it } from 'vitest';
import type { Channel, ChannelLanguage, ChannelLanguageInput } from '../src/resources/channel-resource.js';

describe('Channel types', () => {
  it('reads languages as full language entries', () => {
    const channel = {} as Channel;
    expectTypeOf(channel.languages).toEqualTypeOf<ChannelLanguage[]>();
  });

  it('accepts language codes and partial entries on assignment', () => {
    expectTypeOf<Channel>().toHaveProperty('languages');
    const assignLanguages = (channel: Channel, languages: ChannelLanguageInput[]) => {
      channel.languages = languages;
    };
    expectTypeOf(assignLanguages).parameter(1).toEqualTypeOf<ChannelLanguageInput[]>();
  });

  it('keeps languages on the type of a spread copy', () => {
    const channel = {} as Channel;
    expectTypeOf({ ...channel }.languages).toEqualTypeOf<ChannelLanguage[]>();
  });
});
