import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PxlFilterResource } from '../src/resources/pxl-filter-resource.js';
import { HttpClient } from '../src/http-client.js';
import { invalidateAllCaches } from '../src/utils.js';

interface RecordedRequest {
  method: string;
  path: string;
  body?: Record<string, unknown>;
}

const FILTER_ID = 2;
const STORED_FILTER = { id: FILTER_ID, name: 'WebP 640', description: 'Responsive &#x2F; WebP', filterUrl: 'fit-in/640x2000/filters:format(webp)' };
const OTHER_FILTER = { id: 3, name: 'WebP 960', description: '' };
const NOT_ENABLED = 'PXL is not enabled on this Terminalfour instance.';

/** Serves PXL routes, with PXL enabled or not, and records every request. */
function serve(http: HttpClient, { enabled = true } = {}): RecordedRequest[] {
  const requests: RecordedRequest[] = [];
  (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: RecordedRequest) => {
    requests.push(opts);
    if (opts.path === '/pxlconfig/enabled') return { globalPxlSet: enabled };
    if (opts.method === 'GET' && opts.path === '/pxlfilter') return [{ id: FILTER_ID, name: STORED_FILTER.name, description: STORED_FILTER.description }, OTHER_FILTER];
    if (opts.method === 'GET' && opts.path === `/pxlfilter/${FILTER_ID}`) return STORED_FILTER;
    if (opts.method === 'POST' && opts.path === '/pxlfilter') return { id: 9, ...opts.body };
    if (opts.method === 'PUT' && opts.path === `/pxlfilter/${FILTER_ID}`) return opts.body;
    if (opts.method === 'DELETE' && opts.path === `/pxlfilter/${FILTER_ID}`) return STORED_FILTER;
    throw new Error(`Unexpected request ${opts.method} ${opts.path}`);
  });
  return requests;
}

function filterRequests(requests: RecordedRequest[]): RecordedRequest[] {
  return requests.filter((r) => r.path.startsWith('/pxlfilter'));
}

