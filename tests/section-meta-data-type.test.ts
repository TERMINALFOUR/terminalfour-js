import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { resolveMetaDataTypeId, resolveMetaDataTypeIdForRead } from '../src/section-meta-data-type.js';
import { HttpClient } from '../src/http-client.js';
import { T4ApiError } from '../src/errors.js';
import { invalidateAllCaches } from '../src/utils.js';
import { RecordedCall, delay, rejectionOf } from './helpers.js';

const CONFIG_PATH = '/config/hierarchy.metaDataContentType';
const SECTION_META_DATA_TYPE_ID = 81;
const INSTANCE_META_DATA_TYPE_ID = 75;
const NO_SECTION_TYPE = 0;
const RESPONSE_DELAY_MS = 20;
const READ_FAILURE_MESSAGE = 'Could not read the Section Meta Data content type from the instance configuration';

const configOption = (value?: string) => ({ name: 'hierarchy.metaDataContentType', type: 'contentType', value });

const configOptionNotSet = () => new T4ApiError({
  statusCode: 409,
  statusText: 'Conflict',
  responseBody: { errorText: 'Config option not set: hierarchy.metaDataContentType' },
  requestUrl: CONFIG_PATH,
  requestMethod: 'GET',
});

const serverError = () => new T4ApiError({
  statusCode: 500,
  statusText: 'Internal Server Error',
  responseBody: {},
  requestUrl: CONFIG_PATH,
  requestMethod: 'GET',
});

/** A mocked client whose config reads are answered by `answer`, in call order. */
function clientAnswering(...answers: Array<() => unknown>): { http: HttpClient; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const request = vi.fn(async (options: RecordedCall) => {
    calls.push(options);
    const answer = answers[Math.min(calls.length - 1, answers.length - 1)];
    return answer();
  });
  return { http: { request } as unknown as HttpClient, calls };
}

const configReads = (calls: RecordedCall[]) => calls.filter((call) => call.method === 'GET' && call.path === CONFIG_PATH);

beforeEach(() => {
  invalidateAllCaches();
});

