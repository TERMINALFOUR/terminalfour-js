# Content

Content operations are scoped to a section through `t4.section(id).content`.

## Contents

- [List and read content](#list-and-read-content)
- [Create content](#create-content)
- [Update content](#update-content)
- [Reorder content](#reorder-content)
- [Approve, duplicate, move, or remove](#approve-duplicate-move-or-remove)
- [Element values](#element-values)
- [Values returned on read](#values-returned-on-read)
- [Published URL](#published-url)
- [Preview](#preview)

## List and read content

### List content

```typescript
const items = await t4.section(482).content.list();
```

Each summary contains `id`, `name`, `status`, `contentTypeID`, `version`, `existsInLanguage`, `lastModified`, `publishDate`, `expiryDate`, `reviewDate`, and `archiveSection`. Summaries do not contain `fields`; call `content.get(id)` to retrieve a full item with resolved fields.

A listing in another language includes every item in the section, translated or not. Items with no version in that language have `existsInLanguage: false`, an empty name, `'draft'` status and a `version` of `null`, the same as `get()` returns for them:

```typescript
const items = await t4.section(482).content.list({ language: 'es' });
const untranslated = items.filter((item) => !item.existsInLanguage);
```

`list()` returns a `ContentList` — an array of content items that also carries `setOrder()` and `reorder()` for changing the display order of content in the section (see [Reorder content](#reorder-content)). It behaves like a normal array everywhere else (`.map()`, `.length`, indexing, `for…of`).

### Get a content item

```typescript
const item = await t4.section(482).content.get(9132);
console.log(item.name);
console.log(item.status);      // 'approved', 'pending', 'draft', 'inactive'
console.log(item.fields);      // { Title: 'Hello', Category: 'Featured', ... }
console.log(item.publishDate); // Date object or null
```

`get()` returns a mutable `ContentItem`:

| Property | Type | Mutable | Description |
|---|---|---|---|
| `id` | `number` | no | Content ID |
| `name` | `string` | yes | Content name |
| `contentTypeID` | `number` | no | Content type ID |
| `language` | `string` | no | Language code |
| `status` | `string` | yes | `'approved'`, `'pending'`, `'draft'`, or `'inactive'` |
| `version` | `string \| null` | no | Version, such as `'1.0'` or `'2.2'`. The part after the dot is a count, so `'1.10'` is a later version than `'1.9'`. Don't compare versions as numbers or as plain strings. `null` when the content has no version in the requested language |
| `existsInLanguage` | `boolean` | no | `false` when the content has no version in the requested language yet. See [Translate an item](#translate-an-item) |
| `lastModified` | `Date \| null` | no | Last modification date |
| `publishDate` | `Date \| null` | yes | Publish date. Assign a `Date`, a timestamp (ms), a date string, or `null` to clear |
| `expiryDate` | `Date \| null` | yes | Expiry date. Accepts the same values as `publishDate` |
| `reviewDate` | `Date \| null` | yes | Review date. Accepts the same values as `publishDate` |
| `archiveSection` | `number \| null` | yes | Archive section ID |
| `owner` | `number` | yes | Content owner's user ID |
| `fields` | `Record<string, unknown>` | yes | Resolved content fields |

## Create content

```typescript
const article = await t4.section(482).content.create({
  type: 44,
  name: 'My Article',
  status: 'draft',                          // default: 'pending'
  fields: {
    Title: 'Breaking News',
    Body: '<p>Article content.</p>',
    Category: 'Featured',                   // list value by name
    'Publish Date': new Date(),
    'Hero Image': './photo.jpg',            // uploads the file automatically
    Related: { sectionId: 500, linkText: 'More' }, // SS link
  },
  publishDate: new Date('2025-07-01'),
  expiryDate: new Date('2025-12-31'),
  archiveSection: 500,
  owner: 38,
});
```

The SDK maps field names to element keys, resolves list values to IDs, uploads files, creates link records, and builds the full request body. An unknown field name produces an error that lists the valid fields.

### Default status is `pending`

When you create content **without** a `status`, the SDK saves it as `'pending'`, not approved. This mirrors Terminalfour's own approval workflow: content saved in the UI without explicit approval is held as pending for review and is **not published** until it is approved. To create approved, publishable content directly, set `status: 'approved'`:

```typescript
await t4.section(482).content.create({
  type: 44,
  name: 'My Article',
  status: 'approved',   // skip the pending state and make it live-ready
  fields: { Title: 'Breaking News' },
});
```

The same default applies to `content.update()` and a content item's `save()` — see [Update content](#update-content). Status values map as `'approved'` → live, `'pending'` → awaiting approval (default), `'draft'` → work in progress, `'inactive'` → disabled.

Before creating or updating content, inspect the content type when you need its field constraints:

```typescript
const type = await t4.contentTypes.get(contentTypeId);
console.log(type.fields);
```

Each field includes `name`, `type`, `required`, `maxSize`, `listId`, `listName`, and repeater configuration. Check these values to confirm maximum lengths, list assignments for Select Box or Radio Button fields, required fields, and Repeater sub-fields.

## Update content

### Direct update

Unknown options throw before any request is sent. Supported options: `name`, `fields`, `status`, `publishDate`, `expiryDate`, `reviewDate`, `archiveSection`, `owner`.

Pass only the values to change. `update()` loads the item, applies your changes, and saves it exactly as the [mutable item](#mutable-item) pattern does, so both accept the same options and send the same request. An option you leave out (or set to `undefined`) keeps its stored value. `update()` does not resolve the values it doesn't change, so it stays cheap for bulk updates:

```typescript
await t4.section(482).content.update(9132, {
  name: 'Updated Name',
  fields: { Title: 'New Title' },
  status: 'approved',
  publishDate: new Date('2025-08-01'),
  expiryDate: null,     // clear the value
  archiveSection: null, // clear the value
  owner: 38,
});
```

> **Omitting `status` resets the item to `pending`.** `update()` does not preserve the item's current status — like T4's UI, saving without explicit approval moves the item back to pending (awaiting approval). Pass `status: 'approved'` whenever the item must stay approved after the update.

### Clear a field

Set a field to `null` or `""` to clear it. Set it to `undefined`, or leave it out, to keep its current value:
```typescript
await t4.section(482).content.update(9132, {
  fields: {
    'Publish Date': null,
    'Hero Image': null,
    Brochure: '',
    'Related Media': null,
    Slides: [],
  },
});
```
The same applies to `create()` and to `item.fields.Title = null` followed by `item.save()`. Never pass the text `"null"`.

| Element type | Value written to Terminalfour |
|---|---|
| Date | `null` |
| Image, File | no file |
| Repeater | no items |
| Every other type, including Radio Button and Cascading List | empty |

- Whole Number, Decimal Number and Content Owner cannot be empty in Terminalfour. They read back as `0`, `0.0` and `0`.
- An empty Image or File never reads a file or uploads anything.
- An empty string (`""`) clears a list field such as Select Box or Radio Button.
- Name cannot be cleared. The SDK throws `Name cannot be empty`.
- A Repeater cannot go below its minimum or above its maximum number of items. The SDK throws before sending anything and names both limits. Terminalfour only checks the minimum in its editor, not in the API.

### Mutable item

Retrieve an item when you need to inspect or change several current values:

```typescript
const article = await t4.section(482).content.get(9132);
article.name = 'Updated Name';
article.fields['Title'] = 'New Title';
article.status = 'approved';
article.publishDate = '2025-08-01'; // a Date, a timestamp, or a date string
article.expiryDate = null;          // clear the value
article.archiveSection = 236;
article.owner = 38;
await article.save();
```

You can change one field at a time (`article.fields['Title'] = '...'`) or assign a whole new `fields` object at once:

```typescript
const article = await t4.section(482).content.get(9132);
article.fields = { Title: 'New Title', Summary: 'Rewritten' };
await article.save();
```

An invalid date such as `article.publishDate = 'not a date'` throws `Invalid publishDate ...` immediately and leaves the previous value in place. Both styles are tracked and validated the same way. Every field you assign is persisted on `save()`, and assigning a field that doesn't exist on the content type throws `Unknown field "X" on this content type. Valid fields are: ...` — exactly as `content.update()` and single-field mutation do.

`save()` defaults the status to `'pending'` to match T4's approval workflow, so an item you don't explicitly keep approved is held for review and is **not published**. Set `item.status = 'approved'` before saving (or use `approve()`) if the item must remain approved.

> Content in a mirrored section is read-only. `create`, `update`, `delete`, `purge`, `approveAll`, and a content item's `save`, `approve`, `move`, and `duplicate` throw an error naming the source section when the section is a mirror. Edit the content in the source section instead.

`save()` resolves every field type the same way `content.create()` and `content.update()` do — including Repeater fields. A repeater is read back as an array of `{ name, fields }` items (see [Values returned on read](#values-returned-on-read)), and you assign the same friendly shape back:

```typescript
const deck = await t4.section(482).content.get(9200);
deck.fields['Slides'] = [
  { name: 'Slide 1', fields: { Heading: 'Welcome' } },
  { name: 'Slide 2', fields: { Heading: 'Agenda' } },
];
await deck.save();
```

Each repeater item's sub-fields are resolved into the API's element format automatically, so the mutable `get()` → modify → `save()` path and `content.update()` produce identical results.

### Translate an item

`get()` with a language the item has no version in returns a stand-in instead of throwing. The stand-in has `existsInLanguage: false`, an empty name, `'draft'` status and empty fields. Fill it in and save it to create the version in that language, as you would in the Terminalfour editor. The item's other languages stay unchanged:

```typescript
const item = await t4.section(482).content.get(9132, { language: 'es' });

if (!item.existsInLanguage) {
  item.name = 'Título';
  item.fields['Title'] = 'Hola';
  await item.save(); // creates the Spanish version, status 'pending'
}

item.existsInLanguage; // true
```

`content.update(9132, { name: 'Título', fields: { Title: 'Hola' } }, { language: 'es' })` creates the version the same way.

## Reorder content

The `ContentList` returned by `content.list()` can reorder content within its section. Both methods call the API immediately and keep the list's in-memory order in sync, so the array reflects the new order as soon as the promise resolves.

### Move a single item

Use `reorder(contentId, options)` with exactly one of `position`, `before`, `after`, or `to`:

```typescript
const items = await t4.section(482).content.list();

await items.reorder(9132, { position: 2 });   // move to the 2nd position (1-based)
await items.reorder(9132, { before: 9140 });   // place immediately before another item
await items.reorder(9132, { after: 9150 });    // place immediately after another item
await items.reorder(9132, { to: 'first' });    // move to the front
await items.reorder(9132, { to: 'last' });     // move to the end
```

`position` is 1-based: `position: 1` is the first slot. A position beyond the end is clamped to the last slot. The `before`/`after` sibling and the item being moved must both exist in the section.

### Set the full order

Use `setOrder(ids)` to replace the entire order at once. Pass every content ID in the section exactly once:

```typescript
const items = await t4.section(482).content.list();
await items.setOrder([9150, 9132, 9140]);
```

If the array omits an ID that is in the section, includes an ID that is not, or repeats an ID, `setOrder()` throws a descriptive error and makes no changes. `reorder()` sends one move request; `setOrder()` sends one move per item in sequence, so it is **not atomic** — if a move fails partway, earlier moves have already applied (the in-memory order reflects only the moves that succeeded).

> **Auto-sorted sections and pinned items.** A section can sort its content automatically (alphabetically, by date). You can still "pin" a few items to the top or bottom and order those manually. The SDK lets you reorder pinned items and content in manually-sorted sections. If you try to move an item the section won't allow (a non-pinned item in an auto-sorted section, or a pinned item outside its block), Terminalfour rejects it and the SDK throws a clear error explaining why.

> Content in a mirrored section is read-only, so `setOrder()` and `reorder()` throw when the section is a mirror.

## Approve, duplicate, move, or remove

### Approve one item

```typescript
const article = await t4.section(482).content.get(9132);
article.fields['Title'] = 'Reviewed Title';
await article.approve(); // saves with status 'approved'
```

### Approve all pending items

```typescript
const count = await t4.section(482).content.approveAll();
console.log(`Approved ${count} items`);
```

`approveAll()` lists the section content, filters pending items, and sends one bulk approval request. It returns `0` when no items are pending.

### Duplicate an item

```typescript
const item = await t4.section(482).content.get(9132);

const copy = await item.duplicate();     // same section: appends "(1)" to avoid a name collision
const other = await item.duplicate(500); // another section: keeps the original name

copy.fields['Title'] = 'Edited copy';
await copy.save();
```

`duplicate()` returns the new `ContentItem`. For duplicates in the same section, the SDK checks existing names and chooses the next available `(n)` suffix.

The copy is loaded like `content.get()`, so it has editable `fields` even when you duplicated an item from `content.list()`.

If the SDK can't identify or load the new copy, `duplicate()` throws an error naming the item and the destination section. The copy may already exist, so check the destination before retrying. When the failure came from a request, the original error is on `error.cause`.

Metadata and access control content can't be duplicated. `duplicate()` throws before sending anything for any item of the section's metadata or access control content type.

### Delete, purge, move, or mirror

```typescript
await t4.section(482).content.delete(9132); // soft delete
await t4.section(482).content.purge(9132);  // permanent removal

const item = await t4.section(482).content.get(9132);
await item.move(500);   // move to section 500
await item.mirror(500); // mirror into section 500
```

Mirroring a content item is not a copy and has no "source": after `item.mirror(500)`, the same item (same ID) exists in both its current section and section 500, and editing it from either section updates both. The target must differ from the item's current section.

> `move`, `mirror`, and `duplicate(sectionId)` also refuse when the **destination** section is a mirror (read-only), since the content placed there couldn't then be edited or removed through the SDK.

## Element values

| Type | Pass | SDK sends or performs |
|---|---|---|
| Plain Text | `"text"` | Pass-through |
| HTML | `"<p>html</p>"` | Reverts SS link anchors to T4 tags on save; otherwise pass-through |
| Date | `new Date()`, timestamp, or string | Millisecond timestamp |
| Select Box | `"Large"` | `listId:itemId` |
| Radio Button | `"Large"` | `listId:itemId` |
| Checkbox | `["Large", "Small"]` | `listId:id1,id2` |
| Multiple Select | `["Large", "Small"]` | `listId:id1,id2` |
| Multi-Select List | `["Large", "Small"]` | `listId:id1;listId:id2` |
| Cascading List | `["Soccer", "Liverpool"]` | Resolves sublists automatically |
| Media | `10928` | String ID |
| Media (inline) | `{ file: './photo.jpg', name: 'Photo', category: 391 }` | Uploads to the media library and uses the returned ID |
| File / Image | `"./path.jpg"`, an `http(s)://` URL, Blob, a Node.js readable stream (for example `fs.createReadStream()`), or `{ file, filename }` | Uploads through `/upload/`. A URL is fetched first and its filename is taken from the URL path; a failed fetch throws |
| Section/Content Link | `{ sectionId, contentId?, linkText? }` | Creates an SS record and T4 tag |
| Decimal | `3.14` | Pass-through |
| Whole Number | `42` | Pass-through |
| Content Owner | `38` | String; resolves to user details on read |
| Group Select | `[41, 34, 40]` | Comma-separated value; resolves to group objects on read |
| Keyword Selector | `{ or: ["Large", { and: ["Small", "Other"] }] }` | Formats OR/AND groups |
| Repeater | `[{ name: 'Slide 1', fields: { Heading: 'Hi' } }]` | Full nested resolution |

For a Section/Content Link, `linkText` is optional. When you leave it out, the SDK uses the target content item's name for a content link, or the target section's name for a section link.

## Values returned on read

The SDK converts raw API values before assigning them to `ContentItem.fields`:

| Element | Returned value |
|---|---|
| List | Names, such as `"Large"` instead of `"1:2"` |
| Date | `Date` object |
| Media | Object with `id`, `name`, `filename`, `description`, `mediaType`, `downloadLink`, `path` (`»`-separated), `fileSize` (formatted, such as `'15.0 KB'`), and `lastModified` (`Date`) |
| File / Image | Object with `filename`, `fileSize` (formatted, such as `'512 B'` or `'15.0 KB'`), and `downloadLink` |
| SS link | `{ sectionId, contentId?, linkText, path }` |
| HTML SS link | Inline `<a href="#" data-t4-sslink="..." data-section-id="..." data-content-id="...">linkText</a>` converted from a T4 `<t4 sslink_id="..." />` tag |
| Content Owner | User object with `id`, `type`, `username`, `firstName`, `lastName`, and `emailAddress` |
| Group Select | Array of `{ id, name, selected }` objects |
| Keyword Selector | `{ or: [...] }` structure |
| Repeater | Array of `{ name, fields }` with recursively resolved fields |

### Download a Media, File, or Image element

Media, File, and Image elements resolve to an object with a `downloadLink` — the URL the file is served from. The SDK gives you the URL, not the file bytes, so fetch them yourself when you need them server-side:

```typescript
const item = await t4.section(482).content.get(1234);

const photo = item.fields['Photo']; // a Media, File, or Image element
if (photo?.downloadLink) {
  const res = await fetch(photo.downloadLink);
  const buffer = Buffer.from(await res.arrayBuffer());
}
```

For File and Image elements, `downloadLink` is only present once the file is resolved — guard for it as above before fetching.

## Published URL

```typescript
const url = await t4.section(8463).content.url(11949, { channel: 1 });
// {
//   url: 'https://example.org/newsroom/2027/university-celebrates-record-graduation-numbers.php',
//   exists: true,
//   name: 'Dummy News Article 1',
//   isFulltext: true,
// }

const item = await t4.section(8463).content.get(11949);
await item.url({ channel: 'Sample Site' }); // in the item's language
```

When the item has its own fulltext page in that channel, `url` is that page, `isFulltext` is `true` and `name` is the item's name. Otherwise `url` is the section's URL, `isFulltext` is `false` and `name` is the section's name. `exists` is `false` when the URL can't be reached, usually because it hasn't been published yet.

`content.url(id, { channel?, language? })` takes the same options as [`section(id).url()`](./sections.md#published-url) and throws in the same cases. It doesn't read the item first, so an ID that isn't in the section returns the section's URL with `isFulltext: false`.

`item.url({ channel? })` uses the item's language and the section it was loaded from. A mirrored item has a URL in each of its sections, so load it from the section whose URL you want.

## Preview

```typescript
const preview = await t4.section(8463).content.preview(11949, { channel: 1 });
// { html: '<!doctype html>…', isFulltext: true }

const item = await t4.section(8463).content.get(11949);
await item.preview({ channel: 'Sample Site' }); // in the item's language
```

A content preview renders the item's fulltext page: the whole page with only that item, through the content layout the channel uses for fulltext pages. When the item's content type has no layout of that name, you get the section's page instead and `isFulltext` is `false`.

`content.preview(id, { channel?, language? })` takes the same options as [`section(id).preview()`](./sections.md#preview) and throws in the same cases. It also throws when the item isn't in the section (the error names the sections it is in), and a missing item rejects with a 404 `T4ApiError`.

`item.preview({ channel? })` uses the item's language and the section it was loaded from. It renders the saved item, not changes you haven't saved yet. Links and assets in the page need a signed-in browser session, as for section previews.

---

**Previous:** [Sections](./sections.md) · **Next:** [Content Types](./content-types.md)
