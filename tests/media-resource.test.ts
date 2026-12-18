import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MediaResource } from '../src/resources/media-resource.js';
import { MediaItem } from '../src/models/media-item.js';
import { HttpClient } from '../src/http-client.js';
import { invalidateAllCaches } from '../src/utils.js';
import { RecordedCall, nth, fetchesOf, delay, rejectionOf } from './helpers.js';

function mockHttpClient() {
  return { request: vi.fn() } as unknown as HttpClient;
}

const rawMediaResponse = {
  id: 10928,
  name: 'Cat',
  description: 'A cat running through grass',
  language: 'smxx',
  status: 0,
  version: '1.0',
  fileName: 'cat-image.jpg',
  mediaSize: 29359,
  typeName: 'Image',
  mediaURL: 'https://example.com/download/10928',
  thumbnailURL: 'https://example.com/thumbnail/10928',
  mediaPath: 'Media Library &raquo; Images &raquo; Cats',
  binaryLanguage: 'smxx',
  categories: [366],
  lastModifiedBy: 0,
  elements: {
    'Name#1:1': 'Cat',
    'Description#2:1': 'A cat running through grass',
    'MediaType#3:13': 1,
    'Media#4:4': { preferredFilename: 'cat-image.jpg' },
    'Thumbnail#5:4': { preferredFilename: 'thumb.jpg' },
    'Photo Credit#14:1': 'Jane Smith',
    'keywords#9:1': 'cat, animal',
    'variantname#10:1': '',
    'variantdimensions#12:1': '',
    'binarylanguage#13:1': 'smxx',
    'variant#8:13': 0,
    'syntax#11:13': 0,
  },
  contentType: {
    contentTypeElements: [
      { id: 1, name: 'Name', alias: 'Name', type: 1, sequence: 1 },
      { id: 2, name: 'Description', alias: 'Description', type: 1, sequence: 2 },
      { id: 3, name: 'MediaType', alias: 'MediaType', type: 13, sequence: 3 },
      { id: 4, name: 'Media', alias: 'Media', type: 4, sequence: 4 },
      { id: 5, name: 'Thumbnail', alias: 'Thumbnail', type: 4, sequence: 5 },
      { id: 14, name: 'Photo Credit', alias: 'Photo Credit', type: 1, sequence: 7 },
      { id: 9, name: 'keywords', alias: 'keywords', type: 1, sequence: 8 },
      { id: 10, name: 'variantname', alias: 'variantname', type: 1, sequence: 9 },
      { id: 11, name: 'syntax', alias: 'syntax', type: 13, sequence: 10 },
      { id: 12, name: 'variantdimensions', alias: 'variantdimensions', type: 1, sequence: 11 },
      { id: 13, name: 'binarylanguage', alias: 'binarylanguage', type: 1, sequence: 12 },
      { id: 8, name: 'variant', alias: 'variant', type: 13, sequence: 6 },
    ],
  },
};

const IMAGE_MEDIA_TYPE_ID = 1;
const OFFICE_DOCUMENT_MEDIA_TYPE_ID = 2;
const CSS_MEDIA_TYPE_ID = 4;
/** Syntax type ids as the media save form sends them. */
const SYNTAX_TYPE_ID = { none: '0', javascript: '1', css: '2', html: '3' } as const;

const mediaTypes = [
  { id: IMAGE_MEDIA_TYPE_ID, name: 'Image', permittedExtensions: 'gif,jpg,jpeg', permittedExtensionsFormatted: ['gif', 'jpg', 'jpeg'], binary: true },
  { id: OFFICE_DOCUMENT_MEDIA_TYPE_ID, name: 'Microsoft Office Document', permittedExtensions: 'doc,xls', permittedExtensionsFormatted: ['doc', 'xls'], binary: true },
  { id: CSS_MEDIA_TYPE_ID, name: 'CSS Stylesheet File', permittedExtensions: 'css', permittedExtensionsFormatted: ['css'], binary: false },
];

const rawCssMedia = {
  id: 4635,
  name: 'screen.css',
  description: 'CSS for Digital Signage',
  language: 'smxx',
  status: 0,
  version: '10.0',
  fileName: 'screen.css',
  mediaSize: 3248,
  typeName: 'CSS Stylesheet File',
  mediaURL: 'https://example.com/download/4635',
  thumbnailURL: '',
  mediaPath: 'Media Library &raquo; CSS',
  binaryLanguage: 'smxx',
  categories: [355],
  lastModifiedBy: 0,
  syntax: 2,
  text: '* { box-sizing: border-box; }',
  elements: {
    'Name#1:1': 'screen.css',
    'Description#2:1': 'CSS for Digital Signage',
    'MediaType#3:13': 4,
    'Media#4:4': { preferredFilename: 'screen.css' },
    'Thumbnail#5:4': null,
    'Photo Credit#14:1': '',
    'keywords#9:1': '',
    'variantname#10:1': '',
    'variantdimensions#12:1': '',
    'binarylanguage#13:1': 'smxx',
    'variant#8:13': 0,
    'syntax#11:13': 2,
  },
  contentType: rawMediaResponse.contentType,
};

