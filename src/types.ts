import type { ContentTypeConditional } from './content-type-conditionals.js';
/** Configuration for the T4Client */
export interface T4ClientConfig {
  /**
   * Base URL of the T4 REST API, e.g. `https://mysite.edu/terminalfour/rs`.
   * Trailing slashes are stripped. Must be an absolute http/https URL —
   * https is strongly recommended because the API token is sent as a header.
   */
  baseUrl: string;
  apiToken: string;
  language?: string;
  /** Maximum number of concurrent HTTP requests. Defaults to 10. */
  concurrency?: number;
  /**
   * Optional identifier prepended to the SDK's User-Agent header, separated by
   * a single space. The SDK default (`Terminalfour-JS-SDK/<version>`) is always
   * present; this value leads so the application is identified before the SDK,
   * e.g. `userAgent: 'MyApp/1.0.1'` yields
   * `MyApp/1.0.1 Terminalfour-JS-SDK/1.2.0`. It is additive, not a replacement.
   * Blank or whitespace-only values are ignored. Follow the User-Agent
   * convention of whitespace-separated `product/version` tokens.
   */
  userAgent?: string;
  /**
   * Automatic retry with exponential backoff for transient failures (issue #40).
   *
   * Enabled by default with a conservative budget. Only **GET** requests are
   * retried — GETs are idempotent, so a retry is always safe; non-idempotent
   * methods (POST/PUT/DELETE) are never auto-retried, to avoid duplicating work
   * on a failure that may have taken effect server-side.
   *
   * Pass a partial object to override individual fields (merged over the
   * defaults), or `false` (equivalently `{ maxRetries: 0 }`) to disable retry
   * entirely.
   */
  retry?: RetryConfig | false;
}

/**
 * Retry/backoff configuration for transient HTTP failures (issue #40). Every
 * field is optional; omitted fields fall back to the SDK defaults. Only GET
 * requests are retried.
 */
export interface RetryConfig {
  /**
   * Maximum number of retries after the initial attempt (so `2` means up to 3
   * total attempts). `0` disables retry. Defaults to `2`.
   */
  maxRetries?: number;
  /**
   * HTTP status codes treated as transient and retried (GET only). Network-layer
   * failures (`T4ApiError` with `statusCode: 0`) are always retried for GET
   * regardless of this list. Defaults to `[429, 502, 503, 504]`.
   */
  retryOn?: number[];
  /** Base delay (ms) for exponential backoff. Defaults to `500`. */
  baseDelayMs?: number;
  /** Maximum delay (ms) any single backoff can reach, after jitter. Defaults to `10000`. */
  maxDelayMs?: number;
  /**
   * Honour a `Retry-After` response header (delta-seconds or HTTP-date) on a
   * retryable response, overriding the computed backoff (still clamped to
   * `maxDelayMs`). Defaults to `true`.
   */
  respectRetryAfter?: boolean;
}

/** Retry configuration with all fields resolved to concrete values. */
export interface ResolvedRetryConfig {
  maxRetries: number;
  retryOn: number[];
  baseDelayMs: number;
  maxDelayMs: number;
  respectRetryAfter: boolean;
}

/**
 * Read-after-write settle options for content type writes.
 *
 * Content type writes (`create`, `update`, `save`) propagate server-side with a
 * short delay, so a write that resolves is not immediately readable — a read (or
 * a chained SDK call that reads back, like add-then-rename) can see stale state.
 * By default the SDK waits until the change is observable before resolving. See
 * issue #37.
 *
 * Deliberately named `wait`/`waitTimeout` (not "retry") to stay distinct from the
 * HTTP-layer transient-failure retry proposed in issue #40: this waits for a
 * *successful* write to become readable, it does not retry failed requests.
 */
export interface WaitOption {
  /**
   * Wait until the write is readable before resolving. Defaults to `true`.
   * Pass `false` to resolve as soon as the write request returns, accepting
   * eventual consistency (the pre-#37 behaviour).
   */
  wait?: boolean;
  /**
   * Maximum time (ms) to wait for the write to become readable before giving up
   * and resolving anyway (best-effort — the write itself succeeded). Defaults to
   * 10000. Ignored when `wait` is `false`.
   */
  waitTimeout?: number;
}

