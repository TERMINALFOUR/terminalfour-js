import { HttpClient } from '../http-client.js';
import { resolveLanguage, assertKnownKeys, declareUpdateOptions } from '../utils.js';
import { LanguageOption } from '../types.js';
import { decodeHtmlEntities, readPrimaryGroup, readSharedGroups, writePrimaryGroup, writeSharedGroups, assertGroupsValid, assertRequired, RawPrimaryGroup } from '../utils.js';

/** Raw list from GET /list/{language} */
interface RawListSummary {
  id: number;
  name: string;
  description?: string;
  primaryGroup?: RawPrimaryGroup;
  sharedGroups?: Array<{ id: number }>;
}

/** Raw list item from GET /list/{id}/{language} */
interface RawListItem {
  id: number;
  name: string;
  value: string;
  sequence: number;
  listId: number;
  sublist: number;
  isSelected: boolean;
}

/** Raw single list response */
interface RawListDetail {
  id: number;
  name: string;
  description?: string;
  language: string;
  isForcedLanguage?: boolean;
  isDefaultLanguage?: boolean;
  primaryGroup?: RawPrimaryGroup;
  sharedGroups?: Array<{ id: number }>;
  items: RawListItem[];
  [key: string]: unknown;
}

/** A list item with mutable properties */
export interface ListItemData {
  name: string;
  value: string;
  selected: boolean;
  sublistId?: number;
}

/** A list summary returned from list() */
export interface ListSummary {
  id: number;
  name: string;
  description: string;
  /** Owning group ID. `0` means no primary group. */
  primaryGroup: number;
  sharedGroups: number[];
}

/** A mutable list object. Modify properties and call save() to persist. */
export class List {
  readonly id: number;
  name: string;
  description: string;
  isForcedLanguage: boolean;
  isDefaultLanguage: boolean;
  primaryGroup: number;
  sharedGroups: number[];
  /**
   * List items keyed by friendly name. Each item carries its raw API id as a
   * non-enumerable `_rawId`, which save() sends back to the server.
   */
  items: Record<string, ListItemData>;

  private readonly _httpClient!: HttpClient;
  private readonly _language!: string;
  private _rawData!: RawListDetail;

  constructor(raw: RawListDetail, httpClient: HttpClient, language: string) {
    this.id = raw.id;
    this.name = decodeHtmlEntities(raw.name);
    this.description = decodeHtmlEntities(raw.description ?? '');
    this.isForcedLanguage = raw.isForcedLanguage ?? false;
    this.isDefaultLanguage = raw.isDefaultLanguage ?? false;
    this.primaryGroup = readPrimaryGroup(raw.primaryGroup);
    this.sharedGroups = readSharedGroups(raw.sharedGroups);
    this.items = {};
    for (const item of (raw.items ?? []).sort((a, b) => a.sequence - b.sequence)) {
      const friendlyName = decodeHtmlEntities(item.name);
      const mapped: ListItemData = {
        name: friendlyName,
        value: item.value,
        selected: item.isSelected,
      };
      if (item.sublist) mapped.sublistId = item.sublist;
      Object.defineProperty(mapped, '_rawId', { value: item.id, enumerable: false });
      this.items[friendlyName] = mapped;
    }
    Object.defineProperty(this, '_httpClient', { value: httpClient, enumerable: false });
    Object.defineProperty(this, '_language', { value: language, enumerable: false });
    Object.defineProperty(this, '_rawData', { value: raw as RawListDetail, enumerable: false, writable: true });
  }

  /**
   * Adds a new item to this list. Takes effect on save().
   * New items get a `_rawId` of 0, so save() sends `id: "0"`, which tells the API to create the item.
   */
  addItem(data: { name: string; value: string; selected?: boolean; sublistId?: number }): void {
    if (!data.name?.trim()) throw new Error('List item name is required');
    if (this.items[data.name]) throw new Error(`List item "${data.name}" already exists`);

    const mapped: ListItemData = {
      name: data.name,
      value: data.value,
      selected: data.selected ?? false,
    };
    if (data.sublistId) mapped.sublistId = data.sublistId;
    Object.defineProperty(mapped, '_rawId', { value: 0, enumerable: false });
    this.items[data.name] = mapped;
  }

