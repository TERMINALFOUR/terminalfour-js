import { HttpClient } from '../http-client.js';
import {
  LanguageOption,
  CreateContentData,
  UpdateContentData,
  ContentDTO,
} from '../types.js';
import { getCacheEpoch, resolveLanguage, toTimestamp, STATUS_CODES, assertRequired, assertNotEmptyIfPresent, assertSectionNotMirroredCached, assertKnownKeys, declareUpdateOptions } from '../utils.js';
import { ContentItem, ContentItemLoader, createContentItem } from '../models/content-item.js';
import { ContentList } from '../models/content-list.js';
import { ElementResolver, TemplateElement, ResolveContext, MediaCreateFn } from '../element-resolver.js';
import { TypeRegistry } from '../type-registry.js';
import { ContentCache } from '../content-cache.js';
import { fetchPublishedUrl, PublishedUrl, PublishedUrlOptions } from '../published-url.js';
import { fetchContentPreview, Preview, PreviewOptions } from '../preview.js';

/** Raw content type response from GET /contenttype/{id} */
interface RawContentType {
  id: number;
  contentTypeElements: Array<TemplateElement & {
    contentTypeElementConfiguration?: {
      contentTypeId: number;
      contentTypeDTO?: {
        id: number;
        contentTypeElements: TemplateElement[];
      };
      minRepeats: number;
      maxRepeats: number;
    };
  }>;
}

/** Shape returned by GET /content/type/{contentTypeId}/{sectionId} */
interface NewContentTemplate {
  contentType: {
    id: number;
    contentTypeElements: TemplateElement[];
  };
  channels: number[];
  canPublishNow: boolean;
  canSaveAndApprove: boolean;
}

/**
 * Fills in a listed summary so it reads the way `get()` reads the same item. Every summary
 * gets the language it was listed in. A summary with no version in that language also
 * arrives without a name and with a status of its own, so it gets an empty name and
 * `'draft'` status, matching the stand-in `get()` returns. A `null` version counts as
 * missing, the same check `ContentItem.existsInLanguage` uses.
 */
function toListedSummary(content: ContentDTO, language: string): ContentDTO {
  const summary = { ...content, language: content.language ?? language };
  if ((summary.version ?? null) !== null) return summary;
  return { ...summary, name: summary.name ?? '', status: STATUS_CODES.draft };
}

/** Response shape from GET /hierarchy/{id}/{language}/contents */
interface ContentsResponse {
  children: Array<{
    id: number;
    content: ContentDTO;
    printSequence: number;
    sortLock: string;
  }>;
  sortType: number;
}

/**
 * Section-scoped resource for content CRUD operations.
 * All requests are scoped to the section ID provided at construction time.
 */
export const CONTENT_UPDATE_OPTIONS = declareUpdateOptions<UpdateContentData>({
  name: true, fields: true, status: true, publishDate: true, expiryDate: true,
  reviewDate: true, archiveSection: true, owner: true,
});

/**
 * Applies the options of `content.update()` onto a loaded item. `undefined`
 * options are left alone. Field values are assigned onto `item.fields` so the
 * item's dirty tracking records them for `save()`.
 */
function applyUpdateData(item: ContentItem, data: UpdateContentData): void {
  if (data.name !== undefined) item.name = data.name;
  if (data.status !== undefined) item.status = data.status;
  if (data.publishDate !== undefined) item.publishDate = data.publishDate;
  if (data.expiryDate !== undefined) item.expiryDate = data.expiryDate;
  if (data.reviewDate !== undefined) item.reviewDate = data.reviewDate;
  if (data.archiveSection !== undefined) item.archiveSection = data.archiveSection;
  if (data.owner !== undefined) item.owner = data.owner;
  for (const [fieldName, value] of Object.entries(data.fields ?? {})) {
    item.fields[fieldName] = value;
  }
}

