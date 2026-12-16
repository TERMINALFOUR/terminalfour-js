import { describe, it, expect, vi, beforeEach } from 'vitest';
import { UserResource } from '../src/resources/user-resource.js';
import { HttpClient } from '../src/http-client.js';
import { T4ApiError } from '../src/errors.js';
import { RequestMock, rejectionOf } from './helpers.js';

function mockHttpClient() {
  return { request: vi.fn() } as unknown as HttpClient;
}

describe('UserResource', () => {
  let http: HttpClient;
  let resource: UserResource;

  beforeEach(() => {
    http = mockHttpClient();
    resource = new UserResource(http);
  });

  it('list() returns all users with friendly userLevel', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      userList: [
        { id: 38, username: 'admin', firstName: 'Admin', lastName: 'Admin', authLevel: 0, emailAddress: 'a@b.com', enabled: true, accountLocked: false },
        { id: 61, username: 'editor', firstName: 'Ed', lastName: 'Itor', authLevel: 1, emailAddress: 'e@b.com', enabled: true, accountLocked: false },
      ],
    });

    const users = await resource.list();

    expect(users).toHaveLength(2);
    expect(users[0].userLevel).toBe('admin');
    expect(users[1].userLevel).toBe('moderator');
  });

  it('list() calls GET /userSearch with authLevel=100 for all users', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ userList: [] });
    await resource.list();
    expect(http.request).toHaveBeenCalledWith({ method: 'GET', path: '/userSearch?authLevel=100&allUsers=true' });
  });

  it('list() filters by userLevel', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ userList: [] });
    await resource.list({ userLevel: 'admin' });
    expect(http.request).toHaveBeenCalledWith({ method: 'GET', path: '/userSearch?authLevel=0&allUsers=true' });
  });

  it('list() throws for unknown userLevel', async () => {
    await expect(resource.list({ userLevel: 'superadmin' })).rejects.toThrow('Unknown user level');
  });

  it('get() returns a User with groups and friendly userLevel', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      id: 30, username: 'j.smith', firstName: 'Jane', lastName: 'Smith',
      emailAddress: 'jane@example.com', userLevel: 0, defaultLanguage: 'en', enabled: true,
      groupUser: [{ id: 1, name: 'Sample Site', membersCount: 0 }],
    });

    const user = await resource.get(30);

    expect(user.id).toBe(30);
    expect(user.username).toBe('j.smith');
    expect(user.userLevel).toBe('admin');
    expect(user.defaultLanguage).toBe('en');
    expect(user.enabled).toBe(true);
    expect(user.groups).toEqual([{ id: 1, name: 'Sample Site' }]);
  });

  it('get() calls GET /user/{id}', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      id: 30, username: 'test', firstName: 'T', lastName: 'U',
      emailAddress: 't@u.com', userLevel: 2, enabled: true, groupUser: [],
    });
    await resource.get(30);
    expect(http.request).toHaveBeenCalledWith({ method: 'GET', path: '/user/30' });
  });

  describe('authMethods', () => {
    it('get() parses authenticationMappingList into friendly authMethods', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        id: 30, username: 'test', firstName: 'T', lastName: 'U',
        emailAddress: 't@u.com', userLevel: 0, enabled: true, groupUser: [],
        authenticationMappingList: [
          { id: 1, enabled: true },
          { id: 2, identifier: 'ldap-id', enabled: true },
          { id: 4, identifier: 'saml-id', enabled: true },
          { id: 5, identifier: 'cas-id', enabled: true },
          { id: 6, enabled: true },
        ],
      });

      const user = await resource.get(30);

      expect(user.authMethods.local).toBe(true);
      expect(user.authMethods.ldap).toEqual({ enabled: true, identifier: 'ldap-id' });
      expect(user.authMethods.saml).toEqual({ enabled: true, identifier: 'saml-id' });
      expect(user.authMethods.cas).toEqual({ enabled: true, identifier: 'cas-id' });
      expect(user.authMethods.remoteuser).toBe(true);
    });

    it('get() handles disabled auth methods', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        id: 30, username: 'test', firstName: 'T', lastName: 'U',
        emailAddress: 't@u.com', userLevel: 0, enabled: true, groupUser: [],
        authenticationMappingList: [
          { id: 1, enabled: false },
          { id: 2, enabled: false },
        ],
      });

      const user = await resource.get(30);

      expect(user.authMethods.local).toBe(false);
      expect(user.authMethods.ldap).toBe(false);
    });

    it('get() returns empty authMethods when no authenticationMappingList', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        id: 30, username: 'test', firstName: 'T', lastName: 'U',
        emailAddress: 't@u.com', userLevel: 0, enabled: true, groupUser: [],
      });

      const user = await resource.get(30);
      expect(user.authMethods).toEqual({});
    });

    it('save() syncs authMethods back to authenticationMappingList', async () => {
      let putBody: unknown = null;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; body?: unknown }) => {
        if (opts.method === 'GET') return {
          id: 30, username: 'test', firstName: 'T', lastName: 'U',
          emailAddress: 't@u.com', userLevel: 0, enabled: true, groupUser: [],
          authenticationMappingList: [{ id: 1, enabled: true }],
        };
        if (opts.method === 'PUT') { putBody = opts.body; return undefined; }
        throw new Error('Unexpected');
      });

      const user = await resource.get(30);
      user.authMethods.ldap = { enabled: true, identifier: 'new-ldap-id' };
      await user.save();

      const body = putBody as { authenticationMappingList: Array<{ id: string; identifier?: string }> };
      expect(body.authenticationMappingList).toContainEqual({ id: '1' });
      expect(body.authenticationMappingList).toContainEqual({ id: '2', identifier: 'new-ldap-id' });
    });

    it('create() defaults to local auth when no authMethods provided', async () => {
      let postBody: unknown = null;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: unknown }) => {
        if (opts.method === 'POST' && opts.path === '/user') { postBody = opts.body; return { id: 0 }; }
        if (opts.path.startsWith('/userSearch')) return {
          userList: [{ id: 68, username: 'new.user', firstName: 'N', lastName: 'U', authLevel: 2, emailAddress: 'n@b.com', enabled: true, accountLocked: false }],
        };
        if (opts.method === 'GET' && opts.path === '/user/68') return {
          id: 68, username: 'new.user', firstName: 'N', lastName: 'U',
          emailAddress: 'n@b.com', userLevel: 2, enabled: true, groupUser: [],
        };
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await resource.create({
        username: 'new.user', firstName: 'N', lastName: 'U',
        emailAddress: 'n@b.com', password: 'pass123',
      });

      const body = postBody as { authenticationMappingList: Array<{ id: string }> };
      expect(body.authenticationMappingList).toEqual([{ id: '1' }]);
    });

    it('create() sends custom authMethods when provided', async () => {
      let postBody: unknown = null;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string; body?: unknown }) => {
        if (opts.method === 'POST' && opts.path === '/user') { postBody = opts.body; return { id: 0 }; }
        if (opts.path.startsWith('/userSearch')) return {
          userList: [{ id: 68, username: 'new.user', firstName: 'N', lastName: 'U', authLevel: 2, emailAddress: 'n@b.com', enabled: true, accountLocked: false }],
        };
        if (opts.method === 'GET' && opts.path === '/user/68') return {
          id: 68, username: 'new.user', firstName: 'N', lastName: 'U',
          emailAddress: 'n@b.com', userLevel: 2, enabled: true, groupUser: [],
        };
        throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      });

      await resource.create({
        username: 'new.user', firstName: 'N', lastName: 'U',
        emailAddress: 'n@b.com', password: 'pass123',
        authMethods: {
          local: true,
          ldap: { enabled: true, identifier: 'ldap-user' },
          saml: { enabled: true, identifier: 'saml-user' },
          remoteuser: true,
        },
      });

      const body = postBody as { authenticationMappingList: Array<{ id: string; identifier?: string }> };
      expect(body.authenticationMappingList).toContainEqual({ id: '1' });
      expect(body.authenticationMappingList).toContainEqual({ id: '2', identifier: 'ldap-user' });
      expect(body.authenticationMappingList).toContainEqual({ id: '4', identifier: 'saml-user' });
      expect(body.authenticationMappingList).toContainEqual({ id: '6' });
    });

    it('update() accepts authMethods in immutable pattern', async () => {
      let putBody: unknown = null;
      (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; body?: unknown }) => {
        if (opts.method === 'GET') return {
          id: 30, username: 'test', firstName: 'T', lastName: 'U',
          emailAddress: 't@u.com', userLevel: 0, enabled: true, groupUser: [],
          authenticationMappingList: [{ id: 1, enabled: true }],
        };
        if (opts.method === 'PUT') { putBody = opts.body; return undefined; }
        throw new Error('Unexpected');
      });

      await resource.update(30, {
        authMethods: { saml: { enabled: true, identifier: 'new-saml' } },
      });

      const body = putBody as { authenticationMappingList: Array<{ id: string; identifier?: string }> };
      expect(body.authenticationMappingList).toContainEqual({ id: '4', identifier: 'new-saml' });
    });
  });

  it('User.save() sends PUT with updated properties', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string }) => {
      if (opts.method === 'GET') return {
        id: 30, username: 'old', firstName: 'Old', lastName: 'Name',
        emailAddress: 'old@b.com', userLevel: 0, enabled: true, groupUser: [],
      };
      if (opts.method === 'PUT') return undefined;
      throw new Error('Unexpected');
    });

    const user = await resource.get(30);
    user.firstName = 'New';
    user.userLevel = 'moderator';
    await user.save();

    const putCall = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => (c[0] as { method: string }).method === 'PUT',
    );
    expect(putCall).toBeDefined();
    const body = putCall![0] as { body: Record<string, unknown> };
    expect(body.body.firstName).toBe('New');
    expect(body.body.userLevel).toBe('1');
    expect(body.body.password).toBe('');
  });

  it('update() immutably updates a user', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string }) => {
      if (opts.method === 'GET') return {
        id: 30, username: 'old', firstName: 'Old', lastName: 'Name',
        emailAddress: 'old@b.com', userLevel: 0, enabled: true, groupUser: [],
      };
      if (opts.method === 'PUT') return undefined;
      throw new Error('Unexpected');
    });

    const user = await resource.update(30, { firstName: 'Updated', enabled: false });
    expect(user.firstName).toBe('Updated');
    expect(user.enabled).toBe(false);
  });

  it('create() sends POST and returns a User with real ID', async () => {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.method === 'POST' && opts.path === '/user') return {
        id: 0, username: 'new.user', firstName: 'New', lastName: 'User',
        emailAddress: 'new@b.com', userLevel: 2, enabled: true,
      };
      if (opts.path.startsWith('/userSearch')) return {
        userList: [{ id: 68, username: 'new.user', firstName: 'New', lastName: 'User', authLevel: 2, emailAddress: 'new@b.com', enabled: true, accountLocked: false }],
      };
      if (opts.method === 'GET' && opts.path === '/user/68') return {
        id: 68, username: 'new.user', firstName: 'New', lastName: 'User',
        emailAddress: 'new@b.com', userLevel: 2, enabled: true, groupUser: [],
      };
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });

    const user = await resource.create({
      username: 'new.user',
      firstName: 'New',
      lastName: 'User',
      emailAddress: 'new@b.com',
      password: 'pass123',
    });

    expect(user.id).toBe(68);
    expect(user.username).toBe('new.user');
    expect(user.userLevel).toBe('contributor');
  });

  it('create() throws if username is empty', async () => {
    await expect(resource.create({ username: '', firstName: 'A', lastName: 'B', emailAddress: 'a@b.com', password: 'x' }))
      .rejects.toThrow('Username is required');
  });

  it('create() throws if password is empty', async () => {
    await expect(resource.create({ username: 'test', firstName: 'A', lastName: 'B', emailAddress: 'a@b.com', password: '' }))
      .rejects.toThrow('Password is required');
  });

  describe('lastLogin', () => {
    it('list() returns lastLogin as Date when lastLoginDate is present', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        userList: [
          { id: 38, username: 'admin', firstName: 'Admin', lastName: 'Admin', authLevel: 0, emailAddress: 'a@b.com', enabled: true, accountLocked: false, lastLoginDate: 1780499336000 },
        ],
      });

      const users = await resource.list();
      expect(users[0].lastLogin).toEqual(new Date(1780499336000));
    });

    it('list() returns lastLogin as null when lastLoginDate is absent', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        userList: [
          { id: 47, username: 'newguy', firstName: 'New', lastName: 'Guy', authLevel: 2, emailAddress: 'n@b.com', enabled: true, accountLocked: false },
        ],
      });

      const users = await resource.list();
      expect(users[0].lastLogin).toBeNull();
    });

    it('get() returns lastLogin as Date when lastLoginDate is present', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        id: 38, username: 'admin', firstName: 'Admin', lastName: 'Admin',
        emailAddress: 'a@b.com', userLevel: 0, enabled: true, groupUser: [],
        lastLoginDate: 1584027669000,
      });

      const user = await resource.get(38);
      expect(user.lastLogin).toEqual(new Date(1584027669000));
    });

    it('get() returns lastLogin as null when lastLoginDate is absent', async () => {
      (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        id: 47, username: 'newguy', firstName: 'New', lastName: 'Guy',
        emailAddress: 'n@b.com', userLevel: 2, enabled: true, groupUser: [],
      });

      const user = await resource.get(47);
      expect(user.lastLogin).toBeNull();
    });
  });
});

