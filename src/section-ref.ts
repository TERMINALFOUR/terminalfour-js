import { HttpClient } from './http-client.js';
import {
  LanguageOption,
  SectionChannel,
  Owner,
  AddSectionData,
  ApiSectionDTO,
} from './types.js';
import { resolveLanguage, mapSectionTreeNode, ApiSectionTreeNode, flattenGroups, STATUS_CODES, AUTH_LEVEL_MAP, debugWarn, DEFAULT_CACHE_TTL, getCacheEpoch, assertRequired, assertNotEmptyIfPresent, assertSectionNotMirrored, assertSectionNotMirroredCached, cacheSectionMirrorStatus, parseDuplicatedSectionId, TtlValue, ValidationRuleSet, extractMaxLength, assertMaxLength, assertKnownKeys, declareUpdateOptions, isOlderThanEntry } from './utils.js';
import { ContentResource } from './resources/content-resource.js';
import { toSectionWriteBody, ownContentTypeScopes, SectionContentTypeScope } from './section-write-body.js';
import { SectionItem } from './models/section-item.js';
import { resolveMetaDataTypeId, resolveMetaDataTypeIdForRead } from './section-meta-data-type.js';
import { SubsectionList } from './models/subsection-list.js';
import { MediaCreateFn } from './element-resolver.js';
import { ContentCache } from './content-cache.js';

/** Options for {@link SectionRef.duplicate}. */
export interface DuplicateOptions extends LanguageOption {
  /** How content is handled: `'ignore'` (default, structure only), `'duplicate'` (copy content), or `'mirror'` (mirror content). */
  content?: 'ignore' | 'duplicate' | 'mirror';
  /** Copy page layout usage. Defaults to `true`. */
  copyPageLayouts?: boolean;
  /** Copy user access rights. Defaults to `true`. */
  copyUserAccess?: boolean;
  /** Copy content type access rights. Defaults to `true`. */
  copyContentTypeAccess?: boolean;
  /** Keep section/content link targets pointing at the originals rather than the duplicated copies. Defaults to `false`. */
  retainLinkTargets?: boolean;
  /**
   * Total timeout in milliseconds for the duplicate request. Large branches can
   * keep the server busy for minutes with silent phases, so this defaults to
   * `600000` (10 minutes). Raise it for very large branches, or lower it to
   * fail faster.
   */
  timeoutMs?: number;
}

/** Default total timeout for a section duplicate request (10 minutes). */
const DEFAULT_DUPLICATE_TIMEOUT_MS = 10 * 60 * 1000;

/** A node in the section hierarchy tree */
export interface SectionTreeNode {
  id: number;
  name: string;
  status?: string;
  /** `true` when the section is shown in navigation. Same meaning as `SectionItem.show`. */
  show?: boolean;
  /** `true` when the section is a link. */
  link?: boolean;
  /** Mirror role: `'none'` (not a mirror), `'source'` (source of mirrors) or `'mirror'`. */
  mirrorType?: SectionMirrorType;
  /** `true` when the section is archived. Same meaning as `SectionItem.archive`. */
  archive?: boolean;
  children?: SectionTreeNode[];
}
/** Mirror role of a section in the tree. */
export type SectionMirrorType = 'none' | 'source' | 'mirror';

/** Raw owner response from the API */
interface OwnerDTO {
  id: number;
  type: string;
}

/** User details from GET /user/{id}. The level is `userLevel`; only group member lists call it `authLevel`. */
interface UserDTO {
  id: number;
  username: string;
  firstName: string;
  lastName: string;
  emailAddress: string;
  userLevel: number;
}
/** Response of GET /user/{id}: the user, or `{ errorText }` (status 200) when no such user exists. */
type UserLookupResponse = Partial<UserDTO> & { errorText?: string };
/** The owner type sent when setting a section owner. A section owner is always a user. */
const SECTION_OWNER_TYPE = 'USER';
/** The owner ID that means a section has no owner. */
const NO_OWNER_ID = 0;
/**
 * Throws unless `userId` is a positive integer. The API accepts other values
 * without an error: it stores 0 as no owner and a negative ID as a group owner.
 */
function assertValidOwnerId(userId: number): void {
  if (!Number.isInteger(userId) || userId <= 0) {
    throw new Error(`Owner must be a positive user ID, or null to clear it (received ${userId}).`);
  }
}

/** Meta tag definition from GET /meta */
interface MetaTagDefinition {
  id: number;
  name: string;
}

/** Per-client cache for meta tag definitions, keyed by HttpClient instance */
const metaTagCacheMap = new WeakMap<HttpClient, { data: MetaTagDefinition[]; expiresAt: number; epoch: number }>();


/**
 * Maps an SDK-facing section field name to the API field key used in the
 * `GET /validationrule/section` rule set, so {@link extractMaxLength} looks up
 * the right limit. The API keys are hyphenated and differ from the SDK's
 * camelCase property names.
 */
const SECTION_FIELD_TO_RULE_KEY = {
  name: 'name',
  filename: 'file-name',
  outputUri: 'output-uri',
  seo: 'seo',
} as const;

/** Human-readable labels used in the over-length error for each section field. */
const SECTION_FIELD_LABELS = {
  name: 'Section name',
  filename: 'Section filename',
  outputUri: 'Section output URI',
  seo: 'Section SEO keyphrases',
} as const;

/**
 * Fetches and caches the T4 length-validation rules for sections.
 *
 * T4 limits the length of a section's name, filename, output URI, and SEO
 * keyphrases, and an over-length value can leave a section in a persistently
 * broken state — you cannot add content to it, and reading it back through the
 * SDK throws (issue #49). This is the same class of bug as the content type
 * length validation (#35) and shares its rule-set shape, but the severity is
 * higher, so the SDK validates up front rather than letting the write through.
 *
 * The limits come from `GET /validationrule/section`; they are instance-wide and
 * effectively static, so the response is cached in a `TtlValue` (the same TTL +
 * global cache-epoch mechanism as every other SDK cache, so `clearCache()`
 * invalidates it). One instance is shared across every {@link SectionRef} and
 * {@link SectionItem} using the same `HttpClient` (see
 * {@link getSectionValidationRules}), so the lookup happens once rather than per
 * operation.
 *
 * A fetch failure or unexpected shape resolves to an empty rule set: validation
 * is skipped and the write proceeds, so a transient lookup failure never blocks
 * a legitimate change — the server remains the backstop.
 */
export class SectionValidationRules {
  private readonly httpClient: HttpClient;
  private readonly cache = new TtlValue<ValidationRuleSet>();
  private pending: { promise: Promise<ValidationRuleSet>; epoch: number } | null = null;
  constructor(httpClient: HttpClient) {
    this.httpClient = httpClient;
  }