export class ContentResource {
  private readonly httpClient: HttpClient;
  private readonly sectionId: number;
  private readonly defaultLanguage: string;
  private readonly cache: ContentCache;
  private readonly loadContentItem: ContentItemLoader;

  /**
   * `T4Client` passes in a shared `cache` so the element `TypeRegistry` and
   * content type templates survive across sections during a traversal. When
   * constructed standalone (for example in tests), the resource falls back to
   * a private cache.
   */
  constructor(
    httpClient: HttpClient,
    sectionId: number,
    defaultLanguage: string,
    mediaCreateFn?: MediaCreateFn | null,
    cache?: ContentCache,
  ) {
    this.httpClient = httpClient;
    this.sectionId = sectionId;
    this.defaultLanguage = defaultLanguage;
    this.cache = cache ?? new ContentCache(httpClient, defaultLanguage, mediaCreateFn);
    this.loadContentItem = (loadSectionId, contentId, language) =>
      new ContentResource(httpClient, loadSectionId, defaultLanguage, mediaCreateFn, this.cache).get(contentId, { language });
  }

  private get resolver(): ElementResolver {
    return this.cache.resolver;
  }

  private get typeRegistry(): TypeRegistry {
    return this.cache.typeRegistry;
  }

  /**
   * Returns the section template for a content type, with `alias`, `listId`
   * and `contentTypeElementConfiguration` merged in from the full content type
   * definition.
   *
   * The section template (channels and so on) is section-specific, while the
   * content type definition (alias, listId, repeater config) is instance-wide.
   * Each is fetched through its own shared cache, so revisiting a section or
   * reusing a content type across sections avoids a re-fetch.
   */
  private async getTemplate(contentTypeId: number): Promise<NewContentTemplate> {
    const sectionKey = `${contentTypeId}:${this.sectionId}`;
    const cached = this.cache.sectionTemplates.get(sectionKey) as NewContentTemplate | undefined;
    if (cached) return cached;
    const requestEpoch = getCacheEpoch();

    const [template, rawContentType] = await Promise.all([
      this.httpClient.request<NewContentTemplate>({
        method: 'GET',
        path: `/content/type/${contentTypeId}/${this.sectionId}`,
      }),
      this.getContentTypeDefinition(contentTypeId),
    ]);

    for (const templateEl of template.contentType.contentTypeElements) {
      const rawEl = rawContentType.contentTypeElements.find(
        (e) => e.name === templateEl.name,
      );
      if (rawEl) {
        if (rawEl.alias) templateEl.alias = rawEl.alias;
        if (rawEl.listId) templateEl.listId = rawEl.listId;
        if (rawEl.contentTypeElementConfiguration) {
          templateEl.contentTypeElementConfiguration = rawEl.contentTypeElementConfiguration;
        }
      }
    }

    this.cache.sectionTemplates.set(sectionKey, template, requestEpoch);
    return template;
  }

  /** Fetches the section-independent content type definition, cached by content type ID. */
  private async getContentTypeDefinition(contentTypeId: number): Promise<RawContentType> {
    const cached = this.cache.contentTypeDefinitions.get(contentTypeId) as RawContentType | undefined;
    if (cached) return cached;
    const requestEpoch = getCacheEpoch();

    const rawContentType = await this.httpClient.request<RawContentType>({
      method: 'GET',
      path: `/contenttype/${contentTypeId}`,
    });
    this.cache.contentTypeDefinitions.set(contentTypeId, rawContentType, requestEpoch);
    return rawContentType;
  }

  /**
   * Builds the T4 elements map from developer-friendly field names and values.
   * Resolves list values, dates, repeaters, etc. automatically.
   *
   * Delegates to the shared implementation on `ElementResolver` so this path
   * and `ContentItem.save()` resolve fields (repeaters included) identically.
   */
  private async buildElements(
    fields: Record<string, unknown>,
    elements: TemplateElement[],
    name: string,
    language: string,
    context?: ResolveContext,
  ): Promise<Record<string, unknown>> {
    return this.resolver.buildElements(fields, elements, name, language, this.sectionId, context);
  }

