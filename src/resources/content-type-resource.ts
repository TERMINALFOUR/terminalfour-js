import { HttpClient } from '../http-client.js';
import { ContentTypeData, ContentTypeFieldDef, ContentTypeSummary, WaitOption } from '../types.js';
import { createTemporaryId, decodeHtmlEntities, AUTH_LEVEL_MAP, AUTH_LEVEL_REVERSE, debugWarn, DEFAULT_CACHE_TTL, DEFAULT_WRITE_WAIT_TIMEOUT, WRITE_WAIT_POLL_INTERVAL, sleep, getCacheEpoch, invalidateAllCaches, readPrimaryGroup, readSharedGroups, writePrimaryGroup, writeSharedGroups, assertGroupsValid, assertRequired, assertNotEmptyIfPresent, assertKnownKeys, declareUpdateOptions, suffixNameForUniqueness, defaultMaxSizeForType, extractMaxLength, assertMaxLength, TtlValue, ValidationRuleSet, RawPrimaryGroup } from '../utils.js';
import { T4ApiError } from '../errors.js';
import {
  ConditionalElement,
  ConditionalsBaseline,
  ContentTypeConditional,
  RawConditional,
  ConditionalLinks,
  RemovedElement,
  assertConditionalsList,
  buildRawConditionals,
  conditionalsDiffer,
  createConditionalLookups,
  dropRemovedElements,
  rawConditionalsMatch,
  readConditionals,
  resolveTemporaryElementIds,
} from '../content-type-conditionals.js';
import { CONTENT_LAYOUT_PROCESSOR_TYPE, CONTENT_PROCESSOR_NAMES, LayoutLookups, LayoutOptions, LayoutProcessor, resolveFileExtension, resolveProcessorId, resolveSyntaxId } from '../layout-lookups.js';
import { cachedLookup } from '../layout-lookups.js';

/** Raw content type element from the API response */
interface ApiContentTypeElement {
  id?: number;
  name: string;
  alias?: string;
  description?: string;
  type?: number | { id?: number; name?: string };
  compulsory?: boolean;
  maxSize?: number;
  listId?: number;
  shown?: boolean;
  contentTypeElementConfiguration?: {
    contentTypeId?: number;
    contentTypeDTO?: {
      name: string;
      alias?: string;
      description?: string;
    };
    layout?: string;
    minRepeats?: number;
    maxRepeats?: number;
    editorID?: number;
  };
}

/** Raw content type shape from the API response */
interface ApiContentType {
  id: number;
  name: string;
  alias: string;
  description?: string;
  /** Content type category. `30` marks a system content type. Regular types are `10`. */
  type?: number;
  minAuthLevel?: number;
  workflow?: number;
  sharedGroups?: Array<{ id: number }>;
  primaryGroup?: RawPrimaryGroup;
  enableDirectEdit?: boolean;
  elementIdforFilename?: number;
  contentTypeElements?: ApiContentTypeElement[];
  /** Absent on instances that predate conditional elements. */
  conditionals?: RawConditional[];
}

/** The content type category ID that marks a system content type. */
const SYSTEM_CONTENT_TYPE = 30;

/** Anything carrying a name and description, so content types, fields and raw element input can all be length-validated. */
export type NamedDescribed = { name?: string | null; description?: string | null };

/** The in-flight rules request of one endpoint, and the cache epoch it started in. */
interface PendingRules {
  pending: { promise: Promise<ValidationRuleSet>; epoch: number } | null;
}

/**
 * Fetches and caches the T4 length-validation rules for content types and
 * template elements.
 *
 * T4 limits the length of a content type's name/description and an element's
 * name/description, and rejects an over-length value with an opaque 500 (issue
 * #35). The limits come from `GET /validationrule/contenttype` and
 * `GET /validationrule/templateElement`; they are instance-wide and effectively
 * static, so each response is cached in a `TtlValue` (the same TTL + global
 * cache-epoch mechanism as every other SDK cache, so `clearCache()` invalidates
 * it).
 *
 * One instance is created per `ContentTypeResource` and threaded into every
 * `ContentType` so saves and field edits validate against the same cache. A
 * standalone `ContentType` (e.g. in tests) builds its own from the HttpClient.
 *
 * A fetch failure or unexpected shape resolves to an empty rule set: validation
 * is skipped and the write proceeds, so a transient lookup failure never blocks
 * a legitimate change — the server remains the backstop.
 */
export class ValidationRules {
  private readonly httpClient: HttpClient;
  private readonly contentTypeCache = new TtlValue<ValidationRuleSet>();
  private readonly templateElementCache = new TtlValue<ValidationRuleSet>();
  private readonly contentTypeRequest: PendingRules = { pending: null };
  private readonly templateElementRequest: PendingRules = { pending: null };
  constructor(httpClient: HttpClient) {
    this.httpClient = httpClient;
  }

  /** Length-validation rules for a content type's own name/description. */
  contentType(): Promise<ValidationRuleSet> {
    return this.load('/validationrule/contenttype', this.contentTypeCache, this.contentTypeRequest);
  }

  /** Length-validation rules for a template element's name/description. */
  templateElement(): Promise<ValidationRuleSet> {
    return this.load('/validationrule/templateElement', this.templateElementCache, this.templateElementRequest);
  }

  /**
   * Throws if an element's name or description exceeds the live template-element
   * limits. Skips silently when the rules are unavailable.
   */
  async assertElement(element: NamedDescribed): Promise<void> {
    this.assertElementAgainst(element, await this.templateElement());
  }

  /** Validates every element's name and description against the live limits. */
  async assertElements(elements: Iterable<NamedDescribed>): Promise<void> {
    const rules = await this.templateElement();
    for (const element of elements) {
      this.assertElementAgainst(element, rules);
    }
  }

  /**
   * Throws if the content type's own name or description, or any of its
   * elements' name or description, exceeds the live T4 limits. Runs before any
   * write request so an over-length value fails clearly instead of a server 500.
   */
  async assertContentType(contentType: NamedDescribed, elements: Iterable<NamedDescribed>): Promise<void> {
    const [contentTypeRules, elementRules] = await Promise.all([this.contentType(), this.templateElement()]);
    assertMaxLength(contentType.name, extractMaxLength(contentTypeRules, 'name'), 'Content type name');
    assertMaxLength(contentType.description, extractMaxLength(contentTypeRules, 'description'), 'Content type description');
    for (const element of elements) {
      this.assertElementAgainst(element, elementRules);
    }
  }

  /**
   * Throws if a content type name exceeds the live T4 limit. Used to re-check a
   * name after auto-suffixing, since the ` (n)` suffix can push a name that was
   * within the limit over it. Skips silently when the rules are unavailable.
   */
  async assertContentTypeName(name: string): Promise<void> {
    const rules = await this.contentType();
    assertMaxLength(name, extractMaxLength(rules, 'name'), 'Content type name');
  }

  private assertElementAgainst(element: NamedDescribed, rules: ValidationRuleSet): void {
    assertMaxLength(element.name, extractMaxLength(rules, 'name'), `Element "${element.name}" name`);
    assertMaxLength(element.description, extractMaxLength(rules, 'description'), `Element "${element.name}" description`);
  }

  /**
   * Returns the cached rule set, or fetches it once (deduping concurrent calls
   * via the in-flight promise). A request started before `clearCache()` is not
   * shared with callers that start after it. On any error the result is an empty
   * rule set so callers skip validation rather than block the write.
   */
  private load(path: string, cache: TtlValue<ValidationRuleSet>, request: PendingRules): Promise<ValidationRuleSet> {
    const cached = cache.get();
    if (cached) return Promise.resolve(cached);
    const requestEpoch = getCacheEpoch();
    if (request.pending?.epoch === requestEpoch) return request.pending.promise;
    const release = () => {
      if (request.pending?.promise === promise) request.pending = null;
    };
    const promise: Promise<ValidationRuleSet> = this.httpClient
      .request<ValidationRuleSet>({ method: 'GET', path })
      .then((rules) => {
        const value = rules && typeof rules === 'object' ? rules : {};
        cache.set(value, requestEpoch);
        release();
        return value;
      })
      .catch((error) => {
        debugWarn(`Failed to fetch validation rules from ${path}; skipping length validation`, error);
        release();
        return {} as ValidationRuleSet;
      });
    request.pending = { promise, epoch: requestEpoch };
    return promise;
  }
}

/**
 * Waits until a content type write is readable from the server (issue #37).
 *
 * Content type writes propagate server-side with a short delay, so a write that
 * resolves is not immediately readable — a read, or a chained SDK call that reads
 * back (like add-then-rename), can see stale state. This polls the authoritative
 * raw `GET /contenttype/{id}` until `predicate` confirms the written change is
 * observable.
 *
 * The read is the settle signal (not the `/lock` or `/notifications` endpoints):
 * both of those have a startup window where the task is not yet registered after
 * the write returns, so "poll until unlocked" can return instantly and miss the
 * propagation entirely. The content read is self-verifying — the change is either
 * present or it is not — and has no such window.
 *
 * Best-effort: on timeout it resolves anyway (the write itself succeeded; waiting
 * is only about read-after-write visibility) and emits a debug warning.
 *
 * `invalidateAllCaches()` must have been called by the caller before this runs so
 * the poll reads fresh data rather than a cached definition.
 */
async function waitForContentTypeReadable(
  httpClient: HttpClient,
  id: number,
  predicate: (raw: ApiContentType) => boolean,
  options?: WaitOption,
): Promise<ApiContentType | undefined> {
  if (options?.wait === false) return undefined;
  const timeout = options?.waitTimeout ?? DEFAULT_WRITE_WAIT_TIMEOUT;
  const raw = await pollContentType(httpClient, id, predicate, timeout);
  if (raw === undefined) {
    debugWarn(
      `Content type ${id} write did not become readable within ${timeout}ms ` +
      '(issue #37 propagation). Resolving anyway — the write succeeded; a read ' +
      'immediately after may still be stale. Pass a larger waitTimeout if this persists.',
    );
  }
  return raw;
}

/**
 * Reads `GET /contenttype/{id}` until `predicate` accepts the response, and returns that
 * response. Returns `undefined` when the timeout passes first. A read that fails (such as a
 * 404 before the content type is visible) is retried until then.
 */
async function pollContentType(
  httpClient: HttpClient,
  id: number,
  predicate: (raw: ApiContentType) => boolean,
  timeout: number,
): Promise<ApiContentType | undefined> {
  const deadline = Date.now() + timeout;

  for (;;) {
    let raw: ApiContentType | undefined;
    try {
      raw = await httpClient.request<ApiContentType>({ method: 'GET', path: `/contenttype/${id}` });
    } catch (error) {
      debugWarn(`Settle poll read failed for content type ${id}; will retry`, error);
    }

    if (raw && predicate(raw)) return raw;
    if (Date.now() >= deadline) return undefined;

    await sleep(WRITE_WAIT_POLL_INTERVAL);
  }
}

/**
 * Builds a predicate that accepts a read of a content type once its stored conditionals are
 * the ones that were written. Temporary element IDs are matched to the stored elements by
 * name. An instance that returns no `conditionals` at all doesn't support them, so it passes.
 */
function conditionalsAreStored(
  written: RawConditional[],
  temporaryElementNames: Map<number, string>,
): (raw: ApiContentType) => boolean {
  return (raw) => {
    if (raw.conditionals === undefined) return true;
    const storedIds = new Map<number, number>();
    for (const [temporaryId, name] of temporaryElementNames) {
      const stored = (raw.contentTypeElements ?? []).find((el) => rawElementName(el) === name);
      if (stored?.id !== undefined) storedIds.set(temporaryId, stored.id);
    }
    return rawConditionalsMatch(raw.conditionals, resolveTemporaryElementIds(written, storedIds));
  };
}

