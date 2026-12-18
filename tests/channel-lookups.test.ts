import { describe, it, expect, vi } from 'vitest';
import { ChannelLookups, assertLanguageSettingsConsistent, languageCodeOf } from '../src/channel-lookups.js';
import { HttpClient } from '../src/http-client.js';
import { T4ApiError } from '../src/errors.js';

const settings = { languages: ['en', 'es'], defaultLanguage: 'en', secondaryPublishLanguage: '' };

describe('languageCodeOf', () => {
  it('reads the code from a string or an object', () => {
    expect(languageCodeOf('en')).toBe('en');
    expect(languageCodeOf({ code: 'es', name: 'Spanish' })).toBe('es');
  });
});

describe('assertLanguageSettingsConsistent', () => {
  it('accepts a default and secondary language that are published', () => {
    expect(() => assertLanguageSettingsConsistent(['en', 'es'], { ...settings, secondaryPublishLanguage: 'es' })).not.toThrow();
  });

  it('rejects an empty language list', () => {
    expect(() => assertLanguageSettingsConsistent([], settings)).toThrow('At least one language is required');
  });
});

describe('ChannelLookups.assertRootSectionAboveMicrosites', () => {
  const CHANNEL_ROOT = 100;
  const MICROSITE_ROOT = 200;
  const NESTED_MICROSITE_ROOT = 300;
  const SIBLING_SECTION = 250;
  const OUTSIDE_ROOT = 400;

  const SECTION_PARENTS: Record<number, number> = {
    [CHANNEL_ROOT]: 1,
    [MICROSITE_ROOT]: CHANNEL_ROOT,
    [SIBLING_SECTION]: CHANNEL_ROOT,
    [NESTED_MICROSITE_ROOT]: MICROSITE_ROOT,
    [OUTSIDE_ROOT]: 1,
    1: 0,
  };

  const CHANNEL_TREE = [
    { id: 3, name: 'Other channel', rootSectionID: OUTSIDE_ROOT },
    {
      id: 8,
      name: 'Main channel',
      rootSectionID: CHANNEL_ROOT,
      microSites: [
        {
          id: 9,
          name: 'Campaign',
          rootSectionID: MICROSITE_ROOT,
          microSites: [{ id: 10, name: 'Nested campaign', rootSectionID: NESTED_MICROSITE_ROOT, microSites: [] }],
        },
      ],
    },
  ];

  function lookupsFor(channelTree: unknown) {
    const request = vi.fn(async ({ path }: { path: string }) => {
      if (path === '/channel') return channelTree;
      const sectionId = Number(path.split('/')[2]);
      return { id: sectionId, parent: SECTION_PARENTS[sectionId] };
    });
    return { request, lookups: new ChannelLookups({ request } as unknown as HttpClient) };
  }

  it('throws when moving a nested microsite root leaves its own microsite outside it', async () => {
    const { lookups } = lookupsFor(CHANNEL_TREE);
    await expect(lookups.assertRootSectionAboveMicrosites(9, SIBLING_SECTION)).rejects.toThrow(
      'Microsite "Nested campaign" (10) has root section 300',
    );
  });

  it('accepts a nested microsite root that stays above its own microsite', async () => {
    const { lookups } = lookupsFor(CHANNEL_TREE);
    await expect(lookups.assertRootSectionAboveMicrosites(9, MICROSITE_ROOT)).resolves.toBeUndefined();
  });

  it('makes no section lookups for a channel missing from the channel list', async () => {
    const { lookups, request } = lookupsFor(CHANNEL_TREE);
    await expect(lookups.assertRootSectionAboveMicrosites(77, CHANNEL_ROOT)).resolves.toBeUndefined();
    expect(request).toHaveBeenCalledTimes(1);
  });
});

describe('ChannelLookups.assertRootSection', () => {
  it('treats a section whose parent cannot be found as outside the ancestor', async () => {
    const MISSING_PARENT = 555;
    const request = vi.fn(async ({ path }: { path: string }) => {
      if (path === '/hierarchy/200/en') return { id: 200, parent: MISSING_PARENT };
      throw new T4ApiError({ statusCode: 404, statusText: 'Not Found', responseBody: {}, requestUrl: path, requestMethod: 'GET' });
    });
    const lookups = new ChannelLookups({ request } as unknown as HttpClient);
    await expect(lookups.assertRootSection(200, 100)).rejects.toThrow(
      "Root section 200 must be at or below the parent channel's root section 100",
    );
  });
});

describe('ChannelLookups.resolveLanguages', () => {
  it('makes no request when every language is already on the channel', async () => {
    const request = vi.fn();
    const lookups = new ChannelLookups({ request } as unknown as HttpClient);
    const existing = [
      { code: 'en', name: 'English', charset: 'x', disclaimer: 'd' },
      { code: 'es', name: 'Spanish', charset: 'y', disclaimer: '' },
    ];
    const resolved = await lookups.resolveLanguages(settings, existing);
    expect(request).not.toHaveBeenCalled();
    expect(resolved.entries).toEqual(existing);
  });
});
