import { HttpClient } from '../http-client.js';
import { assertKnownKeys, assertRequired, declareUpdateOptions } from '../utils.js';
import {
  ChannelLanguage,
  ChannelLanguageInput,
  ChannelLookups,
  RawChannelLanguage,
  ResolvedLanguages,
  languageCodeOf,
} from '../channel-lookups.js';
import { buildChannelBody, buildMicrositeBody, NewChannelSettings } from '../channel-requests.js';

export type { ChannelLanguage, ChannelLanguageInput };

/** Raw channel from the API */
interface ApiChannel {
  id: number;
  name: string;
  description: string;
  rootSectionID: number;
  pendingVersionOutputDir: string;
  hasPendingVersion: boolean;
  microSites: ApiChannel[];
  parentID?: number;
  [key: string]: unknown;
}

interface ApiAppliedPageLayout {
  channelID?: number;
  sectionID: number;
  pageLayoutID: number;
  inheritablePageLayoutID?: number | string;
}

/** Raw channel detail from GET /channel/{id} */
interface ApiChannelDetail {
  id: number;
  name: string;
  description: string;
  type?: string;
  defaultLanguage?: string;
  secondaryPublishLanguage?: string;
  parentChannelID?: number;
  rootSectionID: number;
  fileOutputPath: string;
  indexFileName: string;
  baseHref: string;
  siteRoot: string;
  channelPublishURL: string;
  fullTextType: string;
  fullTextExtension: string;
  languages: RawChannelLanguage[];
  microSites: Array<{ id: number; name: string }>;
  permittedFileExtensions: Array<{ extension: string; priority: number }>;
  appliedPageLayout?: ApiAppliedPageLayout;
  channelFullTextDisplayPeriod?: Record<string, unknown>;
  [key: string]: unknown;
}

/** A microsite nested under a channel */
export interface Microsite {
  id: number;
  name: string;
  description: string;
  rootSectionId: number;
  parentId: number;
}

/** A channel returned from list() */
export interface ChannelSummary {
  id: number;
  name: string;
  description: string;
  rootSectionId: number;
  microSites?: Microsite[];
}

/** Settings a microsite takes from its parent channel and can't hold itself. */
const INHERITED_OPTIONS = ['defaultLayout', 'defaultLanguage', 'secondaryPublishLanguage', 'languages'] as const;

const NO_PAGE_LAYOUT = '';

interface ChannelBaseline {
  languageCodes: string[];
  defaultLanguage: string;
  secondaryPublishLanguage: string;
  defaultLayout: string;
  rootSectionId: number;
  pageLayout: string;
}

function inheritedOptionError(option: string): Error {
  return new Error(`"${option}" is inherited from the parent channel and can't be set on a microsite`);
}

function assertNoInheritedOptions(options: object): void {
  const given = INHERITED_OPTIONS.find((option) => (options as Record<string, unknown>)[option] !== undefined);
  if (given) throw inheritedOptionError(given);
}

interface RequiredChannelSettings {
  name: string;
  defaultLayout: string;
  fileOutputPath: string;
  indexFileName: string;
  siteRoot: string;
  defaultFullTextLayout: string;
  fullTextExtension: string;
}

/** Asserts the settings the Terminalfour UI requires on a top-level channel. */
function assertRequiredChannelSettings(settings: RequiredChannelSettings): void {
  assertRequired(settings.name, 'Channel name');
  assertRequired(settings.defaultLayout, 'Default layout');
  assertRequired(settings.fileOutputPath, 'Output directory');
  assertRequired(settings.indexFileName, 'Default filename');
  assertRequired(settings.siteRoot, 'Site root');
  assertRequired(settings.defaultFullTextLayout, 'Fulltext layout');
  assertRequired(settings.fullTextExtension, 'Fulltext file extension');
}

function assertRootSectionGiven(rootSection: number | undefined): asserts rootSection is number {
  if (!Number.isInteger(rootSection)) throw new Error('Root section is required');
}

function toChannelLanguage(language: ChannelLanguageInput): ChannelLanguage {
  if (typeof language === 'string') return { code: language, name: '', charset: '' };
  return { code: language.code, name: language.name ?? '', charset: language.charset ?? '' };
}

function toChannelLanguageFromRaw(raw: RawChannelLanguage): ChannelLanguage {
  return { code: raw.code, name: raw.name, charset: raw.charset };
}

/**
 * Declares `Channel.languages`, whose setter accepts more than its getter returns, which a class
 * field can't express. The constructor defines it on each instance as an enumerable own accessor,
 * so spreads, `Object.keys()` and `JSON.stringify()` include it; a class accessor lives on the
 * prototype, where all three skip it.
 */