/** True when both lists hold the very same conditional objects in the same order. */
function isSameList(left: ContentTypeConditional[], right: ContentTypeConditional[]): boolean {
  return left.length === right.length && left.every((conditional, index) => conditional === right[index]);
}

/** The element every content type starts with. It becomes the filename field when the filename field is removed. */
const NAME_ELEMENT = 'Name';

/** The element ID behind a field, or `undefined` for a field built without one. */
function elementIdOf(field: ContentTypeFieldDef): number | undefined {
  return (field as unknown as { _elementId?: number })._elementId;
}

/**
 * Returns `field` when it can be the filename field, and throws when it has only the temporary
 * ID of a field that isn't stored yet. Terminalfour replaces the temporary IDs of new elements
 * but stores the filename element ID as sent, so it would point at no element.
 */
function assertStoredFilenameField(field: ContentTypeFieldDef): ContentTypeFieldDef {
  const elementId = elementIdOf(field);
  if (elementId === undefined || elementId >= 0) return field;
  throw new Error(
    `Cannot make "${field.name}" the filename field until it is saved. ` +
    'Save the content type first (after a save with { wait: false }, read it again with contentTypes.get()), ' +
    'then set useAsFilename: true on it.',
  );
}

/**
 * The marked field the filename field moves to. The stored filename field stays marked until a save
 * clears it, so a marked field other than `storedId` wins over it; the stored field is returned only
 * when no other field is marked. Throws when several other fields are marked, because the UI allows
 * one and field order doesn't say which was marked last.
 */
function markedFilenameField(fields: ContentTypeFieldDef[], storedId: number | undefined): ContentTypeFieldDef | undefined {
  const marked = fields.filter((field) => field.useAsFilename);
  const moved = marked.filter((field) => elementIdOf(field) !== storedId);
  if (moved.length <= 1) return moved[0] ?? marked[0];
  const names = moved.map((field) => `"${field.name}"`).join(', ');
  throw new Error(
    `Only one field can be the filename field, but these are marked: ${names}. ` +
    'Set useAsFilename: false on all but one of them.',
  );
}

/** Returns the friendly name of a raw element (alias wins, decoded). */
function rawElementName(el: ApiContentTypeElement): string {
  return decodeHtmlEntities(el.alias || el.name);
}

/** True if the raw content type has an element matching `name` (alias or name). */
function rawHasElement(raw: ApiContentType, name: string): boolean {
  return (raw.contentTypeElements ?? []).some((el) => rawElementName(el) === name);
}

function resolveTypeName(type: unknown, typeMap: Map<number, string>): string {
  if (type == null) return '';
  if (typeof type === 'number') return typeMap.get(type) ?? `Type ${type}`;
  if (typeof type === 'object' && type !== null && 'name' in type) return (type as { name?: string }).name ?? '';
  return '';
}

/**
 * Maps the identity properties shared by the list and detail endpoints to a ContentTypeSummary.
 * Every other property is mapped from the detail response only, so list items never show defaults standing in for real values.
 */
function mapContentTypeSummary(raw: ApiContentType): ContentTypeSummary {
  return {
    id: raw.id,
    name: decodeHtmlEntities(raw.alias || raw.name),
    description: decodeHtmlEntities(raw.description ?? ''),
    isSystem: raw.type === SYSTEM_CONTENT_TYPE,
  };
}

/**
 * Maps a raw API content type response to a ContentTypeData object.
 * Each field carries its element id as a non-enumerable `_elementId`, which save() uses to match fields to raw elements.
 */
function mapContentType(raw: ApiContentType, typeMap: Map<number, string>, editorMap?: Map<number, string>): { data: ContentTypeData; rawData: ApiContentType } {
  const fieldsRecord: Record<string, ContentTypeFieldDef> = {};

  for (const el of raw.contentTypeElements ?? []) {
    const friendlyName = decodeHtmlEntities(el.alias || el.name);
    const field: ContentTypeFieldDef = {
      name: friendlyName,
      description: decodeHtmlEntities(el.description ?? ''),
      type: resolveTypeName(el.type, typeMap),
      required: el.compulsory ?? false,
      maxSize: el.maxSize ?? 0,
      listId: el.listId ?? 0,
      listName: '',
      shown: el.shown ?? true,
      useAsFilename: raw.elementIdforFilename !== undefined && el.id === raw.elementIdforFilename,
    };

    if (el.contentTypeElementConfiguration) {
      const cfg = el.contentTypeElementConfiguration;
      const elTypeName = resolveTypeName(el.type, typeMap);
      if (elTypeName === 'Repeater') {
        field.config = {
          contentTypeId: cfg.contentTypeId ?? 0,
          contentTypeName: cfg.contentTypeDTO?.alias || cfg.contentTypeDTO?.name || '',
          contentTypeDescription: cfg.contentTypeDTO?.description ?? '',
          layout: cfg.layout ?? '',
          minRepeats: cfg.minRepeats ?? 0,
          maxRepeats: cfg.maxRepeats ?? 0,
        };
      } else if (elTypeName === 'HTML' && cfg.editorID != null && editorMap) {
        field.editor = editorMap.get(cfg.editorID) ?? `Editor ${cfg.editorID}`;
      }
    }

    Object.defineProperty(field, '_elementId', { value: el.id, enumerable: false, writable: true, configurable: true });

    fieldsRecord[friendlyName] = field;
  }

  return {
    data: {
      ...mapContentTypeSummary(raw),
      minUserLevel: AUTH_LEVEL_MAP[raw.minAuthLevel ?? 2] ?? `unknown (${raw.minAuthLevel})`,
      workflow: raw.workflow ?? 0,
      sharedGroups: readSharedGroups(raw.sharedGroups),
      primaryGroup: readPrimaryGroup(raw.primaryGroup),
      directEdit: raw.enableDirectEdit ?? true,
      conditionals: [],
      fields: fieldsRecord,
      canRemoveOrRenameElements: raw.type !== SYSTEM_CONTENT_TYPE,
    },
    rawData: raw,
  };
}
/**
 * Baseline for a content type built without a read of its conditionals: every
 * stored conditional is carried through unchanged by `save()`, so none is lost.
 */
function preserveUnreadConditionals(rawConditionals: RawConditional[] | undefined): ConditionalsBaseline {
  return (rawConditionals ?? []).map((raw) => ({ key: null, raw }));
}

/** The fields that conditionals can refer to, with the element IDs they were read or created with. */
function conditionalElementsOf(fields: Record<string, ContentTypeFieldDef>): ConditionalElement[] {
  return Object.values(fields).flatMap((field) => {
    const id = elementIdOf(field);
    return id === undefined ? [] : [{ id, name: field.name, type: field.type, listId: field.listId }];
  });
}

/** Raw layout response from the API */
interface RawLayout {
  id: number;
  name: string;
  lastModified?: number;
  [key: string]: unknown;
}

/**
 * Configuration of a Repeater element: the content type that supplies the
 * repeated items and the layout used to render them.
 */
export interface RepeaterConfig {
  /** The content type ID that defines the repeater's fields */
  contentTypeId: number;
  /**
   * Name of a content layout of the repeater content type (e.g. 'text/html').
   * Required: Terminalfour rejects a Repeater whose layout is missing or is not
   * one of that content type's layouts.
   */
  layout: string;
  /** Minimum number of repeater instances. Defaults to 0. */
  minRepeats?: number;
  /** Maximum number of repeater instances. Defaults to 100. */
  maxRepeats?: number;
}

/** A Repeater element whose layout still has to be checked against its content type. */
interface RepeaterLayoutCheck {
  fieldName: string;
  repeater: RepeaterConfig;
}

/** Instance configuration option that holds the ID of the Content Layout system content type. */
const LAYOUT_CONTENT_TYPE_CONFIG = 'contentType.layoutContentType';

/** The status `GET /config/{name}` answers with when the option has never been set. */
const CONFIG_OPTION_NOT_SET_STATUS = 409;

/** A scalar option as returned by `GET /config/{name}`. */
interface ConfigOptionResponse {
  name: string;
  type: string;
  value?: string;
}

/** The Content Layout content type ID per client, so each `T4Client` reads it at most once per TTL. */
const layoutContentTypeIdCache = new WeakMap<HttpClient, TtlValue<Promise<number>>>();

function isConfigOptionNotSet(error: unknown): boolean {
  return error instanceof T4ApiError && error.statusCode === CONFIG_OPTION_NOT_SET_STATUS;
}

function layoutContentTypeNotConfigured(setting: string, cause?: unknown): Error {
  return new Error(
    `The instance configuration doesn't name a Content Layout content type (${LAYOUT_CONTENT_TYPE_CONFIG} is ${setting}).`,
    { cause },
  );
}

/**
 * Reads the ID of the Content Layout system content type from the instance configuration. The
 * type's display name can be renamed and differs between instances, so it is never looked up by
 * name. An unset option (409) or a value that isn't a positive ID throws as not configured. Any
 * other failure is surfaced with the original error as `cause`, because layouts can't be read or
 * written without the type.
 */
async function readLayoutContentTypeId(httpClient: HttpClient): Promise<number> {
  let option: ConfigOptionResponse;
  try {
    option = await httpClient.request<ConfigOptionResponse>({
      method: 'GET',
      path: `/config/${LAYOUT_CONTENT_TYPE_CONFIG}`,
    });
  } catch (cause) {
    if (isConfigOptionNotSet(cause)) throw layoutContentTypeNotConfigured('not set', cause);
    throw new Error('Could not read the Content Layout content type from the instance configuration', { cause });
  }
  const value = option?.value ?? '';
  const id = Number(value);
  if (Number.isInteger(id) && id > 0) return id;
  throw layoutContentTypeNotConfigured(`"${value}"`);
}

/**
 * The Content Layout content type ID, read once per client for the standard TTL. It honours
 * `clearCache()`, and a failed read is not cached.
 */
function resolveLayoutContentTypeId(httpClient: HttpClient): Promise<number> {
  let slot = layoutContentTypeIdCache.get(httpClient);
  if (!slot) {
    slot = new TtlValue<Promise<number>>();
    layoutContentTypeIdCache.set(httpClient, slot);
  }
  return cachedLookup(slot, () => readLayoutContentTypeId(httpClient));
}

/** Lists the raw content layouts of a content type. */
function fetchContentTypeLayouts(httpClient: HttpClient, contentTypeId: number): Promise<RawLayout[]> {
  return httpClient.request<RawLayout[]>({
    method: 'GET',
    path: `/layout/contenttype/${contentTypeId}/en`,
  });
}

/**
 * Throws unless the Repeater has a non-blank layout, so an empty layout is never
 * sent to Terminalfour. Also covers JavaScript callers, where the type cannot.
 */
function assertRepeaterLayoutProvided(fieldKind: 'Field' | 'Element', fieldName: string, repeater: RepeaterConfig): void {
  if (!repeater.layout?.trim()) {
    throw new Error(`${fieldKind} "${fieldName}" is a Repeater and requires repeater.layout`);
  }
}

/**
 * Reads the layout names of a content type. A failed read is surfaced with the
 * original error as `cause` instead of skipping the check, because without the
 * list the layout cannot be validated.
 */
async function readLayoutNames(httpClient: HttpClient, contentTypeId: number, fieldName: string): Promise<string[]> {
  try {
    const layouts = await fetchContentTypeLayouts(httpClient, contentTypeId);
    return layouts.map((layout) => layout.name);
  } catch (cause) {
    throw new Error(
      `Could not read the layouts of content type ${contentTypeId} to validate the Repeater layout for field "${fieldName}"`,
      { cause },
    );
  }
}

/**
 * Throws unless the layout is one of the layouts of the content type it points
 * at, listing the valid layouts when it is not. Names are compared exactly.
 */