/** Optional language override for per-call language selection */
export interface LanguageOption {
  language?: string;
}

/** Raw content data transfer object from the T4 API */
export interface ContentDTO {
  id: number;
  contentTypeID: number;
  name: string;
  language: string;
  status: number;
  elements: Record<string, unknown>;
  /**
   * The `major.minor` version string, e.g. `"1.0"` or `"2.2"`. The minor part is a
   * counter, so `"1.10"` follows `"1.9"`. Missing when the content has no version in
   * the requested language.
   */
  version?: string;
  owner: { id: number; type: string };
  channels: number[];
  sectionIDs?: number[];
  archiveSection?: number | null;
  lastModified?: number;
  lastModifiedBy?: number;
  lastModifierName?: string;
  publishDate?: number;
  expiryDate?: number;
  reviewDate?: number;
}

/** Raw section shape from the T4 API */
export interface ApiSectionDTO {
  id: number;
  name: string;
  parent: number | null;
  show?: boolean;
  status?: number;
  path?: string;
  pathMembers?: number[];
  lastModified?: number;
  'output-uri'?: string;
  'file-name'?: string;
  archive?: boolean;
  channels?: Array<{ id: number; pageLayout: number; inheritedPageLayout: number }>;
  inheritedPageLayouts?: Record<string, number>;
  accessControl?: { id: number; type: number; enabled: boolean; active: boolean };
  metaData?: { id: number; type: number; enabled: boolean; active: boolean };
  metaDatas?: Array<{ id: number; value: string; lang: string }>;
  userIDs?: number[];
  inheritedUserIDs?: number[];
  groupIDs?: number[];
  inheritedGroupIDs?: number[];
  contentTypeScopes?: Array<{ id: number; scope: number; inherited: boolean }>;
  /** Source section ID when this section is a mirror. `0` or absent when it is not a mirror. */
  mirrorOf?: number;
  /** `true` when this section is the source of one or more mirrors. */
  sourceOfMirror?: boolean;
  /** Breadcrumb path of the mirror source, `&raquo;`-separated. Present on mirror sections. */
  mirrorOfPath?: string;
  [key: string]: unknown;
}

/** Content type definition */
/**
 * Lightweight content type returned by `contentTypes.list()`.
 * Has no `fields` and cannot be saved. Use `contentTypes.get(id)` for the full definition.
 */
export interface ContentTypeSummary {
  id: number;
  name: string;
  description: string;
  /**
   * Whether this is a system content type, managed by Terminalfour. System content
   * types can't be deleted or have their conditional elements changed, and only
   * some allow removing or renaming elements (see `ContentType.canRemoveOrRenameElements`).
   */
  readonly isSystem: boolean;
}

/**
 * Full content type definition, including its element definitions.
 * The summary carries only identity, so every other property is read from `GET /contenttype/{id}`.
 */
export interface ContentTypeData extends ContentTypeSummary {
  minUserLevel: string;
  workflow: number;
  sharedGroups: number[];
  primaryGroup: number;
  directEdit: boolean;
  conditionals: ContentTypeConditional[];
  fields: Record<string, ContentTypeFieldDef>;
  /**
   * Whether elements can be removed or renamed. `true` for every regular content type,
   * and for the Section Meta Data and Extended User system content types; `false` for
   * other system content types, and for either of those two when it can't be looked up.
   * Set when the content type is read: after a failed lookup, read it again with
   * `get()` rather than retrying `save()`. Adding elements and changing their
   * `description` or `maxSize` work on every content type.
   */
  readonly canRemoveOrRenameElements: boolean;
}

