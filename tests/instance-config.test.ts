import { describe, it, expect, vi, beforeEach } from 'vitest';
import { parseInstanceConfig, InstanceConfigLoader, RawConfigOption } from '../src/instance-config.js';
import { invalidateAllCaches } from '../src/utils.js';
import { HttpClient } from '../src/http-client.js';

const previewPublishOptions: RawConfigOption[] = [
  { name: 'previewPublish.charactersToRemoveFromFilenames', type: 'string', value: '<>&*;' },
  { name: 'previewPublish.filenameMaxNumberChars', type: 'integer', value: '0' },
  { name: 'previewPublish.mediaOutputDirectory', type: 'string', value: '' },
  { name: 'previewPublish.publish.avoidFilenameClashes', type: 'boolean', value: 'true' },
  { name: 'previewPublish.publish.generateMediaCategories', type: 'boolean', value: 'false' },
  { name: 'previewPublish.publish.retainFullFilenames', type: 'boolean', value: 'true' },
  { name: 'previewPublish.replaceSpacesInFilenamesWith', type: 'string', value: '-' },
  { name: 'previewPublish.general.generateXhtmlOutput', type: 'boolean', value: 'true' },
  { name: 'previewPublish.preview.enablePreviewFilter', type: 'boolean', value: 'true' },
  { name: 'previewPublish.schedule.maximumNumberOfScheduledPublishes', type: 'integer', value: '1' },
  { name: 'previewPublish.notifications.numberOfPublishesToShow', type: 'integer', value: '10' },
  { name: 'previewPublish.instanntPublish.batchTimeout', type: 'integer', value: '60' },
  { name: 'previewPublish.instantPublish.batchTimeout', type: 'integer', value: '61' },
  { name: 'previewPublish.instantPublish.enable', type: 'boolean', value: 'true' },
  { name: 'previewPublish.instantPublish.enabledChannels', type: 'multiChannel', valueList: [1] },
  { name: 'previewPublish.instantPublish.contentTypes', type: 'multiContentType', valueList: [127] },
  { name: 'previewPublish.ignoreNamesOnPublish-1', type: 'multiString', valueList: ['T4 Footer', 'Sidebar'] },
  { name: 'previewPublish.ignoreNamesOnPublish-5', type: 'multiString', valueList: [] },
  { name: 'previewPublish.ignoreNamesOnPublish-8', type: 'multiString', valueList: [] },
  { name: 'previewPublish.preGenerateCacheForChannels', type: 'multiChannel', valueList: [] },
];

const advancedOptions: RawConfigOption[] = [
  { name: 'advanced.fileManagement.maximumUploadSize', type: 'integer', value: '50000' },
  { name: 'advanced.fileManagement.storageLocation', type: 'string', value: '/web/filestore/' },
  { name: 'advanced.caching.enable', type: 'boolean', value: 'true' },
  { name: 'advanced.environment.xformsSections', type: 'multiInteger', valueList: [3, 4] },
  { name: 'antivirusmaxsize', value: '50' },
];