  /**
   * Lists all content items in this section.
   *
   * Returns a {@link ContentList} — an array of {@link ContentItem}s that also
   * exposes `setOrder()` and `reorder()` for changing the display order of
   * content within the section.
   */
  async list(options?: LanguageOption): Promise<ContentList> {
    const language = resolveLanguage(options?.language, this.defaultLanguage);
    const response = await this.httpClient.request<ContentsResponse>({
      method: 'GET',
      path: `/hierarchy/${this.sectionId}/${language}/contents?showAll=false&removeNonTranslated=false`,
    });
    const items = await Promise.all(
      (response.children ?? []).map((child) =>
        createContentItem(toListedSummary(child.content, language), this.httpClient, this.sectionId, null, null, null, { loadContent: this.loadContentItem }),
      ),
    );
    return ContentList.create(items, this.httpClient, this.sectionId, language);
  }

  /** Retrieves a single content item by ID. */
  async get(id: number, options?: LanguageOption): Promise<ContentItem> {
    const language = resolveLanguage(options?.language, this.defaultLanguage);
    return this.load(id, language, { resolveFields: true });
  }

  /**
   * Returns a content item's published URL in this section, in one channel
   * and language.
   *
   * This is the item's fulltext page when it has one in that channel
   * (`isFulltext: true`), and otherwise the section's URL. The item is not
   * read first, so an ID that isn't in this section also gets the section's
   * URL. `channel` is a channel ID or exact name, and can be left out when the
   * section belongs to only one channel.
   */
  async url(id: number, options?: PublishedUrlOptions): Promise<PublishedUrl> {
    const language = resolveLanguage(options?.language, this.defaultLanguage);
    return fetchPublishedUrl(this.httpClient, { sectionId: this.sectionId, language, channel: options?.channel, contentId: id });
  }

  /**
   * Renders a content item's fulltext page as preview shows it, in one
   * channel and language.
   *
   * When the item's content type has no layout for the channel's fulltext
   * pages, the section's page is returned instead, with `isFulltext: false`.
   * Throws when the item is not in this section or the language is not one
   * the channel publishes. `channel` works as in `section(id).preview()`.
   */
  async preview(id: number, options?: PreviewOptions): Promise<Preview> {
    const language = resolveLanguage(options?.language, this.defaultLanguage);
    return fetchContentPreview(this.httpClient, { sectionId: this.sectionId, language, channel: options?.channel, contentId: id });
  }

  private async load(id: number, language: string, itemOptions: { resolveFields: boolean }): Promise<ContentItem> {
    const fetched = await this.httpClient.request<ContentDTO>({
      method: 'GET',
      path: `/content/${this.sectionId}/${id}/${language}`,
    });
    const dto: ContentDTO = { ...fetched, language: fetched.language ?? language };
    const template = await this.getTemplate(dto.contentTypeID);
    return createContentItem(
      dto, this.httpClient, this.sectionId, this.resolver, template.contentType.contentTypeElements, this.typeRegistry,
      { ...itemOptions, loadContent: this.loadContentItem },
    );
  }

