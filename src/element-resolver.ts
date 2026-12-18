import { HttpClient } from './http-client.js';
import { TypeRegistry } from './type-registry.js';
import { FileInput, resolveFileToBlob, deriveFilename, TtlMap, getCacheEpoch } from './utils.js';

/** A content type element from the template */
export interface TemplateElement {
  id: number;
  name: string;
  alias: string;
  type: number;
  sequence: number;
  listId: number;
  maxSize?: number;
  contentTypeElementConfiguration?: {
    contentTypeId: number;
    contentTypeDTO?: {
      id: number;
      contentTypeElements: TemplateElement[];
    };
    minRepeats: number;
    maxRepeats: number;
  };
}

/** List item from GET /list/{id}/{language} */
interface ListItem {
  id: number;
  name: string;
  value: string;
  listId: number;
  sublist: number;
}

/** List response from GET /list/{id}/{language} */
interface ListResponse {
  id: number;
  items: ListItem[];
}

/** Keyword selector AND group */
interface KeywordAndGroup {
  and: Array<string>;
}

/** Keyword selector input: array of OR items, where each item is a string or AND group */
export type KeywordSelectorInput = {
  or: Array<string | KeywordAndGroup>;
};

/** Repeater item input from the developer */
export interface RepeaterInput {
  /**
   * The stored item's ID, as read. An item whose ID is one of the field's stored items
   * updates that item and keeps its files. Leave it out to add a new item; an ID the
   * field doesn't hold is treated the same way.
   */
  id?: number;
  name: string;
  fields: Record<string, unknown>;
}

/** A Repeater item in the form Terminalfour stores and returns it. */
export interface RawRepeaterItem {
  repeaterId: number;
  repeaterContent: { name: string; elements: Record<string, unknown> };
}

/** Section/Content Link input from the developer */
export interface SectionContentLinkInput {
  sectionId: number;
  contentId?: number;
  linkText?: string;
}

/** Context needed for resolving certain element types (e.g. SS links) */
export interface ResolveContext {
  fromSectionId: number;
  fromContentId: number;
  /**
   * The stored elements of the content or Repeater item being written, keyed by raw
   * element key. Lets a File or Image value as read be sent back as stored.
   */
  storedElements?: Record<string, unknown>;
}

/** SS response from PUT /ssl */
interface SslResponse {
  id: number;
  fromSection: number;
  toSection: number;
  fromContent: number;
  toContent: number;
  linkText: string;
  path: string;
}

/** Section DTO shape for path lookup */
interface SectionPathDTO {
  path: string;
  name: string;
}

/** Checks if a value is a SectionContentLinkInput */
function isSectionContentLinkInput(value: unknown): value is SectionContentLinkInput {
  return (
    value !== null &&
    typeof value === 'object' &&
    'sectionId' in value
  );
}

/** Checks if a value is a FileInput object (has a `file` property) */
function isFileInput(value: unknown): value is { file: string | Blob | NodeJS.ReadableStream; filename?: string } {
  return (
    value !== null &&
    typeof value === 'object' &&
    'file' in value
  );
}

/** Response from POST /upload/ */
interface UploadResponse {
  code: string;
  name: string;
}

/** Input for inline media upload within a Media element */
export interface MediaElementUpload {
  file: string | Blob | { file: string | Blob; filename?: string };
  name: string;
  category: number;
  description?: string;
}

/** Function that creates a media item and returns its ID */
export type MediaCreateFn = (data: MediaElementUpload) => Promise<number>;

const EMPTY_TEXT_VALUE = '';

/** The file value T4 accepts to clear an Image or File element. */
const CLEARED_FILE_VALUE = { existingFile: false, code: '' } as const;

/** Range of the temporary negative IDs given to new Repeater items. */
const NEW_REPEATER_ID_RANGE = 100000;

/** A File or Image value as the SDK reads it: `{ filename, fileSize }`, plus `downloadLink` when known. */
interface ReadFileValue {
  filename: string | null;
  fileSize: string;
}

function isReadFileValue(value: unknown): value is ReadFileValue {
  return typeof value === 'object' && value !== null
    && 'filename' in value && 'fileSize' in value
    && !('file' in value) && !('code' in value);
}

