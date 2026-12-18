import { HttpClient } from '../http-client.js';
import { formatFileSize, parseElementKey, STATUS_MAP, resolveFileToBlob, deriveFilename, FileInput, assertRequired, isDeepEqual, resolveKnownOption } from '../utils.js';

/** Extension → syntax type mapping for non-binary media */
const EXTENSION_SYNTAX_MAP: Record<string, number> = {
  js: 1,
  css: 2,
  html: 3,
  htm: 3,
  php: 4,
  java: 5,
};

/** Raw media response from GET /media/{id}/{language} */
export interface RawMediaDTO {
  id: number;
  name: string;
  description: string;
  language: string;
  status: number;
  version: string;
  fileName: string;
  mediaSize: number;
  typeName: string;
  mediaURL: string;
  thumbnailURL: string;
  mediaPath: string;
  binaryLanguage: string;
  categories: number[];
  lastModifiedBy: number;
  elements: Record<string, unknown>;
  contentType?: {
    contentTypeElements: Array<{
      id: number;
      name: string;
      alias?: string;
      type: number;
      sequence: number;
    }>;
  };
  [key: string]: unknown;
}

/** Resolves a media type id to its name. Supplied by `MediaResource` so its cached type list is reused. */
export type MediaTypeNameLookup = (mediaTypeId: number) => Promise<string>;
/** The file and filename a caller selected, read once so a later edit to the caller's object can't split them. */
interface FileSelection {
  source: string | Blob;
  filename: string;
}

/** The caller's file input, and what it held when `save()` started. */
interface SentFile {
  input: MediaFileInput;
  selection: FileSelection;
}

/**
 * The user-editable values of a media item at the moment `save()` started. The request is
 * built from this copy, and the refresh compares against it, so both describe exactly what
 * was sent. `fields` holds the JSON values the request sends, copied, because an in-place
 * edit such as `push()` would otherwise change the snapshot too.
 */
interface SentState {
  name: string;
  description: string;
  content: string | null;
  syntaxType: string | null;
  mediaTypeId: number;
  fields: Record<string, unknown>;
  file: SentFile | null;
}

/** What the caller changed on a media item while `save()` was running. */
interface EditsDuringSave {
  values: Partial<Pick<SentState, 'content' | 'syntaxType' | 'mediaTypeId'>>;
  changedFields: Record<string, unknown>;
  removedFields: string[];
}
/** Accepted file input for replacing a media file */
export type MediaFileInput = FileInput;

function selectFile(input: MediaFileInput): FileSelection {
  const source = typeof input === 'object' && !(input instanceof Blob) && 'file' in input
    ? (input as { file: string | Blob }).file
    : input as string | Blob;
  return { source, filename: deriveFilename(input) };
}

function isSameSelection(left: FileSelection, right: FileSelection): boolean {
  return left.source === right.source && left.filename === right.filename;
}

/** The value `JSON.stringify` sends for `value`, so a snapshot and a comparison see what the request carries. */
function toJsonValue(value: unknown): unknown {
  const json = JSON.stringify(value);
  return json === undefined ? undefined : JSON.parse(json);
}

/** Maps syntax type IDs to friendly names */
const SYNTAX_TYPE_MAP: Record<number, string> = {
  0: 'none',
  1: 'javascript',
  2: 'css',
  3: 'html',
  4: 'php',
  5: 'java',
};

const SYNTAX_TYPE_REVERSE: Record<string, number> = {
  'none': 0,
  'javascript': 1,
  'css': 2,
  'html': 3,
  'php': 4,
  'java': 5,
};

/** The syntax type the SDK reads for a stored syntax type id: its friendly name, or `'unknown (<id>)'` when the SDK doesn't map the id. */
function readSyntaxType(syntaxId: number): string {
  return SYNTAX_TYPE_MAP[syntaxId] ?? `unknown (${syntaxId})`;
}

/** Element names that are internal / not user-editable metadata */
const INTERNAL_ELEMENTS = new Set([
  'name', 'description', 'media', 'thumbnail', 'mediatype', 'variant',
  'variantname', 'variantdimensions', 'syntax', 'binarylanguage',
]);

/** Bumps a version string: "1.0" → "2.0", "3.0" → "4.0" */
function bumpVersion(version: string): string {
  const major = parseInt(version.split('.')[0], 10);
  return isNaN(major) ? '2.0' : `${major + 1}.0`;
}

/**
 * A mutable media item. Modify properties and call save() to persist.
 */
