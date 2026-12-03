import { HttpClient } from '../http-client.js';
import { decodeHtmlEntities, readPrimaryGroup, readSharedGroups, writePrimaryGroup, writeSharedGroups, assertGroupsValid, assertRequired, RawPrimaryGroup, assertKnownKeys, declareUpdateOptions } from '../utils.js';
import { LayoutLookups, LayoutOptions, LayoutProcessor, PAGE_LAYOUT_PROCESSOR_TYPE, PAGE_PROCESSOR_NAMES, resolveFileExtension, resolveProcessorId, resolveSyntaxId } from '../layout-lookups.js';

/** Friendly processor keys accepted for page layouts. */
export type PageLayoutProcessor = LayoutProcessor;

/** Processor used by `create()` when none is passed. Resolved by name on the instance. */
const DEFAULT_PAGE_PROCESSOR: PageLayoutProcessor = 'handlebars';

/** Syntax used by `create()` when none is passed. Resolved by name on the instance. */
const DEFAULT_PAGE_SYNTAX = 'HTML/XML';

/** Raw page layout from the API */
interface RawPageLayout {
  id: number;
  name: string;
  description?: string;
  primaryGroup?: RawPrimaryGroup;
  sharedGroups?: Array<{ id: number }>;
  [key: string]: unknown;
}

/** Raw page layout detail from GET /pageLayout/{id} */
interface RawPageLayoutDetail {
  id: number;
  name: string;
  description?: string;
  headerCode?: string;
  footerCode?: string;
  stylesheetCode?: string;
  fileExtension?: string;
  syntaxType?: number | string;
  layoutProcessor?: number | string;
  primaryGroup?: RawPrimaryGroup;
  sharedGroups?: Array<{ id: number }>;
  [key: string]: unknown;
}

/** A page layout summary returned from list() */
export interface PageLayoutSummary {
  id: number;
  name: string;
  description: string;
  /** Owning group ID. `0` means no primary group. */
  primaryGroup: number;
  sharedGroups: number[];
}

/** Values of the instance-resolved fields as last read from / written to the server. */
interface ResolvedBaseline {
  syntax: string;
  processor: string;
  fileExtension: string;
}

/** A mutable page layout object. */
export class PageLayout {
  readonly id: number;
  name: string;
  description: string;
  headerCode: string;
  footerCode: string;
  /** File extension, or `''` for None. Validated against the instance on `save()` when changed. */
  fileExtension: string;
  /** Syntax name (e.g. `'HTML/XML'`). Resolved against the instance on `save()` when changed. */
  syntax: string;
  /**
   * Processor key: `'t4-tags'`, `'handlebars'` or `'programmable-layouts'`. May read back as a
   * raw API name or `unknown (id)` for processors outside those keys; such values are sent
   * unchanged on `save()`, but setting a new value must be one of the three keys.
   */
  processor: string;
  /** Owning group ID. 0 = no primary group (Global). */
  primaryGroup: number;
  /** Group IDs this page layout is shared with. */
  sharedGroups: number[];

  private readonly _httpClient!: HttpClient;
  private _rawData!: RawPageLayoutDetail;
  private readonly _lookups!: LayoutLookups;
  private _baseline!: ResolvedBaseline;

  /** @internal Construct via `t4.pageLayouts.get()` / `create()`. */
  constructor(
    raw: RawPageLayoutDetail,
    httpClient: HttpClient,
    syntax: string,
    processor: string,
    lookups: LayoutLookups,
  ) {
    this.id = raw.id;
    this.name = decodeHtmlEntities(raw.name);
    this.description = decodeHtmlEntities(raw.description ?? '');
    this.headerCode = raw.headerCode ?? '';
    this.footerCode = raw.footerCode ?? '';
    this.fileExtension = raw.fileExtension ?? '';
    this.syntax = syntax;
    this.processor = processor;
    this.primaryGroup = readPrimaryGroup(raw.primaryGroup);
    this.sharedGroups = readSharedGroups(raw.sharedGroups);
    Object.defineProperty(this, '_httpClient', { value: httpClient, enumerable: false });
    Object.defineProperty(this, '_rawData', { value: raw, enumerable: false, writable: true });
    Object.defineProperty(this, '_lookups', { value: lookups, enumerable: false });
    Object.defineProperty(this, '_baseline', { value: this.currentResolvedValues(), enumerable: false, writable: true });
  }

