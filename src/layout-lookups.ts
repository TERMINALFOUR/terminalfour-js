import { HttpClient } from './http-client.js';
import { TtlValue } from './utils.js';

/** Friendly processor keys accepted for content layouts and page layouts. */
export type LayoutProcessor = 't4-tags' | 'handlebars' | 'programmable-layouts';

/** Maps each friendly processor key to the processor name used on the instance. */
export type ProcessorNameMap = Record<LayoutProcessor, string>;

/** The values a layout's `syntax`, `processor` and extension can be set to on this instance. */
export interface LayoutOptions {
  /** Syntax names available on the instance. */
  syntaxes: string[];
  /** Friendly processor keys whose processor exists on the instance. */
  processors: LayoutProcessor[];
  /** File extensions available on the instance. `''` (None) is always accepted and not listed. */
  extensions: string[];
}

/** Publish processor type IDs that separate page layout processors from content layout processors. */
export const PAGE_LAYOUT_PROCESSOR_TYPE = 10;
export const CONTENT_LAYOUT_PROCESSOR_TYPE = 20;

/** Page layout processor names on the instance. */
export const PAGE_PROCESSOR_NAMES: ProcessorNameMap = {
  't4-tags': 'T4 Tag Page',
  'handlebars': 'Handlebars Page',
  'programmable-layouts': 'Programmable Layout Page',
};

/** Content layout processor names on the instance. */
export const CONTENT_PROCESSOR_NAMES: ProcessorNameMap = {
  't4-tags': 'T4 Tag Content',
  'handlebars': 'Handlebars Content',
  'programmable-layouts': 'Programmable Layout Content',
};

/**
 * Returns the cached promise in `slot`, or starts `load()` and caches it.
 * A rejected promise is evicted so the next call refetches rather than
 * replaying the failure for the rest of the TTL.
 */
export function cachedLookup<T>(slot: TtlValue<Promise<T>>, load: () => Promise<T>): Promise<T> {
  const cached = slot.get();
  if (cached) return cached;
  const promise = load();
  slot.set(promise);
  promise.catch(() => {
    if (slot.get() === promise) slot.clear();
  });
  return promise;
}

/**
 * Cached instance lookups for one kind of layout. Content layouts and page layouts
 * use different processor lists, so each resource owns its own instance.
 * @internal
 */
export class LayoutLookups {
  private readonly syntaxMapCache = new TtlValue<Promise<Map<number, string>>>();
  private readonly processorMapCache = new TtlValue<Promise<Map<number, string>>>();
  private readonly fileExtensionsCache = new TtlValue<Promise<string[]>>();

  constructor(
    private readonly httpClient: HttpClient,
    private readonly processorType: number,
    readonly processorNames: ProcessorNameMap,
  ) {}

  getSyntaxMap(): Promise<Map<number, string>> {
    return cachedLookup(this.syntaxMapCache, () =>
      this.httpClient.request<Array<{ id: number; name: string }>>({
        method: 'GET',
        path: '/syntaxType',
      }).then((types) => new Map(types.map((t) => [t.id, t.name]))));
  }

  getProcessorMap(): Promise<Map<number, string>> {
    return cachedLookup(this.processorMapCache, () =>
      this.httpClient.request<Array<{ id: number; name: string }>>({
        method: 'GET',
        path: `/publishProcessor/${this.processorType}`,
      }).then((procs) => new Map(procs.map((p) => [p.id, p.name]))));
  }

  getFileExtensions(): Promise<string[]> {
    return cachedLookup(this.fileExtensionsCache, () =>
      this.httpClient.request<Array<{ extension: string }>>({
        method: 'GET',
        path: '/fileExtension',
      }).then((exts) => exts.map((e) => e.extension)));
  }

