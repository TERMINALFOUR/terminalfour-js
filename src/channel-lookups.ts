import { HttpClient } from './http-client.js';
import { T4ApiError } from './errors.js';
import { decodeHtmlEntities } from './utils.js';

const NOT_FOUND_STATUS = 404;
const FALLBACK_LANGUAGE = 'en';
const NO_PARENT_SECTION = 0;

/** A language as stored on a channel. */
export interface ChannelLanguage {
  code: string;
  name: string;
  charset: string;
}

/** A language selection: a code, or any object carrying one. */
export type ChannelLanguageInput = string | ({ code: string } & Partial<ChannelLanguage>);

/** A language entry as the API stores it on a channel. */
export interface RawChannelLanguage extends ChannelLanguage {
  disclaimer: string;
  [key: string]: unknown;
}

interface RawPageLayoutSummary {
  id: number;
  name: string;
}

interface RawSectionSummary {
  id: number;
  parent?: number;
}

interface RawChannelRoot {
  rootSectionID: number;
}

interface RawChannelTreeNode {
  id: number;
  name: string;
  rootSectionID: number;
  microSites?: RawChannelTreeNode[];
}

function findChannelNode(nodes: RawChannelTreeNode[], channelId: number): RawChannelTreeNode | undefined {
  for (const node of nodes) {
    if (node.id === channelId) return node;
    const nested = findChannelNode(node.microSites ?? [], channelId);
    if (nested) return nested;
  }
  return undefined;
}

/** Returns every microsite under a channel or microsite, at any depth, parents before their children. */
export function collectMicrosites<T extends { microSites?: T[] }>(node: T): T[] {
  return (node.microSites ?? []).flatMap((microsite) => [microsite, ...collectMicrosites(microsite)]);
}

/** Returns the code of a language selection. */
export function languageCodeOf(language: ChannelLanguageInput): string {
  return typeof language === 'string' ? language : language.code;
}

/** Result of validating a channel's language settings. */
export interface ResolvedLanguages {
  entries: RawChannelLanguage[];
  codes: string[];
}

/** The language settings that must be consistent with each other. */
export interface LanguageSettings {
  languages: ChannelLanguageInput[];
  defaultLanguage: string;
  secondaryPublishLanguage: string;
}

/**
 * Looks up the instance values a channel refers to, so every write can be validated before any
 * request that changes data is sent. Nothing is cached: each lookup runs only when the value it
 * validates is being set or changed. Section lookups use the client's default language.
 */
export class ChannelLookups {
  constructor(
    private readonly httpClient: HttpClient,
    private readonly language: string = FALLBACK_LANGUAGE,
  ) {}

  private async getOrUndefinedWhenMissing<T>(path: string): Promise<T | undefined> {
    try {
      return await this.httpClient.request<T>({ method: 'GET', path });
    } catch (error) {
      if (error instanceof T4ApiError && error.statusCode === NOT_FOUND_STATUS) return undefined;
      throw error;
    }
  }

  private async availableLanguages(): Promise<RawChannelLanguage[]> {
    return this.httpClient.request<RawChannelLanguage[]>({ method: 'GET', path: '/language' });
  }

  private async pageLayouts(): Promise<RawPageLayoutSummary[]> {
    return this.httpClient.request<RawPageLayoutSummary[]>({ method: 'GET', path: '/pageLayout' });
  }

  /** Reads a page layout ID back to its name, or `unknown (<id>)` when the instance has no such layout. */
  async readPageLayoutName(pageLayoutId: number): Promise<string> {
    const layouts = await this.pageLayouts();
    const match = layouts.find((layout) => layout.id === pageLayoutId);
    return match ? decodeHtmlEntities(match.name) : `unknown (${pageLayoutId})`;
  }

  /** Resolves a page layout name to its ID. Throws, listing the available names, when it can't be resolved. */
  async resolvePageLayoutId(name: string): Promise<number> {
    const layouts = await this.pageLayouts();
    const matches = layouts.filter((layout) => decodeHtmlEntities(layout.name) === name);
    if (matches.length === 1) return matches[0].id;
    if (matches.length > 1) {
      throw new Error(`Page layout "${name}" is ambiguous. Matching page layout IDs: ${matches.map((m) => m.id).join(', ')}`);
    }
    const available = layouts.map((layout) => decodeHtmlEntities(layout.name)).join(', ');
    throw new Error(`Page layout "${name}" not found. Available page layouts: ${available}`);
  }