export interface Channel {
  /**
   * Published languages. Assign language codes, or objects carrying a `code`; the name and
   * charset are filled in from the instance when the channel is saved.
   */
  get languages(): ChannelLanguage[];
  set languages(value: ChannelLanguageInput[]);
}

/**
 * A channel or microsite. A microsite is a channel with a `parentId`; it takes its layout and
 * languages from its parent, so those settings can't be set on it.
 *
 * Set properties and call `save()` to persist them, or use `channels.update()`. Only values that
 * changed are validated against the instance, so unrelated edits still work on a channel that
 * holds values the SDK can't map.
 */
export class Channel {
  readonly id: number;
  /** ID of the parent channel when this is a microsite, otherwise `undefined`. */
  readonly parentId?: number;
  name: string;
  description: string;
  defaultLayout: string;
  defaultLanguage: string;
  /** Language code, or `''` for none. Must be one of the published `languages`. */
  secondaryPublishLanguage: string;
  /** Root section the channel publishes. A microsite's root must be at or below its parent's. */
  rootSectionId: number;
  fileOutputPath: string;
  indexFileName: string;
  baseHref: string;
  siteRoot: string;
  publishUrl: string;
  defaultFullTextLayout: string;
  fullTextExtension: string;
  /**
   * Name of the page layout applied to the channel's root section, or `unknown (<id>)` when the
   * instance has no layout with that ID. Resolved by name on `save()` when changed.
   */
  pageLayout: string;
  readonly microSites?: Array<{ id: number; name: string }>;
  readonly fileExtensions: string[];
  private _languages!: ChannelLanguage[];
  /** @internal */
  private readonly _httpClient!: HttpClient;
  private readonly _lookups!: ChannelLookups;
  private _rawData!: ApiChannelDetail;
  private _baseline!: ChannelBaseline;

  /** @internal Construct via `t4.channels.get()` / `create()`. */
  constructor(raw: ApiChannelDetail, httpClient: HttpClient, lookups: ChannelLookups, pageLayout: string) {
    Object.defineProperty(this, '_httpClient', { value: httpClient, enumerable: false });
    Object.defineProperty(this, '_lookups', { value: lookups, enumerable: false });
    Object.defineProperty(this, '_rawData', { value: raw, enumerable: false, writable: true });
    Object.defineProperty(this, '_baseline', { value: undefined, enumerable: false, writable: true });
    Object.defineProperty(this, '_languages', { value: [], enumerable: false, writable: true });
    this.id = raw.id;
    this.parentId = raw.parentChannelID;
    this.name = raw.name;
    this.description = raw.description ?? '';
    this.defaultLayout = raw.type ?? '';
    this.defaultLanguage = raw.defaultLanguage ?? 'en';
    this.secondaryPublishLanguage = raw.secondaryPublishLanguage ?? '';
    this.rootSectionId = raw.rootSectionID;
    this.fileOutputPath = raw.fileOutputPath ?? '';
    this.indexFileName = raw.indexFileName ?? '';
    this.baseHref = raw.baseHref ?? '';
    this.siteRoot = raw.siteRoot ?? '';
    this.publishUrl = raw.channelPublishURL ?? '';
    this.defaultFullTextLayout = raw.fullTextType ?? '';
    this.fullTextExtension = raw.fullTextExtension ?? '';
    this.pageLayout = pageLayout;
    this._languages = (raw.languages ?? []).map(toChannelLanguageFromRaw);
    Object.defineProperty(this, 'languages', {
      enumerable: true,
      configurable: true,
      get: () => this._languages,
      set: (value: ChannelLanguageInput[]) => {
        this._languages = value.map(toChannelLanguage);
      },
    });
    this.microSites = (raw.microSites ?? []).length > 0
      ? raw.microSites.map((ms) => ({ id: ms.id, name: ms.name }))
      : undefined;
    this.fileExtensions = [...(raw.permittedFileExtensions ?? [])]
      .sort((a, b) => a.priority - b.priority)
      .map((e) => e.extension);
    this._baseline = this.currentBaseline();
  }

  private get isMicrosite(): boolean {
    return this.parentId !== undefined;
  }

  private currentBaseline(): ChannelBaseline {
    return {
      languageCodes: this._languages.map(languageCodeOf),
      defaultLanguage: this.defaultLanguage,
      secondaryPublishLanguage: this.secondaryPublishLanguage,
      defaultLayout: this.defaultLayout,
      rootSectionId: this.rootSectionId,
      pageLayout: this.pageLayout,
    };
  }

