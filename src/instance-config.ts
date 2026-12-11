import { HttpClient } from './http-client.js';
import { TtlValue } from './utils.js';

/** One record of a `valueMap` option. Its values can be text, numbers or booleans. */
export type ValueMapEntry = Readonly<Record<string, string | number | boolean>>;

/**
 * One option as returned by `POST /config/{page}`. Scalar options carry `value`, list options
 * carry `valueList`, and map options carry `valueMap`, an array of records.
 */
export interface RawConfigOption {
  name: string;
  type?: string;
  value?: string;
  valueList?: Array<string | number>;
  valueMap?: ValueMapEntry[];
}

interface RawConfigResponse {
  options?: RawConfigOption[];
}

export type ConfigValue = string | number | boolean | readonly string[] | readonly number[];

/** A value kept under `other` with its raw name because the SDK could not place or convert it. */
export type RawConfigValue = ConfigValue | readonly (string | number)[] | readonly ValueMapEntry[];

/** The `instantPublish` group of the Preview & Publish configuration. */
export interface InstantPublishConfig {
  readonly enable?: boolean;
  readonly enableBatching?: boolean;
  readonly batchTimeout?: number;
  readonly maximumBatchSize?: number;
  readonly publishSectionAbove?: boolean;
  /** Channel IDs instant publish is enabled for. */
  readonly enabledChannels?: readonly number[];
  /** Content type IDs instant publish applies to. */
  readonly contentTypes?: readonly number[];
  readonly [option: string]: ConfigValue | undefined;
}

/** One group of Advanced options, such as `caching`. A group can hold options and subgroups. */
export interface AdvancedGroup {
  readonly [option: string]: ConfigValue | AdvancedGroup | undefined;
}

/** The `fileManagement` group of the Advanced configuration. */
export interface FileManagementConfig extends AdvancedGroup {
  readonly maximumUploadSize?: number;
  readonly storageLocation?: string;
}

/** The `sso.saml` subgroup of the Advanced configuration. */
export interface SamlConfig extends AdvancedGroup {
  readonly maxAuthenticationAge?: number;
}

/** The `sso` group of the Advanced configuration. */
export interface SsoConfig extends AdvancedGroup {
  readonly saml?: SamlConfig;
}

/** The Advanced configuration, by group. A group a T4 version does not have is `undefined`. */
export interface AdvancedConfig {
  readonly fileManagement?: FileManagementConfig;
  readonly sso?: SsoConfig;
  readonly [group: string]: AdvancedGroup | undefined;
}

/**
 * Read-only instance configuration: every option on the Preview & Publish
 * configuration page plus the Advanced configuration page.
 *
 * Preview & Publish options sit at the top level with camelCase names.
 * `instantPublish` is nested and Advanced options are nested under
 * `advanced`, by group (e.g. `advanced.fileManagement?.maximumUploadSize`).
 * Options the SDK cannot map, and options whose friendly names collide, are
 * kept under `other` with their raw names. Options a given T4 version does
 * not have are `undefined`.
 *
 * `ignoreNamesOnPublish` is stored per channel. When one channel has a list it
 * is returned as `ignoreNamesOnPublish`. When several channels have lists,
 * `ignoreNamesOnPublish` is `undefined` and every list is in
 * `ignoreNamesOnPublishByChannel`, keyed by channel ID.
 *
 * The objects have no prototype, so read them by property name and do not call
 * `Object.prototype` methods such as `hasOwnProperty` on them.
 */
export interface InstanceConfig {
  readonly retainFullFilenames?: boolean;
  readonly avoidFilenameClashes?: boolean;
  readonly generateMediaCategories?: boolean;
  readonly mediaOutputDirectory?: string;
  readonly charactersToRemoveFromFilenames?: string;
  readonly replaceSpacesInFilenamesWith?: string;
  readonly filenameMaxNumberChars?: number;
  readonly ignoreNamesOnPublish?: readonly string[];
  readonly ignoreNamesOnPublishByChannel?: Readonly<Record<string, readonly string[]>>;
  readonly instantPublish: InstantPublishConfig;
  readonly advanced: AdvancedConfig;
  readonly other: Readonly<Record<string, RawConfigValue>>;
  readonly [option: string]: unknown;
}