function isStoredFileNamed(stored: unknown, filename: string | null): boolean {
  return typeof stored === 'object' && stored !== null
    && 'existingFile' in stored
    && ((stored as { preferredFilename?: string | null }).preferredFilename ?? null) === filename;
}

function isRawRepeaterItem(value: unknown): value is RawRepeaterItem {
  return typeof value === 'object' && value !== null
    && typeof (value as RawRepeaterItem).repeaterId === 'number'
    && typeof (value as RawRepeaterItem).repeaterContent?.elements === 'object';
}

/** Indexes a stored Repeater value by item ID. Anything that isn't a stored item list gives an empty index. */
function storedRepeaterItemsById(stored: unknown): Map<number, RawRepeaterItem> {
  const items = Array.isArray(stored) ? stored.filter(isRawRepeaterItem) : [];
  return new Map(items.map((item) => [item.repeaterId, item]));
}

function newRepeaterId(): number {
  return -Math.floor(Math.random() * NEW_REPEATER_ID_RANGE);
}

function friendlyNameOf(element: TemplateElement): string {
  return element.alias || element.name;
}

/**
 * `null`, `undefined` and `""` all mean "clear this field" to {@link ElementResolver.resolveValue}.
 * The write paths (`buildElements()` and `ContentItem.save()`) skip `undefined`
 * before it gets here, because for a field they mean "leave it unchanged".
 */
export function isClearValue(value: unknown): boolean {
  return value === null || value === undefined || value === '';
}

function isNameElement(element: TemplateElement): boolean {
  return element.name.toLowerCase() === 'name';
}