describe('UserResource custom fields', () => {
  const USER_ID = 73;
  const CONTENT_TYPE_ID = 5;
  const NO_CUSTOM_FIELDS_ERROR = 'No user custom fields are configured on this Terminalfour instance';
  const baseUser = {
    id: USER_ID, username: 'j.smith', firstName: 'Jane', lastName: 'Smith',
    emailAddress: 'jane@example.com', userLevel: 2, defaultLanguage: 'en', enabled: true, groupUser: [],
  };
  const userWithCustomFields = {
    ...baseUser,
    userExtensibleObjectDto: {
      contentTypeID: CONTENT_TYPE_ID,
      elements: { 'Name#1:1': 'Jane', 'Department#2:1': 'Support', 'Location#3:1': 'Dublin' },
    },
  };
  const userWithOnlyName = {
    ...baseUser,
    userExtensibleObjectDto: { contentTypeID: CONTENT_TYPE_ID, elements: { 'Name#1:1': 'Jane' } },
  };
  const template = {
    contentTypeElements: [
      { name: 'Department', alias: 'Department' },
      { name: 'Location', alias: 'Office' },
    ],
  };
  let http: HttpClient;
  let resource: UserResource;
  let request: ReturnType<typeof vi.fn>;

  const writeCalls = () => request.mock.calls.filter(([call]) => call.method === 'PUT');

  beforeEach(() => {
    http = mockHttpClient();
    request = http.request as ReturnType<typeof vi.fn>;
    resource = new UserResource(http);
  });

  const mockConfiguredUser = () => {
    request.mockResolvedValueOnce(userWithCustomFields).mockResolvedValueOnce(template).mockResolvedValue(undefined);
  };

  it('get() leaves customFields null when none are configured', async () => {
    request.mockResolvedValueOnce(baseUser);
    const user = await resource.get(USER_ID);
    expect(user.customFields).toBeNull();
  });

  it('update() throws and sends no write when customFields are passed but none are configured', async () => {
    request.mockResolvedValueOnce(baseUser);
    await expect(resource.update(USER_ID, { customFields: { Department: 'Support' } })).rejects.toThrow(NO_CUSTOM_FIELDS_ERROR);
    expect(writeCalls()).toHaveLength(0);
  });

  it('update() without customFields still works when none are configured', async () => {
    request.mockResolvedValueOnce(baseUser).mockResolvedValueOnce(undefined);
    await resource.update(USER_ID, { firstName: 'Janet' });
    expect(writeCalls()).toHaveLength(1);
  });

  it('update() throws on an unknown custom field name and lists the valid names', async () => {
    mockConfiguredUser();
    const failure = resource.update(USER_ID, { customFields: { Departmnet: 'Support' } });
    await expect(failure).rejects.toThrow('Unknown user custom field "Departmnet". Valid fields are: Department, Office');
    expect(writeCalls()).toHaveLength(0);
  });

  it('save() throws on an unknown custom field name and lists the valid names', async () => {
    mockConfiguredUser();
    const user = await resource.get(USER_ID);
    user.customFields!['Departmnet'] = 'Support';
    await expect(user.save()).rejects.toThrow('Unknown user custom field "Departmnet". Valid fields are: Department, Office');
    expect(writeCalls()).toHaveLength(0);
  });

  it('save() throws when customFields are assigned but none are configured', async () => {
    request.mockResolvedValueOnce(baseUser);
    const user = await resource.get(USER_ID);
    user.customFields = { Department: 'Support' };
    await expect(user.save()).rejects.toThrow(NO_CUSTOM_FIELDS_ERROR);
    expect(writeCalls()).toHaveLength(0);
  });

  it('save() without custom field values still works when none are configured', async () => {
    request.mockResolvedValueOnce(baseUser).mockResolvedValueOnce(undefined);
    const user = await resource.get(USER_ID);
    user.customFields = {};
    await user.save();
    expect(writeCalls()).toHaveLength(1);
  });

  it('treats a user whose extensible object has only a Name element as having no custom fields', async () => {
    request.mockResolvedValueOnce(userWithOnlyName).mockResolvedValueOnce(template).mockResolvedValue(undefined);
    await expect(resource.update(USER_ID, { customFields: { Department: 'Support' } })).rejects.toThrow(NO_CUSTOM_FIELDS_ERROR);
    expect(writeCalls()).toHaveLength(0);
  });

  it('save() throws the no-custom-fields error, not an empty valid list, when only a Name element exists', async () => {
    request.mockResolvedValueOnce(userWithOnlyName).mockResolvedValueOnce(template);
    const user = await resource.get(USER_ID);
    user.customFields!['Departmnet'] = 'Support';
    await expect(user.save()).rejects.toThrow(NO_CUSTOM_FIELDS_ERROR);
  });

  it('update() stores a differently cased name under the configured friendly name', async () => {
    mockConfiguredUser();
    const user = await resource.update(USER_ID, { customFields: { office: 'Cork' } });
    expect(user.customFields).toEqual({ Department: 'Support', Office: 'Cork' });
  });

  it('update() saves valid custom field changes', async () => {
    mockConfiguredUser();
    await resource.update(USER_ID, { customFields: { Department: 'Sales', office: 'Cork' } });
    const [{ body }] = writeCalls()[0];
    expect(body.userExtensibleObjectDto.elements['Department#2:1']).toBe('Sales');
    expect(body.userExtensibleObjectDto.elements['Location#3:1']).toBe('Cork');
  });

  it('save() saves valid custom field changes made through the mutable pattern', async () => {
    mockConfiguredUser();
    const user = await resource.get(USER_ID);
    user.customFields!['Department'] = 'Sales';
    await user.save();
    const [{ body }] = writeCalls()[0];
    expect(body.userExtensibleObjectDto.elements['Department#2:1']).toBe('Sales');
  });
});

