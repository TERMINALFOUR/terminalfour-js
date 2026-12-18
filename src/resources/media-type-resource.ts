import { HttpClient } from '../http-client.js';
import { formatFileSize, parseFileSize, assertRequired, assertKnownKeys, declareUpdateOptions } from '../utils.js';

/** Layout (formatter) for a media type */
export interface MediaTypeLayout {
  name: string;
  default: boolean;
}

/** Raw API response shape from GET /mediaType/ and GET /mediaType/{id} */
interface RawMediaType {
  id: number;
  name: string;
  permittedExtensions: string;
  enableParseForTags: boolean;
  maxSize: number;
  formatters: Array<{ mediaTypeID: number; mediaLayout: string; isDefault: boolean }>;
  isBinary: boolean;
}

/** Raw API response shape from GET /mediaType/ (list endpoint uses slightly different field names) */
interface RawMediaTypeListItem {
  id: number;
  name: string;
  permittedExtensions: string;
  parseForTagsEnabled: boolean;
  maxSize: number;
  formats: Array<{ mediaTypeID: number; mediaLayout: string; default: boolean }>;
  binary: boolean;
  permittedExtensionsFormatted: string[];
  defaultFormat?: { mediaLayout: string; default: boolean };
}

/** Data exposed on a MediaType model */
export interface MediaTypeData {
  id: number;
  name: string;
  extensions: string[];
  binary: boolean;
  parseForTags: boolean;
  maxSize: string | null;
  layouts: MediaTypeLayout[];
  defaultLayout: string;
}

/** The name of the layout marked as the default, or `''` when none is. */
function defaultLayoutName(layouts: MediaTypeLayout[]): string {
  return layouts.find((l) => l.default)?.name ?? '';
}

/**
 * Copies `layouts` with only the layout named `defaultLayout` marked as the
 * default. The caller's layout objects are left unchanged. Throws, listing the
 * layout names, when no layout has that name. An empty list is returned as is,
 * so the "at least one layout" rule reports it.
 */
function markDefaultLayout(layouts: MediaTypeLayout[], defaultLayout: string): MediaTypeLayout[] {
  if (layouts.length > 0 && !layouts.some((l) => l.name === defaultLayout)) {
    const names = layouts.map((l) => `"${l.name}"`).join(', ');
    throw new Error(`Default layout "${defaultLayout}" is not one of the layouts: ${names}`);
  }
  return layouts.map((l) => ({ ...l, default: l.name === defaultLayout }));
}

function mapFromDetail(raw: RawMediaType): MediaTypeData {
  const layouts: MediaTypeLayout[] = (raw.formatters ?? []).map((f) => ({
    name: f.mediaLayout,
    default: f.isDefault,
  }));
  return {
    id: raw.id,
    name: raw.name,
    extensions: raw.permittedExtensions
      ? raw.permittedExtensions.split(',').map((s) => s.trim()).filter(Boolean)
      : [],
    binary: raw.isBinary,
    parseForTags: raw.enableParseForTags,
    maxSize: raw.maxSize > 0 ? formatFileSize(raw.maxSize) : null,
    layouts,
    defaultLayout: defaultLayoutName(layouts),
  };
}

function mapFromListItem(raw: RawMediaTypeListItem): MediaTypeData {
  const layouts: MediaTypeLayout[] = (raw.formats ?? []).map((f) => ({
    name: f.mediaLayout,
    default: f.default,
  }));
  return {
    id: raw.id,
    name: raw.name,
    extensions: raw.permittedExtensionsFormatted ?? (raw.permittedExtensions
      ? raw.permittedExtensions.split(',').map((s) => s.trim()).filter(Boolean)
      : []),
    binary: raw.binary,
    parseForTags: raw.parseForTagsEnabled,
    maxSize: raw.maxSize > 0 ? formatFileSize(raw.maxSize) : null,
    layouts,
    defaultLayout: defaultLayoutName(layouts),
  };
}

/**
 * Throws unless the media type permits at least one file extension and has at
 * least one layout. `create()` and `save()` (and so `update()`) share this rule,
 * so a type can't be emptied after it is created.
 */
function assertHasExtensionsAndLayouts(data: { extensions?: string[]; layouts?: MediaTypeLayout[] }): void {
  if (!data.extensions?.length) throw new Error('At least one file extension is required');
  if (!data.layouts?.length) throw new Error('At least one layout is required');
}