function assertLayoutIsOneOf(repeater: RepeaterConfig, validNames: string[]): void {
  if (validNames.includes(repeater.layout)) return;
  if (validNames.length === 0) {
    throw new Error(`Content type ${repeater.contentTypeId} has no layouts`);
  }
  throw new Error(
    `Layout "${repeater.layout}" not found on content type ${repeater.contentTypeId}. Valid layouts: ${validNames.join(', ')}`,
  );
}

/**
 * Throws unless every Repeater layout is one of the layouts of the content type
 * it points at. Each repeater content type is read once per call and the reads
 * run in parallel. Nothing is cached because layouts can change between calls.
 */
async function assertRepeaterLayoutsExist(httpClient: HttpClient, checks: RepeaterLayoutCheck[]): Promise<void> {
  const lookups = new Map<number, Promise<string[]>>();
  const lookupFor = ({ fieldName, repeater }: RepeaterLayoutCheck): Promise<string[]> => {
    let lookup = lookups.get(repeater.contentTypeId);
    if (!lookup) {
      lookup = readLayoutNames(httpClient, repeater.contentTypeId, fieldName);
      lookups.set(repeater.contentTypeId, lookup);
    }
    return lookup;
  };
  const validNamesPerCheck = await Promise.all(checks.map(lookupFor));
  checks.forEach(({ repeater }, index) => assertLayoutIsOneOf(repeater, validNamesPerCheck[index]));
}

/** Extracts a value from raw elements by element name prefix (case-insensitive). */
function getElementValue(elements: Record<string, unknown>, name: string): string {
  const key = Object.keys(elements).find((k) => k.toLowerCase().startsWith(name.toLowerCase() + '#'));
  return key ? String(elements[key] ?? '') : '';
}

/** A field to add through `contentTypes.update({ addFields })`. */
export interface AddFieldUpdate {
  name: string;
  type: string;
  description?: string;
  maxSize?: number;
  required?: boolean;
  shown?: boolean;
  listId?: number;
  editor?: string;
  repeater?: RepeaterConfig;
}

/** An existing field to change through `contentTypes.update({ updateFields })`. */
export interface UpdateFieldChange {
  name: string;
  /** New name for the element. Renames are blocked on system content types. */
  newName?: string;
  maxSize?: number;
  description?: string;
  required?: boolean;
  shown?: boolean;
  /** HTML editor name, or `null` to remove it. Only valid on HTML fields. */
  editor?: string | null;
  /** Use this Plain Text field as the filename. Only valid on Plain Text fields. */
  useAsFilename?: boolean;
  /** Minimum number of repeater instances. Only valid on Repeater fields. */
  minRepeats?: number;
  /** Maximum number of repeater instances. Only valid on Repeater fields. */
  maxRepeats?: number;
}

/** Options accepted by `contentTypes.update()`. */
export interface UpdateContentTypeData {
  name?: string;
  description?: string;
  minUserLevel?: string;
  workflow?: number;
  directEdit?: boolean;
  sharedGroups?: number[];
  primaryGroup?: number;
  /**
   * The complete set of conditional element rules. Replaces the existing set, so
   * an empty array removes them all, and omitting the option leaves them as they are.
   * Conditions can refer to fields added in the same update.
   */
  conditionals?: ContentTypeConditional[];
  /** Fields to add to the content type */
  addFields?: AddFieldUpdate[];
  /**
   * Existing fields to modify, matched by `name`. Only the provided
   * properties are changed; omitted ones are left as-is. Use this to change
   * an element's length (`maxSize`), description, its `required`/`shown`
   * flags, to rename it with `newName`, to set an HTML field's `editor`
   * (`null` removes it), to set `useAsFilename` on a Plain Text field, or to set
   * a Repeater field's `minRepeats` / `maxRepeats`. An option on a field of the
   * wrong type throws, naming the field. Throws if a named field does not
   * exist on the content type. Renaming an element on a system content type
   * is blocked (except the Section Meta Data and Extended User types).
   */
  updateFields?: UpdateFieldChange[];
  /** Field names to remove from the content type */
  removeFields?: string[];
}

export const CONTENT_TYPE_UPDATE_OPTIONS = declareUpdateOptions<UpdateContentTypeData>({
  name: true, description: true, minUserLevel: true, workflow: true, directEdit: true,
  sharedGroups: true, primaryGroup: true, conditionals: true, addFields: true, updateFields: true, removeFields: true,
});

export const ADD_FIELD_UPDATE_OPTIONS = declareUpdateOptions<AddFieldUpdate>({
  name: true, type: true, description: true, maxSize: true, required: true,
  shown: true, listId: true, editor: true, repeater: true,
});

const UPDATE_FIELD_CHANGE_OPTIONS = declareUpdateOptions<UpdateFieldChange>({
  name: true, newName: true, maxSize: true, description: true, required: true, shown: true,
  editor: true, useAsFilename: true, minRepeats: true, maxRepeats: true,
});

const UNSET_REPEATER_CONFIG: NonNullable<ContentTypeFieldDef['config']> = {
  contentTypeId: 0, contentTypeName: '', contentTypeDescription: '', layout: '', minRepeats: 0, maxRepeats: 0,
};

/** Applies the options of one `updateFields` entry to its field, leaving omitted options unchanged. */
function applyFieldChange(field: ContentTypeFieldDef, change: UpdateFieldChange): void {
  if (change.maxSize !== undefined) field.maxSize = change.maxSize;
  if (change.description !== undefined) field.description = change.description;
  if (change.required !== undefined) field.required = change.required;
  if (change.shown !== undefined) field.shown = change.shown;
  if (change.editor !== undefined) field.editor = change.editor;
  if (change.useAsFilename !== undefined) field.useAsFilename = change.useAsFilename;
  if (change.minRepeats !== undefined || change.maxRepeats !== undefined) {
    field.config = {
      ...(field.config ?? UNSET_REPEATER_CONFIG),
      ...(change.minRepeats !== undefined && { minRepeats: change.minRepeats }),
      ...(change.maxRepeats !== undefined && { maxRepeats: change.maxRepeats }),
    };
  }
}

/**
 * Throws, naming the field, when an option is set on a field of a type that does not support it:
 * `editor` on a non-HTML field, `useAsFilename` on a non-Plain Text field, or repeat limits on a non-Repeater field.
 * Runs at the start of `save()` so it is the single check for both the mutable and `update()` paths.
 */
function assertFieldOptionsMatchFieldTypes(fields: Record<string, ContentTypeFieldDef>): void {
  for (const field of Object.values(fields)) {
    if (field.editor !== undefined && field.type !== 'HTML') {
      throw new Error(`Field "${field.name}" is type "${field.type}" — editor is only valid for HTML elements`);
    }
    if (field.useAsFilename && field.type !== 'Plain Text') {
      throw new Error(`Only Plain Text elements can be used as filename. "${field.name}" is type "${field.type}"`);
    }
    if (field.config && field.type !== 'Repeater') {
      throw new Error(`Field "${field.name}" is type "${field.type}" — minRepeats and maxRepeats are only valid for Repeater elements`);
    }
  }
}

/** Rejects unknown keys in the top-level options and in each `addFields` / `updateFields` entry. */
function assertUpdateOptionsKnown(data: UpdateContentTypeData): void {
  assertKnownKeys(data, CONTENT_TYPE_UPDATE_OPTIONS, 'contentTypes.update()');
  data.addFields?.forEach((entry) => assertKnownKeys(entry, ADD_FIELD_UPDATE_OPTIONS, 'contentTypes.update() addFields entry'));
  data.updateFields?.forEach((entry) => assertKnownKeys(entry, UPDATE_FIELD_CHANGE_OPTIONS, 'contentTypes.update() updateFields entry'));
}

/** Options for updating a content layout (immutable pattern) */
interface UpdateLayoutData {
  /** New layout name. If provided, checks uniqueness. */
  name?: string;
  code?: string;
  syntax?: string;
  processor?: LayoutProcessor;
  extension?: string;
}

export const LAYOUT_UPDATE_OPTIONS = declareUpdateOptions<UpdateLayoutData>({
  name: true, code: true, syntax: true, processor: true, extension: true,
});

/** Values of the instance-resolved fields as last read from / written to the server. */
interface LayoutResolvedBaseline {
  syntax: string;
  processor: string;
  extension: string;
}

/** Finds a layout content type element by name (case-insensitive). */
function findLayoutElement(elements: LayoutElement[], name: string): LayoutElement {
  const el = elements.find((e) => e.name.toLowerCase() === name.toLowerCase());
  if (!el) throw new Error(`Layout element "${name}" not found in layout content type`);
  return el;
}

/** A mutable content layout. Modify properties and call save() to persist. */
export class Layout {
  name: string;
  code: string;
  /** Syntax name (e.g. `'HTML/XML'`). Resolved against the instance on `save()` when changed. */
  syntax: string;
  /**
   * Processor key: `'t4-tags'`, `'handlebars'` or `'programmable-layouts'`. A processor outside
   * those keys reads as its instance name or `unknown (<id>)`; such a value is sent unchanged on
   * `save()`, but a new value must be one of the three keys.
   */
  processor: string;
  /** File extension, or `''` for None. Validated against the instance on `save()` when changed. */
  extension: string;
  readonly lastModified: Date | null;
  private readonly _httpClient!: HttpClient;
  private _rawDTO!: RawLayout;
  private readonly _layoutElements!: LayoutElement[];
  private readonly _fetchLayouts!: () => Promise<RawLayout[]>;
  private readonly _lookups!: LayoutLookups;
  private _baseline!: LayoutResolvedBaseline;

  /** @internal Construct via `contentType.layouts.get()` / `create()` / `update()`. */
  constructor(
    raw: RawLayout,
    httpClient: HttpClient,
    layoutElements: LayoutElement[],
    fetchLayouts: () => Promise<RawLayout[]>,
    lookups: LayoutLookups,
    syntax: string,
    processor: string,
  ) {
    this.name = raw.name;
    this.code = getElementValue(raw.elements as Record<string, unknown>, 'formatcode');
    this.syntax = syntax;
    this.processor = processor;
    this.extension = getElementValue(raw.elements as Record<string, unknown>, 'extension');
    this.lastModified = raw.lastModified ? new Date(raw.lastModified) : null;
    Object.defineProperty(this, '_httpClient', { value: httpClient, enumerable: false });
    Object.defineProperty(this, '_rawDTO', { value: raw, enumerable: false, writable: true });
    Object.defineProperty(this, '_layoutElements', { value: layoutElements, enumerable: false });
    Object.defineProperty(this, '_fetchLayouts', { value: fetchLayouts, enumerable: false });
    Object.defineProperty(this, '_lookups', { value: lookups, enumerable: false });
    Object.defineProperty(this, '_baseline', { value: this.currentResolvedValues(), enumerable: false, writable: true });
  }

  private currentResolvedValues(): LayoutResolvedBaseline {
    return { syntax: this.syntax, processor: this.processor, extension: this.extension };
  }

