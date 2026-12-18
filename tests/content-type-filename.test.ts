import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ContentTypeResource } from '../src/resources/content-type-resource.js';
import { HttpClient } from '../src/http-client.js';
import { invalidateAllCaches } from '../src/utils.js';
import { ELEMENT_TYPES, HTML_EDITORS, RecordedCall, RequestMock, rejectionOf } from './helpers.js';

const CONTENT_TYPE_ID = 343;
const CONTENT_TYPE_PATH = `/contenttype/${CONTENT_TYPE_ID}`;
const NAME_ID = 1;
const TITLE_ID = 2;
const SLUG_ID = 3;
const BODY_ID = 4;
const NO_FILENAME_ELEMENT = 0;
const NOT_APPLICABLE_FILENAME_ELEMENT = -1;
const ADDED_FIELD_STORED_ID = 5;
const NO_WAIT = { wait: false };
const SETTLE_OPTIONS = { waitTimeout: 1000 };
const PLAIN_TEXT = 1;
const HTML = 3;

const TITLE_UNMARK_ERROR =
  '"Title" is the filename field and can\'t be unmarked. Set useAsFilename: true on another Plain Text field to move it.';

function rawElement(id: number, name: string, type = PLAIN_TEXT) {
  return { id, contentTypeID: CONTENT_TYPE_ID, name, alias: name, type, maxSize: 80, compulsory: false, listId: 0, sequence: id, shown: true };
}

function rawContentType(elementIdforFilename: number, elements = [
  rawElement(NAME_ID, 'Name'),
  rawElement(TITLE_ID, 'Title'),
  rawElement(SLUG_ID, 'Slug'),
  rawElement(BODY_ID, 'Body', HTML),
]) {
  return {
    id: CONTENT_TYPE_ID, name: 'Article', alias: 'Article', description: '',
    minAuthLevel: 2, workflow: 0, enableDirectEdit: true, sharedGroups: [],
    elementIdforFilename,
    contentTypeElements: elements,
  };
}