  /**
   * Returns the cached rule set, or fetches it once (deduping concurrent calls
   * via the in-flight promise). A request started before `clearCache()` is not
   * shared with callers that start after it. On any error the result is an empty
   * rule set so callers skip validation rather than block the write.
   */
  section(): Promise<ValidationRuleSet> {
    const cached = this.cache.get();
    if (cached) return Promise.resolve(cached);
    const requestEpoch = getCacheEpoch();
    if (this.pending?.epoch === requestEpoch) return this.pending.promise;
    const promise: Promise<ValidationRuleSet> = this.httpClient
      .request<ValidationRuleSet>({ method: 'GET', path: '/validationrule/section' })
      .then((rules) => {
        const value = rules && typeof rules === 'object' ? rules : {};
        this.cache.set(value, requestEpoch);
        this.releasePending(promise);
        return value;
      })
      .catch((error) => {
        debugWarn('Failed to fetch validation rules from /validationrule/section; skipping length validation', error);
        this.releasePending(promise);
        return {} as ValidationRuleSet;
      });
    this.pending = { promise, epoch: requestEpoch };
    return promise;
  }

  /** Forgets the in-flight request once it settles, unless a newer one has replaced it. */
  private releasePending(promise: Promise<ValidationRuleSet>): void {
    if (this.pending?.promise === promise) this.pending = null;
  }
}

/** Per-client cache of section validation rules, keyed by HttpClient instance. */
const sectionValidationRulesMap = new WeakMap<HttpClient, SectionValidationRules>();

/**
 * Returns the {@link SectionValidationRules} shared across all section
 * operations on a given `HttpClient`, creating it on first use. Sharing by
 * client keeps the `GET /validationrule/section` lookup global rather than
 * per-`SectionRef`, since each `t4.section(id)` call creates a fresh reference.
 */
export function getSectionValidationRules(httpClient: HttpClient): SectionValidationRules {
  let rules = sectionValidationRulesMap.get(httpClient);
  if (!rules) {
    rules = new SectionValidationRules(httpClient);
    sectionValidationRulesMap.set(httpClient, rules);
  }
  return rules;
}

/** The settable section fields that carry a length limit. */
type SectionLengthField = keyof typeof SECTION_FIELD_TO_RULE_KEY;

/**
 * Validates the length of one or more section fields against the T4 limits from
 * `GET /validationrule/section`, throwing a clear error before any write when a
 * value exceeds its limit. Only the fields present in `values` are checked, so a
 * caller can validate just the fields it is about to change. Fetches the rule
 * set once (cached per client); a missing limit for a field means "do not
 * validate" and is silently skipped.
 */
export async function validateSectionFieldLengths(
  httpClient: HttpClient,
  values: Partial<Record<SectionLengthField, string | null | undefined>>,
): Promise<void> {
  const rules = await getSectionValidationRules(httpClient).section();
  for (const field of Object.keys(values) as SectionLengthField[]) {
    const max = extractMaxLength(rules, SECTION_FIELD_TO_RULE_KEY[field]);
    assertMaxLength(values[field], max, SECTION_FIELD_LABELS[field]);
  }
}

/**
 * Strips the internal `Name` element from resolved metadata content fields.
 * The Section Meta Data content type always has a Name element that mirrors the
 * section name, but it isn't a user-facing custom field — `section.name` already
 * exposes it. Returns `null` when the input is `null`.
 */
function stripNameField(fields: Record<string, unknown> | null): Record<string, unknown> | null {
  if (fields === null) return null;
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (key.toLowerCase() === 'name') continue;
    result[key] = value;
  }
  return result;
}

/**
 * A section reference scoped to a specific section ID.
 * Provides content operations, section metadata, hierarchy navigation,
 * child section creation, and deletion — all from a single entry point.
 */
/** Options accepted by `section(id).update()`. */
export interface UpdateSectionData {
  name?: string;
  show?: boolean;
  status?: 'approved' | 'pending' | 'inactive';
  /** Output URI of the section (the `output-uri` the API stores). */
  outputUri?: string;
  /** Output filename of the section (the `file-name` the API stores). */
  filename?: string;
  archive?: boolean;
  /** Only the custom fields passed are changed; the others keep their values. */
  customFields?: Record<string, unknown>;
}

export const SECTION_UPDATE_OPTIONS = declareUpdateOptions<UpdateSectionData>({
  name: true, show: true, status: true, outputUri: true, filename: true, archive: true, customFields: true,
});

/**
 * Applies the options of `section.update()` onto a loaded section. `undefined`
 * options are left alone so the stored values are kept.
 */
function applySectionUpdate(section: SectionItem, data: UpdateSectionData): void {
  if (data.name !== undefined) section.name = data.name;
  if (data.show !== undefined) section.show = data.show;
  if (data.status !== undefined) section.status = data.status;
  if (data.outputUri !== undefined) section.outputUri = data.outputUri;
  if (data.filename !== undefined) section.filename = data.filename;
  if (data.archive !== undefined) section.archive = data.archive;
  if (data.customFields !== undefined) section.customFields = { ...data.customFields };
}

/** A content type enabled in a section, as returned by `section(id).contentTypes()`. */
export interface SectionContentType {
  id: number;
  name: string;
  description: string;
  scope: 'branch' | 'section';
  /** `true` when the type comes from an ancestor section, `false` when it is set on this section. */
  inherited: boolean;
}

/** Throws when any of `ids` is a content type the section inherits rather than sets itself. */
function assertNoInheritedContentTypes(sectionId: number, scopes: SectionContentTypeScope[], ids: number[]): void {
  const requested = new Set(ids);
  const inheritedIds = scopes.filter((s) => s.inherited && requested.has(s.id)).map((s) => s.id);
  if (inheritedIds.length === 0) return;
  const single = inheritedIds.length === 1;
  throw new Error(
    `Content type${single ? '' : 's'} ${inheritedIds.join(', ')} ${single ? 'is' : 'are'} inherited from a parent of section ${sectionId}. ` +
    `Remove ${single ? 'it' : 'them'} from the section ${single ? 'it is' : 'they are'} inherited from.`,
  );
}

export class SectionRef {
  readonly content: ContentResource;

  private readonly httpClient: HttpClient;
  private readonly sectionId: number;
  private readonly defaultLanguage: string;
  private readonly mediaCreateFn: MediaCreateFn | null;
  private readonly cache: ContentCache | undefined;

  constructor(httpClient: HttpClient, sectionId: number, defaultLanguage: string, mediaCreateFn?: MediaCreateFn | null, cache?: ContentCache) {
    this.httpClient = httpClient;
    this.sectionId = sectionId;
    this.defaultLanguage = defaultLanguage;
    this.mediaCreateFn = mediaCreateFn ?? null;
    this.cache = cache;

    this.content = new ContentResource(httpClient, sectionId, defaultLanguage, this.mediaCreateFn, this.cache);
  }

  /** Returns a mutable section object. Modify properties and call save() to persist. */
  async get(options?: LanguageOption): Promise<SectionItem> {
    const language = resolveLanguage(options?.language, this.defaultLanguage);
    return this.load(language, { readMetaData: true });
  }