describe('parseInstanceConfig', () => {
  const config = parseInstanceConfig(previewPublishOptions, advancedOptions);

  it('strips the previewPublish prefix and returns camelCase names', () => {
    expect(config.mediaOutputDirectory).toBe('');
    expect(config.replaceSpacesInFilenamesWith).toBe('-');
    expect(config.charactersToRemoveFromFilenames).toBe('<>&*;');
  });

  it('strips the publish, general, preview, schedule and notifications group prefixes', () => {
    expect(config.retainFullFilenames).toBe(true);
    expect(config.avoidFilenameClashes).toBe(true);
    expect(config.generateXhtmlOutput).toBe(true);
    expect(config.enablePreviewFilter).toBe(true);
    expect(config.maximumNumberOfScheduledPublishes).toBe(1);
    expect(config.numberOfPublishesToShow).toBe(10);
  });

  it('converts boolean strings to booleans', () => {
    expect(config.generateMediaCategories).toBe(false);
  });

  it('converts integer strings to numbers', () => {
    expect(config.filenameMaxNumberChars).toBe(0);
  });

  it('keeps instantPublish options nested', () => {
    expect(config.instantPublish).toEqual({
      batchTimeout: 61,
      enable: true,
      enabledChannels: [1],
      contentTypes: [127],
    });
  });

  it('ignores the misspelt instanntPublish option', () => {
    expect(JSON.stringify(config)).not.toContain('instanntPublish');
    expect(Object.keys(config.other)).not.toContain('previewPublish.instanntPublish.batchTimeout');
  });

  it('returns the numerically suffixed list that has values, without the suffix', () => {
    expect(config.ignoreNamesOnPublish).toEqual(['T4 Footer', 'Sidebar']);
  });

  it('picks the populated suffixed list whichever suffix it carries', () => {
    const swapped = parseInstanceConfig(
      [
        { name: 'previewPublish.ignoreNamesOnPublish-1', type: 'multiString', valueList: [] },
        { name: 'previewPublish.ignoreNamesOnPublish-7', type: 'multiString', valueList: ['Only'] },
      ],
      [],
    );
    expect(swapped.ignoreNamesOnPublish).toEqual(['Only']);
  });

  it('returns an empty list when every suffixed list is empty', () => {
    const empty = parseInstanceConfig(
      [{ name: 'previewPublish.ignoreNamesOnPublish-1', type: 'multiString', valueList: [] }],
      [],
    );
    expect(empty.ignoreNamesOnPublish).toEqual([]);
  });

  it('returns empty multi-value options as empty arrays', () => {
    expect(config.preGenerateCacheForChannels).toEqual([]);
  });

  it('nests advanced options under advanced by group', () => {
    expect(config.advanced.fileManagement?.maximumUploadSize).toBe(50000);
    expect(config.advanced.fileManagement?.storageLocation).toBe('/web/filestore/');
    expect(config.advanced.caching?.enable).toBe(true);
  });

  it('converts multiInteger advanced options to number arrays', () => {
    expect(config.advanced.environment?.xformsSections).toEqual([3, 4]);
  });

  it('exposes options the SDK cannot map under other with their raw names', () => {
    expect(config.other).toEqual({ antivirusmaxsize: '50' });
  });

  it('exposes options with an unrecognised type under other', () => {
    const result = parseInstanceConfig(
      [{ name: 'previewPublish.futureOption', type: 'multiWidget', value: 'x' }],
      [],
    );
    expect(result.other).toEqual({ 'previewPublish.futureOption': 'x' });
    expect(result.futureOption).toBeUndefined();
  });

  it('keeps options that map to the same friendly name under other with their raw names', () => {
    const result = parseInstanceConfig(
      [
        { name: 'previewPublish.publish.clash', type: 'string', value: 'a' },
        { name: 'previewPublish.preview.clash', type: 'string', value: 'b' },
        { name: 'previewPublish.unrelated', type: 'string', value: 'c' },
      ],
      [],
    );
    expect(result.other).toEqual({ 'previewPublish.publish.clash': 'a', 'previewPublish.preview.clash': 'b' });
    expect(result.clash).toBeUndefined();
    expect(result.unrelated).toBe('c');
  });

  it('gives the same result whichever order colliding options arrive in', () => {
    const first = { name: 'previewPublish.publish.clash', type: 'string', value: 'a' };
    const second = { name: 'previewPublish.preview.clash', type: 'string', value: 'b' };
    expect(parseInstanceConfig([second, first], [])).toEqual(parseInstanceConfig([first, second], []));
  });

  it('keeps an option that is both a value and a group under other', () => {
    const result = parseInstanceConfig(
      [
        { name: 'previewPublish.mixed', type: 'string', value: 'a' },
        { name: 'previewPublish.mixed.child', type: 'string', value: 'b' },
      ],
      [],
    );
    expect(result.other).toEqual({ 'previewPublish.mixed': 'a', 'previewPublish.mixed.child': 'b' });
  });

  it('keeps an option supplied as a valueMap under other with its raw name', () => {
    const valueMap = [{ code: 'en', name: 'English', isDefault: true, position: 1 }, { code: 'fr', name: 'French', isDefault: false, position: 2 }];
    const result = parseInstanceConfig([{ name: 'previewPublish.labels', type: 'map', valueMap }], []);
    expect(result.other).toEqual({ 'previewPublish.labels': valueMap });
  });

  it('keeps unrelated numeric suffixes in the name instead of treating them as channels', () => {
    const result = parseInstanceConfig(
      [],
      [
        { name: 'advanced.brand.label-1', type: 'string', value: 'first' },
        { name: 'advanced.brand.label-2', type: 'string', value: 'second' },
      ],
    );
    expect(result.advanced.brand).toEqual({ 'label-1': 'first', 'label-2': 'second' });
  });

  it('keeps a suffixed list that is not ignoreNamesOnPublish under its own name', () => {
    const result = parseInstanceConfig(
      [
        { name: 'previewPublish.skipNames-1', type: 'multiString', valueList: ['A'] },
        { name: 'previewPublish.skipNames-2', type: 'multiString', valueList: ['B'] },
      ],
      [],
    );
    expect(result['skipNames-1']).toEqual(['A']);
    expect(result['skipNames-2']).toEqual(['B']);
    expect(result.skipNames).toBeUndefined();
  });

  describe('names the SDK creates', () => {
    const realAdvanced: RawConfigOption[] = [{ name: 'advanced.caching.enable', type: 'boolean', value: 'true' }];

    it('keeps the other dictionary when a setting is called other', () => {
      const result = parseInstanceConfig(
        [
          { name: 'previewPublish.other', type: 'string', value: 'custom' },
          { name: 'previewPublish.unplaceable', type: 'multiWidget', value: 'x' },
        ],
        [],
      );
      expect(result.other).toEqual({ 'previewPublish.other': 'custom', 'previewPublish.unplaceable': 'x' });
    });

    it('keeps a setting nested under other in other with its raw name', () => {
      const result = parseInstanceConfig([{ name: 'previewPublish.other.nested', type: 'string', value: 'custom' }], []);
      expect(result.other).toEqual({ 'previewPublish.other.nested': 'custom' });
    });

    it('keeps the advanced settings when a Preview & Publish setting is called advanced', () => {
      const result = parseInstanceConfig([{ name: 'previewPublish.advanced', type: 'string', value: 'custom' }], realAdvanced);
      expect(result.advanced.caching).toEqual({ enable: true });
      expect(result.other).toEqual({ 'previewPublish.advanced': 'custom' });
    });

    it('keeps the instantPublish group when a setting is called instantPublish', () => {
      const result = parseInstanceConfig(
        [
          { name: 'previewPublish.instantPublish', type: 'string', value: 'custom' },
          { name: 'previewPublish.instantPublish.enable', type: 'boolean', value: 'true' },
        ],
        [],
      );
      expect(result.instantPublish).toEqual({ enable: true });
      expect(result.other).toEqual({ 'previewPublish.instantPublish': 'custom' });
    });

    it('keeps the generated per-channel map when a setting has its name', () => {
      const result = parseInstanceConfig(
        [
          { name: 'previewPublish.ignoreNamesOnPublish-1', type: 'multiString', valueList: ['A'] },
          { name: 'previewPublish.ignoreNamesOnPublish-5', type: 'multiString', valueList: ['B'] },
          { name: 'previewPublish.ignoreNamesOnPublishByChannel', type: 'string', value: 'custom' },
        ],
        [],
      );
      expect(result.ignoreNamesOnPublishByChannel).toEqual({ 1: ['A'], 5: ['B'] });
      expect(result.other).toEqual({ 'previewPublish.ignoreNamesOnPublishByChannel': 'custom' });
    });
  });

  it('keeps the built-in upload limit when a Preview & Publish setting shares its path', () => {
    const result = parseInstanceConfig(
      [{ name: 'previewPublish.advanced.fileManagement.maximumUploadSize', type: 'integer', value: '1' }],
      [{ name: 'advanced.fileManagement.maximumUploadSize', type: 'integer', value: '50000' }],
    );
    expect(result.advanced.fileManagement?.maximumUploadSize).toBe(50000);
    expect(result.other).toEqual({ 'previewPublish.advanced.fileManagement.maximumUploadSize': '1' });
  });

  it('keeps Advanced settings named ignoreNamesOnPublish-<n> as separate settings', () => {
    const result = parseInstanceConfig(
      [],
      [
        { name: 'advanced.brand.ignoreNamesOnPublish-1', type: 'string', value: 'first' },
        { name: 'advanced.brand.ignoreNamesOnPublish-2', type: 'string', value: 'second' },
      ],
    );
    expect(result.advanced.brand).toEqual({ 'ignoreNamesOnPublish-1': 'first', 'ignoreNamesOnPublish-2': 'second' });
  });

  it('keeps a custom ignoreNamesOnPublishByChannel setting under other when there are no channel rows', () => {
    const result = parseInstanceConfig(
      [{ name: 'previewPublish.ignoreNamesOnPublishByChannel', type: 'string', value: 'custom' }],
      [],
    );
    expect(result.ignoreNamesOnPublishByChannel).toBeUndefined();
    expect(result.other).toEqual({ 'previewPublish.ignoreNamesOnPublishByChannel': 'custom' });
  });

  it('keeps grouped ignoreNamesOnPublish-<n> settings under their numbered names', () => {
    const result = parseInstanceConfig(
      [
        { name: 'previewPublish.general.ignoreNamesOnPublish-1', type: 'string', value: 'first' },
        { name: 'previewPublish.general.ignoreNamesOnPublish-2', type: 'string', value: 'second' },
      ],
      [],
    );
    expect(result['ignoreNamesOnPublish-1']).toBe('first');
    expect(result['ignoreNamesOnPublish-2']).toBe('second');
    expect(result.ignoreNamesOnPublish).toBeUndefined();
  });

  it('places nested advanced groups', () => {
    const result = parseInstanceConfig([], [{ name: 'advanced.sso.saml.maxAuthenticationAge', type: 'integer', value: '3600' }]);
    expect(result.advanced.sso!.saml!.maxAuthenticationAge).toBe(3600);
  });

  it.each([
    ['preview and publish', 'previewPublish.__proto__.polluted'],
    ['advanced', 'advanced.__proto__.polluted'],
    ['a constructor path', 'previewPublish.constructor.prototype.polluted'],
  ])('does not write to a shared prototype for a %s option name', (_label, optionName) => {
    const result = parseInstanceConfig([{ name: optionName, type: 'string', value: 'x' }], []);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.prototype).not.toHaveProperty('polluted');
    expect(JSON.stringify(result)).toContain('polluted');
  });

  it('keeps a raw option named __proto__ as an own key of other', () => {
    const result = parseInstanceConfig([{ name: '__proto__', value: 'x' }], []);
    expect(Object.keys(result.other)).toEqual(['__proto__']);
    expect(Object.getPrototypeOf(result.other)).toBeNull();
  });

  it('builds the config objects without a prototype', () => {
    expect(Object.getPrototypeOf(config)).toBeNull();
    expect(Object.getPrototypeOf(config.instantPublish)).toBeNull();
    expect(Object.getPrototypeOf(config.advanced)).toBeNull();
    expect(Object.getPrototypeOf(config.advanced.fileManagement)).toBeNull();
  });

  describe('channel-specific lists', () => {
    const channelOne = { name: 'previewPublish.ignoreNamesOnPublish-1', type: 'multiString', valueList: ['A'] };
    const channelFive = { name: 'previewPublish.ignoreNamesOnPublish-5', type: 'multiString', valueList: ['B', 'C'] };
    const channelEightEmpty = { name: 'previewPublish.ignoreNamesOnPublish-8', type: 'multiString', valueList: [] };

    it('keeps every populated list per channel and no single list', () => {
      const result = parseInstanceConfig([channelOne, channelFive, channelEightEmpty], []);
      expect(result.ignoreNamesOnPublish).toBeUndefined();
      expect(result.ignoreNamesOnPublishByChannel).toEqual({ 1: ['A'], 5: ['B', 'C'], 8: [] });
    });

    it('gives the same result when the channels arrive in the opposite order', () => {
      const forward = parseInstanceConfig([channelOne, channelFive, channelEightEmpty], []);
      const reversed = parseInstanceConfig([channelEightEmpty, channelFive, channelOne], []);
      expect(reversed).toEqual(forward);
    });

    it('does not add a per-channel map when only one list is populated', () => {
      const result = parseInstanceConfig([channelOne, channelEightEmpty], []);
      expect(result.ignoreNamesOnPublish).toEqual(['A']);
      expect(result.ignoreNamesOnPublishByChannel).toBeUndefined();
    });
  });

  describe('list conversion', () => {
    it('converts string-form channel and content type ids to numbers', () => {
      const result = parseInstanceConfig(
        [
          { name: 'previewPublish.instantPublish.enabledChannels', type: 'multiChannel', valueList: ['1', '12'] },
          { name: 'previewPublish.instantPublish.contentTypes', type: 'multiContentType', valueList: [127, '128'] },
        ],
        [{ name: 'advanced.environment.xformsSections', type: 'multiInteger', valueList: ['3'] }],
      );
      expect(result.instantPublish.enabledChannels).toEqual([1, 12]);
      expect(result.instantPublish.contentTypes).toEqual([127, 128]);
      expect(result.advanced.environment!.xformsSections).toEqual([3]);
      expect(result.instantPublish.enabledChannels).toContain(1);
    });

    it('converts string list members to strings', () => {
      const result = parseInstanceConfig([{ name: 'previewPublish.names', type: 'multiString', valueList: [1, 'b'] }], []);
      expect(result.names).toEqual(['1', 'b']);
    });

    it('keeps a numeric list with a non-numeric member under other', () => {
      const result = parseInstanceConfig(
        [{ name: 'previewPublish.instantPublish.enabledChannels', type: 'multiChannel', valueList: ['1', 'abc'] }],
        [],
      );
      expect(result.instantPublish.enabledChannels).toBeUndefined();
      expect(result.other).toEqual({ 'previewPublish.instantPublish.enabledChannels': ['1', 'abc'] });
    });
  });

  describe('values that cannot be converted', () => {
    it('reads a list option sent without a valueList as an empty list', () => {
      const result = parseInstanceConfig([{ name: 'previewPublish.preGenerateCacheForChannels', type: 'multiChannel' }], []);
      expect(result.preGenerateCacheForChannels).toEqual([]);
    });

    it('keeps a numeric list with a blank member under other', () => {
      const result = parseInstanceConfig([{ name: 'previewPublish.instantPublish.enabledChannels', type: 'multiChannel', valueList: ['1', ' '] }], []);
      expect(result.instantPublish.enabledChannels).toBeUndefined();
      expect(result.other).toEqual({ 'previewPublish.instantPublish.enabledChannels': ['1', ' '] });
    });

    it('keeps a non-numeric integer option under other', () => {
      const result = parseInstanceConfig([{ name: 'previewPublish.filenameMaxNumberChars', type: 'integer', value: 'unlimited' }], []);
      expect(result.filenameMaxNumberChars).toBeUndefined();
      expect(result.other).toEqual({ 'previewPublish.filenameMaxNumberChars': 'unlimited' });
    });

    it('keeps an option from an unknown configuration page under other', () => {
      const result = parseInstanceConfig([{ name: 'searchConfig.indexing.enable', type: 'boolean', value: 'true' }], []);
      expect(result.other).toEqual({ 'searchConfig.indexing.enable': 'true' });
      expect(JSON.stringify({ ...result, other: {} })).not.toContain('indexing');
    });

    it('drops an option that has no value at all', () => {
      const result = parseInstanceConfig([{ name: 'previewPublish.publish.retainFullFilenames', type: 'boolean' }], []);
      expect(result.retainFullFilenames).toBeUndefined();
      expect(result.other).toEqual({});
    });

    it('uses the lowest channel value when per-channel ignoreNamesOnPublish options are not lists', () => {
      const result = parseInstanceConfig(
        [
          { name: 'previewPublish.ignoreNamesOnPublish-5', type: 'string', value: 'Footer' },
          { name: 'previewPublish.ignoreNamesOnPublish-1', type: 'string', value: 'Sidebar' },
        ],
        [],
      );
      expect(result.ignoreNamesOnPublish).toBe('Sidebar');
      expect(result.ignoreNamesOnPublishByChannel).toBeUndefined();
    });
  });

  it('returns a frozen object', () => {
    expect(Object.isFrozen(config)).toBe(true);
    expect(Object.isFrozen(config.instantPublish)).toBe(true);
    expect(Object.isFrozen(config.advanced.fileManagement)).toBe(true);
  });
});