describe('ContentType filename field', () => {
  let request: RequestMock;
  let resource: ContentTypeResource;

  beforeEach(() => {
    request = vi.fn() as RequestMock;
    resource = new ContentTypeResource({ request } as unknown as HttpClient);
    invalidateAllCaches();
  });

  function mockContentType(stored: ReturnType<typeof rawContentType>) {
    request.mockImplementation(async (options: RecordedCall) => {
      if (options.path === '/type/') return ELEMENT_TYPES;
      if (options.path === '/htmlEditor') return HTML_EDITORS;
      if (options.method === 'GET' && options.path === CONTENT_TYPE_PATH) return structuredClone(stored);
      if (options.method === 'PUT' && options.path === CONTENT_TYPE_PATH) return undefined;
      throw new Error(`Unexpected: ${options.method} ${options.path}`);
    });
  }

  function writes() {
    return request.mock.calls.map(([call]) => call).filter((call) => call.method === 'PUT');
  }

  function writtenFilenameElement() {
    const [write] = writes();
    return (write.body as { elementIdforFilename?: number }).elementIdforFilename;
  }

  async function getContentType(elementIdforFilename: number, elements?: ReturnType<typeof rawElement>[]) {
    mockContentType(rawContentType(elementIdforFilename, elements));
    const contentType = await resource.get(CONTENT_TYPE_ID);
    request.mockClear();
    return contentType;
  }

  describe('unmarking the filename field', () => {
    it('throws from save() before any request when no other field is marked', async () => {
      const contentType = await getContentType(TITLE_ID);
      contentType.fields.Title.useAsFilename = false;
      await expect(contentType.save(NO_WAIT)).rejects.toThrow(TITLE_UNMARK_ERROR);
      expect(request).not.toHaveBeenCalled();
    });

    it('throws from update() and sends nothing', async () => {
      mockContentType(rawContentType(TITLE_ID));
      await expect(
        resource.update(CONTENT_TYPE_ID, { updateFields: [{ name: 'Title', useAsFilename: false }] }, NO_WAIT),
      ).rejects.toThrow(TITLE_UNMARK_ERROR);
      expect(writes()).toHaveLength(0);
    });

    it('throws for the Name field when it is the filename field', async () => {
      const contentType = await getContentType(NAME_ID);
      contentType.fields.Name.useAsFilename = false;
      await expect(contentType.save(NO_WAIT)).rejects.toThrow(
        '"Name" is the filename field and can\'t be unmarked. Set useAsFilename: true on another Plain Text field to move it.',
      );
    });

    it('moves the filename when another field is marked in the same save', async () => {
      const contentType = await getContentType(TITLE_ID);
      contentType.fields.Title.useAsFilename = false;
      contentType.fields.Slug.useAsFilename = true;
      await contentType.save(NO_WAIT);
      expect(writtenFilenameElement()).toBe(SLUG_ID);
    });

    it('moves the filename through update() when another field is marked', async () => {
      mockContentType(rawContentType(TITLE_ID));
      await resource.update(CONTENT_TYPE_ID, {
        updateFields: [{ name: 'Title', useAsFilename: false }, { name: 'Slug', useAsFilename: true }],
      }, NO_WAIT);
      expect(writtenFilenameElement()).toBe(SLUG_ID);
    });

    it('saves useAsFilename: false on a content type with no filename field and keeps it unset', async () => {
      const contentType = await getContentType(NO_FILENAME_ELEMENT);
      contentType.fields.Title.useAsFilename = false;
      await contentType.save(NO_WAIT);
      expect(writtenFilenameElement()).toBe(NO_FILENAME_ELEMENT);
    });

    it('can be retried after marking another field', async () => {
      const contentType = await getContentType(TITLE_ID);
      contentType.fields.Title.useAsFilename = false;
      await rejectionOf(contentType.save(NO_WAIT));
      contentType.fields.Slug.useAsFilename = true;
      await contentType.save(NO_WAIT);
      expect(writtenFilenameElement()).toBe(SLUG_ID);
    });
  });

  describe('moving the filename field', () => {
    const SEVERAL_MARKED_ERROR =
      'Only one field can be the filename field, but these are marked: "Title", "Slug". ' +
      'Set useAsFilename: false on all but one of them.';

    it('moves it to a field that comes before the filename field', async () => {
      const contentType = await getContentType(SLUG_ID);
      contentType.fields.Title.useAsFilename = true;
      await contentType.save(NO_WAIT);
      expect(writtenFilenameElement()).toBe(TITLE_ID);
      expect(contentType.fields.Title.useAsFilename).toBe(true);
      expect(contentType.fields.Slug.useAsFilename).toBe(false);
    });

    it('moves it to an earlier field through update()', async () => {
      mockContentType(rawContentType(SLUG_ID));
      await resource.update(CONTENT_TYPE_ID, { updateFields: [{ name: 'Title', useAsFilename: true }] }, NO_WAIT);
      expect(writtenFilenameElement()).toBe(TITLE_ID);
    });

    it('moves it back to the field it was moved from', async () => {
      const contentType = await getContentType(TITLE_ID);
      contentType.fields.Slug.useAsFilename = true;
      await contentType.save(NO_WAIT);
      contentType.fields.Title.useAsFilename = true;
      await contentType.save(NO_WAIT);
      const [, secondWrite] = writes();
      expect((secondWrite.body as { elementIdforFilename?: number }).elementIdforFilename).toBe(TITLE_ID);
    });

    it('throws before any request when several other fields are marked', async () => {
      const contentType = await getContentType(NAME_ID);
      contentType.fields.Title.useAsFilename = true;
      contentType.fields.Slug.useAsFilename = true;
      await expect(contentType.save(NO_WAIT)).rejects.toThrow(SEVERAL_MARKED_ERROR);
      expect(request).not.toHaveBeenCalled();
    });

    it('throws from update() when several other fields are marked', async () => {
      mockContentType(rawContentType(NAME_ID));
      await expect(resource.update(CONTENT_TYPE_ID, {
        updateFields: [{ name: 'Slug', useAsFilename: true }, { name: 'Title', useAsFilename: true }],
      }, NO_WAIT)).rejects.toThrow(SEVERAL_MARKED_ERROR);
      expect(writes()).toHaveLength(0);
    });
  });

  describe('saves that leave the filename field alone', () => {
    it.each([
      ['another Plain Text field', TITLE_ID],
      ['the Name field', NAME_ID],
      ['no field', NO_FILENAME_ELEMENT],
      ['a value that names no field', NOT_APPLICABLE_FILENAME_ELEMENT],
    ])('keeps a stored filename element of %s', async (_label, storedFilenameElement) => {
      const contentType = await getContentType(storedFilenameElement);
      contentType.description = 'Changed';
      await contentType.save(NO_WAIT);
      expect(writtenFilenameElement()).toBe(storedFilenameElement);
    });

    it('keeps the filename field when a different field is removed', async () => {
      const contentType = await getContentType(TITLE_ID);
      contentType.removeField('Slug');
      await contentType.save(NO_WAIT);
      expect(writtenFilenameElement()).toBe(TITLE_ID);
    });
  });

  describe('removing the filename field', () => {
    it('makes Name the filename field', async () => {
      const contentType = await getContentType(TITLE_ID);
      contentType.removeField('Title');
      await contentType.save(NO_WAIT);
      expect(writtenFilenameElement()).toBe(NAME_ID);
      expect(contentType.fields.Name.useAsFilename).toBe(true);
    });

    it('makes Name the filename field through update({ removeFields })', async () => {
      mockContentType(rawContentType(TITLE_ID));
      await resource.update(CONTENT_TYPE_ID, { removeFields: ['Title'] }, NO_WAIT);
      expect(writtenFilenameElement()).toBe(NAME_ID);
    });

    it('uses a field marked in the same save instead of Name', async () => {
      const contentType = await getContentType(TITLE_ID);
      contentType.removeField('Title');
      contentType.fields.Slug.useAsFilename = true;
      await contentType.save(NO_WAIT);
      expect(writtenFilenameElement()).toBe(SLUG_ID);
    });

    it('throws before any request when the content type has no Name field', async () => {
      const contentType = await getContentType(TITLE_ID, [rawElement(TITLE_ID, 'Title'), rawElement(SLUG_ID, 'Slug')]);
      contentType.removeField('Title');
      await expect(contentType.save(NO_WAIT)).rejects.toThrow(
        'Cannot remove "Title": it is the filename field and this content type has no Name field to take over. ' +
        'Set useAsFilename: true on another Plain Text field in the same save.',
      );
      expect(request).not.toHaveBeenCalled();
    });

    it('leaves a stored filename element of no field alone when a field is removed', async () => {
      const contentType = await getContentType(NO_FILENAME_ELEMENT);
      contentType.removeField('Title');
      await contentType.save(NO_WAIT);
      expect(writtenFilenameElement()).toBe(NO_FILENAME_ELEMENT);
    });
  });

  describe('a new field marked as the filename field', () => {
    const NEW_FIELD_ERROR =
      'Cannot make "Summary" the filename field until it is saved. ' +
      'Save the content type first (after a save with { wait: false }, read it again with contentTypes.get()), ' +
      'then set useAsFilename: true on it.';

    it('throws from save() before any request', async () => {
      const contentType = await getContentType(NAME_ID);
      await contentType.addField({ name: 'Summary', type: 'Plain Text' });
      request.mockClear();
      contentType.fields.Summary.useAsFilename = true;
      await expect(contentType.save(NO_WAIT)).rejects.toThrow(NEW_FIELD_ERROR);
      expect(request).not.toHaveBeenCalled();
    });

    it('can be marked once a save has stored it', async () => {
      let saved = false;
      const stored = rawContentType(NAME_ID);
      const storedWithSummary = rawContentType(NAME_ID, [...stored.contentTypeElements, rawElement(ADDED_FIELD_STORED_ID, 'Summary')]);
      request.mockImplementation(async (options: RecordedCall) => {
        if (options.path === '/type/') return ELEMENT_TYPES;
        if (options.path === '/htmlEditor') return HTML_EDITORS;
        if (options.method === 'GET' && options.path === CONTENT_TYPE_PATH) return structuredClone(saved ? storedWithSummary : stored);
        if (options.method === 'PUT' && options.path === CONTENT_TYPE_PATH) {
          saved = true;
          return undefined;
        }
        throw new Error(`Unexpected: ${options.method} ${options.path}`);
      });
      const contentType = await resource.get(CONTENT_TYPE_ID);
      await contentType.addField({ name: 'Summary', type: 'Plain Text' });
      await contentType.save(SETTLE_OPTIONS);
      request.mockClear();
      contentType.fields.Summary.useAsFilename = true;
      await contentType.save(NO_WAIT);
      expect(writtenFilenameElement()).toBe(ADDED_FIELD_STORED_ID);
    });
  });
});