describe('MediaResource', () => {
  let http: HttpClient;
  let resource: MediaResource;

  beforeEach(() => {
    http = mockHttpClient();
    resource = new MediaResource(http);
  });

  describe('get()', () => {
    function setupGetMocks() {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/media/10928/smxx') return rawMediaResponse;
        if (opts.path === '/mediaType') return mediaTypes;
        throw new Error(`Unexpected: ${opts.path}`);
      });
    }

    it('returns a MediaItem instance', async () => {
      setupGetMocks();
      const item = await resource.get(10928);
      expect(item).toBeInstanceOf(MediaItem);
    });

    it('defaults to language smxx', async () => {
      setupGetMocks();
      await resource.get(10928);
      const paths = (http.request as ReturnType<typeof vi.fn>).mock.calls.map(
        (c: unknown[]) => (c[0] as { path: string }).path,
      );
      expect(paths).toContain('/media/10928/smxx');
    });

    it('maps top-level fields correctly', async () => {
      setupGetMocks();
      const item = await resource.get(10928);
      expect(item.id).toBe(10928);
      expect(item.name).toBe('Cat');
      expect(item.description).toBe('A cat running through grass');
      expect(item.fileName).toBe('cat-image.jpg');
      expect(item.fileSize).toBe('28.7 KB');
      expect(item.mediaType).toBe('Image');
      expect(item.mediaTypeId).toBe(IMAGE_MEDIA_TYPE_ID);
      expect(item.language).toBe('smxx');
      expect(item.version).toBe('1.0');
      expect(item.status).toBe('approved');
      expect(item.downloadUrl).toBe('https://example.com/download/10928');
      expect(item.thumbnailUrl).toBe('https://example.com/thumbnail/10928');
      expect(item.categories).toEqual([366]);
    });

    it('decodes &raquo; in path', async () => {
      setupGetMocks();
      const item = await resource.get(10928);
      expect(item.path).toBe('Media Library » Images » Cats');
    });

    it('exposes user-editable fields (Photo Credit, keywords)', async () => {
      setupGetMocks();
      const item = await resource.get(10928);
      expect(item.fields['Photo Credit']).toBe('Jane Smith');
      expect(item.fields['keywords']).toBe('cat, animal');
    });

    it('excludes internal elements from fields', async () => {
      setupGetMocks();
      const item = await resource.get(10928);
      const fieldNames = Object.keys(item.fields).map((n) => n.toLowerCase());
      expect(fieldNames).not.toContain('name');
      expect(fieldNames).not.toContain('description');
      expect(fieldNames).not.toContain('media');
      expect(fieldNames).not.toContain('thumbnail');
      expect(fieldNames).not.toContain('mediatype');
      expect(fieldNames).not.toContain('variant');
      expect(fieldNames).not.toContain('binarylanguage');
      expect(fieldNames).not.toContain('syntax');
    });

    it('resolves media type name from typeName field', async () => {
      setupGetMocks();
      const item = await resource.get(10928);
      expect(item.mediaType).toBe('Image');
    });

    it('falls back to mediaType map when typeName is missing', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/media/10928/smxx') return { ...rawMediaResponse, typeName: undefined };
        if (opts.path === '/mediaType') return mediaTypes;
        throw new Error(`Unexpected: ${opts.path}`);
      });

      const item = await resource.get(10928);
      expect(item.mediaType).toBe('Image');
    });

    it('caches mediaType map across calls', async () => {
      setupGetMocks();
      await resource.get(10928);
      await resource.get(10928);

      const mediaTypeCalls = (http.request as ReturnType<typeof vi.fn>).mock.calls.filter(
        (c: unknown[]) => (c[0] as { path: string }).path === '/mediaType',
      );
      expect(mediaTypeCalls).toHaveLength(1);
    });

    it('does not expose _httpClient or _rawData in enumerable properties', async () => {
      setupGetMocks();
      const item = await resource.get(10928);
      const keys = Object.keys(item);
      expect(keys).not.toContain('_httpClient');
      expect(keys).not.toContain('_rawData');
      expect(keys).not.toContain('_fieldKeyMap');
    });

    it('has file property defaulting to null', async () => {
      setupGetMocks();
      const item = await resource.get(10928);
      expect(item.file).toBeNull();
    });
  });

  describe('MediaItem.save()', () => {
    function setupSaveMocks() {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/media/10928/smxx') return rawMediaResponse;
        if (opts.path === '/mediaType') return mediaTypes;
        if (opts.path.includes('/media/category/')) return undefined;
        throw new Error(`Unexpected: ${opts.path}`);
      });
    }

    it('rejects when name is set empty and sends no POST to /media/category/', async () => {
      const calls: Array<{ method: string; path: string }> = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        calls.push(opts);
        if (opts.path === '/media/10928/smxx') return rawMediaResponse;
        if (opts.path === '/mediaType') return mediaTypes;
        if (opts.path.includes('/media/category/')) return undefined;
        throw new Error(`Unexpected: ${opts.path}`);
      });

      const item = await resource.get(10928);
      item.name = '   ';
      await expect(item.save()).rejects.toThrow('Media name is required');

      const writeCall = calls.find((c) => c.method === 'POST' && c.path.includes('/media/category/'));
      expect(writeCall).toBeUndefined();
    });

    it('sends multipart POST to /media/category/{categoryId}/{language}/{mediaId}', async () => {
      setupSaveMocks();
      const item = await resource.get(10928);
      item.name = 'Updated Cat';
      await item.save();

      const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => {
          const o = c[0] as { path: string; method: string };
          return o.method === 'POST' && o.path.includes('/media/category/');
        },
      );
      expect(postCall).toBeDefined();
      const opts = postCall![0] as { path: string; multipart: boolean; formData: FormData };
      expect(opts.path).toBe('/media/category/366/smxx/10928');
      expect(opts.multipart).toBe(true);
      expect(opts.formData).toBeInstanceOf(FormData);
    });

    it('includes name, description, type, elements in form data', async () => {
      setupSaveMocks();
      const item = await resource.get(10928);
      item.name = 'Updated Cat';
      item.description = 'Updated description';
      item.fields['Photo Credit'] = 'New Credit';
      await item.save();

      const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'POST' && (c[0] as { path: string }).path.includes('/media/category/'),
      );
      const fd = (postCall![0] as { formData: FormData }).formData;
      expect(fd.get('name')).toBe('Updated Cat');
      expect(fd.get('description')).toBe('Updated description');
      expect(fd.get('type')).toBe(String(IMAGE_MEDIA_TYPE_ID));
      expect(fd.get('mediaID')).toBe('10928');

      const elements = JSON.parse(fd.get('elements') as string);
      expect(elements['Photo Credit#14:1']).toBe('New Credit');
    });

    it('does not include file fields when file is null', async () => {
      setupSaveMocks();
      const item = await resource.get(10928);
      await item.save();

      const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'POST' && (c[0] as { path: string }).path.includes('/media/category/'),
      );
      const fd = (postCall![0] as { formData: FormData }).formData;
      expect(fd.get('file')).toBeNull();
      expect(fd.get('fileName')).toBeNull();
      expect(fd.get('version')).toBe('1.0');
    });

    it('includes file and bumps version when file is set', async () => {
      setupSaveMocks();
      const item = await resource.get(10928);
      item.file = new Blob(['test'], { type: 'image/png' });
      await item.save();

      const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'POST' && (c[0] as { path: string }).path.includes('/media/category/'),
      );
      const fd = (postCall![0] as { formData: FormData }).formData;
      expect(fd.get('file')).toBeInstanceOf(Blob);
      expect(fd.get('version')).toBe('2.0');
    });

    it('derives filename from { file, filename } input', async () => {
      setupSaveMocks();
      const item = await resource.get(10928);
      item.file = { file: new Blob(['test']), filename: 'custom.png' };
      await item.save();

      const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'POST' && (c[0] as { path: string }).path.includes('/media/category/'),
      );
      const fd = (postCall![0] as { formData: FormData }).formData;
      expect(fd.get('fileName')).toBe('custom.png');
    });

    it('resets file to null after save', async () => {
      setupSaveMocks();
      const item = await resource.get(10928);
      item.file = new Blob(['test']);
      await item.save();
      expect(item.file).toBeNull();
    });

    it('sends categories in form data', async () => {
      setupSaveMocks();
      const item = await resource.get(10928);
      await item.save();

      const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'POST' && (c[0] as { path: string }).path.includes('/media/category/'),
      );
      const fd = (postCall![0] as { formData: FormData }).formData;
      expect(fd.getAll('categories')).toEqual(['366']);
    });

    it('throws when no category is assigned', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/media/10928/smxx') return { ...rawMediaResponse, categories: [] };
        if (opts.path === '/mediaType') return mediaTypes;
        throw new Error(`Unexpected: ${opts.path}`);
      });

      const item = await resource.get(10928);
      await expect(item.save()).rejects.toThrow('no category assigned');
    });
  });

  describe('update()', () => {
    it('fetches, applies changes, and saves', async () => {
      const storedAfterUpdate = {
        ...rawMediaResponse,
        elements: { ...rawMediaResponse.elements, 'Photo Credit#14:1': 'New Credit' },
      };
      let saved = false;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/media/10928/smxx') return saved ? storedAfterUpdate : rawMediaResponse;
        if (opts.path === '/mediaType') return mediaTypes;
        if (opts.path.includes('/media/category/')) {
          saved = true;
          return undefined;
        }
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const item = await resource.update(10928, {
        name: 'Updated Name',
        description: 'Updated desc',
        fields: { 'Photo Credit': 'New Credit' },
      });

      expect(item.name).toBe('Updated Name');
      expect(item.description).toBe('Updated desc');
      expect(item.fields['Photo Credit']).toBe('New Credit');

      const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'POST' && (c[0] as { path: string }).path.includes('/media/category/'),
      );
      expect(postCall).toBeDefined();
    });

    it('accepts file for replacement', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/media/10928/smxx') return rawMediaResponse;
        if (opts.path === '/mediaType') return mediaTypes;
        if (opts.path.includes('/media/category/')) return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      const item = await resource.update(10928, {
        file: new Blob(['test']),
      });

      expect(item.file).toBeNull();
    });

    it('rejects update(id, { name: "" }) and sends no write to /media/category/', async () => {
      const calls: Array<{ method: string; path: string }> = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        calls.push(opts);
        if (opts.path === '/media/10928/smxx') return rawMediaResponse;
        if (opts.path === '/mediaType') return mediaTypes;
        if (opts.path.includes('/media/category/')) return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await expect(resource.update(10928, { name: '' })).rejects.toThrow('Media name is required');

      const writeCall = calls.find((c) => c.path.includes('/media/category/'));
      expect(writeCall).toBeUndefined();
    });
  });

  describe('create()', () => {
    function setupCreateMocks(newId = 11793) {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'POST' && opts.path === '/media') return newId;
        if (opts.path === `/media/${newId}/smxx`) return { ...rawMediaResponse, id: newId };
        if (opts.path === '/mediaType') return mediaTypes;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });
    }

    it('sends multipart POST to /media and returns a MediaItem', async () => {
      setupCreateMocks();

      const item = await resource.create({
        file: { file: new Blob(['test'], { type: 'image/jpeg' }), filename: 'cat-image.jpg' },
        name: 'A new Cat Image',
        category: 391,
        description: 'A cute cat',
      });

      expect(item).toBeInstanceOf(MediaItem);
      expect(item.id).toBe(11793);
    });

    it('auto-detects media type from file extension', async () => {
      let formData: FormData | null = null;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; formData?: FormData }) => {
        if (opts.method === 'POST' && opts.path === '/media') { formData = opts.formData!; return 11793; }
        if (opts.path === '/media/11793/smxx') return { ...rawMediaResponse, id: 11793 };
        if (opts.path === '/mediaType') return mediaTypes;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await resource.create({
        file: { file: new Blob(['test']), filename: 'photo.jpg' },
        name: 'Photo',
        category: 391,
      });

      expect(formData!.get('type')).toBe(String(IMAGE_MEDIA_TYPE_ID));
      expect(formData!.get('syntaxType')).toBe(SYNTAX_TYPE_ID.none);
    });

    it('auto-detects syntax type for non-binary media', async () => {
      let formData: FormData | null = null;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; formData?: FormData }) => {
        if (opts.method === 'POST' && opts.path === '/media') { formData = opts.formData!; return 11793; }
        if (opts.path === '/media/11793/smxx') return { ...rawCssMedia, id: 11793 };
        if (opts.path === '/mediaType') return mediaTypes;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await resource.create({
        file: { file: new Blob(['* { color: red; }']), filename: 'styles.css' },
        name: 'Styles',
        category: 355,
      });

      expect(formData!.get('type')).toBe(String(CSS_MEDIA_TYPE_ID));
      expect(formData!.get('syntaxType')).toBe(SYNTAX_TYPE_ID.css);
      expect(formData!.get('file')).toBeInstanceOf(Blob);
      expect(formData!.get('fileName')).toBe('styles.css');
    });

    it('sends binary file for binary media types', async () => {
      let formData: FormData | null = null;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; formData?: FormData }) => {
        if (opts.method === 'POST' && opts.path === '/media') { formData = opts.formData!; return 11793; }
        if (opts.path === '/media/11793/smxx') return { ...rawMediaResponse, id: 11793 };
        if (opts.path === '/mediaType') return mediaTypes;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await resource.create({
        file: { file: new Blob(['binary']), filename: 'photo.jpg' },
        name: 'Photo',
        category: 391,
      });

      expect(formData!.get('file')).toBeInstanceOf(Blob);
      expect(formData!.get('fileName')).toBe('photo.jpg');
    });

    it('allows explicit mediaTypeId override', async () => {
      const UNLISTED_MEDIA_TYPE_ID = 11;
      let formData: FormData | null = null;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; formData?: FormData }) => {
        if (opts.method === 'POST' && opts.path === '/media') { formData = opts.formData!; return 11793; }
        if (opts.path === '/media/11793/smxx') return { ...rawMediaResponse, id: 11793 };
        if (opts.path === '/mediaType') return mediaTypes;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await resource.create({
        file: { file: new Blob(['test']), filename: 'video.mp4' },
        name: 'Video',
        category: 391,
        mediaTypeId: UNLISTED_MEDIA_TYPE_ID,
      });

      expect(formData!.get('type')).toBe(String(UNLISTED_MEDIA_TYPE_ID));
    });

    it('throws when extension does not match any media type', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/mediaType') return mediaTypes;
        throw new Error(`Unexpected: ${opts.path}`);
      });

      await expect(resource.create({
        file: { file: new Blob(['test']), filename: 'file.xyz' },
        name: 'Unknown',
        category: 391,
      })).rejects.toThrow('Cannot determine media type for extension "xyz"');
    });

    it('throws when name is empty', async () => {
      await expect(resource.create({
        file: new Blob(['test']),
        name: '',
        category: 391,
      })).rejects.toThrow('Media name is required');
    });

    it('throws when category is missing', async () => {
      await expect(resource.create({
        file: new Blob(['test']),
        name: 'Test',
        category: 0,
      })).rejects.toThrow('Media category is required');
    });

    it('rejects empty name with no upload/POST to /media', async () => {
      const calls: Array<{ method: string; path: string }> = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        calls.push(opts);
        if (opts.path === '/mediaType') return mediaTypes;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await expect(resource.create({
        file: new Blob(['test']),
        name: '',
        category: 391,
      })).rejects.toThrow('Media name is required');

      const upload = calls.find((c) => c.method === 'POST' || c.path === '/upload/');
      expect(upload).toBeUndefined();
    });

    it('rejects missing file (undefined) with "Media file is required" and no upload/POST', async () => {
      const calls: Array<{ method: string; path: string }> = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        calls.push(opts);
        if (opts.path === '/mediaType') return mediaTypes;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await expect(resource.create({
        file: undefined as unknown as Blob,
        name: 'Valid Name',
        category: 391,
      })).rejects.toThrow('Media file is required');

      const upload = calls.find((c) => c.method === 'POST' || c.path === '/upload/');
      expect(upload).toBeUndefined();
    });

    it('rejects empty { file } wrapper with "Media file is required" and no upload/POST', async () => {
      const calls: Array<{ method: string; path: string }> = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        calls.push(opts);
        if (opts.path === '/mediaType') return mediaTypes;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await expect(resource.create({
        file: { file: '' as unknown as Blob, filename: 'x.jpg' },
        name: 'Valid Name',
        category: 391,
      })).rejects.toThrow('Media file is required');

      const upload = calls.find((c) => c.method === 'POST' || c.path === '/upload/');
      expect(upload).toBeUndefined();
    });

    it('sends categories and language in form data', async () => {
      let formData: FormData | null = null;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; formData?: FormData }) => {
        if (opts.method === 'POST' && opts.path === '/media') { formData = opts.formData!; return 11793; }
        if (opts.path === '/media/11793/smxx') return { ...rawMediaResponse, id: 11793 };
        if (opts.path === '/mediaType') return mediaTypes;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await resource.create({
        file: { file: new Blob(['test']), filename: 'photo.jpg' },
        name: 'Photo',
        category: 391,
      });

      expect(formData!.get('categories')).toBe('391');
      expect(formData!.get('language')).toBe('smxx');
      expect(formData!.get('binaryLanguage')).toBe('smxx');
    });
  });

  describe('delete()', () => {
    it('auto-selects category when media is in one category', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === '/media/10928/smxx') return rawMediaResponse;
        if (opts.method === 'GET' && opts.path === '/mediaType') return mediaTypes;
        if (opts.method === 'DELETE' && opts.path === '/media/category/366/id/10928/smxx') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await resource.delete(10928);

      const deleteCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'DELETE',
      );
      expect(deleteCall).toBeDefined();
      expect((deleteCall![0] as { path: string }).path).toBe('/media/category/366/id/10928/smxx');
    });

    it('uses explicit categoryId when provided', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce(undefined);

      await resource.delete(10928, { categoryId: 355 });

      expect(http.request).toHaveBeenCalledWith({
        method: 'DELETE',
        path: '/media/category/355/id/10928/smxx',
      });
    });

    it('throws when media is in multiple categories and no categoryId provided', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/media/10928/smxx') return { ...rawMediaResponse, categories: [366, 355] };
        if (opts.path === '/mediaType') return mediaTypes;
        throw new Error(`Unexpected: ${opts.path}`);
      });

      await expect(resource.delete(10928)).rejects.toThrow(
        'Media 10928 belongs to multiple categories (366, 355)',
      );
    });

    it('throws when media has no categories', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.path === '/media/10928/smxx') return { ...rawMediaResponse, categories: [] };
        if (opts.path === '/mediaType') return mediaTypes;
        throw new Error(`Unexpected: ${opts.path}`);
      });

      await expect(resource.delete(10928)).rejects.toThrow(
        'Cannot delete media 10928 — it has no category assigned.',
      );
    });
  });

  describe('purge()', () => {
    it('calls POST /content/purge with media ID as string', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce(undefined);
      await resource.purge(11794);

      expect(http.request).toHaveBeenCalledWith({
        method: 'POST',
        path: '/content/purge',
        body: {
          languageCode: 'en',
          contentIds: ['11794'],
        },
      });
    });

    it('uses language override', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce(undefined);
      await resource.purge(11794, { language: 'fr' });

      expect(http.request).toHaveBeenCalledWith({
        method: 'POST',
        path: '/content/purge',
        body: {
          languageCode: 'fr',
          contentIds: ['11794'],
        },
      });
    });
  });

  describe('non-binary media (CSS/JS)', () => {
    function setupCssMocks() {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/media/4635/smxx') return rawCssMedia;
        if (opts.path === '/mediaType') return mediaTypes;
        if (opts.path.includes('/media/category/')) return undefined;
        throw new Error(`Unexpected: ${opts.path}`);
      });
    }

    /** A syntax type id outside the SDK's syntax type map. */
    const UNMAPPED_SYNTAX_ID = 9;

    function setupUnmappedSyntaxMocks() {
      const storedWithUnmappedSyntax = { ...rawCssMedia, syntax: UNMAPPED_SYNTAX_ID, elements: { ...rawCssMedia.elements, 'syntax#11:13': UNMAPPED_SYNTAX_ID } };
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/media/4635/smxx') return storedWithUnmappedSyntax;
        if (opts.path === '/mediaType') return mediaTypes;
        if (opts.path.includes('/media/category/')) return undefined;
        throw new Error(`Unexpected: ${opts.path}`);
      });
    }

    function savedMediaForm(): FormData {
      const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'POST' && (c[0] as { path: string }).path.includes('/media/category/'),
      );
      return (postCall![0] as { formData: FormData }).formData;
    }

    it('exposes text content via content property', async () => {
      setupCssMocks();
      const item = await resource.get(4635);
      expect(item.content).toBe('* { box-sizing: border-box; }');
    });

    it('exposes syntaxType as friendly name', async () => {
      setupCssMocks();
      const item = await resource.get(4635);
      expect(item.syntaxType).toBe('css');
    });

    it('has content: null and syntaxType: null for binary media', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/media/10928/smxx') return rawMediaResponse;
        if (opts.path === '/mediaType') return mediaTypes;
        throw new Error(`Unexpected: ${opts.path}`);
      });

      const item = await resource.get(10928);
      expect(item.content).toBeNull();
      expect(item.syntaxType).toBeNull();
    });

    it('save() sends syntaxType resolved from friendly name', async () => {
      setupCssMocks();
      const item = await resource.get(4635);
      item.content = '* { color: red; }';
      await item.save();

      const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'POST' && (c[0] as { path: string }).path.includes('/media/category/'),
      );
      const fd = (postCall![0] as { formData: FormData }).formData;
      expect(fd.get('text')).toBe('* { color: red; }');
      expect(fd.get('syntaxType')).toBe(SYNTAX_TYPE_ID.css);
    });

    it.each(['cobol', 'constructor'])('save() rejects the unknown syntax type "%s" and sends nothing', async (syntaxType) => {
      setupCssMocks();
      const item = await resource.get(4635);
      item.syntaxType = syntaxType;
      await expect(item.save()).rejects.toThrow(`Unknown syntax type "${syntaxType}". Valid options: none, javascript, css, html, php, java`);
      const writes = (http.request as ReturnType<typeof vi.fn>).mock.calls.filter((c: unknown[]) => (c[0] as { method: string }).method === 'POST');
      expect(writes).toHaveLength(0);
    });

    it('update() rejects an unknown syntax type', async () => {
      setupCssMocks();
      await expect(resource.update(4635, { syntaxType: 'cobol' })).rejects.toThrow('Unknown syntax type "cobol"');
    });

    it('reads a stored syntax type the SDK does not map as "unknown (<id>)"', async () => {
      setupUnmappedSyntaxMocks();
      const item = await resource.get(4635);
      expect(item.syntaxType).toBe(`unknown (${UNMAPPED_SYNTAX_ID})`);
    });

    it('save() sends an unchanged unmapped syntax type back as it is', async () => {
      setupUnmappedSyntaxMocks();
      const item = await resource.get(4635);
      item.content = '* { color: red; }';
      await item.save();
      expect(savedMediaForm().get('syntaxType')).toBe(String(UNMAPPED_SYNTAX_ID));
    });

    it('update() of another value keeps an unmapped syntax type', async () => {
      setupUnmappedSyntaxMocks();
      await resource.update(4635, { name: 'print.css' });
      expect(savedMediaForm().get('syntaxType')).toBe(String(UNMAPPED_SYNTAX_ID));
    });

    it('save() does not send file/fileName for non-binary media', async () => {
      setupCssMocks();
      const item = await resource.get(4635);
      item.content = 'updated';
      await item.save();

      const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'POST' && (c[0] as { path: string }).path.includes('/media/category/'),
      );
      const fd = (postCall![0] as { formData: FormData }).formData;
      expect(fd.get('file')).toBeNull();
      expect(fd.get('fileName')).toBeNull();
    });

    it('save() does not bump version for non-binary media', async () => {
      setupCssMocks();
      const item = await resource.get(4635);
      item.content = 'updated';
      await item.save();

      const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'POST' && (c[0] as { path: string }).path.includes('/media/category/'),
      );
      const fd = (postCall![0] as { formData: FormData }).formData;
      expect(fd.get('version')).toBe('10.0');
    });

    it('save() sends syntaxType 0 for binary media', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { path: string }) => {
        if (opts.path === '/media/10928/smxx') return rawMediaResponse;
        if (opts.path === '/mediaType') return mediaTypes;
        if (opts.path.includes('/media/category/')) return undefined;
        throw new Error(`Unexpected: ${opts.path}`);
      });

      const item = await resource.get(10928);
      await item.save();

      const postCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => (c[0] as { method: string }).method === 'POST' && (c[0] as { path: string }).path.includes('/media/category/'),
      );
      const fd = (postCall![0] as { formData: FormData }).formData;
      expect(fd.get('syntaxType')).toBe(SYNTAX_TYPE_ID.none);
    });
  });
  describe('MediaItem.save() refresh', () => {
    const REPLACED_CSS_TEXT = 'body { color: blue; }\r\n';
    const STORED_BINARY_AFTER_SAVE = {
      ...rawMediaResponse,
      version: '2.0',
      fileName: 'dog.gif',
      mediaSize: 2048,
      mediaURL: 'https://example.com/download/10928?v=2',
      thumbnailURL: 'https://example.com/thumbnail/10928?v=2',
    };
    const STORED_CSS_AFTER_SAVE = {
      ...rawCssMedia,
      version: '11.0',
      fileName: 'site-new.css',
      mediaSize: 23,
      text: REPLACED_CSS_TEXT,
    };

    function stubServer(options: {
      before: Record<string, unknown>;
      after: Record<string, unknown> | string;
      rereadError?: Error;
      duringReread?: () => void;
      duringSave?: () => void;
      duringMediaTypeLookup?: () => void;
    }) {
      const requests: Array<{ method: string; path: string; formData?: FormData }> = [];
      let saved = false;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; formData?: FormData }) => {
        requests.push(opts);
        const mediaPath = `/media/${options.before.id}/smxx`;
        if (opts.path === mediaPath) {
          if (saved && options.rereadError) throw options.rereadError;
          if (saved) options.duringReread?.();
          return saved ? options.after : options.before;
        }
        if (opts.path === '/mediaType') {
          options.duringMediaTypeLookup?.();
          return mediaTypes;
        }
        if (opts.method === 'POST' && opts.path.includes('/media/category/')) {
          options.duringSave?.();
          saved = true;
          return undefined;
        }
        throw new Error(`Unexpected: ${opts.path}`);
      });
      return requests;
    }

    function savePosts(requests: Array<{ method: string; path: string; formData?: FormData }>) {
      return requests.filter((r) => r.method === 'POST' && r.path.includes('/media/category/'));
    }

    it('refreshes version, fileName and fileSize on a binary item', async () => {
      stubServer({ before: rawMediaResponse, after: STORED_BINARY_AFTER_SAVE });
      const item = await resource.get(10928);
      item.file = { file: new Blob(['gif']), filename: 'dog.gif' };
      await item.save();
      expect(item.version).toBe('2.0');
      expect(item.fileName).toBe('dog.gif');
      expect(item.fileSize).toBe('2.0 KB');
    });

    it('refreshes download and thumbnail urls', async () => {
      stubServer({ before: rawMediaResponse, after: STORED_BINARY_AFTER_SAVE });
      const item = await resource.get(10928);
      await item.save();
      expect(item.downloadUrl).toBe('https://example.com/download/10928?v=2');
      expect(item.thumbnailUrl).toBe('https://example.com/thumbnail/10928?v=2');
    });

    it('refreshes content on a text item', async () => {
      stubServer({ before: rawCssMedia, after: STORED_CSS_AFTER_SAVE });
      const item = await resource.get(4635);
      item.content = 'body { color: blue; }\n';
      await item.save();
      expect(item.content).toBe(REPLACED_CSS_TEXT);
    });

    it('refreshes mediaType, mediaTypeId and syntaxType', async () => {
      const storedAsHtml = { ...rawCssMedia, syntax: 3, typeName: 'Image', elements: { 'MediaType#3:13': 1 } };
      stubServer({ before: rawCssMedia, after: storedAsHtml });
      const item = await resource.get(4635);
      await item.save();
      expect(item.mediaType).toBe('Image');
      expect(item.mediaTypeId).toBe(IMAGE_MEDIA_TYPE_ID);
      expect(item.syntaxType).toBe('html');
    });

    it('refreshes fields from the stored elements', async () => {
      const storedWithNewCredit = {
        ...rawMediaResponse,
        elements: { ...rawMediaResponse.elements, 'Photo Credit#14:1': 'Stored Credit' },
      };
      stubServer({ before: rawMediaResponse, after: storedWithNewCredit });
      const item = await resource.get(10928);
      item.fields['Photo Credit'] = 'Assigned Credit';
      await item.save();
      expect(item.fields['Photo Credit']).toBe('Stored Credit');
    });

    it('keeps the saved name and description', async () => {
      stubServer({ before: rawMediaResponse, after: { ...rawMediaResponse, name: 'Updated Cat', description: 'Updated description' } });
      const item = await resource.get(10928);
      item.name = 'Updated Cat';
      item.description = 'Updated description';
      await item.save();
      expect(item.name).toBe('Updated Cat');
      expect(item.description).toBe('Updated description');
    });

    it('clears file after saving', async () => {
      stubServer({ before: rawMediaResponse, after: STORED_BINARY_AFTER_SAVE });
      const item = await resource.get(10928);
      item.file = new Blob(['gif']);
      await item.save();
      expect(item.file).toBeNull();
    });

    it('does not send the old content on a second save after a file replacement', async () => {
      const requests = stubServer({ before: rawCssMedia, after: STORED_CSS_AFTER_SAVE });
      const item = await resource.get(4635);
      item.file = { file: new Blob(['body { color: blue; }\n']), filename: 'site-new.css' };
      await item.save();
      item.description = 'second save from the same object';
      await item.save();
      const secondSave = savePosts(requests)[1];
      expect(secondSave.formData!.get('text')).toBeNull();
    });

    it('does not send text when content is unchanged', async () => {
      const requests = stubServer({ before: rawCssMedia, after: rawCssMedia });
      const item = await resource.get(4635);
      item.description = 'only the description changed';
      await item.save();
      expect(savePosts(requests)[0].formData!.get('text')).toBeNull();
    });

    it('does not send stale text alongside a file replacement', async () => {
      const requests = stubServer({ before: rawCssMedia, after: STORED_CSS_AFTER_SAVE });
      const item = await resource.get(4635);
      item.file = { file: new Blob(['body { color: blue; }\n']), filename: 'site-new.css' };
      await item.save();
      expect(savePosts(requests)[0].formData!.get('text')).toBeNull();
    });

    it('sends text when content was edited', async () => {
      const requests = stubServer({ before: rawCssMedia, after: STORED_CSS_AFTER_SAVE });
      const item = await resource.get(4635);
      item.content = 'a { color: red; }';
      await item.save();
      expect(savePosts(requests)[0].formData!.get('text')).toBe('a { color: red; }');
    });

    it('keeps a description edited while the re-read is pending and sends it on the next save', async () => {
      const EDITED_DURING_SAVE = 'edited during the re-read';
      let item!: Awaited<ReturnType<typeof resource.get>>;
      const requests = stubServer({
        before: rawMediaResponse,
        after: rawMediaResponse,
        duringReread: () => { item.description = EDITED_DURING_SAVE; },
      });
      item = await resource.get(10928);
      item.description = 'sent with the first save';
      await item.save();
      expect(item.description).toBe(EDITED_DURING_SAVE);
      await item.save();
      expect(savePosts(requests)[1].formData!.get('description')).toBe(EDITED_DURING_SAVE);
    });
    it('keeps content edited while the re-read is pending and sends it on the next save', async () => {
      const EDITED_DURING_SAVE = 'a { color: green; }';
      let item!: Awaited<ReturnType<typeof resource.get>>;
      const requests = stubServer({
        before: rawCssMedia,
        after: STORED_CSS_AFTER_SAVE,
        duringReread: () => { item.content = EDITED_DURING_SAVE; },
      });
      item = await resource.get(4635);
      item.content = 'a { color: red; }';
      await item.save();
      expect(item.content).toBe(EDITED_DURING_SAVE);
      await item.save();
      expect(savePosts(requests)[1].formData!.get('text')).toBe(EDITED_DURING_SAVE);
    });
    it('keeps a field edited while the re-read is pending', async () => {
      const EDITED_DURING_SAVE = 'Credit edited during the re-read';
      let item!: Awaited<ReturnType<typeof resource.get>>;
      stubServer({
        before: rawMediaResponse,
        after: rawMediaResponse,
        duringReread: () => { item.fields['Photo Credit'] = EDITED_DURING_SAVE; },
      });
      item = await resource.get(10928);
      await item.save();
      expect(item.fields['Photo Credit']).toBe(EDITED_DURING_SAVE);
    });
    it.each([
      ['a non-JSON body', '<html>maintenance</html>'],
      ['a different media item', { ...rawMediaResponse, id: 1 }],
    ])('rejects %s on re-read and leaves the item unchanged', async (_label, reread) => {
      stubServer({ before: rawMediaResponse, after: reread as Record<string, unknown> | string });
      const item = await resource.get(10928);
      const failure = await rejectionOf(item.save());
      expect(failure.message).toContain('saved but could not be re-read');
      expect(item.categories).toEqual(rawMediaResponse.categories);
      expect(item.mediaType).toBe('Image');
    });
    it('reuses the cached media types when the re-read has no typeName', async () => {
      invalidateAllCaches();
      const withoutTypeName = { ...rawMediaResponse, typeName: undefined };
      const requests = stubServer({ before: withoutTypeName, after: withoutTypeName });
      const item = await resource.get(10928);
      await item.save();
      expect(requests.filter((r) => r.path === '/mediaType')).toHaveLength(1);
      expect(item.mediaType).toBe('Image');
    });
    it('keeps the next file selected while the previous one uploads', async () => {
      const NEXT_FILE = { file: new Blob(['next']), filename: 'next.gif' };
      let item!: Awaited<ReturnType<typeof resource.get>>;
      const requests = stubServer({
        before: rawMediaResponse,
        after: STORED_BINARY_AFTER_SAVE,
        duringSave: () => { item.file = NEXT_FILE; },
      });
      item = await resource.get(10928);
      item.file = { file: new Blob(['first']), filename: 'first.gif' };
      await item.save();
      expect(item.file).toBe(NEXT_FILE);
      await item.save();
      expect((savePosts(requests)[1].formData!.get('file') as File).name).toBe('next.gif');
    });
    it('sends the text it held when save() started, not text edited while the file was prepared', async () => {
      const TEXT_AT_SAVE = 'a { color: red; }';
      const TEXT_EDITED_DURING_SAVE = 'a { color: green; }';
      let item!: Awaited<ReturnType<typeof resource.get>>;
      const requests = stubServer({
        before: rawCssMedia,
        after: STORED_CSS_AFTER_SAVE,
        duringMediaTypeLookup: () => { if (item) item.content = TEXT_EDITED_DURING_SAVE; },
      });
      item = await resource.get(4635);
      item.content = TEXT_AT_SAVE;
      item.file = { file: new Blob(['x']), filename: 'site-new.css' };
      await item.save();
      expect(savePosts(requests)[0].formData!.get('text')).toBe(TEXT_AT_SAVE);
      expect(item.content).toBe(TEXT_EDITED_DURING_SAVE);
      await item.save();
      expect(savePosts(requests)[1].formData!.get('text')).toBe(TEXT_EDITED_DURING_SAVE);
    });
    it('keeps a value added in place to a field while the re-read is pending', async () => {
      let item!: Awaited<ReturnType<typeof resource.get>>;
      const requests = stubServer({
        before: rawMediaResponse,
        after: rawMediaResponse,
        duringReread: () => { (item.fields['Photo Credit'] as string[]).push('second'); },
      });
      item = await resource.get(10928);
      item.fields['Photo Credit'] = ['first'];
      await item.save();
      expect(item.fields['Photo Credit']).toEqual(['first', 'second']);
      await item.save();
      const sentElements = JSON.parse(savePosts(requests)[1].formData!.get('elements') as string);
      expect(sentElements['Photo Credit#14:1']).toEqual(['first', 'second']);
    });
    it('keeps a field deleted while the re-read is pending', async () => {
      let item!: Awaited<ReturnType<typeof resource.get>>;
      const requests = stubServer({
        before: rawMediaResponse,
        after: rawMediaResponse,
        duringReread: () => { delete item.fields['Photo Credit']; },
      });
      item = await resource.get(10928);
      await item.save();
      expect('Photo Credit' in item.fields).toBe(false);
      await item.save();
      const sentElements = JSON.parse(savePosts(requests)[1].formData!.get('elements') as string);
      expect('Photo Credit#14:1' in sentElements).toBe(false);
    });
    it.each([
      ['only an id', { id: 10928 }],
      ['no categories', { ...rawMediaResponse, categories: undefined }],
      ['an empty category list', { ...rawMediaResponse, categories: [] }],
      ['no elements', { ...rawMediaResponse, elements: undefined }],
      ['no name', { ...rawMediaResponse, name: undefined }],
    ])('rejects a re-read with %s and leaves the item unchanged', async (_label, reread) => {
      stubServer({ before: rawMediaResponse, after: reread as Record<string, unknown> });
      const item = await resource.get(10928);
      const failure = await rejectionOf(item.save());
      expect(failure.message).toContain('saved but could not be re-read');
      expect(item.categories).toEqual(rawMediaResponse.categories);
      expect(item.fields['Photo Credit']).toBe('Jane Smith');
    });
    it('sends a URL assigned to a field as its string', async () => {
      const CREDIT_URL = 'https://example.com/credit';
      const requests = stubServer({ before: rawMediaResponse, after: rawMediaResponse });
      const item = await resource.get(10928);
      item.fields['Photo Credit'] = new URL(CREDIT_URL);
      await item.save();
      const sentElements = JSON.parse(savePosts(requests)[0].formData!.get('elements') as string);
      expect(sentElements['Photo Credit#14:1']).toBe(CREDIT_URL);
    });
    it('keeps a URL field edited while the re-read is pending', async () => {
      const CREDIT_AT_SAVE = 'https://example.com/first';
      const CREDIT_DURING_SAVE = 'https://example.com/second';
      let item!: Awaited<ReturnType<typeof resource.get>>;
      const requests = stubServer({
        before: rawMediaResponse,
        after: rawMediaResponse,
        duringReread: () => { item.fields['Photo Credit'] = new URL(CREDIT_DURING_SAVE); },
      });
      item = await resource.get(10928);
      item.fields['Photo Credit'] = new URL(CREDIT_AT_SAVE);
      await item.save();
      await item.save();
      const secondElements = JSON.parse(savePosts(requests)[1].formData!.get('elements') as string);
      expect(secondElements['Photo Credit#14:1']).toBe(CREDIT_DURING_SAVE);
    });
    it('uploads the file and filename it held when save() started when the caller edits the same object', async () => {
      const FIRST_NAME = 'first.gif';
      const SECOND_NAME = 'second.gif';
      const selection = { file: new Blob(['first bytes']), filename: FIRST_NAME };
      const requests = stubServer({ before: rawMediaResponse, after: STORED_BINARY_AFTER_SAVE });
      const item = await resource.get(10928);
      item.file = selection;
      const saving = item.save();
      selection.file = new Blob(['second bytes']);
      selection.filename = SECOND_NAME;
      await saving;
      const uploaded = savePosts(requests)[0].formData!.get('file') as File;
      expect(uploaded.name).toBe(FIRST_NAME);
      expect(await uploaded.text()).toBe('first bytes');
      expect(item.file).toBe(selection);
      await item.save();
      const nextUpload = savePosts(requests)[1].formData!.get('file') as File;
      expect(nextUpload.name).toBe(SECOND_NAME);
      expect(await nextUpload.text()).toBe('second bytes');
    });
    it('clears file after saving when the caller did not change the selection', async () => {
      stubServer({ before: rawMediaResponse, after: STORED_BINARY_AFTER_SAVE });
      const item = await resource.get(10928);
      item.file = { file: new Blob(['gif']), filename: 'dog.gif' };
      await item.save();
      expect(item.file).toBeNull();
    });
    it('rejects a re-read whose elements is an array and keeps the media type and fields', async () => {
      const requests = stubServer({ before: rawMediaResponse, after: { ...rawMediaResponse, elements: [] } });
      const item = await resource.get(10928);
      const failure = await rejectionOf(item.save());
      expect(failure.message).toContain('saved but could not be re-read');
      expect(item.mediaTypeId).toBe(IMAGE_MEDIA_TYPE_ID);
      expect(item.fields['Photo Credit']).toBe('Jane Smith');
      item.description = 'description only';
      await item.save().catch(() => undefined);
      expect(savePosts(requests)[1].formData!.get('type')).toBe(String(IMAGE_MEDIA_TYPE_ID));
    });
    it('surfaces a failed re-read with the original error as cause', async () => {
      const rereadError = new Error('server unavailable');
      stubServer({ before: rawMediaResponse, after: rawMediaResponse, rereadError });
      const item = await resource.get(10928);
      const failure = await rejectionOf(item.save());
      expect(failure.message).toContain('saved but could not be re-read');
      expect(failure.cause).toBe(rereadError);
    });
  });

  describe('media types cache', () => {
    const RESPONSE_DELAY_MS = 20;
    const MEDIA_TYPES_V2 = mediaTypes.map((t) => (t.id === 1 ? { ...t, name: 'Picture' } : t));

    const rawMediaWithoutTypeNameToForceLookup = { ...rawMediaResponse, typeName: undefined };

    function mockMediaGet(mediaTypeResponses: unknown[], delayMs = 0): RecordedCall[] {
      const calls: RecordedCall[] = [];
      let mediaTypeFetches = 0;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: Record<string, unknown> }) => {
        calls.push({ method: opts.method, path: opts.path, body: opts.body });
        if (opts.path === '/media/10928/smxx') return rawMediaWithoutTypeNameToForceLookup;
        if (opts.path === '/mediaType') {
          const response = nth(mediaTypeResponses, mediaTypeFetches++);
          if (delayMs > 0) await delay(delayMs);
          return response;
        }
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });
      return calls;
    }

    beforeEach(() => {
      invalidateAllCaches();
    });

    it('re-fetches GET /mediaType after invalidateAllCaches()', async () => {
      const calls = mockMediaGet([mediaTypes, MEDIA_TYPES_V2]);

      const first = await resource.get(10928);
      invalidateAllCaches();
      const second = await resource.get(10928);

      expect(first.mediaType).toBe('Image');
      expect(second.mediaType).toBe('Picture');
      expect(fetchesOf(calls, '/mediaType')).toHaveLength(2);
    });

    it('shares one in-flight GET /mediaType across concurrent get() calls', async () => {
      const calls = mockMediaGet([mediaTypes, MEDIA_TYPES_V2], RESPONSE_DELAY_MS);

      const [a, b] = await Promise.all([resource.get(10928), resource.get(10928)]);

      expect(fetchesOf(calls, '/mediaType')).toHaveLength(1);
      expect(a.mediaType).toBe('Image');
      expect(b.mediaType).toBe('Image');
    });

    it('does not keep media types whose request resolves after invalidateAllCaches()', async () => {
      const calls = mockMediaGet([mediaTypes, MEDIA_TYPES_V2], RESPONSE_DELAY_MS);
      const inFlight = resource.get(10928);
      invalidateAllCaches();
      await inFlight;
      const afterInvalidation = await resource.get(10928);
      expect(afterInvalidation.mediaType).toBe('Picture');
      expect(fetchesOf(calls, '/mediaType')).toHaveLength(2);
    });
  });
});