export class MediaItem {
  readonly id: number;
  name!: string;
  description!: string;
  readonly fileName!: string;
  readonly fileSize!: string;
  readonly mediaType!: string;
  mediaTypeId!: number;
  readonly language!: string;
  readonly version!: string;
  readonly status!: string;
  readonly downloadUrl!: string;
  readonly thumbnailUrl!: string;
  readonly path!: string | null;
  readonly categories!: number[];
  /** User-editable metadata fields (e.g. Photo Credit, keywords). */
  fields: Record<string, unknown>;
  /** Set to replace the media file. Accepts a file path, URL, Blob, or { file, filename }. For binary media only. */
  file: MediaFileInput | null;
  /** Text content of non-binary media (CSS, JS, etc.). Null for binary media (images, documents). */
  content!: string | null;
  /**
   * Syntax type for non-binary media: 'none', 'javascript', 'css', 'html', 'php', 'java', or
   * `'unknown (<id>)'` for a stored syntax type the SDK doesn't map. Null for binary media.
   */
  syntaxType!: string | null;

  private readonly _httpClient!: HttpClient;
  private _rawData!: RawMediaDTO;
  private _fieldKeyMap: Map<string, string>;
  private _lastStoredContent!: string | null;
  private readonly _mediaTypeNameLookup!: MediaTypeNameLookup | null;

  constructor(raw: RawMediaDTO, mediaTypeName: string, httpClient: HttpClient, mediaTypeNameLookup?: MediaTypeNameLookup) {
    this.id = raw.id;
    this.file = null;
    this.fields = {};
    this._fieldKeyMap = new Map();
    Object.defineProperty(this, '_httpClient', { value: httpClient, enumerable: false });
    Object.defineProperty(this, '_rawData', { value: raw, enumerable: false, writable: true });
    Object.defineProperty(this, '_fieldKeyMap', { value: this._fieldKeyMap, enumerable: false });
    Object.defineProperty(this, '_lastStoredContent', { value: null, enumerable: false, writable: true });
    Object.defineProperty(this, '_mediaTypeNameLookup', { value: mediaTypeNameLookup ?? null, enumerable: false });
    this.applyStoredState(raw, mediaTypeName);
  }

  /**
   * Persists current property values to the server, then re-reads the item and refreshes
   * this object from what is stored (version, fileName, fileSize, content, syntaxType,
   * mediaType, mediaTypeId, downloadUrl, thumbnailUrl, fields), so it can be saved again
   * straight away. The object can be reused after a file replacement without writing
   * stale text back over the new file.
   *
   * Uses multipart POST to /media/category/{categoryId}/{language}/{mediaId}.
   * If `file` is set, the media file is replaced. `file` is cleared after saving.
   * A replacement always sends `file`, `fileName` and a bumped version, for binary and
   * non-binary media alike. The media type and syntax type are recalculated from the new
   * file's extension; if the media type lookup fails, the current media type is kept.
   * The text of non-binary media is sent only when `content` was changed since it was
   * last read, because the server keeps the stored text when `text` is omitted.
   * The server assigns the new version itself on every save; the version sent is ignored.
   *
   * The request is built from the values the item held when `save()` was called. Edits made to
   * `name`, `description`, `content`, `syntaxType`, `mediaTypeId`, `fields` (including adding,
   * changing or deleting a field value in place) or `file` while `save()` is still running
   * are kept, not overwritten by the refresh, and are sent by the next `save()`.
   *
   * @throws Error with the original error as `cause` if the update succeeded but the re-read
   * failed or did not return a complete copy of this media item.
   */
  async save(): Promise<void> {
    assertRequired(this.name, 'Media name');
    const categoryId = this.categories[0];
    if (!categoryId) {
      throw new Error('Cannot save media item — no category assigned.');
    }
    const sent = this.captureSentState();
    const sentSyntaxType = this.syntaxTypeIdToSave(sent.syntaxType);

    const elementsObj: Record<string, unknown> = {};
    for (const [friendlyName, value] of Object.entries(sent.fields)) {
      const rawKey = this._fieldKeyMap.get(friendlyName.toLowerCase());
      if (rawKey) elementsObj[rawKey] = value;
    }

    const hasFileReplacement = sent.file !== null;
    let resolvedBlob: Blob | null = null;
    let resolvedFilename = '';
    let newMediaTypeId = sent.mediaTypeId;
    let newSyntaxType = sentSyntaxType;

    if (hasFileReplacement) {
      resolvedBlob = await resolveFileToBlob(sent.file!.selection.source);
      resolvedFilename = sent.file!.selection.filename;

      const ext = resolvedFilename.lastIndexOf('.') >= 0
        ? resolvedFilename.slice(resolvedFilename.lastIndexOf('.') + 1).toLowerCase()
        : '';
      if (ext) {
        try {
          const mediaTypes = await this._httpClient.request<Array<{
            id: number; name: string; permittedExtensionsFormatted: string[]; binary: boolean;
          }>>({ method: 'GET', path: '/mediaType' });
          const matched = mediaTypes.find((t) =>
            t.permittedExtensionsFormatted.some((e) => e.toLowerCase() === ext),
          );
          if (matched) {
            newMediaTypeId = matched.id;
            newSyntaxType = matched.binary ? 0 : (EXTENSION_SYNTAX_MAP[ext] ?? 0);
          }
        } catch {
        }
      }
    }

    const formData = new FormData();
    formData.append('name', sent.name);
    formData.append('description', sent.description);
    formData.append('type', String(newMediaTypeId));
    formData.append('syntaxType', String(newSyntaxType));
    formData.append('myMedia', '0');
    formData.append('elements', JSON.stringify(elementsObj));
    formData.append('mediaID', String(this.id));
    formData.append('binaryLanguage', this.language);
    formData.append('language', this.language);

    for (const catId of this.categories) {
      formData.append('categories', String(catId));
    }

    if (hasFileReplacement && resolvedBlob) {
      formData.append('file', resolvedBlob, resolvedFilename);
      formData.append('fileName', resolvedFilename);
      formData.append('version', bumpVersion(this.version));
    } else {
      formData.append('version', this.version);
    }

    if (sent.content !== null && sent.content !== this._lastStoredContent) {
      formData.append('text', sent.content);
    }

    await this._httpClient.request<void>({
      method: 'POST',
      path: `/media/category/${categoryId}/${this.language}/${this.id}`,
      multipart: true,
      formData,
    });

    if (this.hasStillSelected(sent.file)) {
      this.file = null;
    }
    await this.refreshFromServer(sent);
  }