const PREVIEW_PUBLISH_PATH = '/config/previewPublish';
const ADVANCED_PATH = '/config/advanced';
const PREVIEW_PUBLISH_ROOT = 'previewPublish';
const ADVANCED_ROOT = 'advanced';
const FLATTENED_GROUPS = new Set(['publish', 'general', 'preview', 'schedule', 'notifications']);
const MISSPELT_OPTION_NAMES = new Set(['previewPublish.instanntPublish.batchTimeout']);
const NUMERIC_SUFFIX = /-(\d+)$/;
const STRING_LIST_TYPES = new Set(['multiString']);
const NUMBER_LIST_TYPES = new Set(['multiChannel', 'multiContentType', 'multiInteger']);
const BY_CHANNEL_SUFFIX = 'ByChannel';
const CHANNEL_SPECIFIC_OPTIONS = new Set(['ignoreNamesOnPublish']);
const CHANNEL_MAP_NAME = `ignoreNamesOnPublish${BY_CHANNEL_SUFFIX}`;
const SDK_ROOT_GROUPS = ['other', 'advanced', CHANNEL_MAP_NAME];
const SDK_ROOT_VALUE_NAMES = ['instantPublish'];
const PATH_SEPARATOR = '\u0000';

/** A dictionary with no prototype, so a server-supplied key such as `__proto__` is only ever an own key. */
type Dict = Record<string, unknown>;

interface Placement {
  root: string;
  path: string[];
  channelSuffix: string | undefined;
}

interface PlacedOption {
  option: RawConfigOption;
  value: ConfigValue;
  placement: Placement;
}

function newDict(): Dict {
  return Object.create(null) as Dict;
}

function convertList(option: RawConfigOption, type: string): ConfigValue | undefined {
  const entries = option.valueList ?? [];
  if (STRING_LIST_TYPES.has(type)) {
    return entries.map(String);
  }
  const numbers = entries.map((entry) => (typeof entry === 'string' && entry.trim() === '' ? NaN : Number(entry)));
  return numbers.some(Number.isNaN) ? undefined : numbers;
}