  private languageSettingsChanged(): boolean {
    const baseline = this._baseline;
    const codes = this._languages.map(languageCodeOf);
    return codes.join() !== baseline.languageCodes.join()
      || this.defaultLanguage !== baseline.defaultLanguage
      || this.secondaryPublishLanguage !== baseline.secondaryPublishLanguage;
  }

  private assertInheritedSettingsUnchanged(): void {
    const changed = INHERITED_OPTIONS.find((option) => this.inheritedOptionChanged(option));
    if (changed) throw inheritedOptionError(changed);
  }

  private inheritedOptionChanged(option: typeof INHERITED_OPTIONS[number]): boolean {
    const baseline = this._baseline;
    if (option === 'languages') return this._languages.map(languageCodeOf).join() !== baseline.languageCodes.join();
    return this[option] !== baseline[option];
  }

  private assertRequiredSettings(): void {
    assertRequired(this.pageLayout, 'Page layout');
    if (this.isMicrosite) {
      assertRequired(this.name, 'Channel name');
      return;
    }
    assertRequiredChannelSettings(this);
  }

  private async resolveLanguagesForSave(): Promise<ResolvedLanguages> {
    const existing = this._rawData.languages ?? [];
    if (!this.languageSettingsChanged()) {
      return { entries: existing, codes: this._baseline.languageCodes };
    }
    return this._lookups.resolveLanguages({
      languages: this._languages,
      defaultLanguage: this.defaultLanguage,
      secondaryPublishLanguage: this.secondaryPublishLanguage,
    }, existing);
  }

  private async resolvePageLayoutIdForSave(): Promise<number> {
    if (this.pageLayout !== this._baseline.pageLayout) return this._lookups.resolvePageLayoutId(this.pageLayout);
    const existingId = this._rawData.appliedPageLayout?.pageLayoutID;
    if (existingId === undefined) throw new Error('Page layout is required');
    return existingId;
  }

  private async assertRootSectionForSave(): Promise<void> {
    if (this.rootSectionId === this._baseline.rootSectionId) return;
    const parentRootSectionId = this.parentId === undefined
      ? undefined
      : await this._lookups.requireChannelRootSection(this.parentId, 'Parent channel');
    await this._lookups.assertRootSection(this.rootSectionId, parentRootSectionId);
    if (this.hasMicrosites) await this._lookups.assertRootSectionAboveMicrosites(this.id, this.rootSectionId);
  }

  private get hasMicrosites(): boolean {
    return this.microSites !== undefined;
  }

  private buildSharedSaveBody(pageLayoutId: number): ApiChannelDetail {
    const raw = this._rawData;
    const body: ApiChannelDetail = {
      ...raw,
      name: this.name,
      description: this.description,
      fileOutputPath: this.fileOutputPath,
      indexFileName: this.indexFileName,
      baseHref: this.baseHref,
      siteRoot: this.siteRoot,
      channelPublishURL: this.publishUrl,
      fullTextType: this.defaultFullTextLayout,
      fullTextExtension: this.fullTextExtension,
      rootSectionID: this.rootSectionId,
    };
    body.appliedPageLayout = { ...raw.appliedPageLayout, sectionID: this.rootSectionId, pageLayoutID: pageLayoutId };
    if (raw.channelFullTextDisplayPeriod) {
      body.channelFullTextDisplayPeriod = { ...raw.channelFullTextDisplayPeriod, filter: this.defaultFullTextLayout };
    }
    return body;
  }

  /**
   * Persists the current property values.
   *
   * The whole channel is sent back, because the server rejects a partial body. Everything that
   * can be checked is checked before the request: required settings (including a page layout, which
   * a channel read without one must be given before it can be saved), changed languages, a changed
   * page layout, and a changed root section (which must exist, sit at or below the parent's root
   * section for a microsite, and stay at or above the root sections of any microsites). A microsite
   * can't change settings inherited from its parent.
   */
  async save(): Promise<void> {
    this.assertRequiredSettings();
    if (this.isMicrosite) this.assertInheritedSettingsUnchanged();
    const languages = this.isMicrosite ? undefined : await this.resolveLanguagesForSave();
    const pageLayoutId = await this.resolvePageLayoutIdForSave();
    await this.assertRootSectionForSave();
    const shared = this.buildSharedSaveBody(pageLayoutId);
    const body: ApiChannelDetail = languages === undefined ? shared : {
      ...shared,
      type: this.defaultLayout,
      defaultLanguage: this.defaultLanguage,
      secondaryPublishLanguage: this.secondaryPublishLanguage,
      languages: languages.entries,
    };
    await this._httpClient.request<void>({ method: 'PUT', path: `/channel/${this.id}`, body });
    this._rawData = body;
    if (languages) this._languages = languages.entries.map(toChannelLanguageFromRaw);
    this._baseline = this.currentBaseline();
  }

