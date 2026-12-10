import { HttpClient } from './http-client.js';
import { TtlValue } from './utils.js';

/** One option as returned by `POST /config/{page}`. Scalar options carry `value`, list options carry `valueList`. */
export interface RawConfigOption {
  name: string;
  type?: string;
  value?: string;
  valueList?: Array<string | number>;
}

interface RawConfigResponse {
  options?: RawConfigOption[];
}

export type ConfigValue = string | number | boolean | string[] | number[];

/** The `instantPublish` group of the Preview & Publish configuration. */
export interface InstantPublishConfig {
  enable?: boolean;
  enableBatching?: boolean;
  batchTimeout?: number;
  maximumBatchSize?: number;
  publishSectionAbove?: boolean;
  /** Channel IDs instant publish is enabled for. */
  enabledChannels?: number[];
  /** Content type IDs instant publish applies to. */
  contentTypes?: number[];
  [option: string]: ConfigValue | undefined;
}

/**
 * Read-only instance configuration: every option on the Preview & Publish
 * configuration page plus the Advanced configuration page.
 *
 * Preview & Publish options sit at the top level with camelCase names.
 * `instantPublish` is nested and Advanced options are nested under
 * `advanced`, by group (e.g. `advanced.fileManagement.maximumUploadSize`).
 * Options the SDK cannot map are kept under `other` with their raw names.
 * Options a given T4 version does not have are `undefined`.
 */
export interface InstanceConfig {
  retainFullFilenames?: boolean;
  avoidFilenameClashes?: boolean;
  generateMediaCategories?: boolean;
  mediaOutputDirectory?: string;
  charactersToRemoveFromFilenames?: string;
  replaceSpacesInFilenamesWith?: string;
  filenameMaxNumberChars?: number;
  ignoreNamesOnPublish?: string[];
  instantPublish: InstantPublishConfig;
  advanced: Record<string, Record<string, ConfigValue>>;
  other: Record<string, ConfigValue>;
  [option: string]: unknown;
}

const PREVIEW_PUBLISH_PATH = '/config/previewPublish';
const ADVANCED_PATH = '/config/advanced';
const PREVIEW_PUBLISH_ROOT = 'previewPublish';
const ADVANCED_ROOT = 'advanced';
const FLATTENED_GROUPS = new Set(['publish', 'general', 'preview', 'schedule', 'notifications']);
const MISSPELT_OPTION_NAMES = new Set(['previewPublish.instanntPublish.batchTimeout']);
const NUMERIC_SUFFIX = /-\d+$/;
const LIST_TYPES = new Set(['multiString', 'multiChannel', 'multiContentType', 'multiInteger']);

type Tree = Record<string, unknown>;

interface Placement {
  path: string[];
  isSuffixed: boolean;
}

function convertValue(option: RawConfigOption): ConfigValue | undefined {
  if (option.type && LIST_TYPES.has(option.type)) {
    return (option.valueList ?? []) as string[] | number[];
  }
  if (option.value === undefined) {
    return undefined;
  }
  switch (option.type) {
    case 'string':
      return option.value;
    case 'boolean':
      return option.value === 'true';
    case 'integer': {
      const parsed = Number(option.value);
      return Number.isNaN(parsed) ? undefined : parsed;
    }
    default:
      return undefined;
  }
}

function placementOf(optionName: string): Placement | undefined {
  const [root, ...rest] = optionName.split('.');
  const isSuffixed = NUMERIC_SUFFIX.test(optionName);
  const segments = rest.map((segment) => segment.replace(NUMERIC_SUFFIX, ''));
  if (segments.length === 0) {
    return undefined;
  }
  if (root === ADVANCED_ROOT) {
    return { path: [ADVANCED_ROOT, ...segments], isSuffixed };
  }
  if (root !== PREVIEW_PUBLISH_ROOT) {
    return undefined;
  }
  const hasFlattenedGroup = segments.length > 1 && FLATTENED_GROUPS.has(segments[0]);
  return { path: hasFlattenedGroup ? segments.slice(1) : segments, isSuffixed };
}

function isPopulatedList(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0;
}

function assignAtPath(tree: Tree, placement: Placement, value: ConfigValue, optionName: string): void {
  const parentPath = placement.path.slice(0, -1);
  const leafKey = placement.path[placement.path.length - 1];
  let parent = tree;
  for (const key of parentPath) {
    const next = parent[key] ?? (parent[key] = {});
    if (typeof next !== 'object' || Array.isArray(next)) {
      throw new Error(`Configuration option "${optionName}" conflicts with another option named "${key}"`);
    }
    parent = next as Tree;
  }
  if (leafKey in parent) {
    const keepsExisting = placement.isSuffixed && (isPopulatedList(parent[leafKey]) || !isPopulatedList(value));
    if (!placement.isSuffixed) {
      throw new Error(`Configuration option "${optionName}" maps to "${placement.path.join('.')}", which is already used by another option`);
    }
    if (keepsExisting) {
      return;
    }
  }
  parent[leafKey] = value;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

/**
 * Converts the raw option lists of the two configuration pages into a typed,
 * frozen {@link InstanceConfig}. Options are placed generically by name, so
 * options added by later T4 versions appear without SDK changes. Anything
 * that cannot be placed or converted goes to `other` under its raw name.
 * A misspelt known duplicate is ignored. Of several numerically suffixed
 * duplicates (`ignoreNamesOnPublish-1`, `-5`, ...), the populated one wins.
 */
export function parseInstanceConfig(previewPublishOptions: RawConfigOption[], advancedOptions: RawConfigOption[]): InstanceConfig {
  const tree: Tree = { instantPublish: {}, advanced: {}, other: {} };
  const other = tree.other as Record<string, ConfigValue>;
  for (const option of [...previewPublishOptions, ...advancedOptions]) {
    if (MISSPELT_OPTION_NAMES.has(option.name)) {
      continue;
    }
    const value = convertValue(option);
    const placement = placementOf(option.name);
    if (value === undefined || !placement) {
      const rawValue = option.valueList ?? option.value;
      if (rawValue !== undefined) {
        other[option.name] = rawValue as ConfigValue;
      }
      continue;
    }
    assignAtPath(tree, placement, value, option.name);
  }
  return deepFreeze(tree) as InstanceConfig;
}

/**
 * Loads and caches the instance configuration. Both pages are read with a
 * `POST` and an empty body. The cache uses the shared TTL and epoch, so
 * `clearCache()` invalidates it, and a failed load is never cached.
 */
export class InstanceConfigLoader {
  private readonly cache = new TtlValue<Promise<InstanceConfig>>();

  constructor(private readonly httpClient: HttpClient) {}

  load(): Promise<InstanceConfig> {
    const cached = this.cache.get();
    if (cached) {
      return cached;
    }
    const pending = this.fetchAndParse();
    this.cache.set(pending);
    pending.catch(() => {
      if (this.cache.get() === pending) {
        this.cache.clear();
      }
    });
    return pending;
  }

  private async fetchAndParse(): Promise<InstanceConfig> {
    const [previewPublish, advanced] = await Promise.all([
      this.readOptions(PREVIEW_PUBLISH_PATH),
      this.readOptions(ADVANCED_PATH),
    ]);
    return parseInstanceConfig(previewPublish, advanced);
  }

  private async readOptions(path: string): Promise<RawConfigOption[]> {
    const response = await this.httpClient.request<RawConfigResponse>({ method: 'POST', path, body: {} });
    return response.options ?? [];
  }
}