  /** The syntax, processor and extension choices that exist on the instance. */
  async options(): Promise<LayoutOptions> {
    const [syntaxMap, processorMap, extensions] = await Promise.all([
      this.getSyntaxMap(),
      this.getProcessorMap(),
      this.getFileExtensions(),
    ]);
    const availableNames = new Set(processorMap.values());
    const processors = (Object.keys(this.processorNames) as LayoutProcessor[])
      .filter((key) => availableNames.has(this.processorNames[key]));
    return { syntaxes: Array.from(syntaxMap.values()), processors, extensions: [...extensions] };
  }

  /** The syntax name for a raw syntax ID, or `unknown (<id>)` when the instance has no such syntax. */
  async readSyntax(rawId: unknown): Promise<string> {
    return (await this.getSyntaxMap()).get(Number(rawId ?? 0)) ?? `unknown (${rawId})`;
  }

  /**
   * The friendly processor key for a raw processor ID. A processor outside the three
   * keys reads as its instance name, or `unknown (<id>)` when the instance has no such processor.
   */
  async readProcessor(rawId: unknown): Promise<string> {
    const name = (await this.getProcessorMap()).get(Number(rawId ?? 0)) ?? '';
    const key = (Object.keys(this.processorNames) as LayoutProcessor[])
      .find((candidate) => this.processorNames[candidate] === name);
    return key ?? (name || `unknown (${rawId})`);
  }
}

/**
 * Resolves a syntax name (case-insensitive) to its instance ID.
 * @throws when the syntax isn't available on the instance, listing the valid options;
 *   a failed lookup throws with the original error as `cause`.
 */
export async function resolveSyntaxId(lookups: LayoutLookups, syntax: string): Promise<number> {
  const syntaxMap = await readLookup(`syntax "${syntax}"`, () => lookups.getSyntaxMap());
  const match = Array.from(syntaxMap.entries()).find(([, name]) => name.toLowerCase() === syntax.toLowerCase());
  if (!match) {
    const valid = Array.from(syntaxMap.values()).join(', ');
    throw new Error(`Unknown syntax "${syntax}". Valid options: ${valid}`);
  }
  return match[0];
}

/**
 * Resolves a friendly processor key to its instance ID. Only the keys of the
 * lookups' processor names are accepted; raw API names are rejected.
 * @throws when the key is unknown or the processor isn't available on the instance;
 *   a failed lookup throws with the original error as `cause`.
 */
export async function resolveProcessorId(lookups: LayoutLookups, processor: string): Promise<number> {
  const processorNames = lookups.processorNames;
  const apiName = Object.prototype.hasOwnProperty.call(processorNames, processor)
    ? processorNames[processor as LayoutProcessor]
    : undefined;
  if (!apiName) {
    throw new Error(`Unknown processor "${processor}". Valid options: ${Object.keys(processorNames).join(', ')}`);
  }
  const processorMap = await readLookup(`processor "${processor}"`, () => lookups.getProcessorMap());
  const match = Array.from(processorMap.entries()).find(([, name]) => name === apiName);
  if (!match) {
    const available = Array.from(processorMap.values()).join(', ');
    throw new Error(`Processor "${apiName}" not found on this T4 instance. Available processors: ${available}`);
  }
  return match[0];
}

/**
 * Validates a file extension against the instance's extensions and returns
 * the instance's canonical casing. An empty extension means None and makes
 * no lookup.
 * @throws `Unknown extension` when it doesn't match; a failed lookup throws with the original error as `cause`.
 */
export async function resolveFileExtension(lookups: LayoutLookups, fileExtension: string): Promise<string> {
  if (!fileExtension) return '';
  const extensions = await readLookup(`file extension "${fileExtension}"`, () => lookups.getFileExtensions());
  const match = extensions.find((e) => e.toLowerCase() === fileExtension.toLowerCase());
  if (match === undefined) {
    throw new Error(`Unknown extension "${fileExtension}". Valid options: ${extensions.join(', ')}`);
  }
  return match;
}

/** Runs a lookup, rethrowing a failure as `Could not validate <subject>: <reason>` with the original as `cause`. */
async function readLookup<T>(subject: string, load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    throw new Error(`Could not validate ${subject}: ${reason}`, { cause });
  }
}
