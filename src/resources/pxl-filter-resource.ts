import { HttpClient } from '../http-client.js';
import { assertKnownKeys, assertNotEmptyIfPresent, assertRequired, declareUpdateOptions, decodeHtmlEntities, getCacheEpoch, TtlValue } from '../utils.js';

/** Raw PXL filter from `GET /pxlfilter/{id}`. The list endpoint leaves out `filterUrl`. */
interface RawPxlFilter {
  id: number;
  name: string;
  description?: string;
  filterUrl?: string;
  [key: string]: unknown;
}

/** Response of `GET /pxlconfig/enabled`. */
interface RawPxlEnabled {
  globalPxlSet?: boolean;
}

/** A PXL filter as listed by `pxlFilters.list()`. */
export interface PxlFilterSummary {
  id: number;
  name: string;
  description: string;
}

/** Options accepted by `pxlFilters.create()`. */
export interface CreatePxlFilterData {
  name: string;
  /** The filter rule PXL applies, such as `'fit-in/640x2000/filters:format(webp)'`. */
  filterUrl: string;
  description?: string;
}

/** Options accepted by `pxlFilters.update()`. */
export interface UpdatePxlFilterData {
  name?: string;
  filterUrl?: string;
  description?: string;
}

export const PXL_FILTER_UPDATE_OPTIONS = declareUpdateOptions<UpdatePxlFilterData>({
  name: true, filterUrl: true, description: true,
});

/** Error thrown by every PXL filter operation when PXL is not enabled on the instance. */
const PXL_NOT_ENABLED_MESSAGE = 'PXL is not enabled on this Terminalfour instance. Enable and connect PXL in Administration > Settings > CDN/PXL before managing PXL filters.';

/**
 * Checks, and caches, whether PXL is enabled. Uses `GET /pxlconfig/enabled`, the check the
 * Terminalfour UI uses before it shows PXL options. The answer is cached with the shared TTL,
 * because the server contacts AWS to work it out, and `clearCache()` refreshes it. A failed
 * check is not cached.
 */
export class PxlEnabledCheck {
  private readonly cache = new TtlValue<Promise<boolean>>();

  constructor(private readonly httpClient: HttpClient) {}

  async assertEnabled(): Promise<void> {
    if (!(await this.isEnabled())) throw new Error(PXL_NOT_ENABLED_MESSAGE);
  }

  private isEnabled(): Promise<boolean> {
    const cached = this.cache.get();
    if (cached) return cached;
    const epoch = getCacheEpoch();
    const pending = this.httpClient
      .request<RawPxlEnabled>({ method: 'GET', path: '/pxlconfig/enabled' })
      .then((response) => response?.globalPxlSet === true);
    this.cache.set(pending, epoch);
    pending.catch(() => {
      if (this.cache.get() === pending) this.cache.clear();
    });
    return pending;
  }
}

/** Letters, digits and spaces only: the admin screen's rule for PXL filter names (Java `StringUtils.isAlphanumericSpace`). */
const ALLOWED_NAME = /^[\p{L}\p{Nd} ]+$/u;

/** Throws when `name` has a character other than a letter, digit or space. The API itself accepts any name. */
function assertNameCharacters(name: string): void {
  if (!ALLOWED_NAME.test(name)) {
    throw new Error(`PXL filter name "${name}" can only contain letters, digits and spaces`);
  }
}

/**
 * Throws when another PXL filter already has `name`, ignoring letter case and surrounding
 * spaces, the rule the Terminalfour admin screen applies. The API itself accepts duplicates.
 * `ownId` is left out of the comparison, so a filter can be saved under its own name.
 */
async function assertNameIsUnique(httpClient: HttpClient, name: string, ownId?: number): Promise<void> {
  const wanted = name.trim().toLowerCase();
  const existing = await httpClient.request<RawPxlFilter[]>({ method: 'GET', path: '/pxlfilter' });
  const clash = (existing ?? []).find((filter) => filter.id !== ownId && decodeHtmlEntities(filter.name ?? '').trim().toLowerCase() === wanted);
  if (clash) throw new Error(`A PXL filter named "${name.trim()}" already exists (id ${clash.id}). PXL filter names must be unique.`);
}

/** A mutable PXL filter. Change its properties and call `save()`. */
export class PxlFilter {
  readonly id: number;
  name: string;
  description: string;
  /** The filter rule PXL applies, such as `'fit-in/640x2000/filters:format(webp)'`. */
  filterUrl: string;

  private readonly _httpClient!: HttpClient;
  private readonly _enabledCheck!: PxlEnabledCheck;
  /** The name as last read or saved, so `save()` only checks uniqueness when it changed. */
  private _savedName!: string;