  /**
   * Changes an existing item's value, selected state or sublist, keeping its id and position.
   * The name identifies the item and cannot be changed. A `sublistId` of 0 clears the sublist.
   * Takes effect on save().
   */
  updateItem(changes: UpdateListItemData): void {
    const item = this.items[changes.name];
    if (!item) throw new Error(`List item "${changes.name}" not found`);
    if (changes.value !== undefined) item.value = changes.value;
    if (changes.selected !== undefined) item.selected = changes.selected;
    if (changes.sublistId === undefined) return;
    if (changes.sublistId) item.sublistId = changes.sublistId;
    else delete item.sublistId;
  }

  /** Removes a list item by name. Takes effect on save(). */
  removeItem(itemName: string): void {
    if (!this.items[itemName]) throw new Error(`List item "${itemName}" not found`);
    delete this.items[itemName];
  }

  /** Persists current property values to the server via PUT. */
  async save(): Promise<void> {
    assertRequired(this.name, 'List name');
    if (this.isForcedLanguage && this.isDefaultLanguage) {
      throw new Error('isForcedLanguage and isDefaultLanguage cannot both be true');
    }
    assertGroupsValid(this.primaryGroup, this.sharedGroups);
    const items = Object.values(this.items).map((item, i) => ({
      id: String((item as unknown as { _rawId?: number })._rawId ?? 0),
      name: item.name,
      value: item.value,
      isSelected: item.selected,
      sublist: item.sublistId ? String(item.sublistId) : '0',
      sequence: i + 1,
    }));

    const updated = {
      ...this._rawData,
      name: this.name,
      description: this.description,
      isForcedLanguage: this.isForcedLanguage,
      isDefaultLanguage: this.isDefaultLanguage,
      primaryGroup: writePrimaryGroup(this.primaryGroup),
      sharedGroups: writeSharedGroups(this.sharedGroups),
      items,
    };

    await this._httpClient.request<void>({
      method: 'PUT',
      path: `/list/${this.id}/${this._language}?override=false`,
      body: updated,
    });

    this._rawData = updated as unknown as RawListDetail;
  }
}

/** An item to add through `lists.update({ addItems })`. */
export interface AddListItemData {
  name: string;
  value: string;
  selected?: boolean;
  sublistId?: number;
}

/** Changes to an existing item through `lists.update({ updateItems })`. The name identifies the item. */
export interface UpdateListItemData {
  name: string;
  value?: string;
  selected?: boolean;
  sublistId?: number;
}

const LIST_ITEM_UPDATE_OPTIONS = declareUpdateOptions<UpdateListItemData>({
  name: true, value: true, selected: true, sublistId: true,
});

function assertItemEntries(entries: unknown[] | undefined, option: string): void {
  const allObjects = entries === undefined || entries.every((entry) => typeof entry === 'object' && entry !== null && !Array.isArray(entry));
  if (!allObjects) throw new Error(`${option} must be an array of item objects`);
}

/**
 * Resource for list operations.
 */
/**
 * Options accepted by `lists.update()`.
 * Item options are applied in this order: `removeItems`, `updateItems`, `addItems`.
 */
export interface UpdateListData {
  name?: string;
  description?: string;
  isForcedLanguage?: boolean;
  isDefaultLanguage?: boolean;
  primaryGroup?: number;
  sharedGroups?: number[];
  addItems?: AddListItemData[];
  updateItems?: UpdateListItemData[];
  removeItems?: string[];
}

export const LIST_UPDATE_OPTIONS = declareUpdateOptions<UpdateListData>({
  name: true, description: true, isForcedLanguage: true, isDefaultLanguage: true, primaryGroup: true, sharedGroups: true,
  addItems: true, updateItems: true, removeItems: true,
});

export class ListResource {
  private readonly httpClient: HttpClient;
  private readonly defaultLanguage: string;

  constructor(httpClient: HttpClient, defaultLanguage: string) {
    this.httpClient = httpClient;
    this.defaultLanguage = defaultLanguage;
  }

