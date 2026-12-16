import { HttpClient } from '../http-client.js';
import { T4ApiError } from '../errors.js';
import { parseElementKey, AUTH_LEVEL_MAP, AUTH_LEVEL_REVERSE, debugWarn, assertKnownKeys, declareUpdateOptions } from '../utils.js';

/** Symbol used to restrict _initCustomFields() access to UserResource.get() in this module */
const INIT_CUSTOM_FIELDS = Symbol('User.initCustomFields');
/** Symbol used to restrict applyCustomFields() access to UserResource.update() in this module */
const APPLY_CUSTOM_FIELDS = Symbol('User.applyCustomFields');

/** Maps auth method IDs to friendly names */
const AUTH_METHOD_MAP: Record<number, string> = {
  1: 'local',
  2: 'ldap',
  4: 'saml',
  5: 'cas',
  6: 'remoteuser',
};

const AUTH_METHOD_REVERSE: Record<string, number> = {
  'local': 1,
  'ldap': 2,
  'saml': 4,
  'cas': 5,
  'remoteuser': 6,
};

/** Auth methods that never have an identifier */
const NO_IDENTIFIER_METHODS = new Set(['local', 'remoteuser']);

interface CustomFieldKey {
  rawKey: string;
  friendlyName: string;
}

const NO_CUSTOM_FIELDS_MESSAGE = 'No user custom fields are configured on this Terminalfour instance';

/** Raw user from the API */
interface RawUser {
  id: number;
  username: string;
  firstName: string;
  lastName: string;
  authLevel: number;
  emailAddress: string;
  enabled: boolean;
  accountLocked: boolean;
  lastLoginDate?: number;
}

/** Raw response from GET /userSearch */
interface RawUserSearchResponse {
  userList: RawUser[];
}

/** A user returned to developers */
export interface UserData {
  id: number;
  username: string;
  firstName: string;
  lastName: string;
  emailAddress: string;
  userLevel: string;
  enabled: boolean;
  accountLocked: boolean;
  /** When the user last logged in. `null` if they have never logged in (or T4 version doesn't track it). */
  lastLogin: Date | null;
}

function mapUser(raw: RawUser): UserData {
  return {
    id: raw.id,
    username: raw.username,
    firstName: raw.firstName,
    lastName: raw.lastName,
    emailAddress: raw.emailAddress,
    userLevel: AUTH_LEVEL_MAP[raw.authLevel] ?? `unknown (${raw.authLevel})`,
    enabled: raw.enabled,
    accountLocked: raw.accountLocked,
    lastLogin: raw.lastLoginDate ? new Date(raw.lastLoginDate) : null,
  };
}

/** Raw user detail from GET /user/{id} */
interface RawUserDetail {
  id: number;
  username: string;
  firstName: string;
  lastName: string;
  emailAddress: string;
  userLevel: number;
  defaultLanguage?: string;
  enabled: boolean;
  lastLoginDate?: number;
  groupUser?: Array<{ id: number; name: string }>;
  authenticationMappingList?: Array<{ id: number; identifier?: string; enabled?: boolean }>;
  [key: string]: unknown;
}

/** A group the user belongs to */
export interface UserGroup {
  id: number;
  name: string;
}

/** Raw response from GET /profile: the user the API key belongs to. */
interface RawProfile {
  userID: number;
  username: string;
  firstName: string;
  lastName: string;
  emailAddress: string;
  userLevel: number;
  defaultLanguage?: string;
}

/** The user the API key belongs to, as returned by `users.me()`. */
export interface CurrentUser {
  readonly id: number;
  readonly username: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly emailAddress: string;
  readonly userLevel: string;
  readonly defaultLanguage: string;
  /**
   * The groups the user belongs to. `null` when the key isn't allowed to read its own
   * user record (a moderator key isn't; an administrator key is), so the groups can't
   * be known. An empty array means the user is in no groups.
   */
  readonly groups: readonly UserGroup[] | null;
}

const FORBIDDEN_STATUS = 403;

/** Auth method entry — true/false for simple enable/disable, or object with identifier */
export type AuthMethodValue = boolean | { enabled: boolean; identifier: string };