  /**
   * Persists current property values to the server.
   *
   * `syntax`, `processor` and `extension` are only resolved against the instance when they differ
   * from the last read/saved value; unchanged values are sent back as read, so a layout with an
   * unmapped processor can still have unrelated fields saved. A changed value that can't be
   * resolved throws before any write.
   */
  async save(): Promise<void> {
    assertRequired(this.name, 'Layout name');
    await this.assertNameIsUnique();
    const elements = { ...(this._rawDTO.elements as Record<string, unknown>) };
    elements[layoutKey(findLayoutElement(this._layoutElements, 'name'))] = this.name;
    elements[layoutKey(findLayoutElement(this._layoutElements, 'formatcode'))] = this.code;
    const baseline = this._baseline;
    if (this.syntax !== baseline.syntax) {
      elements[layoutKey(findLayoutElement(this._layoutElements, 'syntax'))] = String(await resolveSyntaxId(this._lookups, this.syntax));
    }
    if (this.processor !== baseline.processor) {
      elements[layoutKey(findLayoutElement(this._layoutElements, 'Format Processor'))] = String(await resolveProcessorId(this._lookups, this.processor));
    }
    if (this.extension !== baseline.extension) {
      elements[layoutKey(findLayoutElement(this._layoutElements, 'extension'))] = await resolveFileExtension(this._lookups, this.extension);
    }
    const response = await this._httpClient.request<RawLayout>({
      method: 'PUT',
      path: `/layout/${this._rawDTO.id}/en`,
      body: {
        ...this._rawDTO,
        name: this.name,
        elements,
      },
    });
    this._rawDTO = response;
    this.name = response.name;
    this.code = getElementValue(response.elements as Record<string, unknown>, 'formatcode');
    this.extension = getElementValue(response.elements as Record<string, unknown>, 'extension');
    this.syntax = await this._lookups.readSyntax(getElementValue(response.elements as Record<string, unknown>, 'syntax'));
    this.processor = await this._lookups.readProcessor(getElementValue(response.elements as Record<string, unknown>, 'Format Processor'));
    (this as { lastModified: Date | null }).lastModified = response.lastModified ? new Date(response.lastModified) : null;
    this._baseline = this.currentResolvedValues();
  }

  private async assertNameIsUnique(): Promise<void> {
    if (this.name === this._rawDTO.name) return;
    const existing = await this._fetchLayouts();
    if (existing.some((l) => l.name === this.name && l.id !== this._rawDTO.id)) {
      throw new Error(`Layout "${this.name}" already exists on this content type`);
    }
  }
}

interface CreateLayoutData {
  name: string;
  code: string;
  /** Syntax highlighting type. Defaults to 'HTML/XML'. */
  syntax?: string;
  /** Layout processor: 't4-tags' | 'handlebars' | 'programmable-layouts'. Defaults to 'handlebars'. */
  processor?: LayoutProcessor;
  /** File extension (e.g. 'html', 'json', 'xml'). Defaults to '' (none). */
  extension?: string;
}

/** Layout content type element from GET /contenttype/2 */
interface LayoutElement {
  id: number;
  name: string;
  type: number;
}

/** Builds an element key from a layout element: Name#id:type */
function layoutKey(el: LayoutElement): string {
  return `${el.name}#${el.id}:${el.type}`;
}

/** A content type with methods for related operations. */
export class ContentType implements ContentTypeData {
  readonly id: number;
  name: string;
  description: string;
  /** Whether this is a system content type, managed by Terminalfour. */
  readonly isSystem: boolean;
  /**
   * Whether elements can be removed or renamed. `save()` throws on a removal or rename
   * when this is `false`. Set when the content type is read, so after a failed lookup
   * read it again with `get()` rather than retrying `save()`. Adding elements and
   * changing their `description` or `maxSize` work on every content type.
   */
  readonly canRemoveOrRenameElements: boolean;
  minUserLevel: string;
  workflow: number;
  sharedGroups: number[];
  primaryGroup: number;
  directEdit: boolean;
  /**
   * Conditional element rules. Assigning or editing them takes effect on `save()`,
   * which replaces the whole set. Rules read from the server and left unchanged are
   * written back exactly as read, including rules the SDK can't represent. Assigning
   * an empty array (or removing every rule) clears the whole set, unrepresentable
   * rules included. Removing an element drops the rules that depend on it.
   */
  declare conditionals: ContentTypeConditional[];
  fields: Record<string, ContentTypeFieldDef>;

  /** Namespace for content layout operations on this content type. */
  readonly layouts!: {
    list: () => Promise<Array<{ name: string; lastModified: Date | null }>>;
    get: (name: string) => Promise<Layout>;
    create: (data: CreateLayoutData) => Promise<Layout>;
    update: (name: string, data: UpdateLayoutData) => Promise<Layout>;
    delete: (name: string) => Promise<void>;
    options: () => Promise<LayoutOptions>;
  };

  private readonly _httpClient!: HttpClient;
  private _rawData!: ApiContentType;
  private _removedElementIds!: Set<number>;
  private readonly _validationRules!: ValidationRules;
  private _conditionalsBaseline!: ConditionalsBaseline;
  private _conditionalList!: ContentTypeConditional[];
  private _conditionalsAssigned!: boolean;
  private readonly _language!: string;
  private _removedElementNames!: Map<number, string>;
  private _unconfirmedElementIds!: Set<number>;
  constructor(
    data: ContentTypeData,
    httpClient: HttpClient,
    rawData?: ApiContentType,
    validationRules?: ValidationRules,
    layoutLookups?: LayoutLookups,
    conditionalsBaseline?: ConditionalsBaseline,
    language?: string,
  ) {
    this.id = data.id;
    this.name = data.name;
    this.description = data.description;
    this.isSystem = data.isSystem;
    this.canRemoveOrRenameElements = data.canRemoveOrRenameElements;
    this.minUserLevel = data.minUserLevel;
    this.workflow = data.workflow;
    this.sharedGroups = data.sharedGroups;
    this.primaryGroup = data.primaryGroup;
    this.directEdit = data.directEdit;
    this.fields = data.fields;
    Object.defineProperty(this, '_httpClient', { value: httpClient, enumerable: false });
    Object.defineProperty(this, '_rawData', { value: rawData ?? ({} as ApiContentType), enumerable: false, writable: true });
    Object.defineProperty(this, '_removedElementIds', { value: new Set(), enumerable: false, writable: true });
    Object.defineProperty(this, '_validationRules', { value: validationRules ?? new ValidationRules(httpClient), enumerable: false });
    Object.defineProperty(this, '_conditionalList', { value: data.conditionals ?? [], enumerable: false, writable: true });
    Object.defineProperty(this, '_conditionalsAssigned', { value: false, enumerable: false, writable: true });
    Object.defineProperty(this, '_language', { value: language ?? 'en', enumerable: false });
    Object.defineProperty(this, '_removedElementNames', { value: new Map(), enumerable: false, writable: true });
    Object.defineProperty(this, '_unconfirmedElementIds', { value: new Set(), enumerable: false, writable: true });
    Object.defineProperty(this, 'conditionals', {
      enumerable: true,
      configurable: true,
      get: () => this._conditionalList,
      set: (value: ContentTypeConditional[]) => {
        this._conditionalList = value;
        this._conditionalsAssigned = true;
      },
    });
    Object.defineProperty(this, '_conditionalsBaseline', {
      value: conditionalsBaseline ?? preserveUnreadConditionals(rawData?.conditionals),
      enumerable: false,
      writable: true,
    });

    const contentTypeId = this.id;
    let layoutElementsCache: LayoutElement[] | null = null;

    const fetchLayouts = (): Promise<RawLayout[]> => fetchContentTypeLayouts(httpClient, contentTypeId);

    const getLayoutContentTypeId = (): Promise<number> => resolveLayoutContentTypeId(httpClient);

    /** Fetches and caches the layout content type elements. */
    const getLayoutElements = async (): Promise<LayoutElement[]> => {
      if (layoutElementsCache) return layoutElementsCache;
      const ctId = await getLayoutContentTypeId();
      const raw = await httpClient.request<{ contentTypeElements: LayoutElement[] }>({
        method: 'GET',
        path: `/contenttype/${ctId}`,
      });
      layoutElementsCache = raw.contentTypeElements ?? [];
      return layoutElementsCache;
    };

    const lookups = layoutLookups ?? new LayoutLookups(httpClient, CONTENT_LAYOUT_PROCESSOR_TYPE, CONTENT_PROCESSOR_NAMES);
    const buildLayout = async (raw: RawLayout, layoutElements: LayoutElement[]): Promise<Layout> => {
      const elements = raw.elements as Record<string, unknown>;
      const [syntax, processor] = await Promise.all([
        lookups.readSyntax(getElementValue(elements, 'syntax')),
        lookups.readProcessor(getElementValue(elements, 'Format Processor')),
      ]);
      return new Layout(raw, httpClient, layoutElements, fetchLayouts, lookups, syntax, processor);
    };

    const getLayout = async (layoutName: string): Promise<Layout> => {
      const all = await fetchLayouts();
      const match = all.find((l) => l.name === layoutName);
      if (!match) throw new Error(`Layout "${layoutName}" not found on this content type`);
      const raw = await httpClient.request<RawLayout>({
        method: 'GET',
        path: `/layout/${match.id}/en`,
      });
      return buildLayout(raw, await getLayoutElements());
    };

    Object.defineProperty(this, 'layouts', {
      value: {
      list: async () => {
        const raw = await fetchLayouts();
        return raw.map((l) => ({
          name: l.name,
          lastModified: l.lastModified ? new Date(l.lastModified) : null,
        }));
      },

      get: getLayout,
      update: async (layoutName: string, updateData: UpdateLayoutData) => {
        assertKnownKeys(updateData, LAYOUT_UPDATE_OPTIONS, 'contentType.layouts.update()');
        const layout = await getLayout(layoutName);
        if (updateData.name !== undefined) layout.name = updateData.name;
        if (updateData.code !== undefined) layout.code = updateData.code;
        if (updateData.syntax !== undefined) layout.syntax = updateData.syntax;
        if (updateData.processor !== undefined) layout.processor = updateData.processor;
        if (updateData.extension !== undefined) layout.extension = updateData.extension;
        await layout.save();
        return layout;
      },
      create: async (createData: CreateLayoutData) => {
        assertRequired(createData.name, 'Layout name');

        const existing = await fetchLayouts();
        if (existing.some((l) => l.name === createData.name)) {
          throw new Error(`Layout "${createData.name}" already exists on this content type`);
        }

        const layoutElements = await getLayoutElements();
        const layoutCtId = await getLayoutContentTypeId();
        const nameEl = findLayoutElement(layoutElements, 'name');
        const codeEl = findLayoutElement(layoutElements, 'formatcode');
        const extensionEl = findLayoutElement(layoutElements, 'extension');
        const syntaxEl = findLayoutElement(layoutElements, 'syntax');
        const processorEl = findLayoutElement(layoutElements, 'Format Processor');

        const [syntaxId, processorId] = await Promise.all([
          resolveSyntaxId(lookups, createData.syntax ?? 'HTML/XML'),
          resolveProcessorId(lookups, createData.processor ?? 'handlebars'),
        ]);
        const extensionValue = await resolveFileExtension(lookups, createData.extension ?? '');

        const response = await httpClient.request<RawLayout>({
          method: 'PUT',
          path: `/layout/${contentTypeId}`,
          body: {
            id: 0,
            contentTypeID: layoutCtId,
            archiveSection: 0,
            name: createData.name,
            status: 0,
            lastModifiedBy: 0,
            channels: [],
            editable: false,
            expired: false,
            canPublishNow: false,
            canSaveAndApprove: false,
            contentTypeAccess: 0,
            elements: {
              [layoutKey(nameEl)]: createData.name,
              [layoutKey(extensionEl)]: extensionValue,
              [layoutKey(syntaxEl)]: String(syntaxId),
              [layoutKey(codeEl)]: createData.code,
              [layoutKey(processorEl)]: String(processorId),
            },
            sectionIDs: [],
          },
        });

        return buildLayout(response, layoutElements);
      },

      delete: async (layoutName: string) => {
        const all = await fetchLayouts();
        const match = all.find((l) => l.name === layoutName);
        if (!match) throw new Error(`Layout "${layoutName}" not found on this content type`);

        await httpClient.request<void>({
          method: 'DELETE',
          path: `/layout/${match.id}/en`,
        });
      },
      options: () => lookups.options(),
    },
      enumerable: false,
      configurable: false,
    });
  }