function validateMediaType(data: { binary?: boolean; parseForTags?: boolean; layouts?: MediaTypeLayout[] }): void {
  if (data.binary && data.parseForTags) {
    throw new Error('parseForTags cannot be true when binary is true. Tag parsing is only applicable to non-binary (text) media types.');
  }
  if (data.layouts && data.layouts.length > 0) {
    const hasDefault = data.layouts.some((l) => l.default);
    if (!hasDefault) {
      throw new Error('At least one layout must be set as default.');
    }
  }
}

/**
 * A mutable media type object. Modify properties and call save() to persist.
 */
export class MediaType implements MediaTypeData {
  readonly id: number;
  name: string;
  extensions: string[];
  binary: boolean;
  parseForTags: boolean;
  maxSize: string | null;
  layouts: MediaTypeLayout[];
  defaultLayout: string;

  private readonly _httpClient!: HttpClient;
  /** The `defaultLayout` last read or saved, so `save()` can tell whether the caller changed it. */
  private _savedDefaultLayout!: string;

  constructor(data: MediaTypeData, httpClient: HttpClient) {
    this.id = data.id;
    this.name = data.name;
    this.extensions = data.extensions;
    this.binary = data.binary;
    this.parseForTags = data.parseForTags;
    this.maxSize = data.maxSize;
    this.layouts = data.layouts;
    this.defaultLayout = data.defaultLayout;
    Object.defineProperty(this, '_httpClient', { value: httpClient, enumerable: false });
    Object.defineProperty(this, '_savedDefaultLayout', { value: data.defaultLayout, enumerable: false, writable: true });
  }

  /**
   * Persists current property values to the server via PUT.
   *
   * - When `defaultLayout` changed since it was read (or last saved), the layout
   *   it names becomes the only default. Otherwise the `default` flags in
   *   `layouts` decide, so reassigning `layouts` keeps the defaults it carries.
   * - Throws before the PUT when the name is blank, there are no extensions or
   *   layouts (the same rules as `create()`), `defaultLayout` names a layout that
   *   isn't in `layouts`, or no layout is the default.
   * - The layouts are copied, so layout objects the caller assigned are never
   *   changed. After the PUT, `layouts` and `defaultLayout` hold what was saved.
   */
  async save(): Promise<void> {
    assertRequired(this.name, 'Media type name');
    assertHasExtensionsAndLayouts(this);
    const layouts = this._layoutsToSave();
    validateMediaType({ binary: this.binary, parseForTags: this.parseForTags, layouts });

    const body = {
      id: this.id,
      name: this.name,
      permittedExtensions: this.extensions.join(','),
      enableParseForTags: this.parseForTags,
      maxSize: String(this.maxSize != null ? parseFileSize(this.maxSize) : 0),
      formatters: layouts.map((l) => ({
        isDefault: l.default,
        mediaLayout: l.name,
      })),
      isBinary: this.binary,
    };

    await this._httpClient.request<void>({
      method: 'PUT',
      path: `/mediaType/${this.id}`,
      body,
    });
    this.layouts = layouts;
    this.defaultLayout = defaultLayoutName(layouts);
    this._savedDefaultLayout = this.defaultLayout;
  }

  private _layoutsToSave(): MediaTypeLayout[] {
    const defaultLayoutChanged = this.defaultLayout !== this._savedDefaultLayout;
    if (defaultLayoutChanged && this.defaultLayout) return markDefaultLayout(this.layouts, this.defaultLayout);
    return this.layouts.map((l) => ({ ...l }));
  }
}

/** Size input: number (bytes), string ('2 KB'), or null (unlimited) */
type SizeInput = number | string | null;

/**
 * Resource for media type operations.
 * Accessible via `t4.mediaTypes`.
 */
/** Options accepted by `mediaTypes.update()`. */
export interface UpdateMediaTypeData {
  name?: string;
  extensions?: string[];
  binary?: boolean;
  parseForTags?: boolean;
  maxSize?: SizeInput;
  layouts?: MediaTypeLayout[];
  defaultLayout?: string;
}

export const MEDIA_TYPE_UPDATE_OPTIONS = declareUpdateOptions<UpdateMediaTypeData>({
  name: true, extensions: true, binary: true, parseForTags: true, maxSize: true, layouts: true, defaultLayout: true,
});