  /**
   * Publishes this entire channel.
   *
   * Options:
   * - `includeArchives` — publish archive sections too (default: `false`)
   * - `overridePublishPeriodRestriction` — override publish period restriction (default: `false`)
   */
  async publish(options?: {
    includeArchives?: boolean;
    overridePublishPeriodRestriction?: boolean;
    language?: string;
  }): Promise<void> {
    const language = options?.language ?? this.defaultLanguage;
    await this._httpClient.request<void>({
      method: 'POST',
      path: '/task/repository',
      body: {
        taskType: 'channelPublish',
        channel: this.id,
        sections: [this.rootSectionId],
        branch: true,
        publishCompleteChannel: true,
        publishOptions: {
          publishArchiveSections: options?.includeArchives ?? false,
          overridePublishPeriodRestriction: options?.overridePublishPeriodRestriction ?? false,
        },
        taskLevel: 'channel',
        selectedLanguage: language,
      },
    });
  }
}

/** Settings shared by every new channel and microsite that are optional. */
interface OptionalChannelSettings {
  description?: string;
  baseHref?: string;
  publishUrl?: string;
}

/** Options for `channels.create()` when creating a top-level channel. */
export interface CreateChannelData extends OptionalChannelSettings {
  parent?: undefined;
  name: string;
  defaultLayout: string;
  /** Existing section the channel publishes. */
  rootSection: number;
  languages: ChannelLanguageInput[];
  defaultLanguage: string;
  secondaryPublishLanguage?: string;
  fileOutputPath: string;
  indexFileName: string;
  siteRoot: string;
  /** Name of the page layout applied to the root section. */
  pageLayout: string;
  defaultFullTextLayout: string;
  fullTextExtension: string;
}

/**
 * Options for `channels.create()` when creating a microsite. A microsite takes its layout and
 * languages from `parent`, so those can't be passed.
 */
export interface CreateMicrositeData extends OptionalChannelSettings {
  /** ID of the channel the microsite sits under. */
  parent: number;
  name: string;
  /** Existing section at or below the parent channel's root section. */
  rootSection: number;
  pageLayout: string;
  fileOutputPath?: string;
  indexFileName?: string;
  siteRoot?: string;
  defaultFullTextLayout?: string;
  fullTextExtension?: string;
}

/** Options accepted by `channels.update()`. */
export interface UpdateChannelData {
  name?: string;
  description?: string;
  defaultLayout?: string;
  defaultLanguage?: string;
  secondaryPublishLanguage?: string;
  languages?: ChannelLanguageInput[];
  rootSection?: number;
  fileOutputPath?: string;
  indexFileName?: string;
  baseHref?: string;
  siteRoot?: string;
  publishUrl?: string;
  defaultFullTextLayout?: string;
  fullTextExtension?: string;
  pageLayout?: string;
}

export const CHANNEL_UPDATE_OPTIONS = declareUpdateOptions<UpdateChannelData>({
  name: true, description: true, defaultLayout: true, defaultLanguage: true,
  secondaryPublishLanguage: true, languages: true, rootSection: true, fileOutputPath: true,
  indexFileName: true, baseHref: true, siteRoot: true, publishUrl: true,
  defaultFullTextLayout: true, fullTextExtension: true, pageLayout: true,
});

const UPDATE_OPTION_TO_PROPERTY: Record<string, string> = { rootSection: 'rootSectionId' };

/**
 * Resource for channel and microsite operations.
 */
export class ChannelResource {
  private readonly httpClient: HttpClient;
  private readonly lookups: ChannelLookups;

  constructor(httpClient: HttpClient, defaultLanguage?: string) {
    this.httpClient = httpClient;
    this.lookups = new ChannelLookups(httpClient, defaultLanguage);
  }

  /** Lists all channels. */
  async list(): Promise<ChannelSummary[]> {
    const raw = await this.httpClient.request<ApiChannel[]>({
      method: 'GET',
      path: '/channel',
    });
    return raw.map((ch) => {
      const microSites = (ch.microSites ?? []).map((ms) => ({
        id: ms.id,
        name: ms.name,
        description: ms.description ?? '',
        rootSectionId: ms.rootSectionID,
        parentId: ms.parentID ?? ch.id,
      }));
      const result: ChannelSummary = {
        id: ch.id,
        name: ch.name,
        description: ch.description ?? '',
        rootSectionId: ch.rootSectionID,
      };
      if (microSites.length > 0) result.microSites = microSites;
      return result;
    });
  }