  /**
   * Loads the section as a mutable {@link SectionItem}. With `readMetaData: true`
   * the metadata content is read into `customFields` and `metaDataTypeId` is
   * resolved, falling back to the instance configuration. A failed read of that
   * configuration leaves `metaDataTypeId` `null` instead of rejecting, so the
   * section stays readable; `save()` reads it again and raises the failure
   * before it writes `customFields`. A failed read of the metadata content is
   * ignored, because that content may not exist yet, and `customFields` is then
   * `null`.
   *
   * With `readMetaData: false` neither is read: `customFields` is `null` and
   * `metaDataTypeId` is only the section's own type. That is what `update()`
   * needs: it assigns only the custom fields it was given, and `save()` writes
   * just those and resolves their content type itself, before any write.
   */
  private async load(language: string, loadOptions: { readMetaData: boolean }): Promise<SectionItem> {
    const raw = await this.httpClient.request<ApiSectionDTO>({
      method: 'GET',
      path: `/hierarchy/${this.sectionId}/${language}`,
    });

    let customFields: Record<string, unknown> | null = null;
    const meta = raw.metaData as { id?: number; type?: number; enabled?: boolean } | undefined;
    if (loadOptions.readMetaData && meta?.enabled && meta.id) {
      try {
        const metaContent = new ContentResource(this.httpClient, this.sectionId, this.defaultLanguage, this.mediaCreateFn, this.cache);
        const item = await metaContent.get(meta.id, { language });
        customFields = stripNameField(item.fields ?? null);
      } catch {
      }
    }

    const metaDataTypeId = loadOptions.readMetaData ? await resolveMetaDataTypeIdForRead(this.httpClient, meta?.type) : undefined;
    return new SectionItem(raw, this.httpClient, language, customFields, this.mediaCreateFn, metaDataTypeId);
  }

  /** Returns the list of channels associated with this section. */
  async channels(): Promise<SectionChannel[]> {
    return this.httpClient.request<SectionChannel[]>({
      method: 'GET',
      path: `/section/${this.sectionId}/channels`,
    });
  }

  /**
   * Returns the page layouts for this section, one entry per channel.
   *
   * Each entry has two fields:
   * - `pageLayout` — the layout applied to *this* section for the channel.
   *   Either directly set (`inherited: false`) or inherited from a parent (`inherited: true`).
   *   `null` if no layout is set or inherited.
   * - `childPageLayout` — the layout that descendant sections will inherit
   *   when they don't have their own explicit layout. `null` if not set.
   *
   * Data sources in the API response:
   * - `channels[].pageLayout` — directly assigned layout on this section (non-zero = direct)
   * - `inheritedPageLayouts[channelId]` — layout inherited from a parent (used when no direct assignment),
   *   keyed by the channel ID as a string
   * - `channels[].inheritedPageLayout` — the "apply to descendants" layout
   */
  async pageLayouts(options?: LanguageOption): Promise<Array<{
    channel: { id: number; name: string };
    pageLayout: { id: number; name: string; inherited: boolean } | null;
    childPageLayout: { id: number; name: string } | null;
  }>> {
    const language = resolveLanguage(options?.language, this.defaultLanguage);

    const [section, channelList] = await Promise.all([
      this.httpClient.request<ApiSectionDTO>({
        method: 'GET',
        path: `/hierarchy/${this.sectionId}/${language}`,
      }),
      this.httpClient.request<SectionChannel[]>({
        method: 'GET',
        path: `/section/${this.sectionId}/channels`,
      }),
    ]);

    const channelEntries = section.channels ?? [];
    const directMap = new Map(channelEntries.map((ch) => [ch.id, ch.pageLayout]));
    const childMap = new Map(channelEntries.map((ch) => [ch.id, ch.inheritedPageLayout]));

    const parentInheritedMap = new Map(
      Object.entries(section.inheritedPageLayouts ?? {}).map(([k, v]) => [Number(k), v as number]),
    );

    const allChannelIds = new Set([...directMap.keys(), ...parentInheritedMap.keys()]);
    if (allChannelIds.size === 0) return [];

    const channelNameMap = new Map(channelList.map((ch) => [ch.id, ch.name]));

    const layoutIds = new Set<number>();
    for (const id of allChannelIds) {
      const direct = directMap.get(id);
      const parentInherited = parentInheritedMap.get(id);
      const child = childMap.get(id);
      if (direct) layoutIds.add(direct);
      if (parentInherited) layoutIds.add(parentInherited);
      if (child) layoutIds.add(child);
    }

    let layoutNameMap = new Map<number, string>();
    if (layoutIds.size > 0) {
      const allLayouts = await this.httpClient.request<Array<{ id: number; name: string }>>({
        method: 'GET',
        path: '/pageLayout',
      });
      layoutNameMap = new Map(allLayouts.map((l) => [l.id, l.name]));
    }

    const resolveName = (id: number): string => layoutNameMap.get(id) ?? `Page Layout ${id}`;

    return Array.from(allChannelIds).map((channelId) => {
      const directId = directMap.get(channelId) ?? 0;
      const parentInheritedId = parentInheritedMap.get(channelId) ?? 0;
      const childId = childMap.get(channelId) ?? 0;

      let pageLayout: { id: number; name: string; inherited: boolean } | null = null;
      if (directId) {
        pageLayout = { id: directId, name: resolveName(directId), inherited: false };
      } else if (parentInheritedId) {
        pageLayout = { id: parentInheritedId, name: resolveName(parentInheritedId), inherited: true };
      }

      return {
        channel: {
          id: channelId,
          name: channelNameMap.get(channelId) ?? `Channel ${channelId}`,
        },
        pageLayout,
        childPageLayout: childId ? { id: childId, name: resolveName(childId) } : null,
      };
    });
  }

  /**
   * Updates page layout assignments on this section. Additive — only the channels
   * you pass are changed; others keep their existing values.
   *
   * Each entry requires a `channelId` and at least one of:
   * - `pageLayout` — the layout to apply directly to this section for the channel
   * - `childPageLayout` — the layout that descendant sections will inherit
   *
   * Pass `null` for either to clear that assignment (sets to 0).
   */
  async setPageLayouts(
    layouts: Array<{
      channelId: number;
      pageLayout?: number | null;
      childPageLayout?: number | null;
    }>,
    options?: LanguageOption,
  ): Promise<void> {
    if (!layouts.length) {
      throw new Error('setPageLayouts requires at least one channel entry');
    }
    for (const entry of layouts) {
      if (entry.pageLayout === undefined && entry.childPageLayout === undefined) {
        throw new Error(
          `setPageLayouts: channel ${entry.channelId} requires at least one of pageLayout or childPageLayout`,
        );
      }
    }

    const language = resolveLanguage(options?.language, this.defaultLanguage);

    const fetchedAtEpoch = getCacheEpoch();
    const section = await this.httpClient.request<ApiSectionDTO>({
      method: 'GET',
      path: `/hierarchy/${this.sectionId}/${language}`,
    });
    assertSectionNotMirrored(this.httpClient, this.sectionId, section, 'section', fetchedAtEpoch);

    const channelMap = new Map(
      (section.channels ?? []).map((ch) => [ch.id, { ...ch }]),
    );

    for (const entry of layouts) {
      const existing = channelMap.get(entry.channelId);
      if (existing) {
        if (entry.pageLayout !== undefined) {
          existing.pageLayout = entry.pageLayout ?? 0;
        }
        if (entry.childPageLayout !== undefined) {
          existing.inheritedPageLayout = entry.childPageLayout ?? 0;
        }
      } else {
        channelMap.set(entry.channelId, {
          id: entry.channelId,
          pageLayout: entry.pageLayout ?? 0,
          inheritedPageLayout: entry.childPageLayout ?? 0,
        });
      }
    }

    await this.httpClient.request<void>({
      method: 'PUT',
      path: `/hierarchy/${this.sectionId}/${language}`,
      body: toSectionWriteBody(section, { channels: Array.from(channelMap.values()) }),
    });
  }