  private currentResolvedValues(): ResolvedBaseline {
    return { syntax: this.syntax, processor: this.processor, fileExtension: this.fileExtension };
  }

  /**
   * Persists current property values to the server via PUT.
   *
   * `syntax`, `processor` and `fileExtension` are only resolved against the instance when they
   * differ from the last read/saved value; unchanged values are sent as their existing raw IDs,
   * so a layout with an unmapped processor can still have unrelated fields saved. A changed value
   * that can't be resolved throws before any request is sent.
   */
  async save(): Promise<void> {
    assertRequired(this.name, 'Page layout name');
    assertGroupsValid(this.primaryGroup, this.sharedGroups);

    const baseline = this._baseline;
    const syntaxId = this.syntax === baseline.syntax
      ? this._rawData.syntaxType
      : await resolveSyntaxId(this._lookups, this.syntax);
    const processorId = this.processor === baseline.processor
      ? this._rawData.layoutProcessor
      : await resolveProcessorId(this._lookups, this.processor);
    const fileExtension = this.fileExtension === baseline.fileExtension
      ? this.fileExtension
      : await resolveFileExtension(this._lookups, this.fileExtension);

    const updated: RawPageLayoutDetail = {
      ...this._rawData,
      name: this.name,
      description: this.description,
      headerCode: this.headerCode,
      footerCode: this.footerCode,
      fileExtension,
      syntaxType: String(syntaxId),
      layoutProcessor: String(processorId),
      primaryGroup: writePrimaryGroup(this.primaryGroup) as RawPrimaryGroup,
      sharedGroups: writeSharedGroups(this.sharedGroups),
    };

    await this._httpClient.request<void>({
      method: 'PUT',
      path: `/pageLayout/${this.id}`,
      body: updated,
    });

    this._rawData = updated;
    this.fileExtension = fileExtension;
    this._baseline = this.currentResolvedValues();
  }
}

/**
 * Resource for page layout operations.
 */
/** Options accepted by `pageLayouts.update()`. */
export interface UpdatePageLayoutData {
  name?: string;
  description?: string;
  headerCode?: string;
  footerCode?: string;
  fileExtension?: string;
  syntax?: string;
  processor?: PageLayoutProcessor;
  primaryGroup?: number;
  sharedGroups?: number[];
}

export const PAGE_LAYOUT_UPDATE_OPTIONS = declareUpdateOptions<UpdatePageLayoutData>({
  name: true, description: true, headerCode: true, footerCode: true, fileExtension: true,
  syntax: true, processor: true, primaryGroup: true, sharedGroups: true,
});

export class PageLayoutResource {
  private readonly httpClient: HttpClient;
  private readonly lookups: LayoutLookups;

  constructor(httpClient: HttpClient) {
    this.httpClient = httpClient;
    this.lookups = new LayoutLookups(httpClient, PAGE_LAYOUT_PROCESSOR_TYPE, PAGE_PROCESSOR_NAMES);
  }

  /** The syntaxes, processors and file extensions page layouts can use on this instance. */
  options(): Promise<LayoutOptions> {
    return this.lookups.options();
  }

  private async buildPageLayout(raw: RawPageLayoutDetail): Promise<PageLayout> {
    const [syntax, processor] = await Promise.all([
      this.lookups.readSyntax(raw.syntaxType),
      this.lookups.readProcessor(raw.layoutProcessor),
    ]);
    return new PageLayout(raw, this.httpClient, syntax, processor, this.lookups);
  }

