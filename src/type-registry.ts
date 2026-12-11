import { HttpClient } from './http-client.js';
import { DEFAULT_CACHE_TTL, getCacheEpoch } from './utils.js';

/** Element type definition from GET /type/ */
interface ElementTypeDefinition {
  id: number;
  name: string;
  listType: boolean;
}

/** The lookup tables built from one response of GET /type/. */
interface TypeLookups {
  nameToId: Map<string, number>;
  idToName: Map<number, string>;
  listTypeIds: Set<number>;
}

function buildLookups(definitions: ElementTypeDefinition[]): TypeLookups {
  const lookups: TypeLookups = { nameToId: new Map(), idToName: new Map(), listTypeIds: new Set() };
  for (const definition of definitions) {
    lookups.nameToId.set(definition.name.toLowerCase(), definition.id);
    lookups.idToName.set(definition.id, definition.name);
    if (definition.listType) lookups.listTypeIds.add(definition.id);
  }
  return lookups;
}

/**
 * Registry for element type definitions.
 * Fetches from GET /type/ and caches with a TTL.
 * Provides lookup by name to get the ID for a given element type.
 *
 * Each request returns its own lookup tables to its caller. They are cached only when no
 * `clearCache()` happened since the request started, so a response that finishes late
 * neither replaces newer tables nor leaks into a caller that started after the clear.
 */
export class TypeRegistry {
  private readonly httpClient: HttpClient;
  private stored: { lookups: TypeLookups; expiresAt: number; epoch: number } | null = null;

  constructor(httpClient: HttpClient) {
    this.httpClient = httpClient;
  }

  /** Returns the cached lookup tables, or fetches them and returns that response's own tables. */
  private async load(): Promise<TypeLookups> {
    const cached = this.stored;
    if (cached && Date.now() < cached.expiresAt && cached.epoch >= getCacheEpoch()) return cached.lookups;
    const requestEpoch = getCacheEpoch();
    const definitions = await this.httpClient.request<ElementTypeDefinition[]>({
      method: 'GET',
      path: '/type/',
    });
    const lookups = buildLookups(definitions);
    if (requestEpoch === getCacheEpoch()) {
      this.stored = { lookups, expiresAt: Date.now() + DEFAULT_CACHE_TTL, epoch: requestEpoch };
    }
    return lookups;
  }

  /** Gets the type ID for a given type name (e.g. "Radio Button" → 9) */
  async getIdByName(name: string): Promise<number> {
    return (await this.load()).nameToId.get(name.toLowerCase()) ?? -1;
  }

  /** Gets the type name for a given type ID (e.g. 9 → "Radio Button") */
  async getNameById(id: number): Promise<string> {
    return (await this.load()).idToName.get(id) ?? `unknown (${id})`;
  }

  /** Checks if a type ID is a list type (requires list value resolution) */
  async isListType(id: number): Promise<boolean> {
    return (await this.load()).listTypeIds.has(id);
  }

  /** Gets all type IDs that are list types */
  async getListTypeIds(): Promise<Set<number>> {
    return new Set((await this.load()).listTypeIds);
  }

  /** Gets a map of type name → type ID for all known types */
  async getTypeMap(): Promise<Map<string, number>> {
    return new Map((await this.load()).nameToId);
  }

  /** Clears the cache, forcing a re-fetch on next access */
  clear(): void {
    this.stored = null;
  }
}
