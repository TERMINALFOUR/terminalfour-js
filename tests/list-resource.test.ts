import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ListResource } from '../src/resources/list-resource.js';
import { HttpClient } from '../src/http-client.js';

function mockHttpClient() {
  return { request: vi.fn() } as unknown as HttpClient;
}

describe('ListResource', () => {
  let http: HttpClient;
  let resource: ListResource;

  beforeEach(() => {
    http = mockHttpClient();
    resource = new ListResource(http, 'en');
  });

  it('list() returns all lists with id, name, description', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce([
      { id: 1, name: 'Size', description: 'Small or large' },
      { id: 2, name: 'Cookie Preference', description: '' },
    ]);

    const lists = await resource.list();
    expect(lists).toHaveLength(2);
    expect(lists[0]).toEqual({ id: 1, name: 'Size', description: 'Small or large', primaryGroup: 0, sharedGroups: [] });
  });

  it('list() maps primaryGroup and sharedGroups to plain ids', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce([
      { id: 1, name: 'Size', primaryGroup: { id: 7 }, sharedGroups: [{ id: 34 }, { id: 40 }] },
    ]);
    const [summary] = await resource.list();
    expect(summary.primaryGroup).toBe(7);
    expect(summary.sharedGroups).toEqual([34, 40]);
  });

  it('list() maps a null primary group to 0 and missing shared groups to []', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce([
      { id: 1, name: 'Size', primaryGroup: { id: null } },
    ]);
    const [summary] = await resource.list();
    expect(summary.primaryGroup).toBe(0);
    expect(summary.sharedGroups).toEqual([]);
  });

  it('list() groups match get() groups for the same list', async () => {
    const rawGroups = { primaryGroup: { id: 7 }, sharedGroups: [{ id: 34 }] };
    (http.request as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce([{ id: 1, name: 'Size', ...rawGroups }])
      .mockResolvedValueOnce({ id: 1, name: 'Size', language: 'en', items: [], ...rawGroups });
    const [summary] = await resource.list();
    const list = await resource.get(1);
    expect(summary.primaryGroup).toBe(list.primaryGroup);
    expect(summary.sharedGroups).toEqual(list.sharedGroups);
  });

  it('list() calls GET /list/{language}', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce([]);
    await resource.list();
    expect(http.request).toHaveBeenCalledWith({ method: 'GET', path: '/list/en' });
  });

  it('get() returns a List with items keyed by name', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      id: 71, name: 'Accordion Type', description: '', language: 'en',
      items: [
        { id: 302, name: 'Standard Accordion', value: 'Standard', sequence: 1, listId: 71, sublist: 0, isSelected: true },
        { id: 303, name: 'Code Accordion', value: 'Code', sequence: 2, listId: 71, sublist: 0, isSelected: false },
      ],
    });

    const list = await resource.get(71);
    expect(list.id).toBe(71);
    expect(list.name).toBe('Accordion Type');
    expect(Object.keys(list.items)).toHaveLength(2);
    expect(list.items['Standard Accordion'].value).toBe('Standard');
    expect(list.items['Standard Accordion'].selected).toBe(true);
    expect(list.items['Standard Accordion'].sublistId).toBeUndefined();
    expect(list.items['Code Accordion'].value).toBe('Code');
  });

  it('get() includes sublistId when present', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      id: 75, name: 'Cascading', description: '', language: 'en',
      items: [
        { id: 310, name: 'Netball', value: 'netball', sequence: 1, listId: 75, sublist: 73, isSelected: false },
        { id: 312, name: 'Plain', value: 'plain', sequence: 2, listId: 75, sublist: 0, isSelected: false },
      ],
    });

    const list = await resource.get(75);
    expect(list.items['Netball'].sublistId).toBe(73);
    expect(list.items['Plain'].sublistId).toBeUndefined();
  });

  it('get() decodes HTML entities', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      id: 31, name: 'True &#x2F; False', description: 'for &#x27;Show Lightbox&#x27;', language: 'en',
      items: [{ id: 1, name: 'Yes &#x2F; No', value: 'yes', sequence: 1, listId: 31, sublist: 0, isSelected: false }],
    });

    const list = await resource.get(31);
    expect(list.name).toBe('True / False');
    expect(list.description).toBe("for 'Show Lightbox'");
    expect(list.items['Yes / No'].value).toBe('yes');
  });

  it('List.save() sends PUT with updated properties', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.method === 'GET') return {
        id: 71, name: 'Old Name', description: 'Old', language: 'en',
        isForcedLanguage: false, isDefaultLanguage: false,
        items: [{ id: 302, name: 'Item A', value: 'a', sequence: 1, listId: 71, sublist: 0, isSelected: true }],
      };
      if (opts.method === 'PUT') return undefined;
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });

    const list = await resource.get(71);
    list.name = 'New Name';
    list.description = 'Updated';
    list.isForcedLanguage = true;
    list.items['Item A'].name = 'Renamed Item';
    list.items['Item A'].value = 'renamed';
    await list.save();

    const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
    );
    expect(putCall).toBeDefined();
    const body = putCall![0] as { body: Record<string, unknown> };
    expect(body.body.name).toBe('New Name');
    expect(body.body.description).toBe('Updated');
    expect(body.body.isForcedLanguage).toBe(true);
    const items = body.body.items as Array<Record<string, unknown>>;
    expect(items[0].name).toBe('Renamed Item');
    expect(items[0].value).toBe('renamed');
    expect(items[0].id).toBe('302');
  });

  it('reads and writes primaryGroup and sharedGroups', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.method === 'GET') return {
        id: 71, name: 'Grouped List', description: '', language: 'en',
        isForcedLanguage: false, isDefaultLanguage: false,
        primaryGroup: { id: 1, group: { id: 1 } }, sharedGroups: [{ id: 34 }, { id: 40 }],
        items: [],
      };
      if (opts.method === 'PUT') return undefined;
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });

    const list = await resource.get(71);
    expect(list.primaryGroup).toBe(1);
    expect(list.sharedGroups).toEqual([34, 40]);

    list.primaryGroup = 35;
    list.sharedGroups = [40];
    await list.save();

    const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
    );
    const body = putCall![0] as { body: Record<string, unknown> };
    expect(body.body.primaryGroup).toEqual({ id: 35 });
    expect(body.body.sharedGroups).toEqual([{ id: 40 }]);
  });

  it('List.save() throws when sharedGroups contains primaryGroup', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.method === 'GET') return {
        id: 71, name: 'Test', description: '', language: 'en',
        isForcedLanguage: false, isDefaultLanguage: false,
        primaryGroup: { id: 0 }, sharedGroups: [], items: [],
      };
      if (opts.method === 'PUT') return undefined;
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });

    const list = await resource.get(71);
    list.primaryGroup = 35;
    list.sharedGroups = [35];
    await expect(list.save()).rejects.toThrow('sharedGroups cannot contain the primaryGroup id (35)');

    const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
    );
    expect(putCall).toBeUndefined();
  });

  it('create() throws when sharedGroups contains primaryGroup', async () => {
    await expect(resource.create({
      name: 'Bad',
      primaryGroup: 35,
      sharedGroups: [35],
    })).rejects.toThrow('sharedGroups cannot contain the primaryGroup id (35)');
  });

  it('List.save() sends sublist as string', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string }) => {
      if (opts.method === 'GET') return {
        id: 75, name: 'Test', language: 'en',
        items: [{ id: 310, name: 'A', value: 'a', sequence: 1, listId: 75, sublist: 73, isSelected: false }],
      };
      if (opts.method === 'PUT') return undefined;
      throw new Error('Unexpected');
    });

    const list = await resource.get(75);
    list.items['A'].sublistId = 99;
    await list.save();

    const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
    );
    const items = (putCall![0] as { body: { items: Array<{ sublist: string }> } }).body.items;
    expect(items[0].sublist).toBe('99');
  });

  it('List.removeItem() removes item by name', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string }) => {
      if (opts.method === 'GET') return {
        id: 71, name: 'Test', language: 'en',
        items: [
          { id: 302, name: 'Item A', value: 'a', sequence: 1, listId: 71, sublist: 0, isSelected: false },
          { id: 303, name: 'Item B', value: 'b', sequence: 2, listId: 71, sublist: 0, isSelected: false },
        ],
      };
      if (opts.method === 'PUT') return undefined;
      throw new Error('Unexpected');
    });

    const list = await resource.get(71);
    expect(Object.keys(list.items)).toHaveLength(2);

    list.removeItem('Item A');
    expect(Object.keys(list.items)).toHaveLength(1);
    expect(list.items['Item B']).toBeDefined();
    expect(list.items['Item A']).toBeUndefined();

    await list.save();

    const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
    );
    const items = (putCall![0] as { body: { items: Array<{ name: string }> } }).body.items;
    expect(items).toHaveLength(1);
    expect(items[0].name).toBe('Item B');
  });

  it('List.removeItem() throws for unknown item', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      id: 71, name: 'Test', language: 'en', items: [],
    });

    const list = await resource.get(71);
    expect(() => list.removeItem('NonExistent')).toThrow('not found');
  });

  it('List.addItem() adds a new item', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string }) => {
      if (opts.method === 'GET') return {
        id: 71, name: 'Test', language: 'en',
        items: [{ id: 302, name: 'Existing', value: 'existing', sequence: 1, listId: 71, sublist: 0, isSelected: false }],
      };
      if (opts.method === 'PUT') return undefined;
      throw new Error('Unexpected');
    });

    const list = await resource.get(71);
    expect(Object.keys(list.items)).toHaveLength(1);

    list.addItem({ name: 'New Item', value: 'new' });
    expect(Object.keys(list.items)).toHaveLength(2);
    expect(list.items['New Item'].name).toBe('New Item');
    expect(list.items['New Item'].value).toBe('new');
    expect(list.items['New Item'].selected).toBe(false);

    await list.save();

    const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
    );
    const items = (putCall![0] as { body: { items: Array<{ name: string; id: string }> } }).body.items;
    expect(items).toHaveLength(2);
    const newItem = items.find((i) => i.name === 'New Item');
    expect(newItem).toBeDefined();
    expect(newItem!.id).toBe('0');
  });

  it('List.addItem() supports selected and sublistId', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      id: 71, name: 'Test', language: 'en', items: [],
    });

    const list = await resource.get(71);
    list.addItem({ name: 'With Options', value: 'opts', selected: true, sublistId: 99 });
    expect(list.items['With Options'].selected).toBe(true);
    expect(list.items['With Options'].sublistId).toBe(99);
  });

  it('List.addItem() throws for empty name', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      id: 71, name: 'Test', language: 'en', items: [],
    });

    const list = await resource.get(71);
    expect(() => list.addItem({ name: '', value: 'x' })).toThrow('name is required');
  });

  it('List.addItem() throws for duplicate name', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      id: 71, name: 'Test', language: 'en',
      items: [{ id: 302, name: 'Existing', value: 'existing', sequence: 1, listId: 71, sublist: 0, isSelected: false }],
    });

    const list = await resource.get(71);
    expect(() => list.addItem({ name: 'Existing', value: 'dup' })).toThrow('already exists');
  });

  it('update() immutably updates a list', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string }) => {
      if (opts.method === 'GET') return {
        id: 71, name: 'Old', description: '', language: 'en', items: [],
      };
      if (opts.method === 'PUT') return undefined;
      throw new Error('Unexpected');
    });

    const list = await resource.update(71, { name: 'Updated', isForcedLanguage: true });
    expect(list.name).toBe('Updated');
    expect(list.isForcedLanguage).toBe(true);
  });

  describe('update() with items', () => {
    const LIST_ID = 71;

    const rawList = () => ({
      id: LIST_ID, name: 'Sizes', description: '', language: 'en',
      items: [
        { id: 1, name: 'Small', value: 's', sequence: 1, listId: LIST_ID, sublist: 0, isSelected: false },
        { id: 2, name: 'Medium', value: 'm', sequence: 2, listId: LIST_ID, sublist: 0, isSelected: true },
        { id: 3, name: 'Obsolete', value: 'o', sequence: 3, listId: LIST_ID, sublist: 0, isSelected: false },
      ],
    });

    const requestMock = () => http.request as ReturnType<typeof vi.fn>;
    const putCalls = () => requestMock().mock.calls.filter(([opts]) => opts.method === 'PUT');
    const putBody = () => putCalls()[0][0].body;

    beforeEach(() => {
      requestMock().mockImplementation(async (opts: { method: string }) => {
        if (opts.method === 'GET') return rawList();
        return undefined;
      });
    });

    async function mutableBody(change: (list: Awaited<ReturnType<typeof resource.get>>) => void) {
      const list = await resource.get(LIST_ID);
      change(list);
      await list.save();
      const body = putBody();
      requestMock().mockClear();
      return body;
    }

    it.each([
      ['description', 'Garment sizes', 'Garment sizes'],
      ['isDefaultLanguage', true, true],
      ['primaryGroup', 35, { id: 35 }],
      ['sharedGroups', [34, 40], [{ id: 34 }, { id: 40 }]],
    ] as const)('sends %s in the PUT body', async (option, value, expected) => {
      await resource.update(LIST_ID, { [option]: value });
      expect(putBody()[option]).toEqual(expected);
    });

    it('throws without writing when update() makes the list both default and forced language', async () => {
      await expect(resource.update(LIST_ID, { isForcedLanguage: true, isDefaultLanguage: true })).rejects.toThrow('cannot both be true');
      expect(putCalls()).toHaveLength(0);
    });

    it('throws without writing when update() shares the list with its primary group', async () => {
      await expect(resource.update(LIST_ID, { primaryGroup: 35, sharedGroups: [35] }))
        .rejects.toThrow('sharedGroups cannot contain the primaryGroup id (35)');
      expect(putCalls()).toHaveLength(0);
    });

    it('addItems sends the same body as addItem followed by save()', async () => {
      const item = { name: 'Large', value: 'l', selected: true, sublistId: 72 };
      const expected = await mutableBody((list) => list.addItem(item));
      await resource.update(LIST_ID, { addItems: [item] });
      expect(putBody()).toEqual(expected);
    });

    it('removeItems sends the same body as removeItem followed by save()', async () => {
      const expected = await mutableBody((list) => list.removeItem('Obsolete'));
      await resource.update(LIST_ID, { removeItems: ['Obsolete'] });
      expect(putBody()).toEqual(expected);
    });

    it('updateItems changes value and selected while keeping the item id and position', async () => {
      await resource.update(LIST_ID, { updateItems: [{ name: 'Medium', value: 'md', selected: false }] });
      const medium = putBody().items[1];
      expect(medium).toMatchObject({ id: '2', name: 'Medium', value: 'md', isSelected: false, sequence: 2 });
    });

    it('updateItems leaves omitted properties unchanged', async () => {
      await resource.update(LIST_ID, { updateItems: [{ name: 'Medium', value: 'md' }] });
      expect(putBody().items[1]).toMatchObject({ value: 'md', isSelected: true });
    });

    it('updateItems sets and clears sublistId', async () => {
      await resource.update(LIST_ID, { updateItems: [{ name: 'Small', sublistId: 72 }] });
      expect(putBody().items[0].sublist).toBe('72');
      requestMock().mockClear();
      await resource.update(LIST_ID, { updateItems: [{ name: 'Small', sublistId: 0 }] });
      expect(putBody().items[0].sublist).toBe('0');
    });

    it('applies removals, then updates, then additions', async () => {
      await resource.update(LIST_ID, {
        addItems: [{ name: 'Obsolete', value: 'new' }],
        removeItems: ['Obsolete'],
        updateItems: [{ name: 'Small', value: 'sm' }],
      });
      const items = putBody().items;
      expect(items.map((i: { name: string }) => i.name)).toEqual(['Small', 'Medium', 'Obsolete']);
      expect(items[0].value).toBe('sm');
      expect(items[2]).toMatchObject({ id: '0', value: 'new' });
    });

    it('throws for an unknown name in updateItems without writing', async () => {
      await expect(resource.update(LIST_ID, { updateItems: [{ name: 'Nope', value: 'x' }] })).rejects.toThrow('List item "Nope" not found');
      expect(putCalls()).toHaveLength(0);
    });

    it('throws for an unknown name in removeItems without writing', async () => {
      await expect(resource.update(LIST_ID, { removeItems: ['Nope'] })).rejects.toThrow('List item "Nope" not found');
      expect(putCalls()).toHaveLength(0);
    });

    it('throws for duplicate names in addItems without writing', async () => {
      const duplicates = [{ name: 'Large', value: 'l' }, { name: 'Large', value: 'l2' }];
      await expect(resource.update(LIST_ID, { addItems: duplicates })).rejects.toThrow('already exists');
      expect(putCalls()).toHaveLength(0);
    });

    it('throws for an empty name in addItems without writing', async () => {
      await expect(resource.update(LIST_ID, { addItems: [{ name: ' ', value: 'x' }] })).rejects.toThrow('List item name is required');
      expect(putCalls()).toHaveLength(0);
    });

    it('rejects an unsupported key in an updateItems entry', async () => {
      const entry = { name: 'Small', rename: 'Tiny' } as never;
      await expect(resource.update(LIST_ID, { updateItems: [entry] })).rejects.toThrow('rename');
      expect(requestMock()).not.toHaveBeenCalled();
    });

    it.each([
      ['updateItems', null],
      ['updateItems', 'Medium'],
      ['addItems', null],
      ['addItems', 'Large'],
    ])('rejects a non-object entry in %s (%s) without a request', async (option, entry) => {
      await expect(resource.update(LIST_ID, { [option]: [entry] } as never)).rejects.toThrow(`${option} must be an array of item objects`);
      expect(requestMock()).not.toHaveBeenCalled();
    });

    it('rejects an unsupported top-level key', async () => {
      await expect(resource.update(LIST_ID, { items: [] } as never)).rejects.toThrow('items');
      expect(requestMock()).not.toHaveBeenCalled();
    });
  });

  it('create() sends POST and returns a List', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string }) => {
      if (opts.method === 'POST') return {
        id: 76, name: 'New List', description: 'Desc', language: 'en',
        items: [{ id: 312, name: 'Item A', value: 'a', sequence: 1, listId: 76, sublist: 0, isSelected: true }],
      };
      throw new Error('Unexpected');
    });

    const list = await resource.create({
      name: 'New List',
      description: 'Desc',
      items: [{ name: 'Item A', value: 'a', selected: true }],
    });

    expect(list.id).toBe(76);
    expect(list.name).toBe('New List');
    expect(Object.keys(list.items)).toHaveLength(1);
    expect(list.items['Item A'].value).toBe('a');
  });

  it('create() sends item sublists as strings and defaults selected to false', async () => {
    let postBody: Record<string, unknown> = {};
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; body?: unknown }) => {
      if (opts.method === 'POST') {
        postBody = opts.body as Record<string, unknown>;
        return { id: 78, name: 'Regions', language: 'en', items: [] };
      }
      throw new Error('Unexpected');
    });

    await resource.create({
      name: 'Regions',
      items: [{ name: 'Europe', value: 'eu', sublistId: 72 }, { name: 'Asia', value: 'as', selected: true }],
    });

    expect(postBody.items).toEqual([
      { id: '0', name: 'Europe', value: 'eu', isSelected: false, sublist: '72', sequence: 1 },
      { id: '0', name: 'Asia', value: 'as', isSelected: true, sublist: '', sequence: 2 },
    ]);
  });

  it('create() throws if name is empty', async () => {
    await expect(resource.create({ name: '' })).rejects.toThrow('name is required');
  });

  it('create() defaults isForcedLanguage and isDefaultLanguage to false', async () => {
    let postBody: Record<string, unknown> = {};
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; body?: unknown }) => {
      if (opts.method === 'POST') {
        postBody = opts.body as Record<string, unknown>;
        return { id: 77, name: 'Test', language: 'en', items: [] };
      }
      throw new Error('Unexpected');
    });

    await resource.create({ name: 'Test' });

    expect(postBody.isForcedLanguage).toBe(false);
    expect(postBody.isDefaultLanguage).toBe(false);
  });

  it('create() throws if both isForcedLanguage and isDefaultLanguage are true', async () => {
    await expect(resource.create({ name: 'Test', isForcedLanguage: true, isDefaultLanguage: true }))
      .rejects.toThrow('cannot both be true');
  });

  it('List.save() throws if both isForcedLanguage and isDefaultLanguage are true', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      id: 71, name: 'Test', language: 'en', items: [],
    });

    const list = await resource.get(71);
    list.isForcedLanguage = true;
    list.isDefaultLanguage = true;
    await expect(list.save()).rejects.toThrow('cannot both be true');
  });

  it('delete() sends DELETE /list/{id}', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce(undefined);
    await resource.delete(76);
    expect(http.request).toHaveBeenCalledWith({ method: 'DELETE', path: '/list/76?override=false' });
  });

  describe('name validation guard', () => {
    function setupGet() {
      const calls: Array<{ method: string; path: string }> = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        calls.push(opts);
        if (opts.method === 'GET') return {
          id: 71, name: 'Old Name', description: 'Old', language: 'en',
          isForcedLanguage: false, isDefaultLanguage: false, items: [],
        };
        if (opts.method === 'PUT') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });
      return calls;
    }

    it('update(id, { name: "" }) rejects and sends no PUT', async () => {
      const calls = setupGet();
      await expect(resource.update(71, { name: '' })).rejects.toThrow('List name is required');
      expect(calls.find((c) => c.method === 'PUT')).toBeUndefined();
    });

    it('get() then name = "" then save() rejects and sends no PUT', async () => {
      const calls = setupGet();
      const list = await resource.get(71);
      list.name = '   ';
      await expect(list.save()).rejects.toThrow('List name is required');
      expect(calls.find((c) => c.method === 'PUT')).toBeUndefined();
    });
  });
});