  /**
   * Returns the section's owner in the given language, including user details, or
   * `null` when the section has no owner in that language. Owners are per language,
   * and a section doesn't inherit its parent's owner.
   */
  async owner(options?: LanguageOption): Promise<Owner | null> {
    const language = resolveLanguage(options?.language, this.defaultLanguage);
    const ownerDto = await this.httpClient.request<OwnerDTO>({
      method: 'GET',
      path: `/section/${this.sectionId}/${language}/owner`,
    });
    if (!ownerDto.id) return null;

    const user = await this.httpClient.request<UserDTO>({
      method: 'GET',
      path: `/user/${ownerDto.id}`,
    });

    return {
      id: ownerDto.id,
      type: AUTH_LEVEL_MAP[user.userLevel] ?? `unknown (${user.userLevel})`,
      username: user.username,
      firstName: user.firstName,
      lastName: user.lastName,
      emailAddress: user.emailAddress,
    };
  }

  /**
   * Sets the section's owner in one language, or clears it with `null`. Other
   * languages keep their own owner.
   *
   * Throws before writing when `userId` isn't a positive integer, the section
   * is a mirror or has no name in that language, or the user doesn't exist.
   * The API rejects an owner for a language the section hasn't been named in,
   * but accepts any user ID, so the SDK reads the user first. That needs an
   * API key that can read user records, such as an administrator key. A
   * disabled user can be the owner.
   */
  async setOwner(userId: number | null, options?: LanguageOption): Promise<void> {
    if (userId !== null) assertValidOwnerId(userId);
    const language = resolveLanguage(options?.language, this.defaultLanguage);
    const fetchedAtEpoch = getCacheEpoch();
    const section = await this.httpClient.request<ApiSectionDTO>({
      method: 'GET',
      path: `/hierarchy/${this.sectionId}/${language}`,
    });
    assertSectionNotMirrored(this.httpClient, this.sectionId, section, 'section', fetchedAtEpoch);
    this.assertNamedInLanguage(section, language);
    if (userId !== null) await this.assertOwnerExists(userId);
    await this.httpClient.request<void>({
      method: 'PUT',
      path: `/section/${this.sectionId}/${language}/owner`,
      body: { id: userId ?? NO_OWNER_ID, type: SECTION_OWNER_TYPE },
    });
  }
  /** Throws when the section has no name in `language`, which the owner endpoint requires. */
  private assertNamedInLanguage(section: ApiSectionDTO, language: string): void {
    if (section.name?.trim()) return;
    throw new Error(
      `Cannot set the owner of section ${this.sectionId} in "${language}": the section has no name in that language. ` +
      `Name it first with section(${this.sectionId}).update({ name }, { language: '${language}' }).`,
    );
  }
  /** Throws when `userId` is not a user on the instance. A failed lookup is kept as the `cause`. */
  private async assertOwnerExists(userId: number): Promise<void> {
    let user: UserLookupResponse;
    try {
      user = await this.httpClient.request<UserLookupResponse>({ method: 'GET', path: `/user/${userId}` });
    } catch (cause) {
      throw new Error(
        `Could not check that user ${userId} exists before setting the owner of section ${this.sectionId}`,
        { cause },
      );
    }
    if (!user?.id) {
      throw new Error(`Cannot set the owner of section ${this.sectionId}: user ${userId} not found.`);
    }
  }
  /**
   * Returns the section's meta data values with friendly tag names.
   * Maps meta tag IDs to their names (e.g. id 19 → "og:title").
   */
  async metaDatas(options?: LanguageOption): Promise<Record<string, string>> {
    const language = resolveLanguage(options?.language, this.defaultLanguage);

    const [section, metaTags] = await Promise.all([
      this.httpClient.request<ApiSectionDTO>({
        method: 'GET',
        path: `/hierarchy/${this.sectionId}/${language}`,
      }),
      this.getMetaTagDefinitions(),
    ]);

    const result: Record<string, string> = {};
    for (const meta of section.metaDatas ?? []) {
      const tag = metaTags.find((t) => t.id === meta.id);
      const name = tag?.name ?? String(meta.id);
      result[name] = meta.value;
    }

    return result;
  }

  /** Fetches and caches meta tag definitions from GET /meta */
  private async getMetaTagDefinitions(): Promise<MetaTagDefinition[]> {
    const cached = metaTagCacheMap.get(this.httpClient);
    if (cached && Date.now() < cached.expiresAt && cached.epoch >= getCacheEpoch()) return cached.data;
    const requestEpoch = getCacheEpoch();
    const tags = await this.httpClient.request<MetaTagDefinition[]>({
      method: 'GET',
      path: '/meta',
    });
    if (!isOlderThanEntry(metaTagCacheMap.get(this.httpClient), requestEpoch)) metaTagCacheMap.set(this.httpClient, { data: tags, expiresAt: Date.now() + DEFAULT_CACHE_TTL, epoch: requestEpoch });
    return tags;
  }

  /**
   * Updates meta data values on this section.
   * Only updates the tags you pass — existing values are preserved.
   * Uses friendly tag names (e.g. "og:title", "description").
   * Sends the full section body back with the merged `metaDatas`.
   */
  async setMetaDatas(
    values: Record<string, string>,
    options?: LanguageOption,
  ): Promise<void> {
    const language = resolveLanguage(options?.language, this.defaultLanguage);

    const fetchedAtEpoch = getCacheEpoch();
    const [section, metaTags] = await Promise.all([
      this.httpClient.request<ApiSectionDTO>({
        method: 'GET',
        path: `/hierarchy/${this.sectionId}/${language}`,
      }),
      this.getMetaTagDefinitions(),
    ]);
    assertSectionNotMirrored(this.httpClient, this.sectionId, section, 'section', fetchedAtEpoch);

    const existingMetas = [...(section.metaDatas ?? [])];

    for (const [tagName, value] of Object.entries(values)) {
      const tagDef = metaTags.find(
        (t) => t.name.toLowerCase() === tagName.toLowerCase(),
      );
      if (!tagDef) {
        const validNames = metaTags.map((t) => `"${t.name}"`).join(', ');
        throw new Error(
          `Invalid meta tag "${tagName}". Valid tags are: ${validNames}`,
        );
      }

      const existing = existingMetas.find((m) => m.id === tagDef.id);
      if (existing) {
        existing.value = value;
      } else {
        existingMetas.push({ id: tagDef.id, value, lang: language });
      }
    }

    await this.httpClient.request<void>({
      method: 'PUT',
      path: `/hierarchy/${this.sectionId}/${language}`,
      body: toSectionWriteBody(section, { metaDatas: existingMetas }),
    });
  }