describe('InstanceConfigLoader', () => {
  let request: ReturnType<typeof vi.fn>;
  let loader: InstanceConfigLoader;

  beforeEach(() => {
    invalidateAllCaches();
    request = vi.fn(async ({ path }: { path: string }) =>
      path === '/config/previewPublish' ? { options: previewPublishOptions } : { options: advancedOptions },
    );
    loader = new InstanceConfigLoader({ request } as unknown as HttpClient);
  });

  it('posts an empty body to both config endpoints', async () => {
    await loader.load();
    expect(request).toHaveBeenCalledWith({ method: 'POST', path: '/config/previewPublish', body: {} });
    expect(request).toHaveBeenCalledWith({ method: 'POST', path: '/config/advanced', body: {} });
  });

  it('caches the result between calls', async () => {
    const first = await loader.load();
    const second = await loader.load();
    expect(second).toBe(first);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('refetches after the caches are invalidated', async () => {
    await loader.load();
    invalidateAllCaches();
    await loader.load();
    expect(request).toHaveBeenCalledTimes(4);
  });

  it('keeps a newer load cached when an older load fails after invalidateAllCaches()', async () => {
    let failFirstLoad!: (error: Error) => void;
    request.mockImplementationOnce(() => new Promise((_resolve, reject) => { failFirstLoad = reject; }));
    const firstLoad = loader.load();
    invalidateAllCaches();
    const secondLoad = loader.load();
    failFirstLoad(new Error('timed out'));

    await expect(firstLoad).rejects.toThrow('timed out');
    const secondConfig = await secondLoad;
    const callsAfterSecondLoad = request.mock.calls.length;

    await expect(loader.load()).resolves.toBe(secondConfig);
    expect(request).toHaveBeenCalledTimes(callsAfterSecondLoad);
  });

  it('does not cache a failed load', async () => {
    request.mockRejectedValueOnce(new Error('boom'));
    await expect(loader.load()).rejects.toThrow('boom');
    await expect(loader.load()).resolves.toBeDefined();
  });

  it.each([
    ['an empty object', {}],
    ['a login page string', '<html>Login</html>'],
    ['options that is not an array', { options: 'none' }],
  ])('rejects %s instead of treating it as no options', async (_label, response) => {
    request.mockResolvedValue(response);
    await expect(loader.load()).rejects.toThrow(/Unexpected response from \/config\/.*"options" array/);
  });

  it('retries after an unreadable response instead of caching partial settings', async () => {
    request.mockResolvedValueOnce('<html>Login</html>');
    await expect(loader.load()).rejects.toThrow(/"options" array/);
    const config = await loader.load();
    expect(config.retainFullFilenames).toBe(true);
  });

  it('accepts an explicit empty options array', async () => {
    request.mockResolvedValue({ options: [] });
    const config = await loader.load();
    expect(config.other).toEqual({});
  });
});