  /**
   * The syntax type id `save()` sends. An unchanged syntax type sends the stored id back, even
   * one the SDK doesn't map (read as `'unknown (<id>)'`). A changed one must be a known syntax
   * type, or this throws before anything is sent.
   */
  private syntaxTypeIdToSave(syntaxType: string | null): number {
    const storedSyntaxId = Number(this._rawData.syntax) || 0;
    if (syntaxType === readSyntaxType(storedSyntaxId)) return storedSyntaxId;
    return syntaxType ? resolveKnownOption(SYNTAX_TYPE_REVERSE, syntaxType, 'syntax type') : SYNTAX_TYPE_REVERSE.none;
  }

  /** True when `file` still holds the file `save()` submitted, not another file or an edited copy of the same object. */
  private hasStillSelected(submitted: SentFile | null): boolean {
    return submitted !== null && this.file === submitted.input && isSameSelection(selectFile(this.file), submitted.selection);
  }

  private captureSentState(): SentState {
    return {
      name: this.name,
      description: this.description,
      content: this.content,
      syntaxType: this.syntaxType,
      mediaTypeId: this.mediaTypeId,
      fields: Object.fromEntries(Object.entries(this.fields).map(([key, value]) => [key, toJsonValue(value)])),
      file: this.file === null ? null : { input: this.file, selection: selectFile(this.file) },
    };
  }