function pluralise(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/** Checks if a value is a MediaElementUpload */
function isMediaElementUpload(value: unknown): value is MediaElementUpload {
  return (
    value !== null &&
    typeof value === 'object' &&
    'file' in value &&
    'name' in value &&
    'category' in value
  );
}

/**
 * Resolves developer-friendly field values to T4 API element format.
 * Handles list lookups, date conversion, repeater building, etc.
 */
export class ElementResolver {
  private readonly httpClient: HttpClient;
  private readonly typeRegistry: TypeRegistry;
  private readonly mediaCreateFn: MediaCreateFn | null;
  private listCache: TtlMap<number, ListResponse> = new TtlMap();

  constructor(httpClient: HttpClient, _defaultLanguage: string, typeRegistry: TypeRegistry, mediaCreateFn?: MediaCreateFn | null) {
    this.httpClient = httpClient;
    this.typeRegistry = typeRegistry;
    this.mediaCreateFn = mediaCreateFn ?? null;
  }

  /**
   * Resolves a single field value based on its element type.
   * Uses the TypeRegistry to look up type names instead of hardcoded IDs.
   *
   * `null`, `""` and `undefined` resolve to the type's cleared value (see
   * {@link isClearValue}). Callers that mean "leave unchanged" for `undefined`
   * must skip the field before calling, as `buildElements()` and `ContentItem.save()` do.
   *
   * Repeater values pass through unchanged. They are built separately by
   * `buildElements()` and `buildRepeaterValue()`.
   */
  async resolveValue(
    value: unknown,
    element: TemplateElement,
    language: string,
    allElements?: TemplateElement[],
    context?: ResolveContext,
  ): Promise<unknown> {
    const typeName = await this.typeRegistry.getNameById(element.type);
    if (isClearValue(value)) return this.resolveClearedValue(typeName, element);

    switch (typeName) {
      case 'Plain Text':
        return value;

      case 'HTML':
        return this.revertHtmlSsLinks(value, language, context);

      case 'Image':
      case 'File':
        return this.resolveFileUpload(value, element, context);

      case 'Date':
        return this.resolveDate(value);

      case 'Check Box':
      case 'Multiple Select':
        return this.resolveCheckbox(value, element.listId, language, element.alias || element.name);

      case 'Select Box':
        return this.resolveSingleList(value, element.listId, language, element.alias || element.name);

      case 'Radio Button':
        return this.resolveSingleList(value, element.listId, language, element.alias || element.name);

      case 'Cascading List':
        return this.resolveCascadingList(value, element.listId, language, element.alias || element.name);

      case 'Media':
        if (isMediaElementUpload(value)) {
          if (!this.mediaCreateFn) {
            throw new Error('Inline media upload is not available. Pass a media ID instead.');
          }
          const mediaId = await this.mediaCreateFn(value);
          return String(mediaId);
        }
        return String(value);

      case 'Decimal Number':
        return value;

      case 'Whole Number':
        return value;

      case 'Section/Content Link':
        return this.resolveSectionContentLink(value, language, context);

      case 'Multi-select List':
        return this.resolveMultiSelect(value, element.listId, language, element.alias || element.name);

      case 'Content Owner':
        return String(value);

      case 'Group Select':
        return this.resolveGroupSelect(value);

      case 'Keyword Selector':
        return this.resolveKeywordSelector(value, element.listId, language);

      case 'Repeater':
        return value;

      default:
        return value;
    }
  }

  /**
   * Returns the value T4 accepts to clear an element of the given type: `null` for
   * Date, `{ existingFile: false, code: '' }` for Image and File, `[]` for a
   * Repeater (after checking its minimum), and `''` for every other type.
   * Name can never be cleared.
   */
  private resolveClearedValue(typeName: string | undefined, element: TemplateElement): unknown {
    if (isNameElement(element)) throw new Error('Name cannot be empty');
    switch (typeName) {
      case 'Date':
        return null;
      case 'Image':
      case 'File':
        return { ...CLEARED_FILE_VALUE };
      case 'Repeater':
        this.assertRepeaterItemCount(element, 0);
        return [];
      default:
        return EMPTY_TEXT_VALUE;
    }
  }

  /**
   * Throws when `itemCount` falls outside the repeater's `minRepeats` and
   * `maxRepeats`. A maximum of 0 means no maximum. T4 does not enforce the
   * minimum on the server (8.4.4), so the SDK does.
   */
  private assertRepeaterItemCount(element: TemplateElement, itemCount: number): void {
    const config = element.contentTypeElementConfiguration;
    if (!config) return;
    const { minRepeats, maxRepeats } = config;
    const friendlyName = element.alias || element.name;
    const limits = `minimum repeats: ${minRepeats}, maximum repeats: ${maxRepeats}`;
    if (minRepeats > 0 && itemCount < minRepeats) {
      throw new Error(
        `Field "${friendlyName}" needs at least ${pluralise(minRepeats, 'item')} (${limits}), received ${itemCount}`,
      );
    }
    if (maxRepeats > 0 && itemCount > maxRepeats) {
      throw new Error(
        `Field "${friendlyName}" allows at most ${pluralise(maxRepeats, 'item')} (${limits}), received ${itemCount}`,
      );
    }
  }

  /**
   * Builds the T4 elements map from developer-friendly field names and values.
   * Resolves list values, dates, repeaters, etc. automatically.
   *
   * Shared by both write paths: `ContentResource` (create/update) and
   * `ContentItem.save()`. Keeping a single implementation here prevents the two
   * paths from drifting — the reason repeaters previously only resolved on one
   * of them.
   *
   * - Repeater arrays skip `maxSize` validation and are built by
   *   {@link buildRepeaterValue}.
   * - `maxSize` is checked against the resolved value, which is what is
   *   actually sent to the API.
   */
  async buildElements(
    fields: Record<string, unknown>,
    elements: TemplateElement[],
    name: string,
    language: string,
    sectionId: number,
    context?: ResolveContext,
  ): Promise<Record<string, unknown>> {
    const result: Record<string, unknown> = {};

    const nameEl = elements.find(isNameElement);
    if (nameEl) {
      result[`${nameEl.name}#${nameEl.id}:${nameEl.type}`] = name;
    }

    for (const [fieldName, value] of Object.entries(fields)) {
      const fieldLower = fieldName.toLowerCase();
      const element = elements.find(
        (el) => el.name.toLowerCase() === fieldLower
          || (el.alias && el.alias.toLowerCase() === fieldLower),
      );
      if (!element) {
        const validNames = elements
          .filter((el) => !isNameElement(el))
          .map((el) => `"${el.alias || el.name}"`)
          .join(', ');
        throw new Error(
          `Unknown field "${fieldName}" on this content type. Valid fields are: ${validNames}`,
        );
      }

      if (value === undefined) continue;

      const key = `${element.name}#${element.id}:${element.type}`;

      const typeName = await this.typeRegistry.getNameById(element.type);
      if (typeName === 'Repeater' && Array.isArray(value)) {
        result[key] = await this.buildRepeaterValue(
          value as RepeaterInput[],
          element,
          language,
          sectionId,
          context?.storedElements?.[key],
        );
        continue;
      }

      const resolved = await this.resolveValue(value, element, language, elements, context);

      if (element.maxSize && !isClearValue(value)) {
        const resolvedStr = String(resolved ?? '');
        if (resolvedStr.length > element.maxSize) {
          const friendlyName = element.alias || element.name;
          throw new Error(
            `Field "${friendlyName}" exceeds max size: ${resolvedStr.length} characters (max ${element.maxSize})`,
          );
        }
      }

      result[key] = resolved;
    }

    return result;
  }

  /**
   * Builds a repeater value array from developer-friendly input.
   * Each repeater item gets its own element key resolution using the
   * repeater's sub-content-type elements from contentTypeElementConfiguration.
   * Each item's `repeaterId` is used as its `fromContentId` for SS links, so links
   * inside a repeater originate from the item rather than the parent content.
   *
   * `storedValue` is the field's stored value, when there is one. An item whose `id`
   * is one of its stored items keeps that ID and starts from the stored values, so
   * values it doesn't pass and files written back as read are kept. Terminalfour only
   * keeps a stored file in the item it belongs to, so every other item gets a new
   * temporary negative ID. Listing a stored item twice throws, because Terminalfour
   * accepts the repeated ID and then fails every later save of the content.
   */
  async buildRepeaterValue(
    items: RepeaterInput[],
    element: TemplateElement,
    language: string,
    sectionId: number,
    storedValue?: unknown,
  ): Promise<unknown[]> {
    this.assertRepeaterItemCount(element, items.length);
    const config = element.contentTypeElementConfiguration;
    const repeaterElements = config?.contentTypeDTO?.contentTypeElements;
    if (!repeaterElements || repeaterElements.length === 0) return items;

    const storedItems = storedRepeaterItemsById(storedValue);
    assertStoredItemsListedOnce(items, storedItems, element);
    const result: RawRepeaterItem[] = [];
    for (const item of items) {
      const storedItem = item.id === undefined ? undefined : storedItems.get(item.id);
      const repeaterId = storedItem?.repeaterId ?? newRepeaterId();
      const storedElements = storedItem?.repeaterContent.elements;
      const repeaterContext: ResolveContext = {
        fromSectionId: sectionId,
        fromContentId: repeaterId,
        storedElements,
      };

      const elements = await this.buildElements(
        item.fields,
        repeaterElements,
        item.name,
        language,
        sectionId,
        repeaterContext,
      );

      result.push({
        repeaterId,
        repeaterContent: {
          name: item.name,
          elements: { ...storedElements, ...elements },
        },
      });
    }

    return result;
  }

  async getList(listId: number, language: string): Promise<ListResponse> {
    const cached = this.listCache.get(listId);
    if (cached) return cached;
    const requestEpoch = getCacheEpoch();

    const list = await this.httpClient.request<ListResponse>({
      method: 'GET',
      path: `/list/${listId}/${language}?override=false`,
    });
    this.listCache.set(listId, list, requestEpoch);
    return list;
  }

  /**
   * Resolves a list item name to `listId:itemId`. A value already in that
   * format passes through. When `allowFreeText` is set (keyword selectors), a
   * name that isn't in the list is returned as free text instead of throwing.
   */
  private async resolveItemName(
    name: string,
    listId: number,
    language: string,
    elementName?: string,
    allowFreeText = false,
  ): Promise<string> {
    if (/^\d+:\d+$/.test(name)) return name;

    const list = await this.getList(listId, language);
    const item = list.items.find(
      (i) => i.name.toLowerCase() === name.toLowerCase(),
    );

    if (!item) {
      if (allowFreeText) return name;

      const validNames = list.items.map((i) => `"${i.name}"`).join(', ');
      const fieldContext = elementName ? ` for field "${elementName}"` : '';
      throw new Error(
        `Invalid list value "${name}"${fieldContext}. Valid options are: ${validNames}`,
      );
    }

    return `${list.id}:${item.id}`;
  }

  private resolveDate(value: unknown): number {
    if (value instanceof Date) return value.getTime();
    if (typeof value === 'number') return value;
    if (typeof value === 'string') return new Date(value).getTime();
    return 0;
  }

  /** Select Box, Radio Button — single list value: "listId:itemId" */
  private async resolveSingleList(
    value: unknown,
    listId: number,
    language: string,
    elementName?: string,
  ): Promise<string> {
    return this.resolveItemName(String(value), listId, language, elementName);
  }

  /** Checkbox, Multiple Select — "listId:id1,id2" */
  private async resolveCheckbox(
    value: unknown,
    listId: number,
    language: string,
    elementName?: string,
  ): Promise<string> {
    const items = Array.isArray(value) ? value : [value];
    const list = await this.getList(listId, language);

    const ids: number[] = [];
    for (const item of items) {
      const str = String(item);
      const found = list.items.find(
        (i) => i.name.toLowerCase() === str.toLowerCase(),
      );
      if (!found) {
        const validNames = list.items.map((i) => `"${i.name}"`).join(', ');
        const fieldContext = elementName ? ` for field "${elementName}"` : '';
        throw new Error(
          `Invalid list value "${str}"${fieldContext}. Valid options are: ${validNames}`,
        );
      }
      ids.push(found.id);
    }

    return ids.length > 0 ? `${list.id}:${ids.join(',')}` : '';
  }

  /** Multi-Select — "listId:id1;listId:id2" */
  private async resolveMultiSelect(
    value: unknown,
    listId: number,
    language: string,
    elementName?: string,
  ): Promise<string> {
    const items = Array.isArray(value) ? value : [value];
    const list = await this.getList(listId, language);

    const parts: string[] = [];
    for (const item of items) {
      const str = String(item);
      const found = list.items.find(
        (i) => i.name.toLowerCase() === str.toLowerCase(),
      );
      if (!found) {
        const validNames = list.items.map((i) => `"${i.name}"`).join(', ');
        const fieldContext = elementName ? ` for field "${elementName}"` : '';
        throw new Error(
          `Invalid list value "${str}"${fieldContext}. Valid options are: ${validNames}`,
        );
      }
      parts.push(`${list.id}:${found.id}`);
    }

    return parts.join(';');
  }

  /** Cascading List — "listId1:itemId1, listId2:itemId2" */
  private async resolveCascadingList(
    value: unknown,
    listId: number,
    language: string,
    elementName?: string,
  ): Promise<string> {
    const items = Array.isArray(value) ? value : [value];
    const parts: string[] = [];

    let currentListId = listId;
    for (const item of items) {
      const str = String(item);

      if (/^\d+:\d+$/.test(str)) {
        parts.push(str);
        const list = await this.getList(currentListId, language);
        const matched = list.items.find((i) => `${list.id}:${i.id}` === str);
        if (matched && matched.sublist) currentListId = matched.sublist;
        continue;
      }

      const list = await this.getList(currentListId, language);
      const found = list.items.find(
        (i) => i.name.toLowerCase() === str.toLowerCase(),
      );
      if (!found) {
        const validNames = list.items.map((i) => `"${i.name}"`).join(', ');
        const fieldContext = elementName ? ` for field "${elementName}"` : '';
        throw new Error(
          `Invalid cascading list value "${str}"${fieldContext}. Valid options at this level are: ${validNames}`,
        );
      }
      parts.push(`${list.id}:${found.id}`);
      if (found.sublist) currentListId = found.sublist;
    }

    return parts.join(', ');
  }

  /** Group Select — comma-separated group IDs */
  private resolveGroupSelect(value: unknown): string {
    if (Array.isArray(value)) return value.join(',');
    return String(value);
  }

  /**
   * Keyword Selector — OR items comma-separated, AND groups with &&.
   * A plain string passes through unchanged, as it is either already formatted
   * or simple free text. Items not found in the list are sent as free text.
   */
  private async resolveKeywordSelector(
    value: unknown,
    listId: number,
    language: string,
  ): Promise<string> {
    if (typeof value === 'string') return value;

    const input = value as KeywordSelectorInput;
    if (!input?.or) return String(value);

    const parts: string[] = [];

    for (const item of input.or) {
      if (typeof item === 'string') {
        parts.push(await this.resolveItemName(item, listId, language, undefined, true));
      } else if (item && typeof item === 'object' && 'and' in item) {
        const andParts: string[] = [];
        for (const andItem of item.and) {
          andParts.push(await this.resolveItemName(andItem, listId, language, undefined, true));
        }
        parts.push(andParts.join('&&'));
      }
    }

    return parts.join(',');
  }

  /**
   * File/Image — upload file via POST /upload/ and return element value.
   * A value already in the API format (it has a `code` property) passes
   * through. A value as read is mapped back by {@link storedFileFor}. A plain
   * file path string is treated as a `FileInput`.
   */
  private async resolveFileUpload(
    value: unknown,
    element: TemplateElement,
    context?: ResolveContext,
  ): Promise<unknown> {
    if (value && typeof value === 'object' && 'code' in value) {
      return value;
    }
    if (isReadFileValue(value)) return storedFileFor(value, element, context);

    if (typeof value === 'string' && !value.startsWith('{')) {
      value = { file: value } as FileInput;
    }

    if (!isFileInput(value)) return value;

    const filename = deriveFilename(value);
    const blob = await resolveFileToBlob(value.file);

    const formData = new FormData();
    formData.append('file', blob, filename);
    formData.append('filename', filename);
    formData.append('elementID', String(element.id));

    const response = await this.httpClient.request<UploadResponse>({
      method: 'POST',
      path: '/upload/',
      multipart: true,
      formData,
    });

    return {
      existingFile: false,
      code: response.code,
      preferredFilename: response.name,
    };
  }

  /**
   * Section/Content Link — create SS record and return T4 tag.
   *
   * - A string value is treated as an existing T4 tag and passes through.
   * - The link text is the provided `linkText`, else the target content's
   *   name, else the target section's name.
   * - For content links, the content name is appended to the section path.
   */
  private async resolveSectionContentLink(
    value: unknown,
    language: string,
    context?: ResolveContext,
  ): Promise<string> {
    if (typeof value === 'string') return value;

    if (!isSectionContentLinkInput(value) || !context) return String(value ?? '');

    const toSectionId = value.sectionId;
    const toContentId = value.contentId ?? 0;

    const targetSection = await this.httpClient.request<SectionPathDTO>({
      method: 'GET',
      path: `/hierarchy/${toSectionId}/${language}`,
    });

    let linkText = value.linkText;
    if (!linkText) {
      if (toContentId) {
        const content = await this.httpClient.request<{ name: string }>({
          method: 'GET',
          path: `/content/${toSectionId}/${toContentId}/${language}`,
        });
        linkText = content.name;
      } else {
        linkText = targetSection.name;
      }
    }

    let path = targetSection.path || targetSection.name;
    if (toContentId && linkText) {
      path = `${path} &raquo; ${linkText}`;
    }

    const sslResponse = await this.httpClient.request<SslResponse>({
      method: 'PUT',
      path: '/ssl',
      body: {
        useDefaultLinkText: false,
        fromSection: context.fromSectionId,
        toSection: toSectionId,
        fromContent: context.fromContentId,
        toContent: toContentId,
        linkText,
        language,
        toLanguage: language,
        attributes: null,
        path,
        active: true,
      },
    });

    return `<t4 sslink_id="${sslResponse.id}" type="sslink" />`;
  }

  /** Regex to match anchor tags that are SS link markers (have data-section-id attribute) */
  private static readonly SSLINK_ANCHOR_REGEX = /<a\s+[^>]*data-section-id="(\d+)"[^>]*>([^<]*)<\/a>/gi;

  /**
   * Reverts friendly anchor elements in HTML back to T4 SS link tags.
   * - Existing links (data-t4-sslink="39") → `<t4 type="sslink" sslink_id="39"/>`
   * - New links (no data-t4-sslink or data-t4-sslink="new") → creates SS record via PUT /ssl, then inserts the tag
   * - A `data-linktext` attribute, even an empty one, takes priority over the anchor's inner text.
   * - Without a `context` a new link can't be created, so the anchor is left as-is. This shouldn't happen in normal flow.
   */
  private async revertHtmlSsLinks(
    value: unknown,
    language: string,
    context?: ResolveContext,
  ): Promise<unknown> {
    if (typeof value !== 'string') return value;

    if (!value.includes('data-section-id')) return value;

    const regex = new RegExp(ElementResolver.SSLINK_ANCHOR_REGEX.source, ElementResolver.SSLINK_ANCHOR_REGEX.flags);
    const matches: Array<{ full: string; sslId: string; linkText: string; sectionId: number; contentId: number }> = [];

    let match: RegExpExecArray | null;
    while ((match = regex.exec(value)) !== null) {
      const full = match[0];
      const innerText = match[2];
      const sectionId = parseInt(match[1], 10);

      const sslIdMatch = full.match(/data-t4-sslink="([^"]*)"/);
      const contentMatch = full.match(/data-content-id="(\d+)"/);
      const linkTextMatch = full.match(/data-linktext="([^"]*)"/);

      const linkText = linkTextMatch !== null ? linkTextMatch[1] : innerText;

      matches.push({
        full,
        sslId: sslIdMatch ? sslIdMatch[1] : '',
        linkText,
        sectionId,
        contentId: contentMatch ? parseInt(contentMatch[1], 10) : 0,
      });
    }

    if (matches.length === 0) return value;

    let result = value;
    for (const { full, sslId, linkText, sectionId, contentId } of matches) {
      let t4Tag: string;

      if (sslId && sslId !== 'new' && /^\d+$/.test(sslId)) {
        t4Tag = `<t4 type="sslink" sslink_id="${sslId}"/>`;
      } else if (context && sectionId) {
        const targetSection = await this.httpClient.request<{ path: string; name: string }>({
          method: 'GET',
          path: `/hierarchy/${sectionId}/${language}`,
        });

        const path = contentId && linkText
          ? `${targetSection.path || targetSection.name} &raquo; ${linkText}`
          : targetSection.path || targetSection.name;

        const sslResponse = await this.httpClient.request<{ id: number }>({
          method: 'PUT',
          path: '/ssl',
          body: {
            useDefaultLinkText: false,
            fromSection: context.fromSectionId,
            toSection: sectionId,
            fromContent: context.fromContentId,
            toContent: contentId,
            linkText,
            language,
            toLanguage: language,
            attributes: null,
            path,
            active: true,
          },
        });

        t4Tag = `<t4 type="sslink" sslink_id="${sslResponse.id}"/>`;
      } else {
        continue;
      }

      result = result.replace(full, t4Tag);
    }

    return result;
  }
}