describe('resolveMetaDataTypeId()', () => {
  it("returns the section's own metadata type without reading the instance configuration", async () => {
    const { http, calls } = clientAnswering(() => configOption(String(INSTANCE_META_DATA_TYPE_ID)));
    await expect(resolveMetaDataTypeId(http, SECTION_META_DATA_TYPE_ID)).resolves.toBe(SECTION_META_DATA_TYPE_ID);
    expect(calls).toHaveLength(0);
  });

  it('falls back to the instance configuration when the section has no metadata type', async () => {
    const { http, calls } = clientAnswering(() => configOption(String(INSTANCE_META_DATA_TYPE_ID)));
    await expect(resolveMetaDataTypeId(http, NO_SECTION_TYPE)).resolves.toBe(INSTANCE_META_DATA_TYPE_ID);
    expect(configReads(calls)).toHaveLength(1);
  });

  it('treats a missing section metadata type like 0', async () => {
    const { http } = clientAnswering(() => configOption(String(INSTANCE_META_DATA_TYPE_ID)));
    await expect(resolveMetaDataTypeId(http, undefined)).resolves.toBe(INSTANCE_META_DATA_TYPE_ID);
  });

  it.each([
    ['0', '0'],
    ['empty', ''],
    ['missing', undefined],
  ])('returns null when the configured metadata type is %s', async (_label, value) => {
    const { http } = clientAnswering(() => configOption(value));
    await expect(resolveMetaDataTypeId(http, NO_SECTION_TYPE)).resolves.toBeNull();
  });

  it('returns null when the config read has no body', async () => {
    const { http } = clientAnswering(() => undefined);
    await expect(resolveMetaDataTypeId(http, NO_SECTION_TYPE)).resolves.toBeNull();
  });

  it('returns null when the config option is not set', async () => {
    const { http } = clientAnswering(() => { throw configOptionNotSet(); });
    await expect(resolveMetaDataTypeId(http, NO_SECTION_TYPE)).resolves.toBeNull();
  });

  it.each([
    ['a server error', serverError],
    ['a network failure', () => new Error('socket hang up')],
  ])('throws with the original error as cause on %s', async (_label, makeError) => {
    const failure = makeError();
    const { http } = clientAnswering(() => { throw failure; });
    const error = await rejectionOf(resolveMetaDataTypeId(http, NO_SECTION_TYPE));
    expect(error.message).toBe(READ_FAILURE_MESSAGE);
    expect(error.cause).toBe(failure);
  });

  it('reads the instance configuration once per client', async () => {
    const { http, calls } = clientAnswering(() => configOption(String(INSTANCE_META_DATA_TYPE_ID)));
    await resolveMetaDataTypeId(http, NO_SECTION_TYPE);
    await resolveMetaDataTypeId(http, NO_SECTION_TYPE);
    expect(configReads(calls)).toHaveLength(1);
  });

  it('caches "not configured" too', async () => {
    const { http, calls } = clientAnswering(() => { throw configOptionNotSet(); });
    await resolveMetaDataTypeId(http, NO_SECTION_TYPE);
    await expect(resolveMetaDataTypeId(http, NO_SECTION_TYPE)).resolves.toBeNull();
    expect(configReads(calls)).toHaveLength(1);
  });

  it('does not share the cached value between clients', async () => {
    const first = clientAnswering(() => configOption(String(INSTANCE_META_DATA_TYPE_ID)));
    const second = clientAnswering(() => configOption('0'));
    await resolveMetaDataTypeId(first.http, NO_SECTION_TYPE);
    await expect(resolveMetaDataTypeId(second.http, NO_SECTION_TYPE)).resolves.toBeNull();
    expect(configReads(second.calls)).toHaveLength(1);
  });

  it('reads the instance configuration again after the caches are invalidated', async () => {
    const { http, calls } = clientAnswering(
      () => configOption(String(INSTANCE_META_DATA_TYPE_ID)),
      () => configOption('0'),
    );
    await resolveMetaDataTypeId(http, NO_SECTION_TYPE);
    invalidateAllCaches();
    await expect(resolveMetaDataTypeId(http, NO_SECTION_TYPE)).resolves.toBeNull();
    expect(configReads(calls)).toHaveLength(2);
  });

  it('does not cache a failed read', async () => {
    const { http, calls } = clientAnswering(
      () => { throw serverError(); },
      () => configOption(String(INSTANCE_META_DATA_TYPE_ID)),
    );
    await rejectionOf(resolveMetaDataTypeId(http, NO_SECTION_TYPE));
    await expect(resolveMetaDataTypeId(http, NO_SECTION_TYPE)).resolves.toBe(INSTANCE_META_DATA_TYPE_ID);
    expect(configReads(calls)).toHaveLength(2);
  });

  it('shares one in-flight read between concurrent callers', async () => {
    const { http, calls } = clientAnswering(async () => {
      await delay(RESPONSE_DELAY_MS);
      return configOption(String(INSTANCE_META_DATA_TYPE_ID));
    });
    await Promise.all([resolveMetaDataTypeId(http, NO_SECTION_TYPE), resolveMetaDataTypeId(http, NO_SECTION_TYPE)]);
    expect(configReads(calls)).toHaveLength(1);
  });

  it('does not reuse a read that resolves after invalidateAllCaches()', async () => {
    const { http, calls } = clientAnswering(
      async () => {
        await delay(RESPONSE_DELAY_MS);
        return configOption(String(INSTANCE_META_DATA_TYPE_ID));
      },
      () => configOption('0'),
    );
    const staleRead = resolveMetaDataTypeId(http, NO_SECTION_TYPE);
    invalidateAllCaches();
    await staleRead;
    await expect(resolveMetaDataTypeId(http, NO_SECTION_TYPE)).resolves.toBeNull();
    expect(configReads(calls)).toHaveLength(2);
  });
});

describe('resolveMetaDataTypeIdForRead()', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('returns null and warns in debug mode when the instance configuration cannot be read', async () => {
    vi.stubEnv('T4_DEBUG', '1');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { http } = clientAnswering(() => { throw serverError(); });
    await expect(resolveMetaDataTypeIdForRead(http, NO_SECTION_TYPE)).resolves.toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(READ_FAILURE_MESSAGE));
  });

  it('leaves a failed read uncached, so a write still raises it', async () => {
    const failure = serverError();
    const { http, calls } = clientAnswering(() => { throw failure; });
    await resolveMetaDataTypeIdForRead(http, NO_SECTION_TYPE);
    const error = await rejectionOf(resolveMetaDataTypeId(http, NO_SECTION_TYPE));
    expect(error.cause).toBe(failure);
    expect(configReads(calls)).toHaveLength(2);
  });
});