  /**
   * Validates the language settings and builds the entries to send. Languages already stored on
   * the channel are kept as read, so their disclaimers survive. Languages new to the channel are
   * resolved against the instance, which only happens when there is one.
   */
  async resolveLanguages(settings: LanguageSettings, existing: RawChannelLanguage[] = []): Promise<ResolvedLanguages> {
    const codes = settings.languages.map(languageCodeOf);
    assertLanguageSettingsConsistent(codes, settings);
    const newCodes = codes.filter((code) => !existing.some((entry) => entry.code === code));
    const available = newCodes.length > 0 ? await this.availableLanguages() : [];
    const entries = codes.map((code) => existing.find((entry) => entry.code === code)
      ?? this.requireAvailableLanguage(code, available));
    return { entries, codes };
  }

  private requireAvailableLanguage(code: string, available: RawChannelLanguage[]): RawChannelLanguage {
    const match = available.find((language) => language.code === code);
    if (match) return { ...match, disclaimer: match.disclaimer ?? '' };
    const codes = available.map((language) => language.code).join(', ');
    throw new Error(`Language "${code}" not found. Available languages: ${codes}`);
  }

  /** Throws unless the channel exists, and returns its root section ID. */
  async requireChannelRootSection(channelId: number, label: string): Promise<number> {
    const channel = await this.getOrUndefinedWhenMissing<RawChannelRoot>(`/channel/${channelId}`);
    if (!channel) throw new Error(`${label} ${channelId} not found`);
    return channel.rootSectionID;
  }

  /**
   * Throws unless the section exists. When `ancestorId` is given, it must also be the section
   * itself or one of its ancestors, which is the rule the Terminalfour UI applies to microsites.
   */
  async assertRootSection(sectionId: number, ancestorId?: number): Promise<void> {
    const section = await this.findSection(sectionId);
    if (!section) throw new Error(`Root section ${sectionId} not found`);
    if (ancestorId === undefined) return;
    if (!(await this.isSelfOrDescendant(section, ancestorId))) {
      throw new Error(`Root section ${sectionId} must be at or below the parent channel's root section ${ancestorId}`);
    }
  }

  /**
   * Throws unless the section is the root section of every microsite under the channel, or one of
   * their ancestors, so a channel's root can't move to a section that leaves a microsite outside it.
   */
  async assertRootSectionAboveMicrosites(channelId: number, rootSectionId: number): Promise<void> {
    const channels = await this.httpClient.request<RawChannelTreeNode[]>({ method: 'GET', path: '/channel' });
    const channel = findChannelNode(channels, channelId);
    for (const microsite of channel ? collectMicrosites(channel) : []) {
      const section = await this.findSection(microsite.rootSectionID);
      if (section && !(await this.isSelfOrDescendant(section, rootSectionId))) {
        throw new Error(
          `Root section ${rootSectionId} must be at or above the root section of every microsite. `
          + `Microsite "${microsite.name}" (${microsite.id}) has root section ${microsite.rootSectionID}`,
        );
      }
    }
  }

  private findSection(sectionId: number): Promise<RawSectionSummary | undefined> {
    return this.getOrUndefinedWhenMissing<RawSectionSummary>(`/hierarchy/${sectionId}/${this.language}`);
  }

  private async isSelfOrDescendant(section: RawSectionSummary, ancestorId: number): Promise<boolean> {
    const visited = new Set<number>();
    let current: RawSectionSummary | undefined = section;
    while (current && !visited.has(current.id)) {
      if (current.id === ancestorId) return true;
      visited.add(current.id);
      const parentId: number = current.parent ?? NO_PARENT_SECTION;
      if (parentId === NO_PARENT_SECTION) return false;
      current = await this.findSection(parentId);
    }
    return false;
  }
}

/**
 * Throws when the language settings contradict each other: at least one language must be
 * published, and the default and secondary languages must both be among the published ones.
 */
export function assertLanguageSettingsConsistent(codes: string[], settings: LanguageSettings): void {
  if (codes.length === 0) throw new Error('At least one language is required');
  const published = codes.join(', ');
  if (!codes.includes(settings.defaultLanguage)) {
    throw new Error(`Default language "${settings.defaultLanguage}" must be one of the published languages: ${published}`);
  }
  const secondary = settings.secondaryPublishLanguage;
  if (secondary !== '' && !codes.includes(secondary)) {
    throw new Error(`Secondary publish language "${secondary}" must be one of the published languages: ${published}`);
  }
}