  /** Lists all lists. */
  async list(options?: LanguageOption): Promise<ListSummary[]> {
    const language = resolveLanguage(options?.language, this.defaultLanguage);
    const raw = await this.httpClient.request<RawListSummary[]>({
      method: 'GET',
      path: `/list/${language}`,
    });
    return raw.map((l) => ({
      id: l.id,
      name: decodeHtmlEntities(l.name),
      description: decodeHtmlEntities(l.description ?? ''),
      primaryGroup: readPrimaryGroup(l.primaryGroup),
      sharedGroups: readSharedGroups(l.sharedGroups),
    }));
  }

  /** Gets a single list with its items. Returns a mutable List object. */
  async get(id: number, options?: LanguageOption): Promise<List> {
    const language = resolveLanguage(options?.language, this.defaultLanguage);
    const raw = await this.httpClient.request<RawListDetail>({
      method: 'GET',
      path: `/list/${id}/${language}?override=false`,
    });
    return new List(raw, this.httpClient, language);
  }

  /** Updates a list's properties (immutable pattern). */
  async update(id: number, data: UpdateListData, options?: LanguageOption): Promise<List> {
    assertKnownKeys(data, LIST_UPDATE_OPTIONS, 'lists.update()');
    assertItemEntries(data.addItems, 'addItems');
    assertItemEntries(data.updateItems, 'updateItems');
    data.updateItems?.forEach((entry) => assertKnownKeys(entry, LIST_ITEM_UPDATE_OPTIONS, 'lists.update() updateItems entry'));
    const list = await this.get(id, options);
    if (data.name !== undefined) list.name = data.name;
    if (data.description !== undefined) list.description = data.description;
    if (data.isForcedLanguage !== undefined) list.isForcedLanguage = data.isForcedLanguage;
    if (data.isDefaultLanguage !== undefined) list.isDefaultLanguage = data.isDefaultLanguage;
    if (data.primaryGroup !== undefined) list.primaryGroup = data.primaryGroup;
    if (data.sharedGroups !== undefined) list.sharedGroups = data.sharedGroups;
    data.removeItems?.forEach((name) => list.removeItem(name));
    data.updateItems?.forEach((changes) => list.updateItem(changes));
    data.addItems?.forEach((item) => list.addItem(item));
    await list.save();
    return list;
  }

  /** Deletes a list by ID. */
  async delete(id: number): Promise<void> {
    await this.httpClient.request<void>({
      method: 'DELETE',
      path: `/list/${id}?override=false`,
    });
  }

  /** Creates a new list. */
  async create(data: {
    name: string;
    description?: string;
    items?: Array<{ name: string; value: string; selected?: boolean; sublistId?: number }>;
    isForcedLanguage?: boolean;
    isDefaultLanguage?: boolean;
    primaryGroup?: number;
    sharedGroups?: number[];
  }, options?: LanguageOption): Promise<List> {
    if (!data.name?.trim()) {
      throw new Error('List name is required');
    }
    if (data.isForcedLanguage && data.isDefaultLanguage) {
      throw new Error('isForcedLanguage and isDefaultLanguage cannot both be true');
    }
    assertGroupsValid(data.primaryGroup ?? 0, data.sharedGroups);

    const language = resolveLanguage(options?.language, this.defaultLanguage);

    const items = (data.items ?? []).map((item, i) => ({
      id: '0',
      name: item.name,
      value: item.value,
      isSelected: item.selected ?? false,
      sublist: item.sublistId ? String(item.sublistId) : '',
      sequence: i + 1,
    }));

    const raw = await this.httpClient.request<RawListDetail>({
      method: 'POST',
      path: `/list/${language}?override=false`,
      body: {
        name: data.name,
        description: data.description ?? '',
        items,
        isForcedLanguage: data.isForcedLanguage ?? false,
        isDefaultLanguage: data.isDefaultLanguage ?? false,
        sharedGroups: writeSharedGroups(data.sharedGroups),
        primaryGroup: writePrimaryGroup(data.primaryGroup ?? 0),
        sortType: 0,
      },
    });

    return new List(raw, this.httpClient, language);
  }
}