  /** Creates a new content item in this section. */
  async create(data: CreateContentData, options?: LanguageOption): Promise<ContentItem> {
    assertRequired(data.name, 'Content name');
    const language = resolveLanguage(options?.language, this.defaultLanguage);
    await assertSectionNotMirroredCached(this.httpClient, this.sectionId, language);

    const template = await this.getTemplate(data.type);
    const contentId = -Math.floor(Math.random() * 1000000);

    const context: ResolveContext = {
      fromSectionId: this.sectionId,
      fromContentId: contentId,
    };

    const elements = await this.buildElements(
      data.fields,
      template.contentType.contentTypeElements,
      data.name,
      language,
      context,
    );

    const statusName = data.status ?? 'pending';
    const statusCode = STATUS_CODES[statusName] ?? 1;

    const dto = await this.httpClient.request<ContentDTO>({
      method: 'POST',
      path: `/content/${this.sectionId}/${language}`,
      body: {
        id: contentId,
        contentTypeID: data.type,
        name: data.name,
        language,
        status: statusCode,
        elements,
        channels: template.channels,
        canPublishNow: true,
        canSaveAndApprove: true,
        publishDate: toTimestamp(data.publishDate),
        expiryDate: toTimestamp(data.expiryDate),
        reviewDate: toTimestamp(data.reviewDate),
        archiveSection: data.archiveSection ?? null,
        owner: { id: data.owner ?? 0, type: 'USER' },
        excludedMirrorSectionIds: [],
      },
    });
    return createContentItem(
      dto, this.httpClient, this.sectionId, this.resolver, template.contentType.contentTypeElements, this.typeRegistry, { loadContent: this.loadContentItem },
    );
  }

  /**
   * Updates an existing content item.
   *
   * Loads the item, applies the given options, and persists it through
   * {@link ContentItem.save}, so this and the mutable `get()` → modify → `save()`
   * pattern accept the same options and send the same request. Options left
   * `undefined` keep the stored value; `null` clears fields and dates. When no
   * `status` is given the item goes back to `pending`.
   *
   * The item is read without resolving friendly field values, since `save()`
   * re-resolves only the fields assigned here.
   */
  async update(id: number, data: UpdateContentData, options?: LanguageOption): Promise<ContentItem> {
    assertKnownKeys(data, CONTENT_UPDATE_OPTIONS, 'content.update()');
    assertNotEmptyIfPresent(data.name, 'Content name');
    const language = resolveLanguage(options?.language, this.defaultLanguage);
    await assertSectionNotMirroredCached(this.httpClient, this.sectionId, language);

    const item = await this.load(id, language, { resolveFields: false });
    applyUpdateData(item, data);
    await item.save();
    return item;
  }

  /** Deletes a content item by ID. */
  async delete(id: number, options?: LanguageOption): Promise<void> {
    const language = resolveLanguage(options?.language, this.defaultLanguage);
    await assertSectionNotMirroredCached(this.httpClient, this.sectionId, language);
    await this.httpClient.request<void>({
      method: 'DELETE',
      path: `/content/${this.sectionId}/${id}/${language}`,
    });
  }

  /** Permanently removes a content item. */
  async purge(id: number, options?: LanguageOption): Promise<void> {
    const language = resolveLanguage(options?.language, this.defaultLanguage);
    await assertSectionNotMirroredCached(this.httpClient, this.sectionId, language);
    await this.httpClient.request<void>({
      method: 'POST',
      path: '/content/purge',
      body: {
        languageCode: language,
        contentIds: [String(id)],
      },
    });
  }

  /**
   * Approves all pending content in this section.
   * Fetches the content list, filters to pending items (status 1),
   * and sends a single APPROVE request with all their IDs.
   * Returns the number of items approved.
   */
  async approveAll(options?: LanguageOption): Promise<number> {
    const language = resolveLanguage(options?.language, this.defaultLanguage);
    await assertSectionNotMirroredCached(this.httpClient, this.sectionId, language);
    const response = await this.httpClient.request<ContentsResponse>({
      method: 'GET',
      path: `/hierarchy/${this.sectionId}/${language}/contents?showAll=false&removeNonTranslated=false`,
    });

    const pendingIds = (response.children ?? [])
      .filter((child) => child.content.status === 1)
      .map((child) => child.content.id);

    if (pendingIds.length === 0) return 0;

    await this.httpClient.request<void>({
      method: 'APPROVE',
      path: `/content/${language}`,
      body: {
        ids: pendingIds,
        fastTrack: 'workflow',
      },
    });

    return pendingIds.length;
  }
}