function convertValue(option: RawConfigOption): ConfigValue | undefined {
  if (option.type && (STRING_LIST_TYPES.has(option.type) || NUMBER_LIST_TYPES.has(option.type))) {
    return convertList(option, option.type);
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

/**
 * Maps an option name to its place in the config. Only `previewPublish.ignoreNamesOnPublish-<id>`
 * is read as a per-channel option, with the numeric suffix as the channel. The name is matched
 * as written, before a group such as `general` is dropped. Any other `-n`, including on an
 * option of the same name under Advanced or a group, stays part of the name.
 */
function placementOf(optionName: string): Placement | undefined {
  const [root, ...segments] = optionName.split('.');
  if (segments.length === 0) {
    return undefined;
  }
  if (root === ADVANCED_ROOT) {
    return { root, path: [ADVANCED_ROOT, ...segments], channelSuffix: undefined };
  }
  if (root !== PREVIEW_PUBLISH_ROOT) {
    return undefined;
  }
  const hasFlattenedGroup = segments.length > 1 && FLATTENED_GROUPS.has(segments[0]);
  const path = hasFlattenedGroup ? segments.slice(1) : segments;
  const suffixMatch = segments.length === 1 ? NUMERIC_SUFFIX.exec(segments[0]) : null;
  const channelOption = suffixMatch ? segments[0].replace(NUMERIC_SUFFIX, '') : undefined;
  if (suffixMatch && channelOption !== undefined && CHANNEL_SPECIFIC_OPTIONS.has(channelOption)) {
    return { root, path: [channelOption], channelSuffix: suffixMatch[1] };
  }
  return { root, path, channelSuffix: undefined };
}

function rawValueOf(option: RawConfigOption): RawConfigValue | undefined {
  return option.valueList ?? option.valueMap ?? option.value;
}

function isPopulatedList(value: ConfigValue): boolean {
  return Array.isArray(value) && value.length > 0;
}

const pathKey = (path: string[]): string => path.join(PATH_SEPARATOR);

function isStrictPrefix(shorter: string[], longer: string[]): boolean {
  return shorter.length < longer.length && shorter.every((segment, index) => segment === longer[index]);
}

/**
 * True when a Preview & Publish setting would land on a property the SDK creates itself: the
 * `other`, `advanced` and `ignoreNamesOnPublishByChannel` names (and anything beneath them),
 * or the `instantPublish` group itself. The per-channel map is reserved whether or not
 * the response has per-channel rows, so its property is only ever that map.
 */
function claimsSdkRootProperty(placement: Placement): boolean {
  if (placement.root !== PREVIEW_PUBLISH_ROOT) return false;
  const [first] = placement.path;
  return SDK_ROOT_GROUPS.includes(first) || (SDK_ROOT_VALUE_NAMES.includes(first) && placement.path.length === 1);
}

/**
 * Finds the options that cannot be given a friendly name safely: an option that would replace a
 * property the SDK creates, two options that share a path, a per-channel option sharing a path
 * with a plain one, and an option whose path is the parent of another's. They are chosen by
 * option, not by path, so a custom setting that only shares a path with a real one (such as
 * `previewPublish.advanced.fileManagement.maximumUploadSize`) never takes the real one with it.
 * All of them are kept under `other`, so the outcome does not depend on response order.
 */
function findConflictedOptions(placed: PlacedOption[]): Set<PlacedOption> {
  const conflicted = new Set<PlacedOption>(placed.filter(({ placement }) => claimsSdkRootProperty(placement)));
  const candidates = placed.filter((entry) => !conflicted.has(entry));
  const plainCount = new Map<string, number>();
  const suffixedCount = new Map<string, number>();
  for (const { placement } of candidates) {
    const counts = placement.channelSuffix === undefined ? plainCount : suffixedCount;
    const key = pathKey(placement.path);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const allPaths = [...new Map(candidates.map(({ placement }) => [pathKey(placement.path), placement.path])).values()];
  const conflictedKeys = new Set<string>();
  for (const path of allPaths) {
    const key = pathKey(path);
    const plain = plainCount.get(key) ?? 0;
    const suffixed = suffixedCount.get(key) ?? 0;
    if (plain > 1 || (plain > 0 && suffixed > 0)) {
      conflictedKeys.add(key);
    }
    for (const other of allPaths) {
      if (isStrictPrefix(path, other)) {
        conflictedKeys.add(key);
        conflictedKeys.add(pathKey(other));
      }
    }
  }
  candidates
    .filter(({ placement }) => conflictedKeys.has(pathKey(placement.path)))
    .forEach((entry) => conflicted.add(entry));
  return conflicted;
}

function parentOf(tree: Dict, path: string[]): Dict {
  let parent = tree;
  for (const key of path.slice(0, -1)) {
    if (!Object.hasOwn(parent, key)) {
      parent[key] = newDict();
    }
    parent = parent[key] as Dict;
  }
  return parent;
}

function placeChannelLists(tree: Dict, path: string[], entries: PlacedOption[]): void {
  const parent = parentOf(tree, path);
  const leafKey = path[path.length - 1];
  const populated = entries.filter(({ value }) => isPopulatedList(value));
  if (populated.length > 1) {
    const byChannel = newDict();
    for (const { value, placement } of entries) {
      byChannel[placement.channelSuffix as string] = value;
    }
    parent[`${leafKey}${BY_CHANNEL_SUFFIX}`] = byChannel;
    return;
  }
  parent[leafKey] = (populated[0] ?? entries[0]).value;
}

function placeChannelValues(tree: Dict, path: string[], entries: PlacedOption[]): void {
  const sorted = [...entries].sort((a, b) => Number(a.placement.channelSuffix) - Number(b.placement.channelSuffix));
  if (sorted.every(({ value }) => Array.isArray(value))) {
    placeChannelLists(tree, path, sorted);
    return;
  }
  parentOf(tree, path)[path[path.length - 1]] = sorted[0].value;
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
 * that cannot be placed or converted, and any options that would share a
 * friendly name, goes to `other` under its raw name. A misspelt known
 * duplicate is ignored. Numerically suffixed options (`ignoreNamesOnPublish-1`,
 * `-5`, ...) are per channel: one populated list is returned as the setting,
 * several are kept per channel in `<name>ByChannel`.
 *
 * Every object is built without a prototype and only own properties are read,
 * so a server-supplied name such as `__proto__` cannot reach a shared object.
 */
export function parseInstanceConfig(previewPublishOptions: RawConfigOption[], advancedOptions: RawConfigOption[]): InstanceConfig {
  const tree = newDict();
  const other = newDict();
  tree.instantPublish = newDict();
  tree.advanced = newDict();
  tree.other = other;
  const placed: PlacedOption[] = [];
  for (const option of [...previewPublishOptions, ...advancedOptions]) {
    if (MISSPELT_OPTION_NAMES.has(option.name)) {
      continue;
    }
    const value = convertValue(option);
    const placement = placementOf(option.name);
    if (value === undefined || !placement) {
      const rawValue = rawValueOf(option);
      if (rawValue !== undefined) {
        other[option.name] = rawValue;
      }
      continue;
    }
    placed.push({ option, value, placement });
  }
  const conflicted = findConflictedOptions(placed);
  const channelEntries = new Map<string, PlacedOption[]>();
  for (const entry of placed) {
    const key = pathKey(entry.placement.path);
    if (conflicted.has(entry)) {
      other[entry.option.name] = rawValueOf(entry.option) as RawConfigValue;
    } else if (entry.placement.channelSuffix === undefined) {
      parentOf(tree, entry.placement.path)[entry.placement.path[entry.placement.path.length - 1]] = entry.value;
    } else {
      channelEntries.set(key, [...(channelEntries.get(key) ?? []), entry]);
    }
  }
  for (const entries of channelEntries.values()) {
    placeChannelValues(tree, entries[0].placement.path, entries);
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
    if (!Array.isArray(response?.options)) {
      throw new Error(`Unexpected response from ${path}: the response has no "options" array.`);
    }
    return response.options;
  }
}