  /** Lists all page layouts. */
  async list(): Promise<PageLayoutSummary[]> {
    const raw = await this.httpClient.request<RawPageLayout[]>({
      method: 'GET',
      path: '/pageLayout',
    });
    return raw.map((l) => ({
      id: l.id,
      name: decodeHtmlEntities(l.name),
      description: decodeHtmlEntities(l.description ?? ''),
      primaryGroup: readPrimaryGroup(l.primaryGroup),
      sharedGroups: readSharedGroups(l.sharedGroups),
    }));
  }

  /** Gets a single page layout by ID. Returns a mutable PageLayout object. */
  async get(id: number): Promise<PageLayout> {
    const raw = await this.httpClient.request<RawPageLayoutDetail>({ method: 'GET', path: `/pageLayout/${id}` });
    return this.buildPageLayout(raw);
  }

  /**
   * Updates a page layout's properties (immutable pattern). Delegates to `PageLayout.save()`,
   * so changed `syntax`, `processor` and `fileExtension` values are resolved against the
   * instance and throw when they can't be.
   */
  async update(id: number, data: UpdatePageLayoutData): Promise<PageLayout> {
    assertKnownKeys(data, PAGE_LAYOUT_UPDATE_OPTIONS, 'pageLayouts.update()');
    const layout = await this.get(id);
    if (data.name !== undefined) layout.name = data.name;
    if (data.description !== undefined) layout.description = data.description;
    if (data.headerCode !== undefined) layout.headerCode = data.headerCode;
    if (data.footerCode !== undefined) layout.footerCode = data.footerCode;
    if (data.fileExtension !== undefined) layout.fileExtension = data.fileExtension;
    if (data.syntax !== undefined) layout.syntax = data.syntax;
    if (data.processor !== undefined) layout.processor = data.processor;
    if (data.primaryGroup !== undefined) layout.primaryGroup = data.primaryGroup;
    if (data.sharedGroups !== undefined) layout.sharedGroups = data.sharedGroups;
    await layout.save();
    return layout;
  }

  /**
   * Creates a new page layout. Every instance-specific value is resolved against the instance —
   * nothing is hardcoded:
   * - `processor` defaults to `'handlebars'`; throws if it isn't available.
   * - `syntax` defaults to `'HTML/XML'` (matched by name); throws if it isn't available.
   * - `fileExtension` defaults to None (`''`) with no lookup; an explicit value is validated and
   *   a failed lookup throws rather than creating the layout without it.
   */
  async create(data: {
    name: string;
    description?: string;
    headerCode?: string;
    footerCode?: string;
    syntax?: string;
    processor?: PageLayoutProcessor;
    fileExtension?: string;
    primaryGroup?: number;
    sharedGroups?: number[];
  }): Promise<PageLayout> {
    assertRequired(data.name, 'Page layout name');
    assertGroupsValid(data.primaryGroup ?? 0, data.sharedGroups);

    const syntaxId = await resolveSyntaxId(this.lookups, data.syntax || DEFAULT_PAGE_SYNTAX);
    const processorId = await resolveProcessorId(this.lookups, data.processor ?? DEFAULT_PAGE_PROCESSOR);
    const fileExtension = await resolveFileExtension(this.lookups, data.fileExtension ?? '');

    const raw = await this.httpClient.request<RawPageLayoutDetail>({
      method: 'POST',
      path: '/pageLayout',
      body: {
        name: data.name,
        description: data.description ?? '',
        headerCode: data.headerCode ?? '',
        footerCode: data.footerCode ?? '',
        fileExtension,
        syntaxType: String(syntaxId),
        layoutProcessor: String(processorId),
        sharedGroups: writeSharedGroups(data.sharedGroups),
        primaryGroup: writePrimaryGroup(data.primaryGroup ?? 0),
      },
    });

    return this.buildPageLayout(raw);
  }

  /** Deletes a page layout by ID. */
  async delete(id: number): Promise<void> {
    await this.httpClient.request<void>({
      method: 'DELETE',
      path: `/pageLayout/${id}`,
    });
  }
}