export class MediaTypeResource {
  private readonly httpClient: HttpClient;

  constructor(httpClient: HttpClient) {
    this.httpClient = httpClient;
  }

  /** Lists all media types. */
  async list(): Promise<MediaType[]> {
    const raw = await this.httpClient.request<RawMediaTypeListItem[]>({
      method: 'GET',
      path: '/mediaType/',
    });
    return raw.map((r) => new MediaType(mapFromListItem(r), this.httpClient));
  }

  /** Gets a single media type by ID. Returns a mutable MediaType object. */
  async get(id: number): Promise<MediaType> {
    const raw = await this.httpClient.request<RawMediaType>({
      method: 'GET',
      path: `/mediaType/${id}`,
    });
    return new MediaType(mapFromDetail(raw), this.httpClient);
  }

  /**
   * Updates a media type's properties (immutable pattern).
   * `layouts` without `defaultLayout` keeps the `default` flags it carries. A
   * passed `defaultLayout` makes that layout the only default, even when it is
   * already the stored default.
   */
  async update(id: number, data: UpdateMediaTypeData): Promise<MediaType> {
    assertKnownKeys(data, MEDIA_TYPE_UPDATE_OPTIONS, 'mediaTypes.update()');
    const mt = await this.get(id);
    if (data.name !== undefined) mt.name = data.name;
    if (data.extensions !== undefined) mt.extensions = data.extensions;
    if (data.binary !== undefined) mt.binary = data.binary;
    if (data.parseForTags !== undefined) mt.parseForTags = data.parseForTags;
    if (data.maxSize !== undefined) mt.maxSize = data.maxSize != null ? (typeof data.maxSize === 'number' ? formatFileSize(data.maxSize) : data.maxSize) : null;
    if (data.layouts !== undefined) mt.layouts = data.layouts;
    if (data.defaultLayout) mt.layouts = markDefaultLayout(mt.layouts, data.defaultLayout);
    if (data.defaultLayout !== undefined) mt.defaultLayout = data.defaultLayout;
    await mt.save();
    return mt;
  }

  /**
   * Creates a new media type.
   * - When `defaultLayout` is given, the layout it names becomes the only default; otherwise the `default` flags in `data.layouts` decide. The caller's layout objects are not changed, and an unknown `defaultLayout` throws before the POST.
   * - The create response returns `id: 0`, so the new type is found by name in the listing and then fetched by its real id.
   */
  async create(data: {
    name: string;
    extensions: string[];
    binary: boolean;
    parseForTags?: boolean;
    maxSize?: SizeInput;
    layouts: MediaTypeLayout[];
    defaultLayout?: string;
  }): Promise<MediaType> {
    if (!data.name?.trim()) throw new Error('Media type name is required');
    assertHasExtensionsAndLayouts(data);

    const layouts = data.defaultLayout ? markDefaultLayout(data.layouts, data.defaultLayout) : data.layouts;
    const parseForTags = data.parseForTags ?? false;

    if (data.binary && data.parseForTags) {
      throw new Error('parseForTags cannot be true when binary is true. Tag parsing is only applicable to non-binary (text) media types.');
    }

    validateMediaType({ binary: data.binary, parseForTags, layouts });

    const body = {
      name: data.name,
      permittedExtensions: data.extensions.join(','),
      enableParseForTags: parseForTags,
      maxSize: String(data.maxSize != null ? parseFileSize(data.maxSize) : 0),
      formatters: layouts.map((l) => ({
        isDefault: l.default,
        mediaLayout: l.name,
      })),
      isBinary: data.binary,
    };

    await this.httpClient.request<RawMediaType>({
      method: 'POST',
      path: '/mediaType',
      body,
    });

    const all = await this.httpClient.request<RawMediaTypeListItem[]>({
      method: 'GET',
      path: '/mediaType/',
    });
    const created = all.find((t) => t.name === data.name);
    if (!created) throw new Error(`Created media type "${data.name}" but could not find it in the listing`);

    const detail = await this.httpClient.request<RawMediaType>({
      method: 'GET',
      path: `/mediaType/${created.id}`,
    });
    return new MediaType(mapFromDetail(detail), this.httpClient);
  }
}