describe('PxlFilterResource', () => {
  let http: HttpClient;
  let resource: PxlFilterResource;

  beforeEach(() => {
    invalidateAllCaches();
    http = { request: vi.fn() } as unknown as HttpClient;
    resource = new PxlFilterResource(http);
  });

  describe('with PXL enabled', () => {
    it('list() returns id, name and description, with HTML entities decoded', async () => {
      serve(http);

      expect(await resource.list()).toEqual([{ id: FILTER_ID, name: 'WebP 640', description: 'Responsive / WebP' }, OTHER_FILTER]);
    });

    it('get() returns the filter with its filterUrl', async () => {
      serve(http);

      const filter = await resource.get(FILTER_ID);

      expect(filter.id).toBe(FILTER_ID);
      expect(filter.name).toBe('WebP 640');
      expect(filter.description).toBe('Responsive / WebP');
      expect(filter.filterUrl).toBe('fit-in/640x2000/filters:format(webp)');
    });

    it('create() posts the name, filterUrl and an empty description by default', async () => {
      const requests = serve(http);

      const filter = await resource.create({ name: 'WebP 1280', filterUrl: 'fit-in/1280x2000/filters:format(webp)' });

      expect(filterRequests(requests).find((r) => r.method === 'POST')).toEqual({
        method: 'POST', path: '/pxlfilter',
        body: { name: 'WebP 1280', description: '', filterUrl: 'fit-in/1280x2000/filters:format(webp)' },
      });
      expect(filter.id).toBe(9);
      expect(filter.filterUrl).toBe('fit-in/1280x2000/filters:format(webp)');
    });

    it('update() sends every field, with the changed ones replaced', async () => {
      const requests = serve(http);

      const filter = await resource.update(FILTER_ID, { filterUrl: 'fit-in/640x4000/filters:format(webp)' });

      expect(filterRequests(requests).find((r) => r.method === 'PUT')).toEqual({
        method: 'PUT', path: `/pxlfilter/${FILTER_ID}`,
        body: { id: FILTER_ID, name: 'WebP 640', description: 'Responsive / WebP', filterUrl: 'fit-in/640x4000/filters:format(webp)' },
      });
      expect(filter.filterUrl).toBe('fit-in/640x4000/filters:format(webp)');
    });

    it('save() on the mutable filter sends its current values', async () => {
      const requests = serve(http);
      const filter = await resource.get(FILTER_ID);
      filter.name = 'WebP 640 wide';

      await filter.save();

      expect(filterRequests(requests).find((r) => r.method === 'PUT')?.body).toEqual({
        id: FILTER_ID, name: 'WebP 640 wide', description: 'Responsive / WebP', filterUrl: 'fit-in/640x2000/filters:format(webp)',
      });
    });

    it('delete() sends DELETE /pxlfilter/{id}', async () => {
      const requests = serve(http);

      await resource.delete(FILTER_ID);

      expect(filterRequests(requests)).toEqual([{ method: 'DELETE', path: `/pxlfilter/${FILTER_ID}` }]);
    });

    it('checks that PXL is enabled once, and again after clearCache()', async () => {
      const requests = serve(http);

      await resource.list();
      await resource.get(FILTER_ID);
      invalidateAllCaches();
      await resource.list();

      expect(requests.filter((r) => r.path === '/pxlconfig/enabled')).toHaveLength(2);
    });

    it('checks again after a failed check instead of caching the failure', async () => {
      let attempts = 0;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: RecordedRequest) => {
        if (opts.path === '/pxlconfig/enabled') {
          attempts++;
          if (attempts === 1) throw new Error('network down');
          return { globalPxlSet: true };
        }
        return [];
      });

      await expect(resource.list()).rejects.toThrow('network down');
      await expect(resource.list()).resolves.toEqual([]);
      expect(attempts).toBe(2);
    });
  });

  describe('required values', () => {
    it.each([
      ['a blank name', { name: ' ', filterUrl: 'fit-in/1x1' }, 'PXL filter name is required'],
      ['a blank filterUrl', { name: 'WebP', filterUrl: '' }, 'PXL filter filterUrl is required'],
    ])('create() with %s throws and sends no request', async (_label, data, message) => {
      const requests = serve(http);

      await expect(resource.create(data)).rejects.toThrow(message);
      expect(requests).toEqual([]);
    });

    it('update() with an empty filterUrl throws and sends no request', async () => {
      const requests = serve(http);

      await expect(resource.update(FILTER_ID, { filterUrl: '' })).rejects.toThrow('PXL filter filterUrl cannot be empty');
      expect(requests).toEqual([]);
    });

    it('save() with a blank name throws and sends no PUT', async () => {
      const requests = serve(http);
      const filter = await resource.get(FILTER_ID);
      filter.name = '';

      await expect(filter.save()).rejects.toThrow('PXL filter name is required');
      expect(requests.some((r) => r.method === 'PUT')).toBe(false);
    });
  });

  describe('unique names', () => {
    it.each(['WebP 960', 'webp 960', '  WEBP 960  '])('create() with the existing name "%s" throws and sends no POST', async (name) => {
      const requests = serve(http);

      await expect(resource.create({ name, filterUrl: 'fit-in/1x1' }))
        .rejects.toThrow('A PXL filter named "' + name.trim() + '" already exists (id 3). PXL filter names must be unique.');
      expect(requests.some((r) => r.method === 'POST')).toBe(false);
    });

    it('update() renaming to another filter\'s name throws and sends no PUT', async () => {
      const requests = serve(http);

      await expect(resource.update(FILTER_ID, { name: 'WEBP 960' })).rejects.toThrow('already exists (id 3)');
      expect(requests.some((r) => r.method === 'PUT')).toBe(false);
    });

    it('save() renaming to another filter\'s name throws and sends no PUT', async () => {
      const requests = serve(http);
      const filter = await resource.get(FILTER_ID);
      filter.name = 'WebP 960';

      await expect(filter.save()).rejects.toThrow('already exists (id 3)');
      expect(requests.some((r) => r.method === 'PUT')).toBe(false);
    });

    it('save() can change the letter case of the filter\'s own name', async () => {
      const requests = serve(http);
      const filter = await resource.get(FILTER_ID);
      filter.name = 'WEBP 640';

      await filter.save();

      expect(requests.find((r) => r.method === 'PUT')?.body?.name).toBe('WEBP 640');
    });

    it('save() with the name unchanged sends the PUT without listing the filters', async () => {
      const requests = serve(http);
      const filter = await resource.get(FILTER_ID);
      filter.description = 'changed';

      await filter.save();

      expect(filterRequests(requests).map((r) => `${r.method} ${r.path}`)).toEqual([`GET /pxlfilter/${FILTER_ID}`, `PUT /pxlfilter/${FILTER_ID}`]);
    });
  });

  describe('name characters', () => {
    it.each(['WebP/640', 'WebP-640', 'WebP_640', 'WebP 640!'])('create() with the name "%s" throws and sends no request', async (name) => {
      const requests = serve(http);

      await expect(resource.create({ name, filterUrl: 'fit-in/1x1' }))
        .rejects.toThrow(`PXL filter name "${name}" can only contain letters, digits and spaces`);
      expect(requests).toEqual([]);
    });

    it.each(['WebP 1280', 'Imágenes 2026', '缩略图 320'])('create() accepts the name "%s"', async (name) => {
      serve(http);

      const filter = await resource.create({ name, filterUrl: 'fit-in/1x1' });

      expect(filter.name).toBe(name);
    });

    it('update() renaming to a name with other characters throws and sends no request', async () => {
      const requests = serve(http);

      await expect(resource.update(FILTER_ID, { name: 'WebP/640' })).rejects.toThrow('can only contain letters, digits and spaces');
      expect(requests.some((r) => r.method === 'PUT')).toBe(false);
    });

    it('save() keeps a stored name with other characters when the name is unchanged', async () => {
      const requests = serve(http);
      (http.request as ReturnType<typeof vi.fn>).mockImplementationOnce(async (opts: RecordedRequest) => {
        requests.push(opts);
        return { globalPxlSet: true };
      }).mockImplementationOnce(async (opts: RecordedRequest) => {
        requests.push(opts);
        return { ...STORED_FILTER, name: 'WebP/640 legacy' };
      });
      const filter = await resource.get(FILTER_ID);
      filter.description = 'changed';

      await filter.save();

      expect(requests.find((r) => r.method === 'PUT')?.body?.name).toBe('WebP/640 legacy');
    });
  });

  describe('with PXL not enabled', () => {
    it.each([
      ['list()', (r: PxlFilterResource) => r.list()],
      ['get()', (r: PxlFilterResource) => r.get(FILTER_ID)],
      ['create()', (r: PxlFilterResource) => r.create({ name: 'WebP', filterUrl: 'fit-in/1x1' })],
      ['update()', (r: PxlFilterResource) => r.update(FILTER_ID, { name: 'WebP' })],
      ['delete()', (r: PxlFilterResource) => r.delete(FILTER_ID)],
    ])('%s throws and sends no PXL filter request', async (_label, call) => {
      const requests = serve(http, { enabled: false });

      await expect(call(resource)).rejects.toThrow(NOT_ENABLED);
      expect(filterRequests(requests)).toEqual([]);
    });

    it('treats a response without globalPxlSet as not enabled', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValue({});

      await expect(resource.list()).rejects.toThrow(NOT_ENABLED);
    });
  });
});