describe('UserResource field mapping and validation', () => {
  const USER_ID = 30;
  const UNKNOWN_AUTH_LEVEL = 7;
  const VALID_LEVELS = 'admin, power-user, moderator, contributor, visitor';
  const rawUser = {
    id: USER_ID, username: 'j.smith', firstName: 'Jane', lastName: 'Smith',
    emailAddress: 'jane@example.com', userLevel: 2, defaultLanguage: 'en', enabled: true, groupUser: [],
  };
  const validCreateData = {
    username: 'new.user', firstName: 'New', lastName: 'User', emailAddress: 'new@b.com', password: 'pass123',
  };
  let request: ReturnType<typeof vi.fn>;
  let resource: UserResource;

  const writeBodies = () => request.mock.calls
    .filter(([call]) => call.method === 'PUT')
    .map(([call]) => call.body as Record<string, unknown>);

  const mockUserForSave = (raw: Record<string, unknown>) => {
    request.mockResolvedValueOnce(raw).mockResolvedValue(undefined);
  };

  beforeEach(() => {
    const http = mockHttpClient();
    request = http.request as ReturnType<typeof vi.fn>;
    resource = new UserResource(http);
  });

  describe('delete()', () => {
    it('sends DELETE /user/{id}', async () => {
      request.mockResolvedValueOnce(undefined);
      await resource.delete(USER_ID);
      expect(request).toHaveBeenCalledWith({ method: 'DELETE', path: `/user/${USER_ID}` });
    });

    it('propagates an API failure', async () => {
      request.mockRejectedValueOnce(new Error('User not found'));
      await expect(resource.delete(USER_ID)).rejects.toThrow('User not found');
    });
  });

  describe('update() optional fields', () => {
    it.each([
      ['username', 'jane.s', 'username', 'jane.s'],
      ['firstName', 'Janet', 'firstName', 'Janet'],
      ['lastName', 'Smyth', 'lastName', 'Smyth'],
      ['emailAddress', 'janet@example.com', 'emailAddress', 'janet@example.com'],
      ['userLevel', 'power-user', 'userLevel', '40'],
      ['defaultLanguage', 'ga', 'defaultLanguage', 'ga'],
      ['enabled', false, 'enabled', false],
      ['password', 'n3w-secret', 'password', 'n3w-secret'],
    ] as const)('sends %s in the PUT body', async (option, value, bodyKey, expected) => {
      mockUserForSave(rawUser);
      await resource.update(USER_ID, { [option]: value });
      expect(writeBodies()[0][bodyKey]).toBe(expected);
    });

    it('keeps unchanged fields from the fetched user', async () => {
      mockUserForSave(rawUser);
      await resource.update(USER_ID, { firstName: 'Janet' });
      expect(writeBodies()[0]).toMatchObject({
        username: 'j.smith', lastName: 'Smith', emailAddress: 'jane@example.com',
        userLevel: '2', defaultLanguage: 'en', enabled: true, password: '',
      });
    });

    it('throws for an unknown userLevel and sends no write', async () => {
      request.mockResolvedValueOnce(rawUser);
      await expect(resource.update(USER_ID, { userLevel: 'superadmin' }))
        .rejects.toThrow(`Unknown user level "superadmin". Valid options: ${VALID_LEVELS}`);
      expect(writeBodies()).toHaveLength(0);
    });
  });

  describe('save() required fields', () => {
    it.each([
      ['username', 'Username is required'],
      ['firstName', 'First name is required'],
      ['lastName', 'Last name is required'],
      ['emailAddress', 'Email address is required'],
    ] as const)('throws when %s is blank and sends no write', async (field, message) => {
      request.mockResolvedValueOnce(rawUser);
      const user = await resource.get(USER_ID);
      user[field] = '   ';
      await expect(user.save()).rejects.toThrow(message);
      expect(writeBodies()).toHaveLength(0);
    });
  });

  describe('unknown auth levels from the server', () => {
    it('list() reports an unmapped authLevel as unknown', async () => {
      request.mockResolvedValueOnce({
        userList: [{ id: 5, username: 'odd', firstName: 'O', lastName: 'D', authLevel: UNKNOWN_AUTH_LEVEL, emailAddress: 'o@d.com', enabled: true, accountLocked: false }],
      });
      const [user] = await resource.list();
      expect(user.userLevel).toBe(`unknown (${UNKNOWN_AUTH_LEVEL})`);
    });

    it('save() refuses to write a user whose level is unmapped', async () => {
      request.mockResolvedValueOnce({ ...rawUser, userLevel: UNKNOWN_AUTH_LEVEL });
      const user = await resource.get(USER_ID);
      expect(user.userLevel).toBe(`unknown (${UNKNOWN_AUTH_LEVEL})`);
      await expect(user.save()).rejects.toThrow(`Unknown user level "unknown (${UNKNOWN_AUTH_LEVEL})". Valid options: ${VALID_LEVELS}`);
      expect(writeBodies()).toHaveLength(0);
    });
  });

  describe('get() defaults', () => {
    it('returns no groups and English when groupUser and defaultLanguage are absent', async () => {
      const { groupUser: _groups, defaultLanguage: _language, ...withoutOptional } = rawUser;
      request.mockResolvedValueOnce(withoutOptional);
      const user = await resource.get(USER_ID);
      expect(user.groups).toEqual([]);
      expect(user.defaultLanguage).toBe('en');
    });
  });

  describe('authMethods mapping', () => {
    it('get() ignores auth mapping entries with an unknown method id', async () => {
      request.mockResolvedValueOnce({ ...rawUser, authenticationMappingList: [{ id: 3, enabled: true }, { id: 1, enabled: true }] });
      const user = await resource.get(USER_ID);
      expect(user.authMethods).toEqual({ local: true });
    });

    it('get() treats missing enabled flags as false and missing identifiers as empty', async () => {
      request.mockResolvedValueOnce({
        ...rawUser,
        authenticationMappingList: [{ id: 1 }, { id: 2, identifier: 'ldap-id' }, { id: 4, enabled: true }],
      });
      const user = await resource.get(USER_ID);
      expect(user.authMethods).toEqual({
        local: false,
        ldap: { enabled: false, identifier: 'ldap-id' },
        saml: { enabled: true, identifier: '' },
      });
    });

    it('save() omits methods set to false or disabled, and sends no identifier when it is empty', async () => {
      mockUserForSave({ ...rawUser, authenticationMappingList: [{ id: 1, enabled: true }, { id: 2, identifier: 'ldap-id', enabled: true }] });
      const user = await resource.get(USER_ID);
      user.authMethods.local = false;
      user.authMethods.ldap = { enabled: false, identifier: 'ldap-id' };
      user.authMethods.cas = { enabled: true, identifier: '' };
      await user.save();
      expect(writeBodies()[0].authenticationMappingList).toEqual([{ id: '5' }]);
    });
  });

  describe('custom field template', () => {
    const CONTENT_TYPE_ID = 5;
    const userWithElements = (elements: Record<string, unknown>) => ({
      ...rawUser,
      userExtensibleObjectDto: { contentTypeID: CONTENT_TYPE_ID, elements },
    });

    it('falls back to raw element names when the template fetch fails', async () => {
      request.mockResolvedValueOnce(userWithElements({ 'Location#3:1': 'Dublin' })).mockRejectedValueOnce(new Error('Forbidden'));
      const user = await resource.get(USER_ID);
      expect(user.customFields).toEqual({ Location: 'Dublin' });
      expect(request).toHaveBeenCalledWith({ method: 'GET', path: `/contenttype/${CONTENT_TYPE_ID}` });
    });

    it('uses the raw element name when the template element has no alias', async () => {
      request.mockResolvedValueOnce(userWithElements({ 'Location#3:1': 'Dublin' }))
        .mockResolvedValueOnce({ contentTypeElements: [{ id: 3, name: 'Location', type: 1 }] });
      const user = await resource.get(USER_ID);
      expect(user.customFields).toEqual({ Location: 'Dublin' });
    });

    it('skips element keys that are not in name#id:type form', async () => {
      request.mockResolvedValueOnce(userWithElements({ malformed: 'x', 'Location#3:1': 'Dublin' }))
        .mockResolvedValueOnce({ contentTypeElements: [] });
      const user = await resource.get(USER_ID);
      expect(user.customFields).toEqual({ Location: 'Dublin' });
    });
  });

  describe('create() validation', () => {
    it.each([
      ['firstName', 'First name is required'],
      ['lastName', 'Last name is required'],
      ['emailAddress', 'Email address is required'],
    ] as const)('throws when %s is blank and sends no request', async (field, message) => {
      await expect(resource.create({ ...validCreateData, [field]: ' ' })).rejects.toThrow(message);
      expect(request).not.toHaveBeenCalled();
    });

    it('throws for an unknown userLevel and sends no request', async () => {
      await expect(resource.create({ ...validCreateData, userLevel: 'superadmin' }))
        .rejects.toThrow(`Unknown user level "superadmin". Valid options: ${VALID_LEVELS}`);
      expect(request).not.toHaveBeenCalled();
    });

    it('throws when the created user is missing from the user search', async () => {
      request.mockResolvedValueOnce({ id: 0 }).mockResolvedValueOnce({
        userList: [{ id: 12, username: 'someone.else', firstName: 'S', lastName: 'E', authLevel: 2, emailAddress: 's@e.com', enabled: true, accountLocked: false }],
      });
      await expect(resource.create(validCreateData)).rejects.toThrow('User "new.user" was created but could not be found');
    });

    it('sends the given level, language and enabled flag in the POST body', async () => {
      request.mockResolvedValueOnce({ id: 0 })
        .mockResolvedValueOnce({ userList: [{ id: 68, username: 'new.user', firstName: 'New', lastName: 'User', authLevel: 1, emailAddress: 'new@b.com', enabled: false, accountLocked: false }] })
        .mockResolvedValueOnce({ ...rawUser, id: 68, username: 'new.user' });
      await resource.create({ ...validCreateData, userLevel: 'moderator', defaultLanguage: 'ga', enabled: false });
      expect(request.mock.calls[0][0]).toMatchObject({
        method: 'POST', path: '/user',
        body: { userLevel: '1', defaultLanguage: 'ga', enabled: false, password: 'pass123' },
      });
    });
  });
});