  /**
   * Returns the section hierarchy tree starting from this section.
   */
  async tree(options?: LanguageOption): Promise<SectionTreeNode> {
    const language = resolveLanguage(options?.language, this.defaultLanguage);

    const response = await this.httpClient.request<ApiSectionTreeNode[]>({
      method: 'POST',
      path: '/hierarchy/section',
      body: {
        read: {
          section: { id: this.sectionId, language },
          recursionDepth: 1,
          activeNode: this.sectionId,
          explode: true,
          showContentInfo: false,
          showWidget: false,
          openNodes: [this.sectionId],
          showFullTree: true,
          showAllSections: true,
          restrictedToPermitedSections: false,
        },
      },
    });

    const root = response[0];
    if (!root) {
      return { id: this.sectionId, name: '' };
    }

    return mapSectionTreeNode(root);
  }

  /**
   * Lists direct child sections (one level below).
   *
   * Returns a {@link SubsectionList} — an array of `{ id, name, lastModified }`
   * summaries that also exposes `setOrder()` and `reorder()` for changing the
   * display order of subsections under this section.
   */
  async subsections(options?: LanguageOption): Promise<SubsectionList> {
    const language = resolveLanguage(options?.language, this.defaultLanguage);
    const response = await this.httpClient.request<{
      children: Array<{ id: number; name: string; lastModified: number }>;
    }>({
      method: 'GET',
      path: `/hierarchy/${this.sectionId}/${language}/subsections?showAll=false&removeNonTranslated=false`,
    });
    const items = (response.children ?? []).map((child) => ({
      id: child.id,
      name: child.name,
      lastModified: child.lastModified ? new Date(child.lastModified) : null,
    }));
    return SubsectionList.create(items, this.httpClient, this.sectionId, language);
  }

  /**
   * Returns references to the sections that mirror this one.
   *
   * Only valid when this section is the source of one or more mirrors
   * (`sourceOfMirror` is `true`). Throws a clear error otherwise. A single
   * section can be mirrored to multiple places, so this returns an array.
   *
   * - The section is fetched first, so a non-source section fails fast with a
   *   clear error instead of hitting the mirrors endpoint.
   * - The fetched DTO seeds the mirror-status cache, so a later read-only guard
   *   on this section can skip another GET.
   * - `sourceOfMirror` is always read from the fresh DTO, never from the cache.
   *   It decides which endpoint is called, so a 5-minute-stale value could wrongly
   *   reject or admit the call right after a mirror is added or removed. The
   *   cache's staleness tolerance only suits the advisory `mirrorOf` check.
   */
  async mirrors(options?: LanguageOption): Promise<SectionRef[]> {
    const language = resolveLanguage(options?.language, this.defaultLanguage);

    const fetchedAtEpoch = getCacheEpoch();
    const section = await this.httpClient.request<ApiSectionDTO>({
      method: 'GET',
      path: `/hierarchy/${this.sectionId}/${language}`,
    });

    cacheSectionMirrorStatus(this.httpClient, this.sectionId, section, fetchedAtEpoch);

    if (section.sourceOfMirror !== true) {
      throw new Error(
        `Section ${this.sectionId} is not the source of any mirror (sourceOfMirror is false).`,
      );
    }

    const mirrors = await this.httpClient.request<ApiSectionDTO[]>({
      method: 'GET',
      path: `/hierarchy/${this.sectionId}/mirrors/${language}`,
    });

    return (mirrors ?? []).map(
      (m) => new SectionRef(this.httpClient, m.id, this.defaultLanguage, this.mediaCreateFn, this.cache),
    );
  }

  /** Returns users and groups with edit rights on this section, including inherited rights. */
  async editRights(options?: LanguageOption): Promise<{
    users: Array<{ id: number; username: string; firstName: string; lastName: string; emailAddress: string; inherited: boolean }>;
    groups: Array<{ id: number; name: string; inherited: boolean }>;
  }> {
    const language = resolveLanguage(options?.language, this.defaultLanguage);
    const section = await this.httpClient.request<ApiSectionDTO>({
      method: 'GET',
      path: `/hierarchy/${this.sectionId}/${language}`,
    });

    const directUserIds = section.userIDs ?? [];
    const inheritedUserIds = section.inheritedUserIDs ?? [];
    const directGroupIds = section.groupIDs ?? [];
    const inheritedGroupIds = section.inheritedGroupIDs ?? [];

    const allUserIds = [
      ...directUserIds.map((id) => ({ id, inherited: false })),
      ...inheritedUserIds.map((id) => ({ id, inherited: true })),
    ];
    const users = await Promise.all(
      allUserIds.map(async ({ id, inherited }) => {
        try {
          const user = await this.httpClient.request<UserDTO>({
            method: 'GET',
            path: `/user/${id}`,
          });
          return { id, username: user.username, firstName: user.firstName, lastName: user.lastName, emailAddress: user.emailAddress, inherited };
        } catch (error) {
          debugWarn(`Failed to resolve user ${id} in editRights`, error);
          return { id, username: `User ${id}`, firstName: '', lastName: '', emailAddress: '', inherited };
        }
      }),
    );

    let groupMap: Map<number, string>;
    try {
      const groups = await this.httpClient.request<Array<{ id: number; name: string; groupChildren: unknown[] }>>({
        method: 'GET',
        path: '/group/topLevelGroups',
      });
      groupMap = flattenGroups(groups);
    } catch (error) {
      debugWarn('Failed to resolve group names in editRights', error);
      groupMap = new Map();
    }

    const groups = [
      ...directGroupIds.map((id) => ({ id, name: groupMap.get(id) ?? `Group ${id}`, inherited: false })),
      ...inheritedGroupIds.map((id) => ({ id, name: groupMap.get(id) ?? `Group ${id}`, inherited: true })),
    ];

    return { users, groups };
  }

  /**
   * Sets direct (non-inherited) edit rights on this section. At least one of users or groups is required.
   * The given IDs are merged into the existing ones without duplicates.
   */
  async setEditRights(
    data: { users?: number[]; groups?: number[] },
    options?: LanguageOption,
  ): Promise<void> {
    if (data.users === undefined && data.groups === undefined) {
      throw new Error('setEditRights requires at least one of users or groups');
    }

    const language = resolveLanguage(options?.language, this.defaultLanguage);

    const fetchedAtEpoch = getCacheEpoch();
    const section = await this.httpClient.request<ApiSectionDTO>({
      method: 'GET',
      path: `/hierarchy/${this.sectionId}/${language}`,
    });

    assertSectionNotMirrored(this.httpClient, this.sectionId, section, 'section', fetchedAtEpoch);

    const mergedUsers = data.users
      ? [...new Set([...(section.userIDs ?? []), ...data.users])]
      : (section.userIDs ?? []);
    const mergedGroups = data.groups
      ? [...new Set([...(section.groupIDs ?? []), ...data.groups])]
      : (section.groupIDs ?? []);

    await this.httpClient.request<void>({
      method: 'PUT',
      path: `/hierarchy/${this.sectionId}/${language}`,
      body: toSectionWriteBody(section, { userIDs: mergedUsers, groupIDs: mergedGroups }),
    });
  }

