# Lists

Use `t4.lists` to manage list definitions and their items.

## List and read lists

```typescript
const lists = await t4.lists.list();
// [{ id: 71, name: 'Sizes', description: 'Size options', primaryGroup: 1, sharedGroups: [34, 40] }]

const list = await t4.lists.get(71);
```

Each summary has `id`, `name`, `description`, `primaryGroup` (owning group ID, `0` = none) and `sharedGroups` (shared group IDs), so you can filter by group without calling `get()` for every list.

| Property | Example |
|---|---|
| `name` | `'Sizes'` |
| `description` | List description |
| `isForcedLanguage` | `false` |
| `isDefaultLanguage` | `false` |
| `primaryGroup` | Owning group ID (`0` = none) |
| `sharedGroups` | Shared group IDs. Cannot contain `primaryGroup`. |
| `items` | Item definitions keyed by name |

Items are keyed by name:

```typescript
console.log(list.items);
// {
//   Large: { name: 'Large', value: 'lg', selected: true },
//   Small: { name: 'Small', value: 'sm', selected: false },
// }

list.items['Large'].value = 'updated';
list.items['Large'].selected = false;
await list.save();
```

List names and descriptions, and item names, are returned with common HTML entities decoded, so a name stored as `Q&amp;A` reads as `Q&A`.

## Create a list

```typescript
const newList = await t4.lists.create({
  name: 'Priorities',
  description: 'Priority levels',
  items: [
    { name: 'High', value: 'high', selected: true },
    { name: 'Medium', value: 'medium' },
    { name: 'Low', value: 'low' },
  ],
});
```

`isForcedLanguage` and `isDefaultLanguage` both default to `false`. They cannot both be `true`; the SDK validates this during create and save.

## Update a list

### Direct update

Unknown options throw before any request is sent. Supported options: `name`, `description`, `isForcedLanguage`, `isDefaultLanguage`, `primaryGroup`, `sharedGroups`, `addItems`, `updateItems`, `removeItems`.

```typescript
await t4.lists.update(71, {
  name: 'Renamed',
  description: 'Updated',
  removeItems: ['Small'],
  updateItems: [{ name: 'Medium', value: 'M', selected: true }],
  addItems: [{ name: 'Extra Large', value: 'xl' }],
});
```

Items are applied as removals, then updates, then additions. Each `updateItems` entry is identified by `name`.


### Mutable item

```typescript
const list = await t4.lists.get(71);
list.name = 'Renamed';
list.description = 'Updated';
await list.save();
```

## Add or remove items

```typescript
const list = await t4.lists.get(71);

list.addItem({ name: 'Extra Large', value: 'xl', selected: false });
list.removeItem('Small');
list.updateItem({ name: 'Medium', value: 'M', selected: true });
await list.save();
```

The same operations are available on `t4.lists.update()` as `addItems`, `updateItems` and `removeItems`.

Add `sublistId` when an item opens a sublist:

```typescript
list.addItem({ name: 'Soccer', value: 'soccer', sublistId: 72 });
```

## Delete a list

```typescript
await t4.lists.delete(71);
```

---

**Previous:** [Content Types](./content-types.md) · **Next:** [Groups & Users](./groups-and-users.md)