  /**
   * Re-reads the item and applies the stored state, keeping name and description as they are
   * now and every other editable value the caller changed since `sent` was captured.
   */
  private async refreshFromServer(sent: SentState): Promise<void> {
    try {
      const raw = await this._httpClient.request<RawMediaDTO>({
        method: 'GET',
        path: `/media/${this.id}/${this.language}`,
      });
      this.assertIsCompleteCopyOfThisItem(raw);
      const mediaTypeName = raw.typeName ?? await this.lookupMediaTypeName(this.extractMediaTypeId(raw));
      const { name, description } = this;
      const editsMadeDuringSave = this.editsSince(sent);
      this.applyStoredState(raw, mediaTypeName);
      this.name = name;
      this.description = description;
      Object.assign(this, editsMadeDuringSave.values);
      Object.assign(this.fields, editsMadeDuringSave.changedFields);
      editsMadeDuringSave.removedFields.forEach((fieldName) => delete this.fields[fieldName]);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`Media item ${this.id} was saved but could not be re-read: ${reason}`, { cause: error });
    }
  }

  /**
   * Throws unless `raw` is this media item with every value the refresh assigns, with `elements` as a map of named fields, so a
   * truncated response can't clear the categories or fields and leave an item that can't be saved.
   */
  private assertIsCompleteCopyOfThisItem(raw: unknown): asserts raw is RawMediaDTO {
    const candidate = raw as Partial<RawMediaDTO> | null;
    if (typeof candidate !== 'object' || candidate === null || candidate.id !== this.id) {
      throw new Error(`the response was not media item ${this.id}`);
    }
    const hasCategories = Array.isArray(candidate.categories)
      && candidate.categories.length > 0
      && candidate.categories.every((categoryId) => typeof categoryId === 'number');
    const isComplete = typeof candidate.name === 'string'
      && typeof candidate.version === 'string'
      && typeof candidate.status === 'number'
      && typeof candidate.elements === 'object' && candidate.elements !== null && !Array.isArray(candidate.elements)
      && hasCategories;
    if (!isComplete) {
      throw new Error(`the response for media item ${this.id} is missing its name, version, status, categories or elements`);
    }
  }

  private editsSince(sent: SentState): EditsDuringSave {
    const values: EditsDuringSave['values'] = {};
    if (this.content !== sent.content) values.content = this.content;
    if (this.syntaxType !== sent.syntaxType) values.syntaxType = this.syntaxType;
    if (this.mediaTypeId !== sent.mediaTypeId) values.mediaTypeId = this.mediaTypeId;
    const changedFields = Object.fromEntries(
      Object.entries(this.fields).filter(([key, value]) => !(key in sent.fields) || !isDeepEqual(toJsonValue(value), sent.fields[key])),
    );
    const removedFields = Object.keys(sent.fields).filter((key) => !(key in this.fields));
    return { values, changedFields, removedFields };
  }

  private async lookupMediaTypeName(mediaTypeId: number): Promise<string> {
    if (this._mediaTypeNameLookup) return this._mediaTypeNameLookup(mediaTypeId);
    const mediaTypes = await this._httpClient.request<Array<{ id: number; name: string }>>({
      method: 'GET',
      path: '/mediaType',
    });
    return mediaTypes.find((type) => type.id === mediaTypeId)?.name ?? 'Unknown';
  }

  /** Assigns every server-derived property from a raw media response. */
  private applyStoredState(raw: RawMediaDTO, mediaTypeName: string): void {
    const syntaxId = Number(raw.syntax) || 0;
    const isBinary = syntaxId === 0;
    const storedContent = !isBinary && typeof raw.text === 'string' ? raw.text : null;
    const path = raw.mediaPath
      ? raw.mediaPath.replace(/&raquo;/g, '»').replace(/\n/g, '').trim()
      : null;
    Object.assign(this, {
      fileName: raw.fileName ?? '',
      fileSize: formatFileSize(raw.mediaSize ?? 0),
      mediaType: mediaTypeName,
      language: raw.binaryLanguage ?? raw.language ?? 'smxx',
      version: raw.version ?? '',
      status: STATUS_MAP[raw.status] ?? `unknown (${raw.status})`,
      downloadUrl: raw.mediaURL ?? '',
      thumbnailUrl: raw.thumbnailURL ?? '',
      path,
      categories: raw.categories ?? [],
    });
    this.name = raw.name ?? '';
    this.description = raw.description ?? '';
    this.mediaTypeId = this.extractMediaTypeId(raw);
    this.content = storedContent;
    this.syntaxType = isBinary ? null : readSyntaxType(syntaxId);
    this._lastStoredContent = storedContent;
    this._rawData = raw;
    this.fields = {};
    this._fieldKeyMap.clear();
    this.buildFields(raw);
  }

  private extractMediaTypeId(raw: RawMediaDTO): number {
    for (const [key, value] of Object.entries(raw.elements ?? {})) {
      const parsed = parseElementKey(key);
      if (parsed && parsed.name.toLowerCase() === 'mediatype') {
        return typeof value === 'number' ? value : Number(value) || 0;
      }
    }
    return 0;
  }

  /**
   * Fills `fields` from the raw elements, skipping internal elements. Each field is keyed by
   * its template element's alias, or by the raw element name when there is no alias.
   */
  private buildFields(raw: RawMediaDTO): void {
    const templateElements = raw.contentType?.contentTypeElements ?? [];

    for (const [rawKey, value] of Object.entries(raw.elements ?? {})) {
      const parsed = parseElementKey(rawKey);
      if (!parsed) continue;

      if (INTERNAL_ELEMENTS.has(parsed.name.toLowerCase())) continue;

      const templateEl = templateElements.find(
        (el) => el.name.toLowerCase() === parsed.name.toLowerCase(),
      );
      const friendlyName = templateEl?.alias || parsed.name;

      this.fields[friendlyName] = value;
      this._fieldKeyMap.set(friendlyName.toLowerCase(), rawKey);
    }
  }
}
