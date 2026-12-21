# Content Types

Use `t4.contentTypes` to inspect and manage content type fields and layouts.

## Contents

- [List and read content types](#list-and-read-content-types)
- [Create a content type](#create-a-content-type)
- [Update a content type](#update-a-content-type)
- [Waiting for writes to be readable](#waiting-for-writes-to-be-readable)
- [Add or remove fields](#add-or-remove-fields)
- [Conditional elements](#conditional-elements)
- [Manage content layouts](#manage-content-layouts)

## List and read content types

### List content types

```typescript
const types = await t4.contentTypes.list();
for (const contentType of types) {
  console.log(contentType.id, contentType.name, contentType.description);
}
```

`list()` returns lightweight summaries (`ContentTypeSummary`) with only `id`, `name`, `description` and `isSystem` (whether it's a [system content type](#system-content-types)). Summaries have no `fields`, `canRemoveOrRenameElements`, `minUserLevel`, `workflow`, `sharedGroups`, `primaryGroup` or `directEdit`, and cannot be saved or have fields added or removed. Use `get(id)` to read those or edit a content type.

### Get a content type

```typescript
const news = await t4.contentTypes.get(44);
```

The returned `ContentType` includes these main properties:

| Property | Example or purpose |
|---|---|
| `name` | `'News Article'` |
| `description` | Content type description |
| `minUserLevel` | `'contributor'` |
| `workflow` | Assigned workflow |
| `directEdit` | Direct edit setting |
| `primaryGroup` | Owning group ID (`0` = none) |
| `sharedGroups` | Shared group IDs. Cannot contain `primaryGroup`. |
| `isSystem` | Whether it's a [system content type](#system-content-types) |
| `canRemoveOrRenameElements` | Whether elements can be removed or renamed. `false` for system content types other than Section Metadata and Extended User |
| `fields` | Field definitions keyed by name |

Each entry in `news.fields` can include:

| Property | Meaning |
|---|---|
| `type` | Element type, such as `'Plain Text'` |
| `required` | Whether a value is required |
| `maxSize` | Maximum size, such as `200` |
| `shown` | Whether the field is shown |
| `listId` | List ID; `0` for non-list fields |
| `listName` | Resolved list name when `listId > 0`; otherwise `''` |
| `useAsFilename` | Whether the field is the filename field (see [Filename field](#filename-field)) |
| `config` | Repeater settings, including `contentTypeName`, `minRepeats`, and `maxRepeats` |
| `editor` | HTML editor, such as `'TinyMCE'` or `'Standard Textarea'` |

```typescript
for (const [name, field] of Object.entries(news.fields)) {
  console.log(name, field.type, field.required, field.maxSize);
}
```

## Create a content type

```typescript
const contentType = await t4.contentTypes.create({
  name: 'Blog Post',
  description: 'A blog post with title and body',
  elements: [
    { name: 'Title', type: 'Plain Text', required: true, maxSize: 200 },
    { name: 'Body', type: 'HTML' },
    { name: 'Summary', type: 'Plain Text', maxSize: 500, shown: false },
  ],
  minUserLevel: 'contributor',
  directEdit: true,
});
```

The SDK always inserts a `Name` element as the first element.

### Default `maxSize`

When you add an element without a `maxSize`, the SDK picks a sensible default based on the element type rather than forcing everything to Terminalfour's flat default of 80:

| Element type | Default `maxSize` |
|---|---|
| Plain Text | 240 |
| HTML | 5000 |
| Image | 10000 |
| File | 10000 |
| Everything else | 80 |

```typescript
await t4.contentTypes.create({
  name: 'Blog Post',
  elements: [
    { name: 'Title', type: 'Plain Text', required: true }, // maxSize defaults to 240
    { name: 'Body', type: 'HTML' },                         // maxSize defaults to 5000
    { name: 'Summary', type: 'Plain Text', maxSize: 500 },  // explicit 500 is kept
  ],
});
```

Set `maxSize` yourself to override the default — your value is always used, including `0`. The same defaults apply to `addField()` and `update({ addFields })`. Changing an existing element's size through `updateFields` never applies a default; it only changes what you pass.

### Name and description length limits

T4 limits how long a content type's name and description, and each element's name and description, can be. Sending an over-length value makes the server reject the whole request. The SDK checks these lengths before it sends anything and throws a clear error instead, so a too-long value fails fast:

```typescript
await t4.contentTypes.create({
  name: 'Blog Post',
  description: 'x'.repeat(201),
  elements: [{ name: 'Title', type: 'Plain Text' }],
});
// Error: Content type description is too long (201 characters). The maximum is 200.
```

The limits are read live from the T4 instance (they are instance-wide, so they are fetched once and cached), which means the SDK always uses whatever your instance enforces. On a typical instance they are:

| Field | Maximum length |
|---|---|
| Content type name | 100 |
| Content type description | 200 |
| Element name | 50 |
| Element description | 200 |

Length is measured in JavaScript string units (UTF-16 code units), matching how T4 counts — an emoji such as `😀` counts as 2. The same check runs on `create()`, `update()` (including `addFields` and `updateFields`), `addField()`, and `save()`. If the limits can't be fetched (for example the endpoint is unreachable), the SDK skips the check and lets the server decide, so a transient lookup failure never blocks a valid change.

### Unique names

The T4 interface keeps content type names unique: if you create one whose name is already taken, it quietly adds a numbered suffix. For example, `News Article` becomes `News Article (1)`, then `News Article (2)`, and so on. `create()` does the same thing, so the SDK matches what you would get in the UI:

```typescript
// A content type named "News Article" already exists.
const ct = await t4.contentTypes.create({
  name: 'News Article',
  elements: [{ name: 'Title', type: 'Plain Text' }],
});

console.log(ct.name); // "News Article (1)"
```

### List-based fields

`Select Box`, `Radio Button`, `Check Box`, `Multiple Select`, `Multi-select List`, `Cascading List`, and `Keyword Selector` fields require `listId`:

```typescript
await t4.contentTypes.create({
  name: 'Categorised Article',
  elements: [
    { name: 'Title', type: 'Plain Text', required: true },
    { name: 'Body', type: 'HTML' },
    { name: 'Category', type: 'Select Box', listId: 71 },
    { name: 'Tags', type: 'Check Box', listId: 72 },
  ],
});
```

### Repeater fields

A Repeater requires the sub-content type that defines its fields and one of that content type's layouts:

```typescript
await t4.contentTypes.create({
  name: 'Page with Slides',
  elements: [
    { name: 'Title', type: 'Plain Text', required: true },
    {
      name: 'Slides',
      type: 'Repeater',
      repeater: {
        contentTypeId: 99,      // required: content type that defines repeater fields
        layout: 'text/slides',  // required: a layout of the content type above
        minRepeats: 1,          // optional; default: 0
        maxRepeats: 10,         // optional; default: 100
      },
    },
  ],
});
```

`layout` is required, and it must be the name of a layout that exists on the content type given by `contentTypeId` (not on the content type you are editing). The SDK checks this before it sends anything, for `create()`, `update({ addFields })` and `addField()`, so a missing or wrong layout fails with an error that lists the valid choices:

```typescript
await contentType.addField({
  name: 'Slides',
  type: 'Repeater',
  repeater: { contentTypeId: 99, layout: 'text/missing' },
});
// Error: Layout "text/missing" not found on content type 99. Valid layouts: text/slides, text/cards
```

Layout names are matched exactly, including case. A missing or blank layout throws `Field "Slides" is a Repeater and requires repeater.layout` (`Element "Slides"` for `create()`). If the layouts of the repeater content type cannot be read, the SDK throws instead of skipping the check, with the original error as `cause`.

### HTML editors

Set `editor` to choose the editor shown in the T4 content editing UI:

```typescript
await t4.contentTypes.create({
  name: 'Article',
  elements: [
    { name: 'Title', type: 'Plain Text', required: true },
    { name: 'Body', type: 'HTML', editor: 'TinyMCE' },
    { name: 'Notes', type: 'HTML', editor: 'Standard Textarea' },
  ],
});
```

The editor name must exist on the T4 instance. An invalid name produces an error that lists the available options.

## Update a content type

### Direct update

Unknown options throw before any request is sent. Supported options: `name`, `description`, `minUserLevel`, `workflow`, `directEdit`, `sharedGroups`, `primaryGroup`, `addFields`, `updateFields`, `removeFields`. Entries in `addFields` and `updateFields` are checked the same way.

```typescript
await t4.contentTypes.update(44, {
  name: 'Renamed',
  description: 'Updated',
  directEdit: false,
});
```

Add and remove fields in the same call:

```typescript
await t4.contentTypes.update(44, {
  addFields: [
    { name: 'Subtitle', type: 'Plain Text', maxSize: 200 },
    {
      name: 'Slides',
      type: 'Repeater',
      repeater: {
        contentTypeId: 99,
        layout: 'text/slides',
        minRepeats: 1,
        maxRepeats: 10,
      },
    },
  ],
  removeFields: ['Old Field'],
});
```

> **Warning:** Removing a field deletes that element's content from every content item using this content type, and it cannot be recovered. Only remove a field when you're certain the data is no longer needed. To change a field's length, description, or name, use `updateFields` rather than removing and re-adding.

Change properties of existing fields with `updateFields`. Fields are matched by `name`, and only the properties you supply are changed — anything you omit is left as-is. This is how you increase an element's length (`maxSize`):

```typescript
await t4.contentTypes.update(44, {
  updateFields: [
    { name: 'Title', maxSize: 500 },
    { name: 'Summary', description: 'Short teaser', required: true, shown: false },
  ],
});
```

Rename an existing element with `newName`. The field is matched by its current `name`, and you can rename and change other properties in the same entry:

```typescript
await t4.contentTypes.update(44, {
  updateFields: [
    { name: 'Title', newName: 'Headline' },
    { name: 'Summary', newName: 'Teaser', maxSize: 300 },
  ],
});
```

After a rename, the returned content type is addressable by the new name (`ct.fields['Headline']`); the old key no longer exists.

Set an HTML field's `editor`, mark a Plain Text field as the filename, or set a Repeater field's limits in the same way as the mutable pattern:
```typescript
await t4.contentTypes.update(44, {
  updateFields: [
    { name: 'Body', editor: 'TinyMCE' },
    { name: 'Notes', editor: null },
    { name: 'Slug', useAsFilename: true },
    { name: 'Slides', minRepeats: 1, maxRepeats: 10 },
  ],
});
```
`editor: null` removes the editor so the field uses the instance default. An unknown editor name throws and lists the valid editors. `editor` is only valid on HTML fields, `useAsFilename` only on Plain Text fields, and `minRepeats` / `maxRepeats` only on Repeater fields. An option on any other field type throws an error naming the field, and nothing is sent to T4.
`updateFields` can change `maxSize`, `description`, `required`, `shown`, `editor`, `useAsFilename`, `minRepeats`, `maxRepeats`, and `newName` (rename). It throws if a named field does not exist on the content type, and (like the other field operations) nothing is sent to T4 when it throws. Renaming an element on a system content type is blocked, except on the Section Meta Data and Extended User types (the same rule that applies to renames through the mutable pattern). It's currently not possible to change a field's *type*.

`updateFields`, `removeFields`, and `addFields` can be combined in a single call; updates are applied first, then removals, then additions.

### Mutable item

```typescript
const contentType = await t4.contentTypes.get(44);
contentType.name = 'Renamed';
contentType.description = 'Updated description';
contentType.minUserLevel = 'moderator';
contentType.fields['Title'].maxSize = 300;
contentType.fields['Title'].required = false;
contentType.fields['Body'].editor = 'Standard Textarea';
await contentType.save();
```

Set an HTML field's `editor` to `null` when you want to use the instance default.
The same type rules apply as for `updateFields`: `editor` is only valid on HTML fields, `useAsFilename` only on Plain Text fields, and `minRepeats` / `maxRepeats` only on Repeater fields. `save()` throws an error naming the field, and nothing is sent to T4.

### Filename field

A content type has at most one filename field: a Plain Text field whose value Terminalfour uses for the filenames of fulltext pages. When no field is the filename field, Terminalfour uses the content ID instead. `contentTypes.create()` makes `Name` the filename field unless you set `useAsFilename: true` on another element.

As in the Terminalfour UI, you can move the filename field to another field, but you can't unmark it:

```typescript
await t4.contentTypes.update(44, { updateFields: [{ name: 'Slug', useAsFilename: true }] });   // Slug is now the filename field
await t4.contentTypes.update(44, { updateFields: [{ name: 'Slug', useAsFilename: false }] });  // throws
```

- Marking another field moves the filename field to it when you save, whatever the order of the fields. You don't need to unmark the previous filename field; after the save it reads `useAsFilename: false`.
- Marking more than one field besides the current filename field in the same save throws, because only one of them can be the filename field.
- `useAsFilename: false` on the filename field throws unless the same save marks another field.
- Removing the filename field makes `Name` the filename field, unless the same save marks another field. On a content type without a `Name` field, removing it throws unless another field is marked.
- A field you've just added can't be the filename field until the content type is saved. Save it first, then mark the field. After a save with `{ wait: false }`, read the content type again with `contentTypes.get()` before marking it.

When one of these throws, nothing is sent to Terminalfour.

## Waiting for writes to be readable

T4 applies a content type write a moment before the change becomes readable from the API (typically under a second, longer on busy instances). Without handling this, a read immediately after a write — including a chained SDK call that reads back, like adding a field and then renaming it — can see the old state and fail.

By default, `create()`, `update()`, and `save()` wait until the change is readable before resolving, so chained operations are safe:

```typescript
const ct = await t4.contentTypes.create({
  name: 'Propagation Demo',
  elements: [{ name: 'Body', type: 'Plain Text', maxSize: 80 }],
});

// Add a field, then rename it — the rename sees the added field because
// update() waited for the add to become readable.
await t4.contentTypes.update(ct.id, { addFields: [{ name: 'Example', type: 'Plain Text', maxSize: 80 }] });
await t4.contentTypes.update(ct.id, { updateFields: [{ name: 'Example', newName: 'Example Renamed' }] });
```

Each of the three methods accepts an options object:

```typescript
// Opt out of waiting — resolve as soon as the write returns (eventual consistency).
await t4.contentTypes.update(ct.id, { description: 'x' }, { wait: false });

// Raise the ceiling (default 10000ms) for a slow or busy instance.
await t4.contentTypes.create(data, { waitTimeout: 30000 });
await contentType.save({ waitTimeout: 30000 });
```

`wait` defaults to `true`. If the change does not become readable within `waitTimeout`, the call resolves anyway (the write itself succeeded) — it does not throw. Set the `T4_DEBUG=1` environment variable to see a warning when that happens.
Elements you add keep a temporary ID until a save reads the content type back. With `wait: false`, or when the read times out, they keep it, so fetch the content type again with `contentTypes.get(id)` before you change or save it again.

## Add or remove fields

`addField()` is asynchronous because it resolves the element type name to an ID. Field additions and removals take effect when you call `save()`.

```typescript
const contentType = await t4.contentTypes.get(44);

await contentType.addField({
  name: 'Subtitle',
  type: 'Plain Text',
  description: 'Optional subtitle',
  maxSize: 200,
  required: false,
  shown: true,
});

await contentType.addField({
  name: 'Category',
  type: 'Select Box',
  listId: 71,
});

await contentType.addField({
  name: 'Slides',
  type: 'Repeater',
  repeater: {
    contentTypeId: 99,
    layout: 'text/slides',
    minRepeats: 1,
    maxRepeats: 10,
  },
});

await contentType.addField({
  name: 'Body',
  type: 'HTML',
  editor: 'TinyMCE',
});

contentType.removeField('Old Field');
await contentType.save();
```

> **Warning:** `removeField()` deletes the element's content from every content item using this content type once you `save()`, and it cannot be recovered. Prefer `updateFields` (or mutating the field directly) to change a field's length, description, or name.

Delete a content type through the resource:

```typescript
await t4.contentTypes.delete(44);
```

System content types cannot be deleted — see [System content types](#system-content-types) below.

## Conditional elements
Conditional elements control which elements editors see when they edit content. They don't change how content is output in layouts. Use `conditionals` to set them up from code. This needs Terminalfour 8.4 or later.
Each conditional has an `if` and a `show` list. The elements in `show` are shown to editors when the `if` holds:
```typescript
await t4.contentTypes.update(44, {
  conditionals: [
    { if: { element: 'Research Type', contains: 'Grant-Funded' }, show: ['Funding Body Details'] },
    { if: { element: 'Title', isNotEmpty: true }, show: ['Notes'] },
    { if: { userInGroup: 'International Admissions' }, show: ['Visa Requirements'] },
    { if: { userAtLeast: 'admin' }, show: ['Advanced Options'] },
  ],
});
```
### Conditions
Each `if` holds exactly one of these:
| Condition | Shows the elements when |
|---|---|
| `{ element, isEmpty: true }` | the element has no value |
| `{ element, isNotEmpty: true }` | the element has a value |
| `{ element, contains }` | the element contains the text, or has the list item selected |
| `{ element, doesNotContain }` | the element doesn't contain the text, or doesn't have the list item selected |
| `{ userInGroup }` | the editor is in the group (name or ID) |
| `{ userAtLeast }` | the editor's level is at least `contributor`, `moderator`, `power-user` or `admin` |
`contains` and `doesNotContain` work on Plain Text, HTML and list-based elements (Select Box, Check Box, Radio Button, Multiple Select, Multi-select List and Cascading List). Give text for Plain Text and HTML, and the item name for list elements. For a Cascading List, give an item from the first list. Every other element type supports only `isEmpty` and `isNotEmpty`.
`userAtLeast` includes the level you name and every level above it, in the order `contributor`, `moderator`, `power-user`, `admin`. For example, `{ userAtLeast: 'moderator' }` shows the elements to moderators, power users and admins, but not to contributors.
Conditionals combine with OR: an element is shown if any conditional that lists it holds. AND isn't supported.
### Replace, add and remove
`conditionals` is the complete set. Setting it replaces the existing conditionals, an empty array removes them all, and leaving it out changes nothing. Replacing the set also replaces any conditionals the SDK can't show you. Adding to or editing the list in place leaves those alone.
```typescript
const contentType = await t4.contentTypes.get(44);
console.log(contentType.conditionals);
contentType.conditionals.push({ if: { element: 'Title', isEmpty: true }, show: ['Notes'] });
await contentType.save();
```
Conditionals you don't change are never lost. Ones that were already on the content type, including ones set up in the Terminalfour interface, are kept exactly as they were when you save. Only conditionals you add or change are checked. To remove one, take it out of the list.
You can set `conditionals` in `create()` too, and refer to elements from the same call (and to `Name`). In `update()`, a conditional can refer to a field added in the same call.
If a conditional refers to a group, list item or element that no longer exists, it reads back as `unknown (<id>)`. You can leave it in place and save, but changing it needs a valid value.
Removing an element also removes the conditionals that depend on it. A conditional whose `if` is the removed element is dropped, the element is taken out of every `show` list, and a conditional left with nothing to show is dropped. The same changes appear on the content type you saved. Renaming an element updates the names in `conditionals` too. A conditional you read keeps pointing at the element it was read with, so if you rename `Title` to `Headline` and add a new `Title`, editing only the target of that conditional keeps `Headline` as its trigger. A conditional you build yourself uses the names the content type has after your changes, so `Title` there means the new element.
A group is shown by name. When two groups have the same name, the conditional shows the group ID instead, so you can tell them apart. List item names are read in the client's `language` and decoded, so you can reuse a name you read.
If you rename an element and add a new one with its old name, make them two separate changes (two `update()` calls, or two `save()` calls). Terminalfour 8.4.4 renames the original element to something like `Title (1)` when both happen in one write, so the save also waits for the full `waitTimeout` before it resolves.
Saving waits until the new conditionals, including the ones that point at elements added in the same save, can be read back, so a second update straight after a conditionals change doesn't write the old ones back. With `create()`, a content type with conditionals is always read back before it is returned, even with `wait: false`, because the create response can't be used. The read is repeated until the stored conditionals are the ones you sent. This read is retried for `waitTimeout` (10 seconds by default). If it still fails, the error says the content type exists, so don't create it again.
### Validation
The SDK checks new and changed conditionals before sending anything, and the error lists the valid choices:
- Every element in `if` and `show` must exist on the content type.
- An element can't be shown based on its own value.
- `show` must list at least one element.
- The condition must suit the element's type, and `contains` and `doesNotContain` need a value that exists in the element's list.
- The group must exist. A group name that matches more than one group is rejected, so use the ID.
- `userAtLeast` must be one of the four levels.
Conditionals can't be changed on system content types. See [System content types](#system-content-types).
## System content types

System content types are managed by T4 and back core features. Removing or renaming their elements can break the instance, so the SDK blocks both on `save()` (and through `update({ removeFields })`):

```typescript
const systemType = await t4.contentTypes.get(systemTypeId);
systemType.removeField('Some Element');
await systemType.save();
// Error: Cannot remove element "Some Element" from content type "..." because it
// is a system content type. Removing elements from system content types is not allowed.
```

Conditional elements can't be added, changed or removed on any system content type, including the two exempt ones below, because Terminalfour doesn't support them there. Saving a system content type that already has conditionals leaves them as they are.

On a system content type you can still:

- Add new elements with `addField()` or `update({ addFields })`
- Change an element's `maxSize`
- Change the content type's `description` and any element's `description`

Two system content types are exempt from the element removal and renaming guard, because removing and renaming their elements is safe: the **Section Metadata** content type and the **Extended User** content type. On those two, removal and renaming work exactly like a regular content type.

Check `isSystem` and `canRemoveOrRenameElements` before offering these changes, for example in an editor:

```typescript
const contentType = await t4.contentTypes.get(id);
const canDelete = !contentType.isSystem;
const canEditConditionals = !contentType.isSystem;
const canRemoveFields = contentType.canRemoveOrRenameElements;
```

`isSystem` is also on every `list()` entry. `get()` looks up the Section Metadata and Extended User content types separately and reuses each result for five minutes (`t4.clearCache()` clears it). If one of them can't be looked up, that content type has `canRemoveOrRenameElements: false` and its removals and renames stay blocked. The other one isn't affected.

`canRemoveOrRenameElements` is set when the content type is read, and `save()` uses that value. After a failed lookup, retrying `save()` on the same object is still blocked. Call `get()` again to repeat the lookup, then make the change on the new object. `update()` reads the content type each time, so retrying `update()` is enough.

The check runs when you call `save()` or `update()`, not when you call `removeField()`. Because `removeField()` only stages the change in memory, nothing is sent to T4 when the guard blocks a save.

### Deleting a system content type is always blocked

`delete()` refuses to delete **any** system content type, with no exceptions. Deleting a system content type outright (rather than editing its elements) can break instance-wide features, so there is no override:

```typescript
await t4.contentTypes.delete(systemTypeId);
// Error: Cannot delete content type "..." (<id>) because it is a system
// content type. Deleting system content types is not allowed.
```

`delete()` fetches the content type first to check its type; if it is a system content type, nothing is deleted.

## Manage content layouts

Access layouts through `layouts` on a `ContentType`. Layout operations use names; layout IDs are not exposed.

Layout operations find the Content Layout content type through your instance configuration, so they keep working when that content type has been renamed. The SDK reads this setting once per five minutes for each client, and `t4.clearCache()` clears it. If the configuration doesn't name a Content Layout content type, layout operations throw `The instance configuration doesn't name a Content Layout content type (...)`. If the configuration can't be read, the error is `Could not read the Content Layout content type from the instance configuration` with the original error as `error.cause`.

### List and read layouts

```typescript
const contentType = await t4.contentTypes.get(44);
const layouts = await contentType.layouts.list();
// [{ name: 'text/html', lastModified: Date }]

const layout = await contentType.layouts.get('text/html');
console.log(layout.name);         // 'text/html'
console.log(layout.code);         // '<h1>{{Title}}</h1>'
console.log(layout.syntax);       // 'HTML/XML'
console.log(layout.processor);    // 'handlebars'
console.log(layout.extension);    // 'html' ('' = None)
console.log(layout.lastModified); // Date
```

A processor outside `'t4-tags'`, `'handlebars'` and `'programmable-layouts'` reads as its Terminalfour name, or `unknown (<id>)`.

### List the valid choices

`layouts.options()` returns what your instance accepts for `syntax`, `processor` and `extension`, for example to fill a form. `''` (None) is always a valid extension and is not listed. The lists are cached for five minutes, and `t4.clearCache()` clears them.

```typescript
const options = await contentType.layouts.options();
// { syntaxes: ['HTML/XML', 'JSON'], processors: ['t4-tags', 'handlebars', 'programmable-layouts'], extensions: ['html', 'json'] }
```

Content layouts and page layouts use different processors, so each has its own `options()`.

### Create a layout

```typescript
await contentType.layouts.create({
  name: 'text/json',
  code: '{ "title": "{{Title}}" }',
  syntax: 'HTML/XML',      // optional; default: 'HTML/XML'
  processor: 'handlebars', // optional; default: 'handlebars'
  extension: 'json',       // optional; default: ''
});
```

Processor options are `'handlebars'`, `'t4-tags'`, and `'programmable-layouts'`. The default is `'handlebars'`. The SDK enforces unique layout names. `name` is required (throws `Layout name is required` if empty); `code` is optional and may be empty. Renaming a layout to an empty string is rejected on `update()` and `save()` (`Layout name is required`).

### Direct update

Unknown options throw before any request is sent. Supported options: `name`, `code`, `syntax`, `processor`, `extension`.

```typescript
await contentType.layouts.update('text/html', {
  code: '<div>{{Title}}</div>',
  processor: 't4-tags',
});
```

### Mutable item

```typescript
const layout = await contentType.layouts.get('text/html');
layout.code = '<div>Updated</div>';
layout.name = 'text/renamed';
layout.processor = 't4-tags';
await layout.save();
```

`update()` and `save()` use the same code path. `syntax`, `processor` and `extension` are validated against the instance only when you change them, and an invalid value throws with the valid options listed (`Unknown processor "x". Valid options: ...`). If a lookup fails, the error is `Could not validate ...` with the original error as `error.cause`. A layout with an unmapped processor can still have other fields saved.

### Delete a layout

```typescript
await contentType.layouts.delete('text/old-layout');
```

---

**Previous:** [Content](./content.md) · **Next:** [Lists](./lists.md)