describe('UserResource me()', () => {
  const MODERATOR_LEVEL = 1;
  const UNMAPPED_LEVEL = 7;
  const KEY_USER_ID = 61;
  const profile = {
    userID: KEY_USER_ID,
    username: 'dl-mod',
    firstName: 'Dee',
    lastName: 'Mod',
    emailAddress: 'mod@example.com',
    userLevel: MODERATOR_LEVEL,
    defaultLanguage: 'es',
    uiLocale: 'en',
    htmlEditorId: 5,
    contentId: 11780,
  };
  const groupsOfKeyUser = [{ id: 41, name: 'Editors' }, { id: 34, name: 'News' }];
  const keyUserRecord = { id: KEY_USER_ID, username: 'dl-mod', userLevel: MODERATOR_LEVEL, groupUser: groupsOfKeyUser.map((group) => ({ ...group, description: '' })) };
  const apiError = (statusCode: number, path: string) => new T4ApiError({
    statusCode, statusText: String(statusCode), responseBody: { errorText: 'USER_DOES_NOT_HAVE_ACCESS' }, requestUrl: path, requestMethod: 'GET',
  });

  let http: HttpClient;
  let resource: UserResource;

  function mockKeyUser(userRecord: () => unknown) {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.path === '/profile') return profile;
      if (opts.path === `/user/${KEY_USER_ID}`) return userRecord();
      throw new Error(`Unexpected request: ${opts.method} ${opts.path}`);
    });
  }

  beforeEach(() => {
    http = mockHttpClient();
    resource = new UserResource(http);
  });

  it('returns the key user with a friendly user level and their groups', async () => {
    mockKeyUser(() => keyUserRecord);
    expect(await resource.me()).toEqual({
      id: KEY_USER_ID,
      username: 'dl-mod',
      firstName: 'Dee',
      lastName: 'Mod',
      emailAddress: 'mod@example.com',
      userLevel: 'moderator',
      defaultLanguage: 'es',
      groups: groupsOfKeyUser,
    });
  });

  it('reads the profile, then the key user record by its id', async () => {
    mockKeyUser(() => keyUserRecord);
    await resource.me();
    expect((http.request as RequestMock).mock.calls.map(([opts]) => `${opts.method} ${opts.path}`))
      .toEqual(['GET /profile', `GET /user/${KEY_USER_ID}`]);
  });

  it('returns an empty groups list for a key user in no groups', async () => {
    mockKeyUser(() => ({ ...keyUserRecord, groupUser: undefined }));
    expect((await resource.me()).groups).toEqual([]);
  });

  it('returns groups as null when the key may not read its own user record', async () => {
    mockKeyUser(() => { throw apiError(403, `/user/${KEY_USER_ID}`); });
    const me = await resource.me();
    expect(me.groups).toBeNull();
    expect(me.userLevel).toBe('moderator');
  });

  it('throws other errors reading the key user record', async () => {
    const serverError = apiError(500, `/user/${KEY_USER_ID}`);
    mockKeyUser(() => { throw serverError; });
    expect(await rejectionOf(resource.me())).toBe(serverError);
  });

  it('reads an unmapped user level as unknown', async () => {
    mockKeyUser(() => keyUserRecord);
    (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ...profile, userLevel: UNMAPPED_LEVEL });
    expect((await resource.me()).userLevel).toBe(`unknown (${UNMAPPED_LEVEL})`);
  });

  it('defaults the language to en when the profile has none', async () => {
    mockKeyUser(() => keyUserRecord);
    (http.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ...profile, defaultLanguage: undefined });
    expect((await resource.me()).defaultLanguage).toBe('en');
  });
});