  /**
   * Adds a new field (element) to this content type. Takes effect on save().
   *
   * The `type` must be a valid element type name (e.g. 'Plain Text', 'HTML', 'Select Box', 'Repeater').
   * Use `t4.contentTypes.get(id)` to see existing field types for reference.
   *
   * The new raw element matches what the T4 browser UI sends:
   * - It gets a temporary negative id, which is the API convention for new items.
   * - Its `type` is sent as a string id and it includes `contentTypeID`.
   */
  async addField(data: {
    name: string;
    type: string;
    description?: string;
    maxSize?: number;
    required?: boolean;
    shown?: boolean;
    /** List ID — required for list-based element types (Select Box, Radio Button, Checkbox, etc.) */
    listId?: number;
    /** HTML editor name — only valid for HTML elements. Use the editor name (e.g. 'TinyMCE', 'Standard Textarea'). */
    editor?: string;
    /** Repeater configuration — required when type is 'Repeater' */
    repeater?: RepeaterConfig;
  }): Promise<void> {
    if (!data.name?.trim()) throw new Error('Field name is required');
    if (!data.type?.trim()) throw new Error('Field type is required');
    if (this.fields[data.name]) throw new Error(`Field "${data.name}" already exists on this content type`);

    await this._validationRules.assertElement(data);

    const types = await this._httpClient.request<Array<{ id: number; name: string; listType: boolean }>>({
      method: 'GET',
      path: '/type/',
    });
    const typeMatch = types.find((t) => t.name.toLowerCase() === data.type.toLowerCase());
    if (!typeMatch) {
      const valid = types.map((t) => t.name).join(', ');
      throw new Error(`Unknown element type "${data.type}". Valid options: ${valid}`);
    }

    if (typeMatch.listType && !data.listId) {
      throw new Error(`Field "${data.name}" is type "${data.type}" which requires a listId`);
    }

    const isRepeater = typeMatch.name.toLowerCase() === 'repeater';
    if (isRepeater && !data.repeater) {
      throw new Error(`Field "${data.name}" is type "Repeater" which requires a repeater configuration (contentTypeId)`);
    }
    if (!isRepeater && data.repeater) {
      throw new Error(`Field "${data.name}" is type "${data.type}" — repeater configuration is only valid for Repeater elements`);
    }
    if (isRepeater && data.repeater) {
      assertRepeaterLayoutProvided('Field', data.name, data.repeater);
    }

    const isHtml = typeMatch.name === 'HTML';
    let resolvedEditorId: number | undefined;
    if (data.editor !== undefined) {
      if (!isHtml) {
        throw new Error(`Field "${data.name}" is type "${data.type}" — editor is only valid for HTML elements`);
      }
      const editors = await this._httpClient.request<Array<{ id: number; name: string }>>({
        method: 'GET',
        path: '/htmlEditor',
      });
      const match = editors.find((e) => e.name.toLowerCase() === data.editor!.toLowerCase());
      if (!match) {
        const valid = editors.map((e) => `"${e.name}"`).join(', ');
        throw new Error(`Unknown editor "${data.editor}". Valid options: ${valid}`);
      }
      resolvedEditorId = match.id;
    }

    if (isRepeater && data.repeater) {
      await assertRepeaterLayoutsExist(this._httpClient, [{ fieldName: data.name, repeater: data.repeater }]);
    }

    const newElementId = createTemporaryId(this._elementIdsInUse());

    const existingElements = this._rawData.contentTypeElements ?? [];
    const maxSequence = existingElements.reduce((max, el) => {
      const seq = (el as unknown as Record<string, unknown>).sequence as number | undefined;
      return seq !== undefined && seq > max ? seq : max;
    }, 0);

    const newRawElement: Record<string, unknown> = {
      id: newElementId,
      name: data.name,
      description: data.description ?? '',
      type: String(typeMatch.id),
      maxSize: data.maxSize ?? defaultMaxSizeForType(typeMatch.id),
      compulsory: data.required ?? false,
      shown: data.shown ?? true,
      contentTypeID: this.id,
      sequence: maxSequence + 1,
    };

    if (isRepeater && data.repeater) {
      const maxRepeats = data.repeater.maxRepeats ?? 100;
      newRawElement.contentTypeElementConfiguration = {
        contentTypeId: data.repeater.contentTypeId,
        layout: data.repeater.layout,
        minRepeats: data.repeater.minRepeats ?? 0,
        maxRepeats: maxRepeats,
        maxRepeatsLimit: maxRepeats,
      };
    } else {
      newRawElement.listId = data.listId ?? 0;
    }

    if (isHtml && resolvedEditorId !== undefined) {
      newRawElement.contentTypeElementConfiguration = { editorID: resolvedEditorId };
    }

    existingElements.push(newRawElement as unknown as ApiContentTypeElement);

    const field: ContentTypeFieldDef = {
      name: data.name,
      description: data.description ?? '',
      type: typeMatch.name,
      required: data.required ?? false,
      maxSize: data.maxSize ?? defaultMaxSizeForType(typeMatch.id),
      listId: data.listId ?? 0,
      listName: '',
      shown: data.shown ?? true,
      useAsFilename: false,
    };

    if (isRepeater && data.repeater) {
      field.config = {
        contentTypeId: data.repeater.contentTypeId,
        contentTypeName: '',
        contentTypeDescription: '',
        layout: data.repeater.layout,
        minRepeats: data.repeater.minRepeats ?? 0,
        maxRepeats: data.repeater.maxRepeats ?? 100,
      };
    }

    if (isHtml && data.editor) {
      field.editor = data.editor;
    }

    Object.defineProperty(field, '_elementId', { value: newElementId, enumerable: false, writable: true, configurable: true });
    this.fields[data.name] = field;
  }

  /** Removes a field (element) by name. Takes effect on save(). */
  removeField(fieldName: string): void {
    const field = this.fields[fieldName];
    if (!field) throw new Error(`Field "${fieldName}" not found on this content type`);

    const elementId = elementIdOf(field);
    if (elementId !== undefined) {
      this._removedElementIds.add(elementId);
      this._removedElementNames.set(elementId, field.name);
    }
    delete this.fields[fieldName];
  }

  /**
   * Guards against removing or renaming elements on system content types.
   *
   * System content types (`type === 30`) may have elements added, and their
   * descriptions and maxSize changed, but removing or renaming existing elements
   * is unsafe, so it is blocked unless `canRemoveOrRenameElements` says otherwise
   * (the Section Meta Data and Extended User content types).
   *
   * Detects renames by comparing each field's current name against the name/alias
   * of its matched raw element.
   */
  private _guardSystemContentTypeElementChanges(rawElements: ApiContentTypeElement[]): void {
    if (this._rawData.type !== SYSTEM_CONTENT_TYPE || this.canRemoveOrRenameElements) return;
    const removedNames = this._collectRemovedElementNames();
    const renames = this._collectRenamedElements(rawElements);
    if (removedNames.length === 0 && renames.length === 0) return;

    if (removedNames.length > 0) {
      throw new Error(
        `Cannot remove element${removedNames.length > 1 ? 's' : ''} ${removedNames.map((n) => `"${n}"`).join(', ')} ` +
        `from content type "${this.name}" because it is a system content type. ` +
        'Removing elements from system content types is not allowed. ' +
        'You can still add elements and change their description or maxSize.',
      );
    }

    const { from, to } = renames[0];
    throw new Error(
      `Cannot rename element "${from}" to "${to}" on content type "${this.name}" because it is a system content type. ` +
      'Renaming elements on system content types is not allowed. ' +
      'You can still add elements and change their description or maxSize.',
    );
  }

  /** Returns the names of elements queued for removal, resolved from the raw data. */
  private _collectRemovedElementNames(): string[] {
    if (this._removedElementIds.size === 0) return [];
    const names: string[] = [];
    for (const el of this._rawData.contentTypeElements ?? []) {
      if (el.id !== undefined && this._removedElementIds.has(el.id)) {
        names.push(decodeHtmlEntities(el.alias || el.name));
      }
    }
    return names;
  }

  /**
   * Detects fields whose name differs from the current name/alias of their matched
   * raw element (i.e. a rename). New fields (no matching raw element) are ignored.
   */
  private _collectRenamedElements(rawElements: ApiContentTypeElement[]): Array<{ from: string; to: string }> {
    const renames: Array<{ from: string; to: string }> = [];
    for (const field of Object.values(this.fields)) {
      const elementId = elementIdOf(field);
      if (elementId === undefined) continue;
      const rawEl = rawElements.find((el) => el.id === elementId);
      if (!rawEl) continue;
      const currentName = decodeHtmlEntities(rawEl.alias || rawEl.name);
      if (currentName !== field.name) {
        renames.push({ from: currentName, to: field.name });
      }
    }
    return renames;
  }

  /**
   * Persists current property values to the server via PUT.
   *
   * By default waits until the change is readable from the server before
   * resolving (issue #37 — content type writes propagate with a short delay).
   * Pass `{ wait: false }` to resolve as soon as the PUT returns, or
   * `{ waitTimeout }` to adjust the ceiling (default 10s).
   *
   * - If the PUT fails, the stored state this object compares against is left as it was, so `save()`
   *   can be retried with the same edits.
   * - Removing or renaming an element of a system content type throws before anything is sent.
   * - A field `editor` of `null` removes the element's HTML editor configuration.
   * - Marking a field `useAsFilename` moves the filename field to it and clears the others on save.
   *   Marking more than one field besides the current filename field throws.
   * - The filename field can be moved to another field but not unmarked, as in the Terminalfour UI.
   *   Removing it makes the `Name` field the filename field unless another field is marked.
   * - After the PUT, all caches are invalidated because cached definitions and type maps are now stale.
   *   The settle wait runs after that, so it reads fresh data.
   */
  async save(options?: WaitOption): Promise<void> {
    assertRequired(this.name, 'Content type name');
    assertGroupsValid(this.primaryGroup, this.sharedGroups);
    assertFieldOptionsMatchFieldTypes(this.fields);
    const filenameField = this._filenameFieldToSave();
    await this._validationRules.assertContentType(this, Object.values(this.fields));

    const settlePredicate = this._buildSettlePredicate();

    const authLevel = String(AUTH_LEVEL_REVERSE[this.minUserLevel] ?? this._rawData.minAuthLevel ?? 2);

    let rawElements = structuredClone((this._rawData.contentTypeElements ?? []) as Array<ApiContentTypeElement>);

    this._guardSystemContentTypeElementChanges(rawElements);

    const renamedElements = this._renamedElements();
    const conditionalsWrite = await this._buildConditionalsWrite(renamedElements);
    const settleConditionals = this._buildConditionalsSettlePredicate(conditionalsWrite.raw, this._temporaryElementNames());
    const storedElementIdsBeforeSave = this._storedElementIds();
    const retiredUnconfirmedNames = this._retiredUnconfirmedElementNames();

    if (this._removedElementIds.size > 0) {
      rawElements = rawElements.filter((el) => !this._removedElementIds.has(el.id as number));
    }

    const editorFieldsToSync: Array<{ field: ContentTypeFieldDef; rawEl: ApiContentTypeElement }> = [];

    for (const field of Object.values(this.fields)) {
      const elementId = elementIdOf(field);
      const rawEl = elementId !== undefined
        ? rawElements.find((el) => (el.id as number) === elementId)
        : rawElements.find((el) => {
            const elAlias = el.alias as string | undefined;
            const elName = el.name as string;
            return elAlias === field.name || elName === field.name;
          });
      if (rawEl) {
        rawEl.alias = field.name;
        rawEl.description = field.description;
        rawEl.maxSize = field.maxSize;
        rawEl.compulsory = field.required;
        rawEl.shown = field.shown;

        if (field.config && rawEl.contentTypeElementConfiguration && field.type === 'Repeater') {
          const cfg = rawEl.contentTypeElementConfiguration as Record<string, unknown>;
          cfg.minRepeats = field.config.minRepeats;
          cfg.maxRepeats = field.config.maxRepeats;
        }

        if (field.type === 'HTML' && field.editor !== undefined) {
          if (field.editor === null) {
            delete rawEl.contentTypeElementConfiguration;
          } else {
            editorFieldsToSync.push({ field, rawEl });
          }
        }
      }
    }

    if (editorFieldsToSync.length > 0) {
      const editors = await this._httpClient.request<Array<{ id: number; name: string }>>({
        method: 'GET',
        path: '/htmlEditor',
      });
      for (const { field, rawEl } of editorFieldsToSync) {
        const match = editors.find((e) => e.name.toLowerCase() === field.editor!.toLowerCase());
        if (!match) {
          const valid = editors.map((e) => `"${e.name}"`).join(', ');
          throw new Error(`Unknown editor "${field.editor}". Valid options: ${valid}`);
        }
        rawEl.contentTypeElementConfiguration = { editorID: match.id } as unknown as ApiContentTypeElement['contentTypeElementConfiguration'];
      }
    }

    const updated = {
      ...this._rawData,
      alias: this.name,
      name: this.name,
      description: this.description,
      minAuthLevel: authLevel,
      workflow: String(this.workflow),
      enableDirectEdit: this.directEdit,
      sharedGroups: writeSharedGroups(this.sharedGroups),
      primaryGroup: writePrimaryGroup(this.primaryGroup),
      contentTypeElements: rawElements,
    } as Record<string, unknown>;
    if (this._rawData.conditionals !== undefined || conditionalsWrite.raw.length > 0) {
      updated.conditionals = conditionalsWrite.raw;
    }

    if (filenameField) {
      const elementId = elementIdOf(filenameField);
      if (elementId !== undefined) {
        updated.elementIdforFilename = elementId;
      }
      for (const f of Object.values(this.fields)) {
        f.useAsFilename = f === filenameField;
      }
    }

    await this._httpClient.request<void>({
      method: 'PUT',
      path: `/contenttype/${this.id}`,
      body: updated,
    });

    invalidateAllCaches();

    this._rawData = updated as unknown as ApiContentType;
    this._conditionalsBaseline = conditionalsWrite.baseline;
    conditionalsWrite.links.commit();
    if (!isSameList(this._conditionalList, conditionalsWrite.conditionals)) {
      this._conditionalList = conditionalsWrite.conditionals;
    }
    this._conditionalsAssigned = false;
    this._removedElementIds.forEach((id) => this._unconfirmedElementIds.delete(id));
    rawElements.forEach((el) => {
      if (el.id !== undefined && el.id < 0) this._unconfirmedElementIds.add(el.id);
    });
    this._removedElementIds.clear();
    this._removedElementNames.clear();
    const settled = await waitForContentTypeReadable(
      this._httpClient,
      this.id,
      (fresh) => settlePredicate(fresh) && settleConditionals(fresh),
      options,
    );
    if (settled) this._adoptStoredElementIds(settled, storedElementIdsBeforeSave, retiredUnconfirmedNames);
  }

