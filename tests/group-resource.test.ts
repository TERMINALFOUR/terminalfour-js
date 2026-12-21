import { describe, it, expect, vi, beforeEach } from 'vitest';
import { GroupResource } from '../src/resources/group-resource.js';
import { HttpClient } from '../src/http-client.js';

function mockHttpClient() {
  return { request: vi.fn() } as unknown as HttpClient;
}

describe('GroupResource', () => {
  let http: HttpClient;
  let resource: GroupResource;

  beforeEach(() => {
    http = mockHttpClient();
    resource = new GroupResource(http);
  });

  it('list() returns flat groups with children and parentIds', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      groupAllowed: [
        { id: 1, name: 'Parent', description: 'Top group', membersCount: 3, enabled: true, ldap: false, children: [2], groupChildren: [] },
        { id: 2, name: 'Child', description: '', membersCount: 1, enabled: true, ldap: false, children: [], groupChildren: [] },
      ],
    });

    const groups = await resource.list();

    expect(groups).toHaveLength(2);
    expect(groups[0]).toEqual({
      id: 1, name: 'Parent', description: 'Top group', membersCount: 3, enabled: true, children: [2], parentIds: [],
    });
    expect(groups[1]).toEqual({
      id: 2, name: 'Child', description: '', membersCount: 1, enabled: true, children: [], parentIds: [1],
    });
  });

  it('list() deduplicates groups by ID', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      groupAllowed: [
        { id: 1, name: 'Parent', description: '', membersCount: 1, enabled: true, ldap: false, children: [2], groupChildren: [] },
        { id: 2, name: 'Child', description: '', membersCount: 1, enabled: true, ldap: false, children: [], groupChildren: [] },
        { id: 2, name: 'Child', description: '', membersCount: 1, enabled: true, ldap: false, children: [], groupChildren: [] },
      ],
    });

    const groups = await resource.list();
    expect(groups).toHaveLength(2);
  });

  it('list() handles multiple parents', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      groupAllowed: [
        { id: 1, name: 'A', description: '', membersCount: 1, enabled: true, ldap: false, children: [3], groupChildren: [] },
        { id: 2, name: 'B', description: '', membersCount: 1, enabled: true, ldap: false, children: [3], groupChildren: [] },
        { id: 3, name: 'Shared Child', description: '', membersCount: 1, enabled: true, ldap: false, children: [], groupChildren: [] },
      ],
    });

    const groups = await resource.list();
    const child = groups.find(g => g.id === 3);
    expect(child?.parentIds).toEqual([1, 2]);
  });

  it('list() calls GET /groupSearch', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ groupAllowed: [] });
    await resource.list();
    expect(http.request).toHaveBeenCalledWith({ method: 'GET', path: '/groupSearch' });
  });

  it('get() returns a Group with members', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      id: 1, name: 'Sample Site', description: 'Default group', membersCount: 2, enabled: true, ldap: false,
      emailAddress: 'group@example.com', children: [], groupChildren: [],
      members: [
        { id: 30, username: 'admin', firstName: 'Admin', lastName: 'User', authLevel: 0, emailAddress: 'admin@example.com' },
        { id: 66, username: 'editor', firstName: 'Editor', lastName: 'Person', authLevel: 2, emailAddress: 'editor@example.com' },
      ],
    });

    const group = await resource.get(1);

    expect(group.id).toBe(1);
    expect(group.name).toBe('Sample Site');
    expect(group.description).toBe('Default group');
    expect(group.enabled).toBe(true);
    expect(group.emailAddress).toBe('group@example.com');
    expect(group.members).toHaveLength(2);
    expect(group.members[0]).toEqual({
      id: 30, username: 'admin', firstName: 'Admin', lastName: 'User', emailAddress: 'admin@example.com', userLevel: 'admin',
    });
    expect(group.members[1].userLevel).toBe('contributor');
  });

  it('get() calls GET /group/{id}', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      id: 1, name: 'Test', membersCount: 0, enabled: true, ldap: false, children: [], groupChildren: [], members: [],
    });
    await resource.get(1);
    expect(http.request).toHaveBeenCalledWith({ method: 'GET', path: '/group/1' });
  });

  it('Group.save() sends PUT with updated properties', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string }) => {
      if (opts.method === 'GET') return {
        id: 1, name: 'Old', description: '', membersCount: 1, enabled: true, ldap: false,
        children: [], groupChildren: [], defaultPreviewChannel: 0,
        members: [{ id: 30, username: 'admin', firstName: 'A', lastName: 'B', authLevel: 0, emailAddress: 'a@b.com' }],
      };
      if (opts.method === 'PUT') return undefined;
      throw new Error('Unexpected');
    });

    const group = await resource.get(1);
    group.name = 'Renamed';
    group.description = 'Updated';
    await group.save();

    const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
    );
    expect(putCall).toBeDefined();
    const body = putCall![0] as { body: Record<string, unknown> };
    expect(body.body.name).toBe('Renamed');
    expect(body.body.description).toBe('Updated');
  });

  it('Group.addMember() resolves user and includes in save', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.method === 'GET' && opts.path === '/group/1') return {
        id: 1, name: 'Test', membersCount: 1, enabled: true, ldap: false,
        children: [], groupChildren: [], defaultPreviewChannel: 0,
        members: [{ id: 30, username: 'admin', firstName: 'Admin', lastName: 'User', authLevel: 0, emailAddress: 'a@b.com' }],
      };
      if (opts.method === 'GET' && opts.path === '/user/61') return {
        id: 61, username: 'editor', firstName: 'Editor', lastName: 'Person', userLevel: 1, emailAddress: 'e@b.com',
      };
      if (opts.method === 'PUT') return undefined;
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });

    const group = await resource.get(1);
    group.addMembers([61]);
    await group.save();

    const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
    );
    const members = (putCall![0] as { body: { members: Array<{ id: number; authLevel: number }> } }).body.members;
    expect(members).toHaveLength(2);
    expect(members.find((m) => m.id === 61)?.authLevel).toBe(1);
  });

  it('Group.addMembers() updates the public members array after save', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.method === 'GET' && opts.path === '/group/1') return {
        id: 1, name: 'Test', membersCount: 1, enabled: true, ldap: false,
        children: [], groupChildren: [], defaultPreviewChannel: 0,
        members: [{ id: 30, username: 'admin', firstName: 'Admin', lastName: 'User', authLevel: 0, emailAddress: 'a@b.com' }],
      };
      if (opts.method === 'GET' && opts.path === '/user/61') return {
        id: 61, username: 'editor', firstName: 'Editor', lastName: 'Person', userLevel: 1, emailAddress: 'e@b.com',
      };
      if (opts.method === 'PUT') return undefined;
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });

    const group = await resource.get(1);
    expect(group.members).toHaveLength(1);

    group.addMembers([61]);
    await group.save();

    expect(group.members).toHaveLength(2);
    expect(group.members.find(m => m.id === 61)).toBeDefined();
    expect(group.members.find(m => m.id === 61)!.username).toBe('editor');
    expect(group.members.find(m => m.id === 61)!.userLevel).toBe('moderator');
  });

  it('Group.removeMembers() updates the public members array after save', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string }) => {
      if (opts.method === 'GET') return {
        id: 1, name: 'Test', membersCount: 2, enabled: true, ldap: false,
        children: [], groupChildren: [], defaultPreviewChannel: 0,
        members: [
          { id: 30, username: 'admin', firstName: 'A', lastName: 'B', authLevel: 0, emailAddress: 'a@b.com' },
          { id: 66, username: 'editor', firstName: 'C', lastName: 'D', authLevel: 2, emailAddress: 'c@d.com' },
        ],
      };
      if (opts.method === 'PUT') return undefined;
      throw new Error('Unexpected');
    });

    const group = await resource.get(1);
    expect(group.members).toHaveLength(2);

    group.removeMembers([66]);
    await group.save();

    expect(group.members).toHaveLength(1);
    expect(group.members[0].id).toBe(30);
  });

  it('Group.removeMember() excludes member from save', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string }) => {
      if (opts.method === 'GET') return {
        id: 1, name: 'Test', membersCount: 2, enabled: true, ldap: false,
        children: [], groupChildren: [], defaultPreviewChannel: 0,
        members: [
          { id: 30, username: 'admin', firstName: 'A', lastName: 'B', authLevel: 0, emailAddress: 'a@b.com' },
          { id: 66, username: 'editor', firstName: 'C', lastName: 'D', authLevel: 2, emailAddress: 'c@d.com' },
        ],
      };
      if (opts.method === 'PUT') return undefined;
      throw new Error('Unexpected');
    });

    const group = await resource.get(1);
    group.removeMembers([66]);
    await group.save();

    const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
    );
    const members = (putCall![0] as { body: { members: Array<{ id: number }> } }).body.members;
    expect(members).toHaveLength(1);
    expect(members[0].id).toBe(30);
  });

  it('update() immutably updates a group', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string }) => {
      if (opts.method === 'GET') return {
        id: 1, name: 'Old', description: '', membersCount: 1, enabled: true, ldap: false,
        children: [], groupChildren: [], defaultPreviewChannel: 0,
        members: [{ id: 30, username: 'admin', firstName: 'A', lastName: 'B', authLevel: 0, emailAddress: 'a@b.com' }],
      };
      if (opts.method === 'PUT') return undefined;
      throw new Error('Unexpected');
    });

    const group = await resource.update(1, { name: 'Updated', enabled: false });
    expect(group.name).toBe('Updated');
    expect(group.enabled).toBe(false);
  });

  describe('update() with members', () => {
    const GROUP_ID = 1;
    const EXISTING_MEMBER = { id: 30, username: 'admin', firstName: 'Admin', lastName: 'User', authLevel: 0, emailAddress: 'a@b.com' };
    const SECOND_MEMBER = { id: 31, username: 'second', firstName: 'Second', lastName: 'User', authLevel: 2, emailAddress: 's@b.com' };
    const NEW_USER = { id: 61, username: 'editor', firstName: 'Editor', lastName: 'Person', userLevel: 2, emailAddress: 'e@b.com' };
    const requestMock = () => http.request as ReturnType<typeof vi.fn>;
    const putCalls = () => requestMock().mock.calls.filter(([opts]) => opts.method === 'PUT');
    const putBody = () => putCalls()[0][0].body;

    beforeEach(() => {
      requestMock().mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET' && opts.path === `/group/${GROUP_ID}`) return {
          id: GROUP_ID, name: 'Test', membersCount: 2, enabled: true, ldap: false,
          children: [], groupChildren: [], defaultPreviewChannel: 0,
          members: [EXISTING_MEMBER, SECOND_MEMBER],
        };
        if (opts.method === 'GET' && opts.path === `/user/${NEW_USER.id}`) return NEW_USER;
        if (opts.method === 'GET') throw new Error('User not found');
        return undefined;
      });
    });

    async function mutableBody(change: (group: Awaited<ReturnType<typeof resource.get>>) => void) {
      const group = await resource.get(GROUP_ID);
      change(group);
      await group.save();
      const body = putBody();
      requestMock().mockClear();
      return body;
    }

    it.each([
      ['description', 'Editors for the news site'],
      ['emailAddress', 'news-editors@example.com'],
    ] as const)('sends %s in the PUT body', async (field, value) => {
      await resource.update(GROUP_ID, { [field]: value });
      expect(putBody()[field]).toBe(value);
    });

    it('get() reports a member with an unmapped authLevel as unknown', async () => {
      const UNKNOWN_AUTH_LEVEL = 7;
      requestMock().mockImplementation(async () => ({
        id: GROUP_ID, name: 'Test', membersCount: 1, enabled: true, ldap: false,
        children: [], groupChildren: [], defaultPreviewChannel: 0,
        members: [{ ...EXISTING_MEMBER, authLevel: UNKNOWN_AUTH_LEVEL }],
      }));
      const group = await resource.get(GROUP_ID);
      expect(group.members[0].userLevel).toBe(`unknown (${UNKNOWN_AUTH_LEVEL})`);
    });

    it('keeps the stored description and emailAddress when they are not passed', async () => {
      requestMock().mockImplementation(async (opts: { method: string; path: string }) => {
        if (opts.method === 'GET') return {
          id: GROUP_ID, name: 'Test', description: 'Stored description', emailAddress: 'stored@example.com',
          membersCount: 1, enabled: true, ldap: false, children: [], groupChildren: [], defaultPreviewChannel: 0,
          members: [EXISTING_MEMBER],
        };
        return undefined;
      });
      await resource.update(GROUP_ID, { name: 'Renamed' });
      expect(putBody()).toMatchObject({ name: 'Renamed', description: 'Stored description', emailAddress: 'stored@example.com' });
    });

    it('addMembers sends the same body as addMembers() followed by save()', async () => {
      const expected = await mutableBody((group) => group.addMembers([NEW_USER.id]));
      await resource.update(GROUP_ID, { addMembers: [NEW_USER.id] });
      expect(putBody()).toEqual(expected);
    });

    it('removeMembers sends the same body as removeMembers() followed by save()', async () => {
      const expected = await mutableBody((group) => group.removeMembers([SECOND_MEMBER.id]));
      await resource.update(GROUP_ID, { removeMembers: [SECOND_MEMBER.id] });
      expect(putBody()).toEqual(expected);
    });

    it('applies removals and additions together with property changes in one PUT', async () => {
      await resource.update(GROUP_ID, { name: 'Renamed', addMembers: [NEW_USER.id], removeMembers: [SECOND_MEMBER.id] });
      expect(putCalls()).toHaveLength(1);
      expect(putBody().name).toBe('Renamed');
      expect(putBody().members.map((m: { id: number }) => m.id)).toEqual([EXISTING_MEMBER.id, NEW_USER.id]);
    });

    it('removing and re-adding a current member keeps a single entry', async () => {
      await resource.update(GROUP_ID, { removeMembers: [SECOND_MEMBER.id], addMembers: [SECOND_MEMBER.id] });
      expect(putBody().members.map((m: { id: number }) => m.id)).toEqual([EXISTING_MEMBER.id, SECOND_MEMBER.id]);
    });

    it('Group.removeMembers() then addMembers() for a current member does not duplicate it', async () => {
      const group = await resource.get(GROUP_ID);
      group.removeMembers([SECOND_MEMBER.id]);
      group.addMembers([SECOND_MEMBER.id]);
      await group.save();
      expect(putBody().members.map((m: { id: number }) => m.id)).toEqual([EXISTING_MEMBER.id, SECOND_MEMBER.id]);
    });

    it('throws for an unknown user in addMembers without writing', async () => {
      await expect(resource.update(GROUP_ID, { addMembers: [999] })).rejects.toThrow('User not found');
      expect(putCalls()).toHaveLength(0);
    });

    it('throws when removeMembers would leave the group empty, without writing', async () => {
      await expect(resource.update(GROUP_ID, { removeMembers: [EXISTING_MEMBER.id, SECOND_MEMBER.id] })).rejects.toThrow('at least one member');
      expect(putCalls()).toHaveLength(0);
    });

    it('rejects non-numeric member ids before any request', async () => {
      await expect(resource.update(GROUP_ID, { addMembers: ['x'] as never })).rejects.toThrow('addMembers');
      expect(requestMock()).not.toHaveBeenCalled();
    });

    it('rejects an unsupported key', async () => {
      await expect(resource.update(GROUP_ID, { members: [] } as never)).rejects.toThrow('members');
      expect(requestMock()).not.toHaveBeenCalled();
    });
  });

  describe('create()', () => {
    const PLACEHOLDER_ID = 0;
    const REAL_ID = 42;
    const GROUP_NAME = 'New Group';
    const ADMIN_LEVEL = 0;
    const ADMIN_USER = { id: 38, username: 'admin', firstName: 'Admin', lastName: 'Admin', userLevel: ADMIN_LEVEL, emailAddress: 'a@b.com' };
    const ADMIN_MEMBER = { id: 38, username: 'admin', firstName: 'Admin', lastName: 'Admin', authLevel: ADMIN_LEVEL, emailAddress: 'a@b.com' };

    function rawGroup(id: number) {
      return {
        id, name: GROUP_NAME, description: 'Desc', membersCount: 1, enabled: true, ldap: false,
        children: [], groupChildren: [], emailAddress: 'g@b.com', members: [ADMIN_MEMBER],
      };
    }

    function mockCreateFlow(listedGroups: Array<{ id: number; name: string }>) {
      const calls: Array<{ method: string; path: string; body?: unknown }> = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: unknown }) => {
        calls.push(opts);
        if (opts.path === '/user/38') return ADMIN_USER;
        if (opts.method === 'POST' && opts.path === '/group') return rawGroup(PLACEHOLDER_ID);
        if (opts.method === 'GET' && opts.path === '/groupSearch') {
          return { groupAllowed: listedGroups.map((g) => ({ ...rawGroup(g.id), name: g.name })) };
        }
        if (opts.method === 'GET' && opts.path === `/group/${REAL_ID}`) return rawGroup(REAL_ID);
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });
      return calls;
    }

    it('returns the group with the real id looked up by name', async () => {
      const calls = mockCreateFlow([{ id: 7, name: 'Other' }, { id: REAL_ID, name: GROUP_NAME }]);

      const group = await resource.create({ name: GROUP_NAME, description: 'Desc', emailAddress: 'g@b.com', members: [38] });

      expect(group.id).toBe(REAL_ID);
      expect(group.members).toHaveLength(1);
      expect(calls.some((c) => c.method === 'GET' && c.path === `/group/${REAL_ID}`)).toBe(true);
    });

    it('sends the resolved members in the POST body', async () => {
      const calls = mockCreateFlow([{ id: REAL_ID, name: GROUP_NAME }]);

      await resource.create({ name: GROUP_NAME, members: [38] });

      const post = calls.find((c) => c.method === 'POST' && c.path === '/group');
      expect((post?.body as { members: Array<{ id: number; authLevel: number }> }).members[0]).toMatchObject({ id: 38, authLevel: ADMIN_LEVEL });
    });

    it('throws when the created group cannot be found in the list', async () => {
      mockCreateFlow([{ id: 7, name: 'Other' }]);

      await expect(resource.create({ name: GROUP_NAME, members: [38] }))
        .rejects.toThrow(`Group "${GROUP_NAME}" was created but could not be found`);
    });
  });

  it('create() throws if no members', async () => {
    await expect(resource.create({ name: 'Test', members: [] })).rejects.toThrow('at least one member');
  });

  it('create() throws if no name', async () => {
    await expect(resource.create({ name: '', members: [1] })).rejects.toThrow('name is required');
  });

  it('Group.save() throws if all members removed', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      id: 1, name: 'Test', membersCount: 1, enabled: true, ldap: false,
      children: [], groupChildren: [], defaultPreviewChannel: 0,
      members: [{ id: 30, username: 'admin', firstName: 'A', lastName: 'B', authLevel: 0, emailAddress: 'a@b.com' }],
    });

    const group = await resource.get(1);
    group.removeMembers([30]);
    await expect(group.save()).rejects.toThrow('at least one member');
  });

  it('delete() sends DELETE /group/{id}', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce(undefined);
    await resource.delete(42);
    expect(http.request).toHaveBeenCalledWith({ method: 'DELETE', path: '/group/42' });
  });

  describe('name validation guard', () => {
    function setupGet() {
      const calls: Array<{ method: string; path: string }> = [];
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
        calls.push(opts);
        if (opts.method === 'GET') return {
          id: 1, name: 'Old', description: '', membersCount: 1, enabled: true, ldap: false,
          children: [], groupChildren: [], defaultPreviewChannel: 0,
          members: [{ id: 30, username: 'admin', firstName: 'A', lastName: 'B', authLevel: 0, emailAddress: 'a@b.com' }],
        };
        if (opts.method === 'PUT') return undefined;
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });
      return calls;
    }

    it('update(id, { name: "" }) rejects and sends no PUT', async () => {
      const calls = setupGet();
      await expect(resource.update(1, { name: '' })).rejects.toThrow('Group name is required');
      expect(calls.find((c) => c.method === 'PUT')).toBeUndefined();
    });

    it('get() then name = "" then save() rejects and sends no PUT', async () => {
      const calls = setupGet();
      const group = await resource.get(1);
      group.name = '   ';
      await expect(group.save()).rejects.toThrow('Group name is required');
      expect(calls.find((c) => c.method === 'PUT')).toBeUndefined();
    });
  });
});