/** Auth methods on a user */
export interface AuthMethods {
  local?: boolean;
  ldap?: AuthMethodValue;
  saml?: AuthMethodValue;
  cas?: AuthMethodValue;
  remoteuser?: boolean;
}

/** Raw extensible object DTO on user */
interface RawExtensibleObjectDto {
  id: number;
  contentTypeID: number;
  elements: Record<string, unknown>;
  [key: string]: unknown;
}

/** Content type template element */
interface TemplateElement {
  id: number;
  name: string;
  alias?: string;
  type: number;
}

/**
 * Converts the raw authenticationMappingList to a friendly AuthMethods object.
 * `local` and `remoteuser` map to a boolean. `ldap`, `saml` and `cas` map to `{ enabled, identifier }`,
 * or to `false` when the entry is neither enabled nor has an identifier.
 */
function parseAuthMethods(list: Array<{ id: number; identifier?: string; enabled?: boolean }> | undefined): AuthMethods {
  const result: AuthMethods = {};
  if (!list) return result;

  for (const entry of list) {
    const name = AUTH_METHOD_MAP[entry.id];
    if (!name) continue;

    if (NO_IDENTIFIER_METHODS.has(name)) {
      (result as Record<string, unknown>)[name] = entry.enabled ?? false;
    } else {
      if (entry.enabled || entry.identifier) {
        (result as Record<string, unknown>)[name] = {
          enabled: entry.enabled ?? false,
          identifier: entry.identifier ?? '',
        };
      } else {
        (result as Record<string, unknown>)[name] = false;
      }
    }
  }

  return result;
}

/**
 * Converts a friendly AuthMethods object back to the API's authenticationMappingList.
 * Disabled methods are omitted from the list entirely. Enabled `ldap`, `saml` and `cas` entries include
 * their identifier when one is set.
 */
function buildAuthMappingList(authMethods: AuthMethods): Array<{ id: string; identifier?: string }> {
  const result: Array<{ id: string; identifier?: string }> = [];

  for (const [name, value] of Object.entries(authMethods)) {
    const id = AUTH_METHOD_REVERSE[name];
    if (id === undefined) continue;

    if (value === false || value === undefined) {
      continue;
    } else if (value === true) {
      result.push({ id: String(id) });
    } else if (typeof value === 'object') {
      if (!value.enabled) continue;
      const entry: { id: string; identifier?: string } = { id: String(id) };
      if (value.identifier) entry.identifier = value.identifier;
      result.push(entry);
    }
  }

  return result;
}

/** A mutable user object. Modify properties and call save() to persist. */
export class User {
  readonly id: number;
  username: string;
  firstName: string;
  lastName: string;
  emailAddress: string;
  userLevel: string;
  defaultLanguage: string;
  enabled: boolean;
  /** Set to change the user's password. Leave undefined to keep unchanged. */
  password?: string;
  readonly groups: UserGroup[];
  /** Authentication methods configured for this user. */
  authMethods: AuthMethods;
  /** When the user last logged in. `null` if they have never logged in (or T4 version doesn't track it). */
  readonly lastLogin: Date | null;
  /**
   * Custom fields from the user extensible object. `null` when the instance has no user custom fields
   * configured, so check it before assigning. `save()` throws on a field name that is not configured.
   * The property is non-enumerable until custom fields are loaded.
   */
  customFields!: Record<string, unknown> | null;

  private readonly _httpClient!: HttpClient;
  private _rawData!: RawUserDetail;
  private _customFieldKeyMap!: Map<string, CustomFieldKey> | null;

  constructor(raw: RawUserDetail, httpClient: HttpClient) {
    this.id = raw.id;
    this.username = raw.username;
    this.firstName = raw.firstName;
    this.lastName = raw.lastName;
    this.emailAddress = raw.emailAddress;
    this.userLevel = AUTH_LEVEL_MAP[raw.userLevel] ?? `unknown (${raw.userLevel})`;
    this.defaultLanguage = raw.defaultLanguage ?? 'en';
    this.enabled = raw.enabled;
    this.groups = (raw.groupUser ?? []).map((g) => ({ id: g.id, name: g.name }));
    this.authMethods = parseAuthMethods(raw.authenticationMappingList);
    this.lastLogin = raw.lastLoginDate ? new Date(raw.lastLoginDate) : null;
    Object.defineProperty(this, 'customFields', { value: null, enumerable: false, writable: true, configurable: true });
    Object.defineProperty(this, '_httpClient', { value: httpClient, enumerable: false });
    Object.defineProperty(this, '_rawData', { value: raw as RawUserDetail, enumerable: false, writable: true });
    Object.defineProperty(this, '_customFieldKeyMap', { value: null, enumerable: false, writable: true });
  }