  /**
   * The field to save as the filename field, or `undefined` to send the stored filename element
   * unchanged. Follows the UI's single-choice control and runs before any request:
   * - A field marked `useAsFilename` other than the stored filename field becomes the filename
   *   field, wherever it sits in field order. Marking several such fields throws. The field must
   *   already be stored.
   * - The stored filename field can't be unmarked without marking another field.
   * - When the stored filename field is removed, the `Name` field takes over.
   * - A content type with no filename field (stored as `0`) keeps none.
   */
  private _filenameFieldToSave(): ContentTypeFieldDef | undefined {
    const fields = Object.values(this.fields);
    const storedId = this._rawData.elementIdforFilename;
    const marked = markedFilenameField(fields, storedId);
    if (marked) return assertStoredFilenameField(marked);
    if (storedId === undefined) return undefined;
    const stored = fields.find((field) => elementIdOf(field) === storedId);
    if (stored) {
      throw new Error(
        `"${stored.name}" is the filename field and can't be unmarked. ` +
        'Set useAsFilename: true on another Plain Text field to move it.',
      );
    }
    const removedName = this._removedElementNames.get(storedId);
    if (removedName === undefined) return undefined;
    const nameField = this.fields[NAME_ELEMENT];
    if (nameField) return nameField;
    throw new Error(
      `Cannot remove "${removedName}": it is the filename field and this content type has no Name field to take over. ` +
      'Set useAsFilename: true on another Plain Text field in the same save.',
    );
  }

  /**
   * The names of elements removed in this save that an earlier write sent and whose stored ID was
   * never confirmed. A draft discarded before its first write was never sent, so it can't match.
   */
  private _retiredUnconfirmedElementNames(): Set<string> {
    const retired = [...this._removedElementNames].filter(([id]) => this._unconfirmedElementIds.has(id));
    return new Set(retired.map(([, name]) => name));
  }

  /** The IDs the server has stored for this content type's elements, as last read or confirmed. */
  private _storedElementIds(): Set<number> {
    const ids = (this._rawData.contentTypeElements ?? []).flatMap((el) => (el.id !== undefined && el.id > 0 ? [el.id] : []));
    return new Set(ids);
  }

  /**
   * Replaces the temporary IDs of elements added by this save with the IDs the server gave them,
   * found in the read that confirmed the write, wherever they are kept. The next save, and a
   * deletion of the same field, then refer to the stored element. Elements that can't be found
   * keep their temporary ID. So does an element whose name was also used by an element removed in
   * this save that was never confirmed: the stored element with that name could be either one.
   */
  private _adoptStoredElementIds(
    stored: ApiContentType,
    storedIdsBeforeSave: ReadonlySet<number>,
    retiredUnconfirmedNames: ReadonlySet<string>,
  ): void {
    const adopted = new Map<number, number>();
    const storedElements = (stored.contentTypeElements ?? []) as ApiContentTypeElement[];
    for (const field of Object.values(this.fields)) {
      const temporaryId = elementIdOf(field);
      if (temporaryId === undefined || temporaryId >= 0 || retiredUnconfirmedNames.has(field.name)) continue;
      const match = storedElements.find((el) => (
        el.id !== undefined && !storedIdsBeforeSave.has(el.id) && ![...adopted.values()].includes(el.id) && rawElementName(el) === field.name
      ));
      if (!match || match.id === undefined) continue;
      adopted.set(temporaryId, match.id);
      this._unconfirmedElementIds.delete(temporaryId);
      Object.defineProperty(field, '_elementId', { value: match.id, enumerable: false, writable: true, configurable: true });
    }
    if (adopted.size === 0) return;
    for (const el of (this._rawData.contentTypeElements ?? []) as ApiContentTypeElement[]) {
      const storedId = el.id === undefined ? undefined : adopted.get(el.id);
      if (storedId !== undefined) el.id = storedId;
    }
    if (this._rawData.conditionals) {
      this._rawData.conditionals = resolveTemporaryElementIds(this._rawData.conditionals, adopted);
    }
    for (const entry of this._conditionalsBaseline) {
      entry.raw = resolveTemporaryElementIds([entry.raw], adopted)[0];
    }
  }

  /** Maps the old name of each element renamed since the last read to its new name. */
  private _renamedElements(): Map<string, string> {
    const originalById = new Map((this._rawData.contentTypeElements ?? []).map((el) => [el.id, el]));
    const renames = new Map<string, string>();
    for (const field of Object.values(this.fields)) {
      const elementId = elementIdOf(field);
      const original = elementId === undefined ? undefined : originalById.get(elementId);
      if (original && rawElementName(original) !== field.name) {
        renames.set(rawElementName(original), field.name);
      }
    }
    return renames;
  }

  /** Every element ID this content type already uses, stored or temporary, so a new one can avoid them. */
  private _elementIdsInUse(): number[] {
    const stored = (this._rawData.contentTypeElements ?? []).flatMap((el) => (el.id === undefined ? [] : [el.id]));
    const added = Object.values(this.fields).flatMap((field) => {
      const elementId = elementIdOf(field);
      return elementId === undefined ? [] : [elementId];
    });
    return [...stored, ...added];
  }

  private _removedElements(): RemovedElement[] {
    return [...this._removedElementNames].map(([id, name]) => ({ id, name }));
  }

  /**
   * Builds a predicate that confirms the conditionals written by this save are readable.
   * Without it a stale read, taken right after a rules-only edit, would pass and a later
   * save would write the old rules back. Only checked when the write changes the stored
   * set and the instance returns conditionals at all.
   */
  private _buildConditionalsSettlePredicate(
    written: RawConditional[],
    temporaryElementNames: Map<number, string>,
  ): (raw: ApiContentType) => boolean {
    const previous = this._rawData.conditionals;
    const isChangingStoredSet = previous !== undefined && !rawConditionalsMatch(previous, written);
    if (!isChangingStoredSet) return () => true;
    return conditionalsAreStored(written, temporaryElementNames);
  }

  /** The names of the elements added since the last read, by the temporary ID their conditionals use. */
  private _temporaryElementNames(): Map<number, string> {
    const names = new Map<number, string>();
    for (const field of Object.values(this.fields)) {
      const elementId = elementIdOf(field);
      if (elementId !== undefined && elementId < 0) names.set(elementId, field.name);
    }
    return names;
  }

  /**
   * Builds the conditionals to send with this save. Conditionals that were read
   * and not changed are sent back exactly as read; only added or modified ones are
   * validated and resolved. Changing the set on a system content type is blocked.
   */
  private async _buildConditionalsWrite(
    renamedElements: Map<string, string>,
  ): Promise<{ raw: RawConditional[]; baseline: ConditionalsBaseline; conditionals: ContentTypeConditional[]; links: ConditionalLinks }> {
    const replacesHidden = this._replacesUnrepresentableConditionals();
    const hasHidden = this._conditionalsBaseline.some((entry) => entry.key === null);
    const isChanging = conditionalsDiffer(this.conditionals, this._conditionalsBaseline) || (replacesHidden && hasHidden);
    if (isChanging && this._rawData.type === SYSTEM_CONTENT_TYPE) {
      throw new Error(
        `Cannot change conditionals on content type "${this.name}" because it is a system content type. ` +
        'Terminalfour does not support conditional elements on system content types.',
      );
    }
    const links = new ConditionalLinks();
    const currentElementNames = new Set(Object.values(this.fields).map((field) => field.name));
    const remaining = dropRemovedElements(this.conditionals, this._conditionalsBaseline, this._removedElements(), links, currentElementNames);
    const built = await buildRawConditionals(
      remaining.conditionals,
      remaining.baseline,
      conditionalElementsOf(this.fields),
      createConditionalLookups(this._httpClient, this._language),
      { dropUnrepresentable: replacesHidden, renames: renamedElements },
      links,
    );
    return { raw: built.raw, baseline: built.baseline, conditionals: built.conditionals, links };
  }

  /**
   * True when the caller replaced the whole set, by assigning an array or by removing every
   * rule they could see. A replacement also replaces the rules the SDK can't represent.
   * Editing the list in place, or leaving it alone, carries those rules through.
   */
  private _replacesUnrepresentableConditionals(): boolean {
    assertConditionalsList(this.conditionals);
    if (this._conditionalsAssigned) return true;
    return this.conditionals.length === 0 && conditionalsDiffer(this.conditionals, this._conditionalsBaseline);
  }

