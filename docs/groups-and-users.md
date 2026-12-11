# Groups and Users

Use `t4.groups` to manage memberships and `t4.users` to manage accounts, authentication methods, and custom fields.

## Groups

### List and read groups

```typescript
const groups = await t4.groups.list();
// [{ id, name, description, membersCount, enabled, children, parentIds }]

const group = await t4.groups.get(1);
```

A full group includes `name`, `description`, `enabled`, `emailAddress`, `children`, and `members`. `children` contains child group IDs. Each member includes `id`, `username`, `firstName`, `lastName`, `emailAddress`, and `userLevel`.

```typescript
for (const member of group.members) {
  console.log(
    member.id,
    member.username,
    member.firstName,
    member.lastName,
    member.emailAddress,
    member.userLevel,
  );
}
```

### Create a group

```typescript
await t4.groups.create({
  name: 'Editors',
  description: 'Content editors',
  members: [38, 61], // user IDs; the SDK resolves full user objects
  enabled: true,
});
```

A group requires at least one member. `create()` returns the group with its real id, so you can call `save()` or `delete()` on it straight away.

### Update a group

#### Direct update

Unknown options throw before any request is sent. Supported options: `name`, `description`, `enabled`, `emailAddress`, `addMembers`, `removeMembers`.

```typescript
await t4.groups.update(1, { name: 'Renamed', enabled: false });
await t4.groups.update(1, { addMembers: [62, 63], removeMembers: [66] });
```

`addMembers` and `removeMembers` take user ids and behave like the mutable methods: unknown users and removing every member throw before anything is written. Removing a user who is not in the group is ignored rather than rejected, unlike `removeItems` on lists. Removing and re-adding the same current member leaves a single entry.

#### Mutable item

```typescript
const group = await t4.groups.get(1);
group.name = 'Renamed';
group.addMembers([62, 63]);
group.removeMembers([66]);
await group.save();
```

After `save()`, the SDK refreshes `members` to reflect the changes. `t4.groups.update()` accepts the same `addMembers` and `removeMembers` options.

### Delete a group

```typescript
await t4.groups.delete(42);
```

## Users

### List users

```typescript
const users = await t4.users.list();
// [{ id, username, firstName, lastName, emailAddress, userLevel, enabled, accountLocked, lastLogin }]

const admins = await t4.users.list({ userLevel: 'admin' });
```

User levels are `'admin'`, `'power-user'`, `'moderator'`, `'contributor'`, and `'visitor'`.

### Get a user

```typescript
const user = await t4.users.get(30);
```

| Property | Example or meaning |
|---|---|
| `username` | Account username |
| `firstName`, `lastName` | User's name |
| `emailAddress` | Email address |
| `userLevel` | `'contributor'` |
| `defaultLanguage` | `'en'` |
| `enabled` | Whether the account is enabled |
| `lastLogin` | `Date` or `null` when the user has never logged in |
| `groups` | `[{ id: 1, name: 'Editors' }]` |
| `customFields` | `{ Department: 'Engineering' }` or `null` |

### Authentication methods

```typescript
console.log(user.authMethods);
// {
//   local: true,
//   ldap: { enabled: true, identifier: 'uid=jsmith,ou=people,dc=example,dc=com' },
//   saml: false,
//   cas: false,
//   remoteuser: false,
// }

user.authMethods.saml = { enabled: true, identifier: 'saml-user-id' };
await user.save();
```

- `local` and `remoteuser` are booleans and never have identifiers.
- `ldap`, `saml`, and `cas` are `boolean | { enabled: boolean; identifier: string }`.

### Create a user

```typescript
await t4.users.create({
  username: 'new.user',
  firstName: 'New',
  lastName: 'User',
  emailAddress: 'new@example.com',
  password: 'SecureP@ss123!',
  userLevel: 'contributor',     // optional; default: 'contributor'
  defaultLanguage: 'en',        // optional; default: 'en'
  enabled: true,                // optional; default: true
  authMethods: { local: true }, // optional; default: { local: true }
});
```

### Update a user

#### Direct update

Unknown options throw before any request is sent. Supported options: `username`, `firstName`, `lastName`, `emailAddress`, `userLevel`, `defaultLanguage`, `enabled`, `password`, `authMethods`, `customFields`.

```typescript
await t4.users.update(30, {
  firstName: 'Updated',
  userLevel: 'moderator',
});
```

#### Mutable item

```typescript
const user = await t4.users.get(30);
user.firstName = 'Updated';
user.password = 'NewP@ssword456!';
if (user.customFields) {
  user.customFields['Department'] = 'Marketing';
}
await user.save();
```

#### Custom fields

`user.customFields` is `null` when the Terminalfour instance has no user custom fields configured, so check it before assigning. Saving a custom field value on an instance with none configured throws instead of dropping the value.

Custom fields are never dropped silently:

- `save()` and `update()` throw when a custom field name does not match a configured field. The error names the field and lists the valid names: `Unknown user custom field "Departmnet". Valid fields are: Department, Office`.
- `update(id, { customFields })` throws `No user custom fields are configured on this Terminalfour instance` when none are configured. Nothing is saved.

### Delete a user

```typescript
await t4.users.delete(68);
```

---

**Previous:** [Lists](./lists.md) · **Next:** [Page Layouts](./page-layouts.md)
