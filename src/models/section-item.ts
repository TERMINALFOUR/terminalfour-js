import { HttpClient } from '../http-client.js';
import { mapStatus, STATUS_CODES, assertRequired, assertSectionNotMirrored, isDeepEqual, resolveKnownOption } from '../utils.js';
import { ApiSectionDTO } from '../types.js';
import { ContentResource } from '../resources/content-resource.js';
import { MediaCreateFn } from '../element-resolver.js';
import { validateSectionFieldLengths } from '../section-ref.js';

/**
 * Deep-copies customFields so later in-place edits to lists, dates and repeater
 * items on the live object cannot also alter the baseline used by `save()`.
 */
function snapshotCustomFields(customFields: Record<string, unknown> | null): Record<string, unknown> | null {
  return customFields ? structuredClone(customFields) : null;
}

/**
 * A mutable section object. Modify properties and call save() to persist.
 */
export class SectionItem {
  readonly id: number;
  readonly parentId: number | null;
  readonly path: string | null;
  readonly pathMembers: number[];
  readonly lastModified: Date | null;
  readonly accessControl: { active: boolean; enabled: boolean };
  /** Source section ID when this section is a mirror of another; `null` when it is not a mirror. */
  readonly mirrorOf: number | null;
  /** Breadcrumb path of the mirror source (`»`-separated); `null` when this section is not a mirror. */
  readonly mirrorOfPath: string | null;
  name: string;
  show: boolean;
  status: string;
  outputUri: string;
  filename: string;
  archive: boolean;
  /** Custom fields from the section's metadata content. `null` when no metadata is configured. */
  customFields: Record<string, unknown> | null;

  private readonly _httpClient!: HttpClient;
  private readonly _language!: string;
  private readonly _mediaCreateFn!: MediaCreateFn | null;
  private _rawData!: ApiSectionDTO;
  private _initialCustomFields: Record<string, unknown> | null = null;

  constructor(
    raw: ApiSectionDTO,
    httpClient: HttpClient,
    language: string,
    customFields?: Record<string, unknown> | null,
    mediaCreateFn?: MediaCreateFn | null,
  ) {
    this.id = raw.id;
    this.parentId = raw.parent ?? null;
    this.path = raw.path ? raw.path.replace(/&raquo;/g, '\u00BB').trim() : null;
    this.pathMembers = raw.pathMembers ?? [];
    this.lastModified = raw.lastModified ? new Date(raw.lastModified) : null;
    const ac = raw.accessControl as { active?: boolean; enabled?: boolean } | undefined;
    this.accessControl = {
      active: ac?.active ?? false,
      enabled: ac?.enabled ?? false,
    };
    this.mirrorOf = raw.mirrorOf && raw.mirrorOf > 0 ? raw.mirrorOf : null;
    this.mirrorOfPath = this.mirrorOf !== null && raw.mirrorOfPath
      ? raw.mirrorOfPath.replace(/&raquo;/g, '\u00BB').trim()
      : null;
    this.name = raw.name;
    this.show = raw.show ?? true;
    this.status = mapStatus(Number(raw.status) || 0);
    this.outputUri = raw['output-uri'] ?? '';
    this.filename = raw['file-name'] ?? '';
    this.archive = raw.archive ?? false;
    this.customFields = customFields ?? null;
    this._initialCustomFields = snapshotCustomFields(customFields ?? null);
    Object.defineProperty(this, '_httpClient', { value: httpClient, enumerable: false });
    Object.defineProperty(this, '_language', { value: language, enumerable: false });
    Object.defineProperty(this, '_mediaCreateFn', { value: mediaCreateFn ?? null, enumerable: false });
    Object.defineProperty(this, '_rawData', { value: raw, enumerable: false, writable: true });
  }

  /**
   * The status code `save()` sends. An unchanged status sends the stored code back, even
   * one the SDK doesn't map (read as `'unknown (n)'`). A changed status must be one of
   * the known statuses, or this throws before anything is sent.
   */
  private _statusCodeToSave(): number {
    const storedCode = Number(this._rawData.status) || 0;
    if (this.status === mapStatus(storedCode)) return storedCode;
    return resolveKnownOption(STATUS_CODES, this.status, 'status');
  }

  /**
   * Persists current property values to the server via PUT.
   * Rejects mirrored sections and over-length name, filename, or outputUri
   * values (issue #49) before any write. The mirror guard runs first and uses
   * the in-memory DTO, so a mirrored section is rejected with no network call.
   * Only name, filename and outputUri values that changed since they were read
   * are length-checked, so unrelated edits still save a section that already
   * holds an over-length value and no rules request is made when none changed.
   */
  async save(): Promise<void> {
    assertRequired(this.name, 'Section name');
    const statusCode = this._statusCodeToSave();
    assertSectionNotMirrored(this._httpClient, this.id, this._rawData);
    const changedLengthFields = this._changedLengthValidatedFields();
    if (Object.keys(changedLengthFields).length > 0) {
      await validateSectionFieldLengths(this._httpClient, changedLengthFields);
    }

    const updated = {
      ...this._rawData,
      name: this.name,
      show: this.show,
      status: String(statusCode),
      'output-uri': this.outputUri,
      'file-name': this.filename,
      archive: this.archive,
    };

    await this._httpClient.request<void>({
      method: 'PUT',
      path: `/hierarchy/${this.id}/${this._language}`,
      body: updated,
    });

    this._rawData = {
      ...this._rawData,
      name: this.name,
      show: this.show,
      status: statusCode,
      'output-uri': this.outputUri,
      'file-name': this.filename,
      archive: this.archive,
    };

    await this._saveCustomFields();
  }