  /** Removes users and/or groups from direct edit rights on this section. */
  async removeEditRights(
    data: { users?: number[]; groups?: number[] },
    options?: LanguageOption,
  ): Promise<void> {
    if (data.users === undefined && data.groups === undefined) {
      throw new Error('removeEditRights requires at least one of users or groups');
    }

    const language = resolveLanguage(options?.language, this.defaultLanguage);

    const fetchedAtEpoch = getCacheEpoch();
    const section = await this.httpClient.request<ApiSectionDTO>({
      method: 'GET',
      path: `/hierarchy/${this.sectionId}/${language}`,
    });

    assertSectionNotMirrored(this.httpClient, this.sectionId, section, 'section', fetchedAtEpoch);

    const removeUsers = new Set(data.users ?? []);
    const removeGroups = new Set(data.groups ?? []);

    await this.httpClient.request<void>({
      method: 'PUT',
      path: `/hierarchy/${this.sectionId}/${language}`,
      body: toSectionWriteBody(section, {
        userIDs: (section.userIDs ?? []).filter((id) => !removeUsers.has(id)),
        groupIDs: (section.groupIDs ?? []).filter((id) => !removeGroups.has(id)),
      }),
    });
  }

  /**
   * Lists content types enabled in this section, with name, description and
   * scope. `inherited` is `true` for a type that comes from an ancestor and
   * `false` for one set on this section.
   */
  async contentTypes(options?: LanguageOption): Promise<SectionContentType[]> {
    const language = resolveLanguage(options?.language, this.defaultLanguage);
    const section = await this.httpClient.request<ApiSectionDTO>({
      method: 'GET',
      path: `/hierarchy/${this.sectionId}/${language}`,
    });

    const scopes = section.contentTypeScopes ?? [];
    if (scopes.length === 0) return [];

    const allTypes = await this.httpClient.request<Array<{ id: number; name: string; description?: string }>>({
      method: 'GET',
      path: '/contenttype',
    });
    const typeMap = new Map(allTypes.map((t) => [t.id, t]));

    return scopes.map((s) => {
      const ct = typeMap.get(s.id);
      return {
        id: s.id,
        name: ct?.name ?? `Content Type ${s.id}`,
        description: ct?.description ?? '',
        scope: s.scope === 1 ? 'branch' as const : 'section' as const,
        inherited: s.inherited === true,
      };
    });
  }

  /**
   * Adds or updates content types on this section. Merges with the content
   * types set on the section. A type the section inherits becomes the section's
   * own, so it stays when the ancestor later removes it.
   */
  async setContentTypes(
    types: Array<{ id: number; scope: 'branch' | 'section' }>,
    options?: LanguageOption,
  ): Promise<void> {
    if (!types.length) {
      throw new Error('setContentTypes requires at least one content type');
    }

    const language = resolveLanguage(options?.language, this.defaultLanguage);

    const fetchedAtEpoch = getCacheEpoch();
    const section = await this.httpClient.request<ApiSectionDTO>({
      method: 'GET',
      path: `/hierarchy/${this.sectionId}/${language}`,
    });

    assertSectionNotMirrored(this.httpClient, this.sectionId, section, 'section', fetchedAtEpoch);

    const scopeMap = new Map(ownContentTypeScopes(section.contentTypeScopes ?? []).map((s) => [s.id, s]));
    for (const t of types) {
      scopeMap.set(t.id, { id: t.id, scope: t.scope === 'branch' ? 1 : 0, inherited: false });
    }

    await this.httpClient.request<void>({
      method: 'PUT',
      path: `/hierarchy/${this.sectionId}/${language}`,
      body: toSectionWriteBody(section, { contentTypeScopes: Array.from(scopeMap.values()) }),
    });
  }

  /**
   * Removes content types set on this section, by ID. Throws before writing
   * when any of them is inherited from an ancestor, because it can only be
   * removed from the section it is inherited from. IDs not on the section are
   * ignored, and when none of the IDs is on the section nothing is written.
   */
  async removeContentTypes(ids: number[], options?: LanguageOption): Promise<void> {
    if (!ids.length) {
      throw new Error('removeContentTypes requires at least one content type ID');
    }

    const language = resolveLanguage(options?.language, this.defaultLanguage);

    const fetchedAtEpoch = getCacheEpoch();
    const section = await this.httpClient.request<ApiSectionDTO>({
      method: 'GET',
      path: `/hierarchy/${this.sectionId}/${language}`,
    });

    assertSectionNotMirrored(this.httpClient, this.sectionId, section, 'section', fetchedAtEpoch);

    const scopes = section.contentTypeScopes ?? [];
    assertNoInheritedContentTypes(this.sectionId, scopes, ids);

    const removeSet = new Set(ids);
    const remaining = scopes.filter((s) => !removeSet.has(s.id));
    if (remaining.length === scopes.length) return;

    await this.httpClient.request<void>({
      method: 'PUT',
      path: `/hierarchy/${this.sectionId}/${language}`,
      body: toSectionWriteBody(section, { contentTypeScopes: remaining }),
    });
  }

  /**
   * Creates a child section under this section.
   * Automatically inherits channels, page layouts, and type IDs from this section.
   * If `data.customFields` is provided, creates and saves section metadata content.
   *
   * Whenever the instance has a Section Meta Data content type configured, the
   * new section always gets a metadata content item, matching T4's own
   * section-create flow. Its Name element is set to the section name, and other
   * elements stay blank unless `customFields` are provided. The content type
   * comes from the parent's `metaData.type`, falling back to the instance-level
   * configuration when the parent has none. It is resolved before the section is
   * created, so a failed configuration read, or `customFields` on an instance
   * without a metadata content type, creates nothing. The item is created
   * through a `ContentResource` on the new section so list values, section links
   * and file uploads get full element resolution.
   */
  async addSection(data: Omit<AddSectionData, 'parentId'>, options?: LanguageOption): Promise<SectionItem> {
    assertRequired(data.name, 'Section name');
    await validateSectionFieldLengths(this.httpClient, { name: data.name });
    const language = resolveLanguage(options?.language, this.defaultLanguage);

    const fetchedAtEpoch = getCacheEpoch();
    const parentSection = await this.httpClient.request<ApiSectionDTO>({
      method: 'GET',
      path: `/hierarchy/${this.sectionId}/${language}`,
    });
    assertSectionNotMirrored(this.httpClient, this.sectionId, parentSection, 'section', fetchedAtEpoch);

    const accessControlType = parentSection.accessControl?.type ?? 0;
    const metaDataTypeId = parentSection.metaData?.type ?? 0;
    const metaContentTypeId = await resolveMetaDataTypeId(this.httpClient, metaDataTypeId);
    const hasCustomFields = data.customFields && Object.keys(data.customFields).length > 0;
    if (metaContentTypeId === null && hasCustomFields) {
      throw new Error('Cannot set customFields: no Section Meta Data content type is configured on this T4 instance');
    }

    const channels = (parentSection.channels ?? []).map((ch) => ({
      id: ch.id,
      pageLayout: 0,
      inheritedPageLayout: 0,
    }));

    const raw = await this.httpClient.request<ApiSectionDTO>({
      method: 'POST',
      path: `/hierarchy/${language}`,
      body: {
        parent: String(this.sectionId),
        name: data.name,
        status: String(STATUS_CODES[data.status ?? 'approved'] ?? 0),
        workflow: '0',
        path: '',
        'output-uri': '',
        'access-key': '',
        seo: '',
        'file-name': '',
        show: data.show ?? true,
        eForm: false,
        archive: false,
        printSequence: 0,
        contentSortMethod: 0,
        sectionSortMethod: 0,
        link: false,
        channels,
        userIDs: [],
        inheritedUserIDs: [],
        groupIDs: [],
        inheritedGroupIDs: [],
        viewUserIDs: [],
        viewGroupIDs: [],
        contentTypeScopes: [],
        metaDatas: [],
        excludedMirrorSections: [],
        accessControl: parentSection.accessControl ?? {
          id: 0, type: accessControlType, enabled: false, active: false,
        },
        metaData: parentSection.metaData ?? {
          id: 0, type: metaDataTypeId, enabled: true, active: true,
        },
        pathMembers: [],
        accessControlType,
        metaDataType: metaDataTypeId,
        inheritedPageLayouts: parentSection.inheritedPageLayouts ?? {},
        enableOutputUri: true,
        enableOutputFilename: true,
        enablePathAsOutputUri: true,
        inheritedLinkSection: false,
        accessControlEnabled: true,
        accessControlInherited: false,
      },
    });

    const newSectionId = raw.id;

    let customFields: Record<string, unknown> | null = null;
    if (metaContentTypeId !== null) {
      const metadataContentResource = new ContentResource(this.httpClient, newSectionId, this.defaultLanguage, this.mediaCreateFn, this.cache);

      const metaItem = await metadataContentResource.create({
        type: metaContentTypeId,
        name: data.name,
        fields: data.customFields ?? {},
        status: 'pending',
      });
      customFields = stripNameField(metaItem.fields ?? null);
    }

    const childRaw = await this.httpClient.request<ApiSectionDTO>({
      method: 'GET',
      path: `/hierarchy/${newSectionId}/${language}`,
    });
    return new SectionItem(childRaw, this.httpClient, language, customFields, this.mediaCreateFn, metaContentTypeId);
  }