  /**
   * @internal Async initialization for custom fields. Only callable via UserResource.get().
   * Fetches the user content type template to map element names to their aliases. If that fetch fails,
   * the raw element names are used. `customFields` becomes enumerable once it is populated.
   */
  async [INIT_CUSTOM_FIELDS](): Promise<void> {
    const dto = this._rawData.userExtensibleObjectDto as RawExtensibleObjectDto | undefined;
    if (!dto?.elements) return;

    let templateElements: TemplateElement[] = [];
    try {
      const ct = await this._httpClient.request<{ contentTypeElements: TemplateElement[] }>({
        method: 'GET',
        path: `/contenttype/${dto.contentTypeID}`,
      });
      templateElements = ct.contentTypeElements ?? [];
    } catch (error) {
      debugWarn(`Failed to fetch user custom fields template (contentTypeID: ${dto.contentTypeID})`, error);
    }

    this.customFields = {};
    this._customFieldKeyMap = new Map();

    for (const [rawKey, value] of Object.entries(dto.elements)) {
      const parsed = parseElementKey(rawKey);
      if (!parsed) continue;
      if (parsed.name.toLowerCase() === 'name') continue;

      const templateEl = templateElements.find((el) => el.name === parsed.name);
      const friendlyName = templateEl?.alias || parsed.name;
      this.customFields[friendlyName] = value;
      this._customFieldKeyMap.set(friendlyName.toLowerCase(), { rawKey, friendlyName });
    }

    Object.defineProperty(this, 'customFields', { value: this.customFields, enumerable: true, writable: true, configurable: true });
  }

  private assertCustomFieldsConfigured(): Map<string, CustomFieldKey> {
    if (!this._customFieldKeyMap || this._customFieldKeyMap.size === 0) throw new Error(NO_CUSTOM_FIELDS_MESSAGE);
    return this._customFieldKeyMap;
  }

  /**
   * Throws when `customFields` holds a value the instance cannot store: any value when no custom fields are
   * configured, or a name that is not configured. Values are never dropped silently.
   */
  private assertCustomFieldsKnown(): void {
    if (!this.customFields || Object.keys(this.customFields).length === 0) return;
    const configured = this.assertCustomFieldsConfigured();
    for (const name of Object.keys(this.customFields)) {
      if (configured.has(name.toLowerCase())) continue;
      const validNames = [...configured.values()].map((field) => field.friendlyName).join(', ');
      throw new Error(`Unknown user custom field "${name}". Valid fields are: ${validNames}`);
    }
  }

  /**
   * @internal Assigns custom field values for `UserResource.update()`. Names are matched case-insensitively and
   * stored under the configured friendly name so `customFields` never holds two casings of one field. Unknown
   * names are kept as given so `save()` rejects them. Throws when no custom fields are configured.
   */
  [APPLY_CUSTOM_FIELDS](values: Record<string, unknown>): void {
    const configured = this.assertCustomFieldsConfigured();
    for (const [name, value] of Object.entries(values)) {
      const friendlyName = configured.get(name.toLowerCase())?.friendlyName ?? name;
      this.customFields![friendlyName] = value;
    }
  }

  private writeCustomFieldsTo(updated: Record<string, unknown>): void {
    if (!this.customFields || !this._customFieldKeyMap) return;
    const dto = updated.userExtensibleObjectDto as RawExtensibleObjectDto | undefined;
    if (!dto?.elements) return;
    for (const [name, value] of Object.entries(this.customFields)) {
      const field = this._customFieldKeyMap.get(name.toLowerCase());
      if (field) dto.elements[field.rawKey] = value;
    }
  }