  /** @internal Construct via `t4.pxlFilters.get()` / `create()`. */
  constructor(raw: RawPxlFilter, httpClient: HttpClient, enabledCheck: PxlEnabledCheck) {
    this.id = raw.id;
    this.name = decodeHtmlEntities(raw.name ?? '');
    this.description = decodeHtmlEntities(raw.description ?? '');
    this.filterUrl = raw.filterUrl ?? '';
    Object.defineProperty(this, '_httpClient', { value: httpClient, enumerable: false });
    Object.defineProperty(this, '_enabledCheck', { value: enabledCheck, enumerable: false });
    Object.defineProperty(this, '_savedName', { value: this.name, enumerable: false, writable: true });
  }

  /**
   * Persists `name`, `description` and `filterUrl` via PUT. Throws before the PUT when `name`
   * or `filterUrl` is blank, when PXL is not enabled, or when `name` was changed to one with a
   * character other than a letter, digit or space, or to the name of another PXL filter
   * (ignoring letter case and surrounding spaces). An unchanged name is not checked, so a
   * filter whose stored name breaks these rules can still be saved.
   */
  async save(): Promise<void> {
    assertRequired(this.name, 'PXL filter name');
    assertRequired(this.filterUrl, 'PXL filter filterUrl');
    const nameChanged = this.name !== this._savedName;
    if (nameChanged) assertNameCharacters(this.name);
    await this._enabledCheck.assertEnabled();
    if (nameChanged) await assertNameIsUnique(this._httpClient, this.name, this.id);
    await this._httpClient.request<RawPxlFilter>({
      method: 'PUT',
      path: `/pxlfilter/${this.id}`,
      body: { id: this.id, name: this.name, description: this.description, filterUrl: this.filterUrl },
    });
    this._savedName = this.name;
  }
}

/**
 * Resource for PXL filters (Administration > Settings > CDN/PXL). Accessible via
 * `t4.pxlFilters`. Every operation first checks that PXL is enabled on the instance and
 * throws before any other request when it isn't.
 */
export class PxlFilterResource {
  private readonly httpClient: HttpClient;
  private readonly enabledCheck: PxlEnabledCheck;

  constructor(httpClient: HttpClient) {
    this.httpClient = httpClient;
    this.enabledCheck = new PxlEnabledCheck(httpClient);
  }

  /** Lists all PXL filters. */
  async list(): Promise<PxlFilterSummary[]> {
    await this.enabledCheck.assertEnabled();
    const raw = await this.httpClient.request<RawPxlFilter[]>({ method: 'GET', path: '/pxlfilter' });
    return (raw ?? []).map((filter) => ({
      id: filter.id,
      name: decodeHtmlEntities(filter.name ?? ''),
      description: decodeHtmlEntities(filter.description ?? ''),
    }));
  }

  /** Gets a PXL filter by ID. Returns a mutable `PxlFilter`. */
  async get(id: number): Promise<PxlFilter> {
    await this.enabledCheck.assertEnabled();
    const raw = await this.httpClient.request<RawPxlFilter>({ method: 'GET', path: `/pxlfilter/${id}` });
    return new PxlFilter(raw, this.httpClient, this.enabledCheck);
  }

  /**
   * Creates a PXL filter. `name` and `filterUrl` are required. `name` can only contain
   * letters, digits and spaces, and must not match the name of an existing PXL filter
   * (ignoring letter case and surrounding spaces).
   */
  async create(data: CreatePxlFilterData): Promise<PxlFilter> {
    assertRequired(data.name, 'PXL filter name');
    assertRequired(data.filterUrl, 'PXL filter filterUrl');
    assertNameCharacters(data.name);
    await this.enabledCheck.assertEnabled();
    await assertNameIsUnique(this.httpClient, data.name);
    const raw = await this.httpClient.request<RawPxlFilter>({
      method: 'POST',
      path: '/pxlfilter',
      body: { name: data.name, description: data.description ?? '', filterUrl: data.filterUrl },
    });
    return new PxlFilter(raw, this.httpClient, this.enabledCheck);
  }

  /** Updates a PXL filter (immutable pattern). Delegates to `PxlFilter.save()`. */
  async update(id: number, data: UpdatePxlFilterData): Promise<PxlFilter> {
    assertKnownKeys(data, PXL_FILTER_UPDATE_OPTIONS, 'pxlFilters.update()');
    assertNotEmptyIfPresent(data.name, 'PXL filter name');
    assertNotEmptyIfPresent(data.filterUrl, 'PXL filter filterUrl');
    const filter = await this.get(id);
    if (data.name !== undefined) filter.name = data.name;
    if (data.description !== undefined) filter.description = data.description;
    if (data.filterUrl !== undefined) filter.filterUrl = data.filterUrl;
    await filter.save();
    return filter;
  }

  /** Deletes a PXL filter by ID. */
  async delete(id: number): Promise<void> {
    await this.enabledCheck.assertEnabled();
    await this.httpClient.request<void>({ method: 'DELETE', path: `/pxlfilter/${id}` });
  }
}