  /**
   * Creates or updates the section's metadata content when customFields changed.
   * Compares current customFields to the snapshot taken at construction time.
   *
   * - When the snapshot is null but `customFields` is now set, the user assigned
   *   custom fields on a section that had none, so the change is always saved.
   * - When the section has no metadata content yet, it is created with its Name
   *   element set to the section name, and the new content ID is written back to
   *   the raw `metaData` so later saves update it instead of creating another.
   * - The snapshot is refreshed afterwards so the next save doesn't re-persist
   *   unchanged fields.
   */
  private async _saveCustomFields(): Promise<void> {
    if (this.customFields === null) return;

    const changedCustomFields = this._changedCustomFields();
    if (this._initialCustomFields !== null && Object.keys(changedCustomFields).length === 0) return;

    const meta = this._rawData.metaData as { id?: number; type?: number; enabled?: boolean } | undefined;
    const metaDataTypeId = await this._resolveMetaDataTypeId(meta?.type ?? 0);

    if (!metaDataTypeId) {
      throw new Error(
        'Cannot save customFields: no Section Meta Data content type is configured on this T4 instance',
      );
    }

    const contentResource = new ContentResource(
      this._httpClient, this.id, this._language, this._mediaCreateFn,
    );

    const metaContentId = meta?.id ?? 0;

    if (metaContentId > 0) {
      const item = await contentResource.update(metaContentId, {
        fields: changedCustomFields,
      });
      this.customFields = this._stripName(item.fields) ?? this.customFields;
    } else {
      const item = await contentResource.create({
        type: metaDataTypeId,
        name: this.name,
        fields: changedCustomFields,
        status: 'pending',
      });
      this.customFields = this._stripName(item.fields) ?? this.customFields;
      if (meta) {
        (meta as { id: number }).id = item.id;
      }
    }

    this._initialCustomFields = snapshotCustomFields(this.customFields);
  }

  /**
   * Resolves the Section Meta Data content type ID.
   *
   * Prefers the section's own `metaData.type`, but falls back to the
   * instance-level configuration (`GET /config/hierarchy.metaDataContentType`)
   * when the section has none. This covers sections created before a metadata
   * content type existed, or created via the API without one, while a metadata
   * content type is now configured on the instance. Returns `0` when no metadata
   * content type is configured anywhere.
   */
  private async _resolveMetaDataTypeId(sectionMetaDataType: number): Promise<number> {
    if (sectionMetaDataType > 0) return sectionMetaDataType;

    try {
      const config = await this._httpClient.request<{ name: string; type: string; value: string }>({
        method: 'GET',
        path: '/config/hierarchy.metaDataContentType',
      });
      return parseInt(config.value, 10) || 0;
    } catch {
      return 0;
    }
  }

  /**
   * Strips the internal `Name` element from resolved metadata fields. The Section
   * Meta Data content type always has a Name element mirroring the section name,
   * which isn't a user-facing custom field.
   */
  private _stripName(fields: Record<string, unknown> | undefined): Record<string, unknown> | null {
    if (!fields) return null;
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(fields)) {
      if (key.toLowerCase() === 'name') continue;
      result[key] = value;
    }
    return result;
  }

  private _changedLengthValidatedFields(): { name?: string; filename?: string; outputUri?: string } {
    const changed: { name?: string; filename?: string; outputUri?: string } = {};
    if (this.name !== this._rawData.name) changed.name = this.name;
    if (this.filename !== (this._rawData['file-name'] ?? '')) changed.filename = this.filename;
    if (this.outputUri !== (this._rawData['output-uri'] ?? '')) changed.outputUri = this.outputUri;
    return changed;
  }

  /**
   * Returns only the customFields whose values differ (deeply) from the
   * deep-copied snapshot. In-place edits such as `Tags.push('x')` are detected,
   * and untouched fields (such as an empty Media field) are never written back.
   * When there is no snapshot, every current field counts as changed.
   */
  private _changedCustomFields(): Record<string, unknown> {
    if (this.customFields === null) return {};
    const initial = this._initialCustomFields;
    if (initial === null) return { ...this.customFields };
    return Object.fromEntries(
      Object.entries(this.customFields).filter(([key, value]) => !isDeepEqual(value, initial[key])),
    );
  }
}