  /**
   * Deletes this section via the server's dedicated delete endpoint
   * (`DELETE /hierarchy/{id}`), leaving it inactive (status 2) — call
   * {@link purge} afterwards to remove it permanently.
   *
   * Using the real endpoint (rather than a status-inactive PUT) means T4
   * applies its own delete logic: the user's role is checked, and every mirror
   * of this section is deleted too. By default the server also refuses the
   * delete when other content links to this section; pass `{ mandatory: true }`
   * to force it through anyway.
   *
   * Note: `DELETE /hierarchy/{id}` is not language-scoped — it removes the whole
   * section across all languages. There is intentionally no `language` option,
   * so callers aren't misled into thinking a single language can be deleted.
   *
   * Child sections are not deactivated: they keep their status (for example
   * approved), so {@link purge} on a child throws. Purging this section
   * afterwards removes it together with all of its child sections.
   *
   * @param options.mandatory Force the delete even when content links to this
   *   section (default `false` — the server rejects such a delete).
   */
  async delete(options?: { mandatory?: boolean }): Promise<void> {
    const path = options?.mandatory
      ? `/hierarchy/${this.sectionId}?mandatory=true`
      : `/hierarchy/${this.sectionId}`;
    await this.httpClient.request<void>({ method: 'DELETE', path });
  }

  /**
   * Permanently removes this section. The section must be inactive first.
   * Call delete() before purge() if the section is still active.
   *
   * Purging also removes all of this section's child sections, whatever their
   * status. {@link delete} leaves those children with their own status, so a
   * child of a deleted section can't be purged on its own; purge the parent.
   *
   * @throws Error when the section is not inactive.
   */
  async purge(options?: LanguageOption): Promise<void> {
    const language = resolveLanguage(options?.language, this.defaultLanguage);

    const section = await this.httpClient.request<ApiSectionDTO>({
      method: 'GET',
      path: `/hierarchy/${this.sectionId}/${language}`,
    });

    const status = Number(section.status);
    if (status !== 2) {
      const statusName = { 0: 'approved', 1: 'pending' }[status] ?? `unknown (${status})`;
      throw new Error(
        `Cannot purge section ${this.sectionId} — it is currently "${statusName}". ` +
        `Only inactive sections can be purged. Call delete() first to deactivate it.`,
      );
    }

    await this.httpClient.request<void>({
      method: 'POST',
      path: '/hierarchy/purge',
      body: {
        languageCode: language,
        contentIds: [String(this.sectionId)],
      },
    });
  }

  /**
   * Moves this section under a new parent section.
   *
   * The destination must not be a mirror: content placed inside a mirror is
   * read-only, and the SDK's own guards would then refuse to move or delete it
   * back out. This throws before the move if the destination is a mirror.
   */
  async move(newParentId: number): Promise<void> {
    await assertSectionNotMirroredCached(this.httpClient, newParentId, this.defaultLanguage, 'section');
    await this.httpClient.request<void>({
      method: 'MOVE',
      path: `/hierarchy/${this.sectionId}/${newParentId}`,
      body: {},
    });
  }

  /**
   * Mirrors this section's entire branch under a destination parent section.
   *
   * A mirror is a read-only reflection of the source branch — the mirrored
   * sections and their content stay in sync with the source and cannot be
   * edited independently.
   *
   * Mirroring must be enabled on the T4 instance; this method checks
   * `hierarchy.enableMirroringOfSections` first and throws a clear error if it
   * is disabled, before attempting the operation.
   *
   * Whether access-control and section-metadata content is mirrored is governed
   * by the instance config options `hierarchy.mirrorAccessControlContent` and
   * `hierarchy.mirrorSectionMetaData`, not by this call. (An earlier
   * `accessControl` option was removed because the server ignores it — see
   * DECISIONS.) The request's `content` field is always `MIRROR` to match the
   * server, which ignores that field when mirroring.
   *
   * The destination must not itself be a mirror. Mirrors are read-only, so a
   * branch placed inside one could not be removed through the SDK's own guards.
   *
   * @param destinationParentId The section the mirror branch is placed under.
   * @param options.retainLinkTargets Keep section/content link targets pointing
   *   at the originals rather than the mirrored copies. Defaults to `false`.
   */
  async mirror(
    destinationParentId: number,
    options?: { retainLinkTargets?: boolean },
  ): Promise<void> {
    if (!Number.isInteger(destinationParentId) || destinationParentId <= 0) {
      throw new Error(
        `mirror destination must be a positive section ID, received ${destinationParentId}.`,
      );
    }

    const enabled = await this.isMirroringEnabled();
    if (!enabled) {
      throw new Error(
        'Section mirroring is not enabled on this T4 instance ' +
        '(hierarchy.enableMirroringOfSections is not "true"). Enable it in the T4 configuration before mirroring sections.',
      );
    }

    await assertSectionNotMirroredCached(this.httpClient, destinationParentId, this.defaultLanguage, 'section');

    const body: { destination: number; content: string; retainLinkTargets?: boolean } = {
      destination: destinationParentId,
      content: 'MIRROR',
    };
    if (options?.retainLinkTargets) {
      body.retainLinkTargets = true;
    }

    await this.httpClient.request<void>({
      method: 'LINK',
      path: `/hierarchy/${this.sectionId}`,
      body,
    });
  }

  /** Returns whether section mirroring is enabled on this T4 instance. */
  private async isMirroringEnabled(): Promise<boolean> {
    const config = await this.httpClient.request<{ name: string; type: string; value: string }>({
      method: 'GET',
      path: '/config/hierarchy.enableMirroringOfSections',
    });
    return config.value === 'true';
  }