describe('MediaResource field mapping and optional values', () => {
  const MEDIA_ID = rawMediaResponse.id;
  const CSS_MEDIA_ID = rawCssMedia.id;
  const UNMATCHED_MEDIA_TYPE_ID = 99;
  const plainTextType = { id: 7, name: 'Plain Text File', permittedExtensions: 'txt', permittedExtensionsFormatted: ['txt'], binary: false };
  const mediaTypesWithPlainText = [...mediaTypes, plainTextType];
  let request: ReturnType<typeof vi.fn>;
  let http: HttpClient;
  let resource: MediaResource;

  type MediaRequest = { method: string; path: string; formData?: FormData };

  function stubMediaServer(options: {
    before: Record<string, unknown>;
    after?: Record<string, unknown>;
    types?: unknown[];
    duringReread?: () => void;
  }): MediaRequest[] {
    const requests: MediaRequest[] = [];
    let saved = false;
    request.mockImplementation(async (opts: MediaRequest) => {
      requests.push(opts);
      if (opts.path === `/media/${options.before.id}/smxx`) {
        if (saved) options.duringReread?.();
        return saved ? (options.after ?? options.before) : options.before;
      }
      if (opts.path === '/mediaType') return options.types ?? mediaTypes;
      if (opts.method === 'POST' && opts.path.includes('/media/category/')) {
        saved = true;
        return undefined;
      }
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });
    return requests;
  }

  const savedForm = (requests: MediaRequest[], index = 0) =>
    requests.filter((r) => r.method === 'POST' && r.path.includes('/media/category/'))[index].formData!;

  const sentElements = (form: FormData) => JSON.parse(form.get('elements') as string) as Record<string, unknown>;

  const elementsWithout = (...prefixes: string[]) => Object.fromEntries(
    Object.entries(rawMediaResponse.elements).filter(([key]) => !prefixes.some((prefix) => key.startsWith(prefix))),
  );

  beforeEach(() => {
    http = mockHttpClient();
    request = http.request as ReturnType<typeof vi.fn>;
    resource = new MediaResource(http);
  });

  describe('update() optional fields', () => {
    it('sends mediaTypeId as the form type', async () => {
      const requests = stubMediaServer({ before: rawMediaResponse });
      await resource.update(MEDIA_ID, { mediaTypeId: OFFICE_DOCUMENT_MEDIA_TYPE_ID });
      expect(savedForm(requests).get('type')).toBe(String(OFFICE_DOCUMENT_MEDIA_TYPE_ID));
    });

    it('sends content as the form text', async () => {
      const requests = stubMediaServer({ before: rawCssMedia });
      await resource.update(CSS_MEDIA_ID, { content: 'a { color: red; }' });
      expect(savedForm(requests).get('text')).toBe('a { color: red; }');
    });

    it('sends syntaxType resolved to its id', async () => {
      const requests = stubMediaServer({ before: rawCssMedia });
      await resource.update(CSS_MEDIA_ID, { syntaxType: 'javascript' });
      expect(savedForm(requests).get('syntaxType')).toBe(SYNTAX_TYPE_ID.javascript);
    });
  });

  describe('create() optional values', () => {
    function stubCreate(newId: number, stored: Record<string, unknown>): MediaRequest[] {
      const requests: MediaRequest[] = [];
      request.mockImplementation(async (opts: MediaRequest) => {
        requests.push(opts);
        if (opts.method === 'POST' && opts.path === '/media') return newId;
        if (opts.path === `/media/${newId}/smxx`) return { ...stored, id: newId };
        if (opts.path === '/mediaType') return mediaTypes;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });
      return requests;
    }

    const createForm = (requests: MediaRequest[]) => requests.find((r) => r.method === 'POST' && r.path === '/media')!.formData!;

    it('sends fields as elements keyed by the names given', async () => {
      const requests = stubCreate(11793, rawMediaResponse);
      await resource.create({
        file: { file: new Blob(['jpg']), filename: 'cat.jpg' },
        name: 'Cat',
        category: 391,
        fields: { 'Photo Credit': 'Jane Smith', keywords: 'cat' },
      });
      expect(sentElements(createForm(requests))).toEqual({ 'Photo Credit': 'Jane Smith', keywords: 'cat' });
    });

    it('uploads a bare Blob under the default filename when mediaTypeId is given', async () => {
      const requests = stubCreate(11793, rawMediaResponse);
      await resource.create({ file: new Blob(['jpg']), name: 'Cat', category: 391, mediaTypeId: IMAGE_MEDIA_TYPE_ID });
      const form = createForm(requests);
      expect(form.get('fileName')).toBe('file');
      expect(form.get('type')).toBe(String(IMAGE_MEDIA_TYPE_ID));
      expect(form.get('syntaxType')).toBe(SYNTAX_TYPE_ID.none);
    });

    it('throws listing the available types when the file has no extension and no mediaTypeId', async () => {
      stubCreate(11793, rawMediaResponse);
      await expect(resource.create({ file: new Blob(['jpg']), name: 'Cat', category: 391 }))
        .rejects.toThrow('Cannot determine media type for extension "". Available types: Image (gif, jpg, jpeg);');
    });

    it('sends syntaxType 0 for a text media type when the extension has no syntax mapping', async () => {
      const requests = stubCreate(4700, rawCssMedia);
      await resource.create({ file: { file: new Blob(['$x: 1;']), filename: 'theme.scss' }, name: 'Theme', category: 355, mediaTypeId: CSS_MEDIA_TYPE_ID });
      expect(createForm(requests).get('syntaxType')).toBe(SYNTAX_TYPE_ID.none);
    });
  });

  describe('get() mapping', () => {
    it('reports mediaTypeId 0 and Unknown type when there is no MediaType element or typeName', async () => {
      stubMediaServer({ before: { ...rawMediaResponse, typeName: undefined, elements: elementsWithout('MediaType#') } });
      const item = await resource.get(MEDIA_ID);
      expect(item.mediaTypeId).toBe(0);
      expect(item.mediaType).toBe('Unknown');
    });

    it('parses a MediaType element sent as a string', async () => {
      stubMediaServer({ before: { ...rawMediaResponse, typeName: undefined, elements: { ...rawMediaResponse.elements, 'MediaType#3:13': String(CSS_MEDIA_TYPE_ID) } } });
      const item = await resource.get(MEDIA_ID);
      expect(item.mediaTypeId).toBe(CSS_MEDIA_TYPE_ID);
      expect(item.mediaType).toBe('CSS Stylesheet File');
    });

    it('reports mediaTypeId 0 when the MediaType element is not numeric', async () => {
      stubMediaServer({ before: { ...rawMediaResponse, typeName: undefined, elements: { ...rawMediaResponse.elements, 'MediaType#3:13': 'image' } } });
      const item = await resource.get(MEDIA_ID);
      expect(item.mediaTypeId).toBe(0);
      expect(item.mediaType).toBe('Unknown');
    });

    it('returns a null path when mediaPath is empty', async () => {
      stubMediaServer({ before: { ...rawMediaResponse, mediaPath: '' } });
      const item = await resource.get(MEDIA_ID);
      expect(item.path).toBeNull();
    });

    it('keys fields by the raw element name when there is no content type template', async () => {
      stubMediaServer({ before: { ...rawMediaResponse, contentType: undefined } });
      const item = await resource.get(MEDIA_ID);
      expect(item.fields).toEqual({ 'Photo Credit': 'Jane Smith', keywords: 'cat, animal' });
    });

    it('keys a field by its raw element name when the template alias is empty', async () => {
      const contentTypeElements = rawMediaResponse.contentType.contentTypeElements.map((el) => (el.id === 14 ? { ...el, alias: '' } : el));
      stubMediaServer({ before: { ...rawMediaResponse, contentType: { contentTypeElements } } });
      const item = await resource.get(MEDIA_ID);
      expect(item.fields['Photo Credit']).toBe('Jane Smith');
    });

    it('ignores element keys that are not in name#id:type form', async () => {
      stubMediaServer({ before: { ...rawMediaResponse, elements: { ...rawMediaResponse.elements, legacyKey: 'x' } } });
      const item = await resource.get(MEDIA_ID);
      expect(Object.keys(item.fields)).toEqual(['Photo Credit', 'keywords']);
    });
  });

  describe('MediaItem.save() edge cases', () => {
    it('bumps a non-numeric version to 2.0 when replacing the file', async () => {
      const requests = stubMediaServer({ before: { ...rawMediaResponse, version: '' } });
      const item = await resource.get(MEDIA_ID);
      item.file = { file: new Blob(['gif']), filename: 'dog.gif' };
      await item.save();
      expect(savedForm(requests).get('version')).toBe('2.0');
    });

    it('sends syntaxType 0 when a replacement matches a text type with no syntax mapping', async () => {
      const requests = stubMediaServer({ before: rawCssMedia, types: mediaTypesWithPlainText });
      const item = await resource.get(CSS_MEDIA_ID);
      item.file = { file: new Blob(['notes']), filename: 'notes.txt' };
      await item.save();
      const form = savedForm(requests);
      expect(form.get('type')).toBe(String(plainTextType.id));
      expect(form.get('syntaxType')).toBe(SYNTAX_TYPE_ID.none);
    });

    it('leaves out a field whose value is undefined', async () => {
      const requests = stubMediaServer({ before: rawMediaResponse });
      const item = await resource.get(MEDIA_ID);
      item.fields['Photo Credit'] = undefined;
      await item.save();
      expect(sentElements(savedForm(requests))).toEqual({ 'keywords#9:1': 'cat, animal' });
    });

    it('keeps syntaxType and mediaTypeId edited while the re-read is pending and sends them next', async () => {
      let item!: MediaItem;
      const requests = stubMediaServer({
        before: rawCssMedia,
        duringReread: () => { item.syntaxType = 'html'; item.mediaTypeId = plainTextType.id; },
      });
      item = await resource.get(CSS_MEDIA_ID);
      await item.save();
      expect(item.syntaxType).toBe('html');
      expect(item.mediaTypeId).toBe(plainTextType.id);
      await item.save();
      const secondForm = savedForm(requests, 1);
      expect(secondForm.get('syntaxType')).toBe(SYNTAX_TYPE_ID.html);
      expect(secondForm.get('type')).toBe(String(plainTextType.id));
    });

    it('reports Unknown when the re-read media type is not in the media type list', async () => {
      const unmatched = { ...rawMediaResponse, typeName: undefined, elements: { ...rawMediaResponse.elements, 'MediaType#3:13': UNMATCHED_MEDIA_TYPE_ID } };
      stubMediaServer({ before: rawMediaResponse, after: unmatched });
      const item = await resource.get(MEDIA_ID);
      await item.save();
      expect(item.mediaTypeId).toBe(UNMATCHED_MEDIA_TYPE_ID);
      expect(item.mediaType).toBe('Unknown');
    });
  });

  describe('MediaItem constructed directly', () => {
    const withoutTypeName = (mediaTypeId: number) => ({
      ...rawMediaResponse, typeName: undefined, elements: { ...rawMediaResponse.elements, 'MediaType#3:13': mediaTypeId },
    });

    it.each([
      ['the matching type name', 2, 'Microsoft Office Document'],
      ['Unknown when no type matches', UNMATCHED_MEDIA_TYPE_ID, 'Unknown'],
    ])('looks up the media types itself on refresh and reports %s', async (_label, mediaTypeId, expectedName) => {
      const requests = stubMediaServer({ before: rawMediaResponse, after: withoutTypeName(mediaTypeId) });
      const item = new MediaItem(rawMediaResponse, 'Image', http);
      await item.save();
      expect(fetchesOf(requests, '/mediaType')).toHaveLength(1);
      expect(item.mediaType).toBe(expectedName);
    });
  });
});
