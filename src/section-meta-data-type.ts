import { HttpClient } from './http-client.js';
import { T4ApiError } from './errors.js';
import { TtlValue, debugWarn } from './utils.js';
import { cachedLookup } from './layout-lookups.js';

/** Instance configuration option that holds the ID of the Section Meta Data content type. */
const META_DATA_CONTENT_TYPE_CONFIG = 'hierarchy.metaDataContentType';

/** The status `GET /config/{name}` answers with when the option has never been set. */
const CONFIG_OPTION_NOT_SET_STATUS = 409;

/** A scalar option as returned by `GET /config/{name}`. */
interface ConfigOptionResponse {
  name: string;
  type: string;
  value?: string;
}

/** The instance-level metadata content type ID per client, so each `T4Client` reads it at most once per TTL. */
const instanceMetaDataTypeCache = new WeakMap<HttpClient, TtlValue<Promise<number | null>>>();

function isConfigOptionNotSet(error: unknown): boolean {
  return error instanceof T4ApiError && error.statusCode === CONFIG_OPTION_NOT_SET_STATUS;
}

function parseContentTypeId(value: string | undefined): number | null {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

/**
 * Reads the Section Meta Data content type ID from the instance configuration.
 * An unset option (409) or a value that isn't a positive ID means no metadata
 * content type is configured, and returns `null`. Any other failure is raised
 * with the original error as `cause`, so it can't be mistaken for "not configured".
 */
async function readInstanceMetaDataTypeId(httpClient: HttpClient): Promise<number | null> {
  let option: ConfigOptionResponse | undefined;
  try {
    option = await httpClient.request<ConfigOptionResponse | undefined>({
      method: 'GET',
      path: `/config/${META_DATA_CONTENT_TYPE_CONFIG}`,
    });
  } catch (cause) {
    if (isConfigOptionNotSet(cause)) return null;
    throw new Error('Could not read the Section Meta Data content type from the instance configuration', { cause });
  }
  return parseContentTypeId(option?.value);
}

function cachedInstanceMetaDataTypeId(httpClient: HttpClient): Promise<number | null> {
  let slot = instanceMetaDataTypeCache.get(httpClient);
  if (!slot) {
    slot = new TtlValue<Promise<number | null>>();
    instanceMetaDataTypeCache.set(httpClient, slot);
  }
  return cachedLookup(slot, () => readInstanceMetaDataTypeId(httpClient));
}

/**
 * Resolves the ID of the content type a section's `customFields` come from.
 *
 * Prefers the section's own `metaData.type`. When that is `0` or missing, falls
 * back to the instance-level configuration, which covers sections created before
 * a metadata content type existed, or created through the API without one. The
 * configuration read is cached per client for the standard TTL and honours
 * `clearCache()`; a failed read is not cached.
 *
 * @returns The content type ID, or `null` when no metadata content type is configured.
 * @throws When the instance configuration can't be read, with the original error as `cause`.
 */
export async function resolveMetaDataTypeId(httpClient: HttpClient, sectionMetaDataType: number | undefined): Promise<number | null> {
  if (sectionMetaDataType !== undefined && sectionMetaDataType > 0) return sectionMetaDataType;
  return cachedInstanceMetaDataTypeId(httpClient);
}

/**
 * Like {@link resolveMetaDataTypeId}, for reads that only report the type, such
 * as `SectionItem.metaDataTypeId` on `get()`. A failed configuration read returns
 * `null` with a `debugWarn` instead of throwing, so a section stays readable when
 * the configuration can't be read. The failure is not cached, so a later write
 * that resolves the type through {@link resolveMetaDataTypeId} reads it again and
 * raises it. Writes must not use this.
 */
export async function resolveMetaDataTypeIdForRead(httpClient: HttpClient, sectionMetaDataType: number | undefined): Promise<number | null> {
  try {
    return await resolveMetaDataTypeId(httpClient, sectionMetaDataType);
  } catch (error) {
    debugWarn('Reporting the section metaDataTypeId as null', error);
    return null;
  }
}