  /** Persists current property values to the server via PUT. */
  async save(): Promise<void> {
    if (!this.username?.trim()) throw new Error('Username is required');
    if (!this.firstName?.trim()) throw new Error('First name is required');
    if (!this.lastName?.trim()) throw new Error('Last name is required');
    if (!this.emailAddress?.trim()) throw new Error('Email address is required');

    const authLevel = AUTH_LEVEL_REVERSE[this.userLevel];
    if (authLevel === undefined) {
      const valid = Object.keys(AUTH_LEVEL_REVERSE).join(', ');
      throw new Error(`Unknown user level "${this.userLevel}". Valid options: ${valid}`);
    }

    this.assertCustomFieldsKnown();

    const updated = {
      ...this._rawData,
      username: this.username,
      firstName: this.firstName,
      lastName: this.lastName,
      emailAddress: this.emailAddress,
      userLevel: String(authLevel),
      defaultLanguage: this.defaultLanguage,
      enabled: this.enabled,
      password: this.password ?? '',
      authenticationMappingList: buildAuthMappingList(this.authMethods),
    } as Record<string, unknown>;

    this.writeCustomFieldsTo(updated);

    await this._httpClient.request<void>({
      method: 'PUT',
      path: `/user/${this.id}`,
      body: updated,
    });

    this._rawData = updated as RawUserDetail;
  }
}

/**
 * Resource for user operations.
 */
/** Options accepted by `users.update()`. */
export interface UpdateUserData {
  username?: string;
  firstName?: string;
  lastName?: string;
  emailAddress?: string;
  userLevel?: string;
  defaultLanguage?: string;
  enabled?: boolean;
  password?: string;
  authMethods?: AuthMethods;
  customFields?: Record<string, unknown>;
}

export const USER_UPDATE_OPTIONS = declareUpdateOptions<UpdateUserData>({
  username: true, firstName: true, lastName: true, emailAddress: true, userLevel: true,
  defaultLanguage: true, enabled: true, password: true, authMethods: true, customFields: true,
});

export class UserResource {
  private readonly httpClient: HttpClient;

  constructor(httpClient: HttpClient) {
    this.httpClient = httpClient;
  }

  /**
   * Lists users. Optionally filter by user level.
   * Without `userLevel`, the search uses auth level 100, which returns all users.
   */
  async list(options?: { userLevel?: string }): Promise<UserData[]> {
    let authLevel = 100;
    if (options?.userLevel) {
      const level = AUTH_LEVEL_REVERSE[options.userLevel];
      if (level === undefined) {
        const valid = Object.keys(AUTH_LEVEL_REVERSE).join(', ');
        throw new Error(`Unknown user level "${options.userLevel}". Valid options: ${valid}`);
      }
      authLevel = level;
    }

    const raw = await this.httpClient.request<RawUserSearchResponse>({
      method: 'GET',
      path: `/userSearch?authLevel=${authLevel}&allUsers=true`,
    });

    return (raw.userList ?? []).map(mapUser);
  }

  /**
   * Gets the user the API key belongs to, as a plain read-only object. The user's
   * level and details are always available; `groups` is `null` when Terminalfour
   * refuses the key access to its own user record. Any other failure throws.
   * Use `users.get(me.id)` for a mutable `User`; it needs the same access.
   */
  async me(): Promise<CurrentUser> {
    const profile = await this.httpClient.request<RawProfile>({ method: 'GET', path: '/profile' });
    return {
      id: profile.userID,
      username: profile.username,
      firstName: profile.firstName,
      lastName: profile.lastName,
      emailAddress: profile.emailAddress,
      userLevel: AUTH_LEVEL_MAP[profile.userLevel] ?? `unknown (${profile.userLevel})`,
      defaultLanguage: profile.defaultLanguage ?? 'en',
      groups: await this.readGroupsOf(profile.userID),
    };
  }