  /**
   * Builds a predicate that confirms this save's changes are readable from the server. It
   * checks elements by identity, not by name alone, so a name that is reused still settles:
   * an added element is a new element (an ID that wasn't there) with that name, a renamed
   * element is the same ID under its new name, and a removed element is its ID gone. Must be
   * called before `_rawData` is overwritten. Property-only changes (description, maxSize, etc.)
   * have no element signal, so a single successful read confirms the write landed.
   */
  private _buildSettlePredicate(): (raw: ApiContentType) => boolean {
    const originalElements = (this._rawData.contentTypeElements ?? []) as ApiContentTypeElement[];
    const originalById = new Map<number, ApiContentTypeElement>();
    for (const el of originalElements) {
      if (el.id !== undefined) originalById.set(el.id, el);
    }

    const addedNames: string[] = [];
    const renamedElements: Array<{ id: number; name: string }> = [];
    for (const field of Object.values(this.fields)) {
      const elementId = elementIdOf(field);
      if (elementId === undefined || elementId < 0 || !originalById.has(elementId)) {
        addedNames.push(field.name);
      } else if (rawElementName(originalById.get(elementId)!) !== field.name) {
        renamedElements.push({ id: elementId, name: field.name });
      }
    }
    const removedIds = [...this._removedElementIds].filter((id) => originalById.has(id));
    const storedIds = new Set([...originalById.keys()].filter((id) => id > 0));

    return (raw: ApiContentType): boolean => {
      const stored = (raw.contentTypeElements ?? []) as ApiContentTypeElement[];
      const storedById = new Map(stored.map((el) => [el.id, el]));
      const hasNewElementNamed = (name: string) => stored.some((el) => !storedIds.has(el.id as number) && rawElementName(el) === name);
      const isRenamed = ({ id, name }: { id: number; name: string }) => {
        const el = storedById.get(id);
        return el !== undefined && rawElementName(el) === name;
      };
      return addedNames.every(hasNewElementNamed)
        && renamedElements.every(isRenamed)
        && removedIds.every((id) => !storedById.has(id));
    };
  }
}

/**
 * Resource for content type operations.
 * Provides listing and retrieval of content type definitions.
 */
export class ContentTypeResource {
  private readonly sectionMetaTypeIdCache = new TtlValue<Promise<number | null>>();
  private readonly extendedUserTypeIdCache = new TtlValue<Promise<number | null>>();
  private readonly httpClient: HttpClient;
  private readonly defaultLanguage: string;
  private readonly validationRules: ValidationRules;
  private typeMapPromise: Promise<Map<number, string>> | null = null;
  private typeMapExpiresAt = 0;
  private typeMapEpoch = -1;
  private editorMapPromise: Promise<Map<number, string>> | null = null;
  private editorMapExpiresAt = 0;
  private editorMapEpoch = -1;
  private readonly layoutLookups: LayoutLookups;
  private existingNamesPromise: Promise<string[]> | null = null;
  private existingNamesExpiresAt = 0;
  private existingNamesEpoch = -1;

  constructor(httpClient: HttpClient, defaultLanguage = 'en') {
    this.httpClient = httpClient;
    this.defaultLanguage = defaultLanguage;
    this.validationRules = new ValidationRules(httpClient);
    this.layoutLookups = new LayoutLookups(httpClient, CONTENT_LAYOUT_PROCESSOR_TYPE, CONTENT_PROCESSOR_NAMES);
  }

  /** Fetches and caches element type ID → name map from GET /type/ */
  private getTypeMap(): Promise<Map<number, string>> {
    if (!this.typeMapPromise || Date.now() > this.typeMapExpiresAt || this.typeMapEpoch < getCacheEpoch()) {
      this.typeMapExpiresAt = Date.now() + DEFAULT_CACHE_TTL;
      this.typeMapEpoch = getCacheEpoch();
      this.typeMapPromise = this.httpClient.request<Array<{ id: number; name: string }>>({
        method: 'GET',
        path: '/type/',
      }).then((types) => new Map(types.map((t) => [t.id, t.name])));
    }
    return this.typeMapPromise;
  }

  /** Fetches and caches HTML editor ID → name map from GET /htmlEditor */
  private getEditorMap(): Promise<Map<number, string>> {
    if (!this.editorMapPromise || Date.now() > this.editorMapExpiresAt || this.editorMapEpoch < getCacheEpoch()) {
      this.editorMapExpiresAt = Date.now() + DEFAULT_CACHE_TTL;
      this.editorMapEpoch = getCacheEpoch();
      this.editorMapPromise = this.httpClient.request<Array<{ id: number; name: string }>>({
        method: 'GET',
        path: '/htmlEditor',
      }).then(
        (editors) => new Map(editors.map((e) => [e.id, e.name])),
        () => new Map<number, string>(),
      );
    }
    return this.editorMapPromise;
  }

  /**
   * Fetches and caches the decoded names of all existing content types, used by
   * `create()` to auto-suffix a colliding name (issue #52).
   *
   * Caching matters because `GET /contenttype?excludeElements=true` returns every
   * content type on the instance, so an uncached fetch on every `create()` could
   * be heavy. It is safe because the cache is gated on the global cache epoch
   * (the same TTL + epoch idiom as `getTypeMap`/`getEditorMap`): a successful
   * `create()` calls `invalidateAllCaches()`, bumping the epoch, so the very next
   * create refetches and sees the name just created — two creates in a row can't
   * race into a stale suffix.
   *
   * Unlike `getEditorMap`, a fetch failure is **not** swallowed: if existing
   * names can't be read, uniqueness can't be guaranteed, so the rejection
   * propagates (per DECISIONS #123). The in-flight promise is cleared on
   * rejection so a transient failure doesn't poison the cache for the TTL window.
   */
  private getExistingNames(): Promise<string[]> {
    if (!this.existingNamesPromise || Date.now() > this.existingNamesExpiresAt || this.existingNamesEpoch < getCacheEpoch()) {
      this.existingNamesExpiresAt = Date.now() + DEFAULT_CACHE_TTL;
      this.existingNamesEpoch = getCacheEpoch();
      this.existingNamesPromise = this.httpClient.request<ApiContentType[]>({
        method: 'GET',
        path: '/contenttype?excludeElements=true',
      })
        .then((types) => types.map((ct) => decodeHtmlEntities(ct.alias || ct.name)))
        .catch((error) => {
          this.existingNamesPromise = null;
          throw error;
        });
    }
    return this.existingNamesPromise;
  }

  /**
   * Returns `name` suffixed with ` (n)` when it collides with an existing content type.
   *
   * Runs after all other create() input has been validated, immediately before the
   * POST, so invalid input never triggers the names lookup. The names fetch is
   * intentionally not error-swallowed: if names can't be read, uniqueness can't be
   * guaranteed. The suffixed name's length is re-validated only when suffixing
   * changed the name.
   */
  private async resolveUniqueName(name: string): Promise<string> {
    const existingNames = await this.getExistingNames();
    const uniqueName = suffixNameForUniqueness(name, existingNames);
    if (uniqueName !== name.trim()) {
      await this.validationRules.assertContentTypeName(uniqueName);
    }
    return uniqueName;
  }

  /** Resolves listName for all fields that have a non-zero listId. */
  private async resolveListNames(contentTypes: ContentTypeData[]): Promise<void> {
    const listIds = new Set<number>();
    for (const ct of contentTypes) {
      for (const f of Object.values(ct.fields)) {
        if (f.listId) listIds.add(f.listId);
      }
    }
    if (listIds.size === 0) return;

    const listNameMap = new Map<number, string>();
    await Promise.all(
      Array.from(listIds).map(async (id) => {
        try {
          const list = await this.httpClient.request<{ id: number; name?: string }>({
            method: 'GET',
            path: `/list/${id}/en?override=false`,
          });
          listNameMap.set(id, list.name ?? '');
        } catch (error) {
          debugWarn(`Failed to resolve list name for listId ${id}`, error);
        }
      }),
    );

    for (const ct of contentTypes) {
      for (const f of Object.values(ct.fields)) {
        if (f.listId) {
          f.listName = listNameMap.get(f.listId) ?? '';
        }
      }
    }
  }

  /**
   * Lists all content types as summaries, without element definitions.
   * Use `get(id)` for a content type's fields or to edit it.
   */
  async list(): Promise<ContentTypeSummary[]> {
    const raw = await this.httpClient.request<ApiContentType[]>({ method: 'GET', path: '/contenttype?excludeElements=true' });
    return raw.map(mapContentTypeSummary);
  }

  /**
   * Retrieves a single content type definition by ID.
   */
  async get(id: number): Promise<ContentType> {
    const [raw, typeMap, editorMap] = await Promise.all([
      this.httpClient.request<ApiContentType>({ method: 'GET', path: `/contenttype/${id}` }),
      this.getTypeMap(),
      this.getEditorMap(),
    ]);
    return this.buildContentType(raw, typeMap, editorMap);
  }

  /**
   * Builds a `ContentType` from a raw definition, resolving list names and reading
   * its conditionals into friendly names.
   */
  private async buildContentType(
    raw: ApiContentType,
    typeMap: Map<number, string>,
    editorMap: Map<number, string>,
  ): Promise<ContentType> {
    const result = mapContentType(raw, typeMap, editorMap);
    await this.resolveListNames([result.data]);
    const { conditionals, baseline } = await readConditionals(
      raw.conditionals,
      conditionalElementsOf(result.data.fields),
      createConditionalLookups(this.httpClient, this.defaultLanguage),
    );
    result.data.conditionals = conditionals;
    const data = result.data.isSystem
      ? { ...result.data, canRemoveOrRenameElements: await this.isExemptSystemType(raw.id) }
      : result.data;
    return new ContentType(data, this.httpClient, result.rawData, this.validationRules, this.layoutLookups, baseline, this.defaultLanguage);
  }

  /**
   * Whether a system content type allows removing and renaming elements: true only for
   * the Section Meta Data and Extended User content types. The two are looked up and
   * cached separately, so a failed lookup only loses its own exemption.
   */
  private async isExemptSystemType(contentTypeId: number): Promise<boolean> {
    const exemptIds = await Promise.all([
      this.exemptTypeIdOrNull(this.sectionMetaTypeIdCache, () => this.readSectionMetaTypeId(), 'Section Meta Data'),
      this.exemptTypeIdOrNull(this.extendedUserTypeIdCache, () => this.readExtendedUserTypeId(), 'Extended User'),
    ]);
    return exemptIds.includes(contentTypeId);
  }

  /**
   * Reads one exempt content type ID through its cache. A failed lookup reads as `null`
   * with a debug warning, so that type stays blocked, and is not cached, so the next
   * `get()` reads it again.
   */
  private async exemptTypeIdOrNull(
    cache: TtlValue<Promise<number | null>>,
    load: () => Promise<number | null>,
    label: string,
  ): Promise<number | null> {
    try {
      return await cachedLookup(cache, load);
    } catch (error) {
      debugWarn(`Failed to resolve the ${label} content type ID`, error);
      return null;
    }
  }

  /** Reads the Section Meta Data content type ID, or `null` when none is configured. */
  private async readSectionMetaTypeId(): Promise<number | null> {
    const config = await this.httpClient.request<{ name: string; type: string; value: string }>({
      method: 'GET',
      path: '/config/hierarchy.metaDataContentType',
    });
    const id = parseInt(config.value, 10);
    return id > 0 ? id : null;
  }

  /** Reads the Extended User content type ID, or `null` when none is configured. */
  private async readExtendedUserTypeId(): Promise<number | null> {
    const credentials = await this.httpClient.request<{ userExtensibleObjectID?: number | null }>({
      method: 'GET',
      path: '/userSearch/credentials',
    });
    const id = credentials.userExtensibleObjectID;
    return typeof id === 'number' && id > 0 ? id : null;
  }

