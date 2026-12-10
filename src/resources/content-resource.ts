import { HttpClient } from '../http-client.js';
import {
  LanguageOption,
  CreateContentData,
  UpdateContentData,
  ContentDTO,
} from '../types.js';
import { resolveLanguage, toTimestamp, STATUS_CODES, assertRequired, assertNotEmptyIfPresent, assertSectionNotMirroredCached, assertKnownKeys, declareUpdateOptions } from '../utils.js';
import { ContentItem, ContentItemLoader, createContentItem } from '../models/content-item.js';
import { ContentList } from '../models/content-list.js';
import { ElementResolver, TemplateElement, ResolveContext, MediaCreateFn } from '../element-resolver.js';
import { TypeRegistry } from '../type-registry.js';
import { ContentCache } from '../content-cache.js';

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

export class ContentResource {
  private readonly httpClient: HttpClient;
  private readonly sectionId: number;
  private readonly defaultLanguage: string;
  private readonly cache: ContentCache;
  private readonly loadContentItem: ContentItemLoader;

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
    // A shared cache is threaded in by T4Client so the element TypeRegistry and
    // content type templates survive across sections during a traversal. When
    // constructed standalone (e.g. in tests), fall back to a private cache so
    // behaviour is unchanged.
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

  private async getTemplate(contentTypeId: number): Promise<NewContentTemplate> {
    const sectionKey = `${contentTypeId}:${this.sectionId}`;
    const cached = this.cache.sectionTemplates.get(sectionKey) as NewContentTemplate | undefined;
    if (cached) return cached;

    // The section template (channels etc.) is section-specific; the content type
    // definition (alias, listId, repeater config) is instance-wide. Fetch each
    // through its own shared cache so revisiting a section, or reusing a content
    // type across sections, avoids re-fetching.
    const [template, rawContentType] = await Promise.all([
      this.httpClient.request<NewContentTemplate>({
        method: 'GET',
        path: `/content/type/${contentTypeId}/${this.sectionId}`,
      }),
      this.getContentTypeDefinition(contentTypeId),
    ]);

    // Merge alias and contentTypeElementConfiguration from the full content type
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

    this.cache.sectionTemplates.set(sectionKey, template);
    return template;
  }

  /** Fetches the section-independent content type definition, cached by content type ID. */
  private async getContentTypeDefinition(contentTypeId: number): Promise<RawContentType> {
    const cached = this.cache.contentTypeDefinitions.get(contentTypeId) as RawContentType | undefined;
    if (cached) return cached;

    const rawContentType = await this.httpClient.request<RawContentType>({
      method: 'GET',
      path: `/contenttype/${contentTypeId}`,
    });
    this.cache.contentTypeDefinitions.set(contentTypeId, rawContentType);
    return rawContentType;
  }

  /**
   * Builds the T4 elements map from developer-friendly field names and values.
   * Resolves list values, dates, repeaters, etc. automatically.
   */
  private async buildElements(
    fields: Record<string, unknown>,
    elements: TemplateElement[],
    name: string,
    language: string,
    context?: ResolveContext,
  ): Promise<Record<string, unknown>> {
    // Delegates to the shared implementation on ElementResolver so this path
    // and ContentItem.save() resolve fields (repeaters included) identically.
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
        createContentItem(child.content, this.httpClient, this.sectionId, null, null, null, this.loadContentItem),
      ),
    );
    return ContentList.create(items, this.httpClient, this.sectionId, language);
  }

  /** Retrieves a single content item by ID. */
  async get(id: number, options?: LanguageOption): Promise<ContentItem> {
    const language = resolveLanguage(options?.language, this.defaultLanguage);
    const dto = await this.httpClient.request<ContentDTO>({
      method: 'GET',
      path: `/content/${this.sectionId}/${id}/${language}`,
    });
    // Fetch template to get alias and list info for friendly field resolution
    const template = await this.getTemplate(dto.contentTypeID);
    return createContentItem(
      dto, this.httpClient, this.sectionId, this.resolver, template.contentType.contentTypeElements, this.typeRegistry, this.loadContentItem,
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
      dto, this.httpClient, this.sectionId, this.resolver, template.contentType.contentTypeElements, this.typeRegistry, this.loadContentItem,
    );
  }

  /** Updates an existing content item's fields. */
  async update(id: number, data: UpdateContentData, options?: LanguageOption): Promise<ContentItem> {
    assertKnownKeys(data, CONTENT_UPDATE_OPTIONS, 'content.update()');
    assertNotEmptyIfPresent(data.name, 'Content name');
    const language = resolveLanguage(options?.language, this.defaultLanguage);
    await assertSectionNotMirroredCached(this.httpClient, this.sectionId, language);

    // 1. Fetch the existing content (full body needed for the POST)
    const existing = await this.httpClient.request<ContentDTO>({
      method: 'GET',
      path: `/content/${this.sectionId}/${id}/${language}`,
    });

    // 2. Get the template for element resolution
    const template = await this.getTemplate(existing.contentTypeID);

    // 3. Resolve changed fields from friendly names → raw element keys
    const mergedElements = { ...existing.elements };
    if (data.fields && Object.keys(data.fields).length > 0) {
      const context: ResolveContext = {
        fromSectionId: this.sectionId,
        fromContentId: id,
      };
      const resolved = await this.buildElements(
        data.fields,
        template.contentType.contentTypeElements,
        data.name ?? existing.name,
        language,
        context,
      );
      // Merge resolved fields into existing elements (overwrite only changed keys)
      Object.assign(mergedElements, resolved);
    }

    // 4. If name changed, update the Name element in mergedElements too
    const name = data.name ?? existing.name;
    if (data.name) {
      const nameEl = template.contentType.contentTypeElements.find(
        (el) => el.name.toLowerCase() === 'name',
      );
      if (nameEl) {
        mergedElements[`${nameEl.name}#${nameEl.id}:${nameEl.type}`] = data.name;
      }
    }

    // 5. Resolve status
    const statusCode = data.status ? (STATUS_CODES[data.status] ?? 1) : 1;

    // 6. POST the full body back
    const dto = await this.httpClient.request<ContentDTO>({
      method: 'POST',
      path: `/content/${this.sectionId}/${id}/${language}`,
      body: {
        id: existing.id,
        contentTypeID: existing.contentTypeID,
        name,
        language,
        status: statusCode,
        elements: mergedElements,
        channels: existing.channels,
        canPublishNow: true,
        canSaveAndApprove: true,
        publishDate: data.publishDate !== undefined ? toTimestamp(data.publishDate) : (existing.publishDate ?? null),
        expiryDate: data.expiryDate !== undefined ? toTimestamp(data.expiryDate) : (existing.expiryDate ?? null),
        reviewDate: data.reviewDate !== undefined ? toTimestamp(data.reviewDate) : (existing.reviewDate ?? null),
        archiveSection: data.archiveSection !== undefined ? (data.archiveSection ?? null) : (existing.archiveSection ?? null),
        owner: { id: data.owner ?? existing.owner?.id ?? 0, type: 'USER' },
        excludedMirrorSectionIds: [],
        sectionIDs: [this.sectionId],
        version: existing.version,
        lastModified: existing.lastModified,
      },
    });
    return createContentItem(
      dto, this.httpClient, this.sectionId, this.resolver, template.contentType.contentTypeElements, this.typeRegistry, this.loadContentItem,
    );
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
