import { HttpClient } from '../http-client.js';
import { mapStatus, STATUS_CODES, assertRequired, assertSectionNotMirrored, isDeepEqual } from '../utils.js';
import { ApiSectionDTO } from '../types.js';
import { ContentResource } from '../resources/content-resource.js';
import { resolveMetaDataTypeId } from '../section-meta-data-type.js';
import { MediaCreateFn } from '../element-resolver.js';
import { validateSectionFieldLengths } from '../section-ref.js';
import { toSectionWriteBody } from '../section-write-body.js';

/**
 * Deep-copies customFields so later in-place edits to lists, dates and repeater
 * items on the live object cannot also alter the baseline used by `save()`.
 */
function snapshotCustomFields(customFields: Record<string, unknown> | null): Record<string, unknown> | null {
  return customFields ? structuredClone(customFields) : null;
}

/** The section's `metaData` as the API returns it. */
type SectionMetaData = { id?: number; type?: number; enabled?: boolean };

/** The custom field values `save()` will write, and the content type they are written as. */
interface PendingCustomFieldsWrite {
  metaDataTypeId: number;
  changedCustomFields: Record<string, unknown>;
}

function ownMetaDataTypeId(raw: ApiSectionDTO): number | null {
  const type = raw.metaData?.type ?? 0;
  return type > 0 ? type : null;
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
  /**
   * ID of the content type `customFields` come from (the instance's Section Meta
   * Data content type), so its elements can be read with `contentTypes.get()`.
   * The section's own metadata type, or the instance-level one when the section
   * has none. `null` when no metadata content type is configured, and on a
   * section from `get()` or `update()` also when the instance configuration
   * couldn't be read; `save()` then raises that failure before writing
   * `customFields`.
   */
  readonly metaDataTypeId: number | null;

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
    metaDataTypeId?: number | null,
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
    this.metaDataTypeId = metaDataTypeId === undefined ? ownMetaDataTypeId(raw) : metaDataTypeId;
    Object.defineProperty(this, '_httpClient', { value: httpClient, enumerable: false });
    Object.defineProperty(this, '_language', { value: language, enumerable: false });
    Object.defineProperty(this, '_mediaCreateFn', { value: mediaCreateFn ?? null, enumerable: false });
    Object.defineProperty(this, '_rawData', { value: raw, enumerable: false, writable: true });
  }

  /**
   * Persists current property values to the server via PUT.
   * Rejects mirrored sections and over-length name, filename, or outputUri
   * values (issue #49) before any write. The mirror guard runs first and uses
   * the in-memory DTO, so a mirrored section is rejected with no network call.
   * Only name, filename and outputUri values that changed since they were read
   * are length-checked, so unrelated edits still save a section that already
   * holds an over-length value and no rules request is made when none changed.
   * When customFields changed, their metadata content type is resolved before
   * the section is written, so a missing type or a failed configuration read
   * leaves the section unchanged.
   */
  async save(): Promise<void> {
    assertRequired(this.name, 'Section name');
    assertSectionNotMirrored(this._httpClient, this.id, this._rawData);
    const changedLengthFields = this._changedLengthValidatedFields();
    if (Object.keys(changedLengthFields).length > 0) {
      await validateSectionFieldLengths(this._httpClient, changedLengthFields);
    }
    const pendingCustomFields = await this._pendingCustomFieldsWrite();

    const statusCode = STATUS_CODES[this.status] ?? (Number(this._rawData.status) || 0);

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
      body: toSectionWriteBody(updated),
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

    if (pendingCustomFields) await this._writeCustomFields(pendingCustomFields);
  }

  /**
   * Works out which customFields `save()` has to write, and resolves their
   * metadata content type. Returns `null` when there is nothing to write.
   *
   * - When the snapshot is null but `customFields` is now set, the user assigned
   *   custom fields on a section that had none, so every field is written.
   * - Throws when no metadata content type is configured anywhere on the
   *   instance, or when the instance configuration can't be read.
   */
  private async _pendingCustomFieldsWrite(): Promise<PendingCustomFieldsWrite | null> {
    if (this.customFields === null) return null;
    const changedCustomFields = this._changedCustomFields();
    if (this._initialCustomFields !== null && Object.keys(changedCustomFields).length === 0) return null;
    const metaDataTypeId = await resolveMetaDataTypeId(this._httpClient, this._metaData()?.type);
    if (metaDataTypeId === null) {
      throw new Error(
        'Cannot save customFields: no Section Meta Data content type is configured on this T4 instance',
      );
    }
    return { metaDataTypeId, changedCustomFields };
  }

  /**
   * Creates or updates the section's metadata content with the pending changes.
   *
   * - When the section has no metadata content yet, it is created with its Name
   *   element set to the section name, and the new content ID is written back to
   *   the raw `metaData` so later saves update it instead of creating another.
   * - The snapshot is refreshed afterwards so the next save doesn't re-persist
   *   unchanged fields.
   */
  private async _writeCustomFields({ metaDataTypeId, changedCustomFields }: PendingCustomFieldsWrite): Promise<void> {
    const meta = this._metaData();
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
        meta.id = item.id;
      }
    }
    this._initialCustomFields = snapshotCustomFields(this.customFields);
  }

  private _metaData(): SectionMetaData | undefined {
    return this._rawData.metaData as SectionMetaData | undefined;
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