  /**
   * Updates a content type's properties (immutable pattern).
   * Fetches existing, merges changes, PUTs full body.
   *
   * In `updateFields`, a rename (`newName`) is applied after the other changes, and the returned
   * content type's `fields` are keyed by the new name. Renaming an element of a system content type
   * throws, as it does with `save()`.
   */
  async update(id: number, data: UpdateContentTypeData, options?: WaitOption): Promise<ContentType> {
    assertUpdateOptionsKnown(data);
    const ct = await this.get(id);
    if (data.name !== undefined) ct.name = data.name;
    if (data.description !== undefined) ct.description = data.description;
    if (data.minUserLevel !== undefined) ct.minUserLevel = data.minUserLevel;
    if (data.workflow !== undefined) ct.workflow = data.workflow;
    if (data.directEdit !== undefined) ct.directEdit = data.directEdit;
    if (data.sharedGroups !== undefined) ct.sharedGroups = data.sharedGroups;
    if (data.primaryGroup !== undefined) ct.primaryGroup = data.primaryGroup;
    if (data.conditionals !== undefined) ct.conditionals = data.conditionals;
    if (data.updateFields) {
      for (const change of data.updateFields) {
        const field = ct.fields[change.name];
        if (!field) {
          throw new Error(`Cannot update field "${change.name}" because it does not exist on content type "${ct.name}".`);
        }
        applyFieldChange(field, change);
        if (change.newName !== undefined && change.newName !== change.name) {
          field.name = change.newName;
          ct.fields[change.newName] = field;
          delete ct.fields[change.name];
        }
      }
    }
    if (data.removeFields) {
      for (const fieldName of data.removeFields) {
        ct.removeField(fieldName);
      }
    }
    if (data.addFields) {
      for (const field of data.addFields) {
        await ct.addField(field);
      }
    }
    await ct.save(options);
    return ct;
  }

  /**
   * Deletes a content type by ID.
   *
   * System content types (`type === 30`) are managed by T4 and back core
   * features; deleting one can break the instance, so this is blocked with a
   * clear error. There is no override.
   *
   * After the delete, all caches are invalidated so stale definitions and templates aren't served.
   */
  async delete(id: number): Promise<void> {
    const raw = await this.httpClient.request<ApiContentType>({
      method: 'GET',
      path: `/contenttype/${id}`,
    });

    if (raw.type === SYSTEM_CONTENT_TYPE) {
      const name = decodeHtmlEntities(raw.alias || raw.name);
      throw new Error(
        `Cannot delete content type "${name}" (${id}) because it is a system content type. ` +
        'Deleting system content types is not allowed.',
      );
    }

    await this.httpClient.request<void>({
      method: 'DELETE',
      path: `/contenttype/${id}`,
    });

    invalidateAllCaches();
  }

  /**
   * Creates a new content type.
   *
   * Matches the T4 UI: a name that collides with an existing content type is
   * auto-suffixed with ` (n)` before sending. Existing names are decoded so the
   * comparison is against friendly names, as the UI shows them, and come from
   * the cached `getExistingNames()` so create does not issue a heavy list request
   * every time. The raw name is length-validated first, so an over-length name
   * fails before any list request (suffixing only lengthens a name). The
   * suffixed name is validated again via
   * `ValidationRules.assertContentTypeName`. The existing-names fetch is not
   * error-swallowed: if names cannot be read, uniqueness cannot be guaranteed.
   *
   * - A `Name` element is always added as the first element. It is used as the
   *   filename unless another element sets `useAsFilename`.
   * - All caches are invalidated after the POST, because a new content type may affect cached lookups.
   * - Without conditionals, it waits until the new content type and the given element names are
   *   readable from the server before resolving.
   */
  async create(data: {
    name: string;
    description?: string;
    elements: Array<{
      name: string;
      description?: string;
      type: string;
      maxSize?: number;
      required?: boolean;
      shown?: boolean;
      useAsFilename?: boolean;
      /** List ID — required for list-based element types (Select Box, Radio Button, Checkbox, etc.) */
      listId?: number;
      /** HTML editor name — only valid for HTML elements. */
      editor?: string;
      /** Repeater configuration — required when type is 'Repeater' */
      repeater?: RepeaterConfig;
    }>;
    minUserLevel?: string;
    workflow?: number;
    directEdit?: boolean;
    sharedGroups?: number[];
    primaryGroup?: number;
    /** Conditional element rules. They refer to the elements in this call by name, and to `Name`. */
    conditionals?: ContentTypeConditional[];
  }, options?: WaitOption): Promise<ContentType> {
    if (!data.name?.trim()) {
      throw new Error('Content type name is required');
    }
    if (!data.elements?.length) {
      throw new Error('Content type must have at least one element');
    }
    assertGroupsValid(data.primaryGroup ?? 0, data.sharedGroups);

    const filenameElements = data.elements.filter((el) => el.useAsFilename);
    if (filenameElements.length > 1) {
      throw new Error('Only one element can be used as filename');
    }
    if (filenameElements.length === 1 && filenameElements[0].type.toLowerCase() !== 'plain text') {
      throw new Error(`Only Plain Text elements can be used as filename. "${filenameElements[0].name}" is type "${filenameElements[0].type}"`);
    }

    await this.validationRules.assertContentType(data, data.elements);

    const typeMap = await this.getTypeMap();
    const reverseTypeMap = new Map(Array.from(typeMap.entries()).map(([id, name]) => [name.toLowerCase(), id]));

    const rawTypes = await this.httpClient.request<Array<{ id: number; name: string; listType: boolean }>>({
      method: 'GET',
      path: '/type/',
    });
    const listTypeNames = new Set(rawTypes.filter((t) => t.listType).map((t) => t.name.toLowerCase()));

    const plainTextId = reverseTypeMap.get('plain text') ?? 1;

    const contentTypeElements: Array<Record<string, unknown>> = [
      {
        id: 1,
        name: 'Name',
        description: '',
        maxSize: 80,
        compulsory: true,
        type: plainTextId,
        listId: '',
        alias: 'Name',
        shown: true,
        sequence: 1,
      },
    ];

    const conditionalElements: ConditionalElement[] = [{ id: 1, name: 'Name', type: 'Plain Text', listId: 0 }];

    let elementIdForFilename = 1;
    let editorMapForCreate: Map<string, { id: number; name: string }> | null = null;
    const repeaterLayoutChecks: RepeaterLayoutCheck[] = [];

    for (let i = 0; i < data.elements.length; i++) {
      const el = data.elements[i];
      const typeId = reverseTypeMap.get(el.type.toLowerCase());
      if (typeId === undefined) {
        const valid = Array.from(typeMap.values()).join(', ');
        throw new Error(`Unknown element type "${el.type}". Valid options: ${valid}`);
      }

      if (listTypeNames.has(el.type.toLowerCase()) && !el.listId) {
        throw new Error(`Element "${el.name}" is type "${el.type}" which requires a listId`);
      }

      const isRepeater = el.type.toLowerCase() === 'repeater';
      if (isRepeater && !el.repeater) {
        throw new Error(`Element "${el.name}" is type "Repeater" which requires a repeater configuration (contentTypeId)`);
      }
      if (!isRepeater && el.repeater) {
        throw new Error(`Element "${el.name}" is type "${el.type}" — repeater configuration is only valid for Repeater elements`);
      }
      if (isRepeater && el.repeater) {
        assertRepeaterLayoutProvided('Element', el.name, el.repeater);
        repeaterLayoutChecks.push({ fieldName: el.name, repeater: el.repeater });
      }

      const isHtml = el.type.toLowerCase() === 'html';
      if (el.editor !== undefined && !isHtml) {
        throw new Error(`Element "${el.name}" is type "${el.type}" — editor is only valid for HTML elements`);
      }

      const elId = createTemporaryId(conditionalElements.map((element) => element.id));

      const elDef: Record<string, unknown> = {
        id: elId,
        name: el.name,
        description: el.description ?? '',
        maxSize: String(el.maxSize ?? defaultMaxSizeForType(typeId)),
        compulsory: el.required ?? false,
        type: String(typeId),
        listId: el.listId ? String(el.listId) : '',
        shown: el.shown ?? true,
        sequence: i + 2,
      };

      if (isRepeater && el.repeater) {
        const maxRepeats = el.repeater.maxRepeats ?? 100;
        elDef.contentTypeElementConfiguration = {
          contentTypeId: el.repeater.contentTypeId,
          layout: el.repeater.layout,
          minRepeats: el.repeater.minRepeats ?? 0,
          maxRepeats: maxRepeats,
          maxRepeatsLimit: maxRepeats,
        };
      }

      if (isHtml && el.editor) {
        if (!editorMapForCreate) {
          const editors = await this.httpClient.request<Array<{ id: number; name: string }>>({
            method: 'GET',
            path: '/htmlEditor',
          });
          editorMapForCreate = new Map(editors.map((e) => [e.name.toLowerCase(), e]));
        }
        const match = editorMapForCreate.get(el.editor.toLowerCase());
        if (!match) {
          const valid = Array.from(editorMapForCreate.values()).map((e) => `"${e.name}"`).join(', ');
          throw new Error(`Unknown editor "${el.editor}". Valid options: ${valid}`);
        }
        elDef.contentTypeElementConfiguration = { editorID: match.id };
      }

      contentTypeElements.push(elDef);
      conditionalElements.push({ id: elId, name: el.name, type: typeMap.get(typeId) ?? el.type, listId: el.listId ?? 0 });

      if (el.useAsFilename) {
        elementIdForFilename = elId;
      }
    }

    await assertRepeaterLayoutsExist(this.httpClient, repeaterLayoutChecks);
    const { raw: conditionals } = await buildRawConditionals(
      data.conditionals ?? [],
      [],
      conditionalElements,
      createConditionalLookups(this.httpClient, this.defaultLanguage),
    );
    const temporaryNames = new Map(conditionalElements.filter((element) => element.id < 0).map((element) => [element.id, element.name]));
    const uniqueName = await this.resolveUniqueName(data.name);

    const raw = await this.httpClient.request<ApiContentType>({
      method: 'POST',
      path: '/contenttype',
      body: {
        name: uniqueName,
        description: data.description ?? '',
        type: 10,
        editable: true,
        fullAccess: true,
        enableDirectEdit: data.directEdit ?? true,
        minAuthLevel: String(AUTH_LEVEL_REVERSE[data.minUserLevel ?? 'contributor'] ?? 2),
        workflow: data.workflow !== undefined ? String(data.workflow) : '',
        warningMessage: '',
        elementIdforFilename: elementIdForFilename,
        conditionals,
        sharedGroups: writeSharedGroups(data.sharedGroups),
        primaryGroup: writePrimaryGroup(data.primaryGroup ?? 0),
        contentTypeElements,
      },
    });

    invalidateAllCaches();

    const expectedNames = data.elements.map((el) => el.name);
    const editorMap = await this.getEditorMap();
    if (conditionals.length > 0) {
      const createdRaw = await this.readCreatedWithConditionals(raw.id, uniqueName, expectedNames, conditionals, temporaryNames, options);
      return this.buildContentType(createdRaw, typeMap, editorMap);
    }
    await waitForContentTypeReadable(
      this.httpClient,
      raw.id,
      (fresh) => expectedNames.every((name) => rawHasElement(fresh, name)),
      options,
    );
    return this.buildContentType(raw, typeMap, editorMap);
  }

  /**
   * Reads a content type back after creating it with conditionals. The create response keeps
   * the temporary element IDs in its conditionals, so they are read from a fresh read, which
   * the server can answer with a 404 for a moment after the create. That read is therefore
   * retried for `waitTimeout` even when `wait` is false. If it never succeeds the error says
   * the content type exists, so a retry doesn't create a second one.
   */
  private async readCreatedWithConditionals(
    id: number,
    name: string,
    expectedNames: string[],
    written: RawConditional[],
    temporaryNames: Map<number, string>,
    options?: WaitOption,
  ): Promise<ApiContentType> {
    const timeout = options?.waitTimeout ?? DEFAULT_WRITE_WAIT_TIMEOUT;
    const isStored = conditionalsAreStored(written, temporaryNames);
    const created = await pollContentType(
      this.httpClient,
      id,
      (fresh) => expectedNames.every((expected) => rawHasElement(fresh, expected)) && isStored(fresh),
      timeout,
    );
    if (!created) {
      throw new Error(
        `Created content type "${name}" (id ${id}) but could not read it back within ${timeout}ms. ` +
        `It exists, so do not create it again. Fetch it with contentTypes.get(${id}) once it is readable.`,
      );
    }
    return created;
  }
}