  /**
   * Duplicates this section's entire branch under a destination parent section,
   * returning the new branch's root as a {@link SectionItem}.
   *
   * This can take a long time for large branches — especially when content is
   * included (`content: 'duplicate'`) — because the server performs the whole
   * copy before responding. The call resolves once duplication completes.
   *
   * A mirrored section cannot be duplicated; this throws if the source section
   * is a mirror. The guard caches the source's mirror status for later
   * content-path checks. The destination must not be a mirror either, because a branch
   * duplicated into a read-only mirror could not be removed through the SDK's
   * own guards.
   *
   * - The server responds with a buffered plain-text progress log, not JSON
   *   despite its content type. It ends in a `DUPLICATE_BRANCH_SUCCESS` marker
   *   and carries the new section ID on a `Duplicated section id: <n>` line.
   *   `HttpClient` returns it as a string when JSON parsing fails.
   * - The default total timeout is 10 minutes, because a large branch can keep
   *   the server busy for minutes with silent phases between output. This stops
   *   the SDK aborting a copy that is still committing server-side.
   * - The new branch root is fetched after parsing, which also validates the
   *   parsed ID: a bad parse fails with a 404 instead of returning a bogus
   *   `SectionItem`.
   * - The metadata content type is resolved from the source before the copy,
   *   so a failed configuration read stops the duplicate before it starts. The
   *   copy's own `metaData.type` wins when it has one.
   *
   * @param destinationParentId The section the duplicated branch is placed under.
   * @param options Duplication settings — see {@link DuplicateOptions} (content
   *   handling, what to copy, link retention, `language`, and `timeoutMs`).
   */
  async duplicate(
    destinationParentId: number,
    options?: DuplicateOptions,
  ): Promise<SectionItem> {
    if (!Number.isInteger(destinationParentId) || destinationParentId <= 0) {
      throw new Error(
        `duplicate destination must be a positive section ID, received ${destinationParentId}.`,
      );
    }

    const language = resolveLanguage(options?.language, this.defaultLanguage);
    const timeoutMs = options?.timeoutMs ?? DEFAULT_DUPLICATE_TIMEOUT_MS;

    const fetchedAtEpoch = getCacheEpoch();
    const source = await this.httpClient.request<ApiSectionDTO>({
      method: 'GET',
      path: `/hierarchy/${this.sectionId}/${language}`,
    });
    assertSectionNotMirrored(this.httpClient, this.sectionId, source, 'section', fetchedAtEpoch);

    await assertSectionNotMirroredCached(this.httpClient, destinationParentId, language, 'section');
    const sourceMetaDataTypeId = await resolveMetaDataTypeId(this.httpClient, source.metaData?.type);

    const contentMap = { ignore: 'IGNORE', duplicate: 'DUPLICATE', mirror: 'MIRROR' } as const;
    const body: {
      destination: number;
      content: string;
      pageLayouts: boolean;
      users: boolean;
      contentTypes: boolean;
      retainLinkTargets?: boolean;
    } = {
      destination: destinationParentId,
      content: contentMap[options?.content ?? 'ignore'],
      pageLayouts: options?.copyPageLayouts ?? true,
      users: options?.copyUserAccess ?? true,
      contentTypes: options?.copyContentTypeAccess ?? true,
    };
    if (options?.retainLinkTargets) {
      body.retainLinkTargets = true;
    }

    const responseBody = await this.httpClient.request<string>({
      method: 'COPY',
      path: `/hierarchy/${this.sectionId}/${language}`,
      body,
      timeoutMs,
    });

    const newSectionId = parseDuplicatedSectionId(responseBody);

    const newRaw = await this.httpClient.request<ApiSectionDTO>({
      method: 'GET',
      path: `/hierarchy/${newSectionId}/${language}`,
    });
    const copyMetaDataType = newRaw.metaData?.type ?? 0;
    const metaDataTypeId = copyMetaDataType > 0 ? copyMetaDataType : sourceMetaDataTypeId;
    return new SectionItem(newRaw, this.httpClient, language, null, this.mediaCreateFn, metaDataTypeId);
  }

  /**
   * Updates section properties.
   *
   * Loads the section, assigns the options you pass, and persists it through
   * {@link SectionItem.save}, so this and the mutable `get()` → modify → `save()`
   * pattern accept the same options, apply the same validation and write the
   * same request. Options you leave out keep their stored values, and only the
   * `customFields` you pass are changed. Returns the freshly read SectionItem.
   * When `customFields` are passed, their metadata content type is resolved
   * before the write, so a failed read of the instance configuration leaves the
   * section unchanged.
   */
  async update(
    data: UpdateSectionData,
    options?: LanguageOption,
  ): Promise<SectionItem> {
    assertKnownKeys(data, SECTION_UPDATE_OPTIONS, 'section.update()');
    assertNotEmptyIfPresent(data.name, 'Section name');
    const language = resolveLanguage(options?.language, this.defaultLanguage);
    const section = await this.load(language, { readMetaData: false });
    applySectionUpdate(section, data);
    await section.save();
    return this.get(options);
  }

  /**
   * Publishes this section (or its entire branch) to a channel.
   *
   * If the section belongs to a single channel, `channelId` is optional — the SDK
   * auto-selects it. If the section belongs to multiple channels, `channelId` is
   * required and the error message lists the valid options.
   *
   * Pass `{ branch: true }` to publish the entire branch below this section.
   */
  async publish(options?: { channelId?: number; branch?: boolean } & LanguageOption): Promise<void> {
    const language = resolveLanguage(options?.language, this.defaultLanguage);
    const branch = options?.branch ?? false;

    const publishableChannels = await this.httpClient.request<Array<{ id: number; name: string }>>({
      method: 'GET',
      path: `/channel/publishables/${this.sectionId}/publish`,
    });

    if (publishableChannels.length === 0) {
      throw new Error(
        `Cannot publish section ${this.sectionId} — it has no publishable channels.`,
      );
    }

    let channelId: number;

    if (options?.channelId !== undefined) {
      const valid = publishableChannels.find((ch) => ch.id === options.channelId);
      if (!valid) {
        const validList = publishableChannels.map((ch) => `${ch.name} (${ch.id})`).join(', ');
        throw new Error(
          `Channel ${options.channelId} is not a publishable channel for section ${this.sectionId}. ` +
          `Valid channels: ${validList}`,
        );
      }
      channelId = options.channelId;
    } else if (publishableChannels.length === 1) {
      channelId = publishableChannels[0].id;
    } else {
      const validList = publishableChannels.map((ch) => `${ch.name} (${ch.id})`).join(', ');
      throw new Error(
        `Section ${this.sectionId} belongs to multiple channels. ` +
        `Pass a channelId to specify which channel to publish. ` +
        `Available channels: ${validList}`,
      );
    }

    await this.httpClient.request<void>({
      method: 'POST',
      path: '/task/repository',
      body: {
        taskType: 'channelPublish',
        channel: channelId,
        sections: [this.sectionId],
        branch,
        publishCompleteChannel: false,
        publishOptions: { publishArchiveSections: true },
        taskLevel: branch ? 'branch' : 'section',
        selectedLanguage: language,
      },
    });
  }

}
