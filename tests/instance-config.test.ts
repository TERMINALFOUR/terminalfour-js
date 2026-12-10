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
    expect(config.advanced.fileManagement.maximumUploadSize).toBe(50000);
    expect(config.advanced.fileManagement.storageLocation).toBe('/web/filestore/');
    expect(config.advanced.caching.enable).toBe(true);
  });

  it('converts multiInteger advanced options to number arrays', () => {
    expect(config.advanced.environment.xformsSections).toEqual([3, 4]);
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

  it('throws when two options map to the same friendly name', () => {
    expect(() =>
      parseInstanceConfig(
        [
          { name: 'previewPublish.publish.clash', type: 'string', value: 'a' },
          { name: 'previewPublish.preview.clash', type: 'string', value: 'b' },
        ],
        [],
      ),
    ).toThrow('clash');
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

  it('does not cache a failed load', async () => {
    request.mockRejectedValueOnce(new Error('boom'));
    await expect(loader.load()).rejects.toThrow('boom');
    await expect(loader.load()).resolves.toBeDefined();
  });

  it('treats a missing options array as empty', async () => {
    request.mockResolvedValue({});
    const config = await loader.load();
    expect(config.other).toEqual({});
  });
});