/**
 * Maps a File or Image value as read back to the stored value it came from.
 * Terminalfour keeps a stored file only in the field (and Repeater item) it was read
 * from, and silently drops it anywhere else, so a value as read that doesn't match the
 * stored file of this field throws instead. An empty value as read clears the field.
 */
function storedFileFor(value: ReadFileValue, element: TemplateElement, context?: ResolveContext): unknown {
  const stored = context?.storedElements?.[`${element.name}#${element.id}:${element.type}`];
  if (isStoredFileNamed(stored, value.filename)) return stored;
  if (value.filename === null) return CLEARED_FILE_VALUE;
  throw new Error(
    `The file "${value.filename}" in field "${friendlyNameOf(element)}" can only be written back to the field and Repeater item it was read from. Upload it again with a file path or { file, filename }.`,
  );
}

/** Throws when a stored Repeater item is listed more than once. */
function assertStoredItemsListedOnce(
  items: RepeaterInput[],
  storedItems: Map<number, RawRepeaterItem>,
  element: TemplateElement,
): void {
  const listed = new Set<number>();
  for (const { id } of items) {
    if (id === undefined || !storedItems.has(id)) continue;
    if (listed.has(id)) {
      throw new Error(
        `Field "${friendlyNameOf(element)}" lists Repeater item ${id} more than once. Each stored item can appear only once.`,
      );
    }
    listed.add(id);
  }
}