/** Field definition within a content type */
export interface ContentTypeFieldDef {
  name: string;
  description: string;
  type: string;
  required: boolean;
  maxSize: number;
  listId: number;
  listName: string;
  shown: boolean;
  useAsFilename: boolean;
  /** HTML editor name. Only present on HTML elements with an explicit editor configured. Set to `null` to remove. */
  editor?: string | null;
  config?: {
    contentTypeId: number;
    contentTypeName: string;
    contentTypeDescription: string;
    layout: string;
    minRepeats: number;
    maxRepeats: number;
  };
}

/** A node in the site hierarchy tree */
export interface HierarchyNode {
  id: number;
  name: string;
  parentId: number | null;
  children?: HierarchyNode[];
}

/** Options for retrieving the hierarchy tree */
export interface GetTreeOptions extends LanguageOption {
  depth?: number;
}

/** Data required to add a new section */
export interface AddSectionData {
  name: string;
  parentId: number;
  /** Whether the section appears in navigation on the published site. Defaults to true. */
  show?: boolean;
  /** Section status: 'approved' | 'pending' | 'inactive'. Defaults to 'approved'. */
  status?: 'approved' | 'pending' | 'inactive';
  /** Optional custom fields for the section (e.g. { Title: "My Section Title" }). */
  customFields?: Record<string, unknown>;
}

/** A channel associated with a section (lightweight — just id and name) */
export interface SectionChannel {
  id: number;
  name: string;
}

/** Owner information for a section or content item */
export interface Owner {
  id: number;
  /** User level: 'admin', 'power-user', 'moderator', 'contributor', or 'visitor' */
  type: string;
  username: string;
  firstName: string;
  lastName: string;
  emailAddress: string;
}

/** Accepted date input: Date object, timestamp in ms, or date string */
export type DateInput = Date | number | string;

/** Data required to create new content */
export interface CreateContentData {
  type: number;
  name: string;
  fields: Record<string, unknown>;
  /** Content status: 'draft' | 'pending' | 'approved' | 'inactive'. Defaults to 'pending'. */
  status?: 'draft' | 'pending' | 'approved' | 'inactive';
  /** Publish date. Accepts Date, timestamp (ms), or date string. */
  publishDate?: DateInput;
  /** Expiry date. Accepts Date, timestamp (ms), or date string. */
  expiryDate?: DateInput;
  /** Review date. Accepts Date, timestamp (ms), or date string. */
  reviewDate?: DateInput;
  /** Section ID where expired content is archived. */
  archiveSection?: number;
  /** Content owner user ID. Defaults to 0 (current user). */
  owner?: number;
}

/** Data required to update existing content */
export interface UpdateContentData {
  /** Updated content name. If omitted, keeps existing name. */
  name?: string;
  /** Updated fields. Only fields provided are changed; others keep existing values. */
  fields?: Record<string, unknown>;
  /** Updated status. If omitted, defaults to 'pending'. */
  status?: 'draft' | 'pending' | 'approved' | 'inactive';
  /** Publish date. Accepts Date, timestamp (ms), or date string. Pass null to clear. */
  publishDate?: DateInput | null;
  /** Expiry date. Accepts Date, timestamp (ms), or date string. Pass null to clear. */
  expiryDate?: DateInput | null;
  /** Review date. Accepts Date, timestamp (ms), or date string. Pass null to clear. */
  reviewDate?: DateInput | null;
  /** Section ID where expired content is archived. Pass null to clear. */
  archiveSection?: number | null;
  /** Content owner user ID. */
  owner?: number;
}

/** Data required to move content to another section */
export interface MoveContentData {
  sectionId: number;
}

/** Options for an HTTP request made by the internal HttpClient */
export interface HttpRequestOptions {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH' | 'MOVE' | 'APPROVE' | 'COPY' | 'LINK';
  path: string;
  body?: unknown;
  headers?: Record<string, string>;
  multipart?: boolean;
  formData?: FormData;
  /**
   * Optional total timeout in milliseconds for this request (via
   * `AbortSignal.timeout`). Used for long-running operations like section
   * duplication, whose server can stay silent for minutes between output. When
   * omitted, no SDK-level timeout is applied (the runtime's defaults apply).
   */
  timeoutMs?: number;
}