  /** Reads a user's groups, or `null` when the key is refused access to the user record. */
  private async readGroupsOf(userId: number): Promise<UserGroup[] | null> {
    try {
      const raw = await this.httpClient.request<RawUserDetail>({ method: 'GET', path: `/user/${userId}` });
      return (raw.groupUser ?? []).map((group) => ({ id: group.id, name: group.name }));
    } catch (error) {
      if (error instanceof T4ApiError && error.statusCode === FORBIDDEN_STATUS) return null;
      throw error;
    }
  }

  /** Gets a single user by ID. Returns a mutable User object. */
  async get(id: number): Promise<User> {
    const raw = await this.httpClient.request<RawUserDetail>({
      method: 'GET',
      path: `/user/${id}`,
    });
    const user = new User(raw, this.httpClient);
    await user[INIT_CUSTOM_FIELDS]();
    return user;
  }

  /** Updates a user's properties (immutable pattern). Throws when `customFields` is passed and none are configured, or a name is unknown. */
  async update(id: number, data: UpdateUserData): Promise<User> {
    assertKnownKeys(data, USER_UPDATE_OPTIONS, 'users.update()');
    const user = await this.get(id);
    if (data.username !== undefined) user.username = data.username;
    if (data.firstName !== undefined) user.firstName = data.firstName;
    if (data.lastName !== undefined) user.lastName = data.lastName;
    if (data.emailAddress !== undefined) user.emailAddress = data.emailAddress;
    if (data.userLevel !== undefined) user.userLevel = data.userLevel;
    if (data.defaultLanguage !== undefined) user.defaultLanguage = data.defaultLanguage;
    if (data.enabled !== undefined) user.enabled = data.enabled;
    if (data.password !== undefined) user.password = data.password;
    if (data.authMethods !== undefined) Object.assign(user.authMethods, data.authMethods);
    if (data.customFields !== undefined) user[APPLY_CUSTOM_FIELDS](data.customFields);
    await user.save();
    return user;
  }

  /**
   * Creates a new user.
   * - Defaults to local authentication only when `authMethods` is omitted.
   * - The API returns `id: 0` on create, so the new user is found by username and then fetched by its real id.
   */
  async create(data: {
    username: string;
    firstName: string;
    lastName: string;
    emailAddress: string;
    password: string;
    userLevel?: string;
    defaultLanguage?: string;
    enabled?: boolean;
    authMethods?: AuthMethods;
  }): Promise<User> {
    if (!data.username?.trim()) throw new Error('Username is required');
    if (!data.firstName?.trim()) throw new Error('First name is required');
    if (!data.lastName?.trim()) throw new Error('Last name is required');
    if (!data.emailAddress?.trim()) throw new Error('Email address is required');
    if (!data.password?.trim()) throw new Error('Password is required');

    const level = AUTH_LEVEL_REVERSE[data.userLevel ?? 'contributor'];
    if (level === undefined) {
      const valid = Object.keys(AUTH_LEVEL_REVERSE).join(', ');
      throw new Error(`Unknown user level "${data.userLevel}". Valid options: ${valid}`);
    }

    const authMethods = data.authMethods ?? { local: true };
    const authMappingList = buildAuthMappingList(authMethods);

    await this.httpClient.request<RawUserDetail>({
      method: 'POST',
      path: '/user',
      body: {
        username: data.username,
        firstName: data.firstName,
        lastName: data.lastName,
        emailAddress: data.emailAddress,
        password: data.password,
        userLevel: String(level),
        defaultLanguage: data.defaultLanguage ?? 'en',
        enabled: data.enabled ?? true,
        defaultPreviewChannel: '0',
        extranetAccess: 'A',
        htmlEditor: '5',
        assignedChannelsList: [],
        authenticationMappingList: authMappingList,
      },
    });

    const allUsers = await this.httpClient.request<RawUserSearchResponse>({
      method: 'GET',
      path: '/userSearch?authLevel=100&allUsers=true',
    });
    const created = (allUsers.userList ?? []).find((u) => u.username === data.username);
    if (!created) {
      throw new Error(`User "${data.username}" was created but could not be found`);
    }

    return this.get(created.id);
  }

  /** Deletes a user by ID. */
  async delete(id: number): Promise<void> {
    await this.httpClient.request<void>({
      method: 'DELETE',
      path: `/user/${id}`,
    });
  }
}