  private async buildChannel(raw: ApiChannelDetail): Promise<Channel> {
    const pageLayoutId = raw.appliedPageLayout?.pageLayoutID;
    const pageLayout = pageLayoutId === undefined
      ? NO_PAGE_LAYOUT
      : await this.lookups.readPageLayoutName(pageLayoutId);
    return new Channel(raw, this.httpClient, this.lookups, pageLayout);
  }

  /** Gets a single channel or microsite by ID with full details. */
  async get(id: number): Promise<Channel> {
    const raw = await this.httpClient.request<ApiChannelDetail>({
      method: 'GET',
      path: `/channel/${id}`,
    });
    return this.buildChannel(raw);
  }

  /**
   * Creates a channel, or a microsite when `parent` is given. Everything is validated before the
   * request, because a rejected create can still leave a channel behind: required settings, the
   * page layout, languages, the root section and the parent channel. A microsite's root section
   * must be at or below its parent's.
   */
  async create(data: CreateChannelData | CreateMicrositeData): Promise<Channel> {
    if (data.parent === undefined) return this.createChannel(data);
    return this.createMicrosite(data);
  }

  private async createChannel(data: CreateChannelData): Promise<Channel> {
    assertRequiredChannelSettings(data);
    assertRequired(data.pageLayout, 'Page layout');
    assertRootSectionGiven(data.rootSection);
    const secondaryPublishLanguage = data.secondaryPublishLanguage ?? '';
    const languages = await this.lookups.resolveLanguages({
      languages: data.languages ?? [],
      defaultLanguage: data.defaultLanguage,
      secondaryPublishLanguage,
    });
    const pageLayoutId = await this.lookups.resolvePageLayoutId(data.pageLayout);
    await this.lookups.assertRootSection(data.rootSection);
    const body = buildChannelBody({
      ...this.newSettings(data, pageLayoutId),
      defaultLayout: data.defaultLayout,
      defaultLanguage: data.defaultLanguage,
      secondaryPublishLanguage,
      languages: languages.entries,
    });
    return this.postChannel(body);
  }

  private async createMicrosite(data: CreateMicrositeData): Promise<Channel> {
    assertNoInheritedOptions(data);
    assertRequired(data.name, 'Channel name');
    assertRequired(data.pageLayout, 'Page layout');
    assertRootSectionGiven(data.rootSection);
    const parentRootSectionId = await this.lookups.requireChannelRootSection(data.parent, 'Parent channel');
    await this.lookups.assertRootSection(data.rootSection, parentRootSectionId);
    const pageLayoutId = await this.lookups.resolvePageLayoutId(data.pageLayout);
    const body = buildMicrositeBody(this.newSettings(data, pageLayoutId), data.parent);
    return this.postChannel(body);
  }

  private newSettings(data: CreateChannelData | CreateMicrositeData, pageLayoutId: number): NewChannelSettings {
    return {
      name: data.name,
      description: data.description ?? '',
      fileOutputPath: data.fileOutputPath ?? '',
      indexFileName: data.indexFileName ?? '',
      baseHref: data.baseHref ?? '',
      siteRoot: data.siteRoot ?? '',
      publishUrl: data.publishUrl ?? '',
      fullTextType: data.defaultFullTextLayout ?? '',
      fullTextExtension: data.fullTextExtension ?? '',
      rootSectionId: data.rootSection,
      pageLayoutId,
    };
  }

  private async postChannel(body: Record<string, unknown>): Promise<Channel> {
    const raw = await this.httpClient.request<ApiChannelDetail>({ method: 'POST', path: '/channel', body });
    return this.buildChannel(raw);
  }

  /**
   * Updates a channel or microsite (immutable pattern). Loads the channel, assigns the options
   * and calls `Channel.save()`, so the mutable and immutable patterns send the same request and
   * share the same validation.
   */
  async update(id: number, data: UpdateChannelData): Promise<Channel> {
    assertKnownKeys(data, CHANNEL_UPDATE_OPTIONS, 'channels.update()');
    const channel = await this.get(id);
    const assignments = Object.entries(data)
      .filter(([, value]) => value !== undefined)
      .map(([option, value]) => [UPDATE_OPTION_TO_PROPERTY[option] ?? option, value]);
    Object.assign(channel, Object.fromEntries(assignments));
    await channel.save();
    return channel;
  }

  /**
   * Deletes a channel or microsite. Deleting a channel also deletes its microsites. The root
   * sections are never deleted, because a channel only points at its section.
   */
  async delete(id: number): Promise<void> {
    await this.httpClient.request<void>({ method: 'DELETE', path: `/channel/${id}` });
  }
}
