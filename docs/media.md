# Media

Use `t4.media` for files, `t4.mediaCategory(id)` for category operations, and `t4.mediaLibrary` for the complete category tree.

## Contents

- [Media items](#media-items)
- [Download a media file](#download-a-media-file)
- [Create and update media](#create-and-update-media)
- [Delete or purge media](#delete-or-purge-media)
- [Media categories](#media-categories)
- [Media library tree](#media-library-tree)

## Media items

### Get a media item

```typescript
const media = await t4.media.get(10928);
```

| Property | Example or meaning |
|---|---|
| `id` | `10928` |
| `name` | `'Cat Photo'` |
| `description` | `'A cat running through grass'` |
| `fileName` | `'cat-image.jpg'` |
| `fileSize` | `'28.7 KB'` |
| `mediaType` | `'Image'` |
| `mediaTypeId` | `1` |
| `language` | `'smxx'` |
| `version` | `'1.0'` |
| `status` | `'approved'` |
| `downloadUrl` | Download URL |
| `thumbnailUrl` | Thumbnail URL |
| `path` | `'Media Library » Images » Cats'` |
| `categories` | Category IDs, such as `[366]` |
| `fields` | Custom values, such as `{ 'Photo Credit': 'Jane Smith' }` |

### Download a media file

Downloading is supported, but the SDK gives you a **URL, not the file bytes**. There is no `download()` method — `t4.media.get(id)` returns a `MediaItem` whose `downloadUrl` points at the file over HTTP. Fetching the bytes is left to you, so you can stream, save, or forward them however your application needs.

```typescript
const media = await t4.media.get(10928);

console.log(media.downloadUrl);  // URL the file is served from
console.log(media.thumbnailUrl); // smaller preview image, where available

// Fetch the bytes yourself when you need them server-side:
const res = await fetch(media.downloadUrl);
const buffer = Buffer.from(await res.arrayBuffer());
```

- **`downloadUrl`** is the full file. It is present for every media item.
- **`thumbnailUrl`** is a smaller preview, only produced for media Terminalfour can thumbnail (such as images). For media with no thumbnail — a CSV, for example — it is an empty string, so check it before use.

### Non-binary media

CSS, JavaScript, PHP, and other non-binary media expose text content and a syntax type:

```typescript
const css = await t4.media.get(4635);
console.log(css.content);    // '* { box-sizing: border-box; }'
console.log(css.syntaxType); // 'css'

css.content = '* { color: red; }';
await css.save(); // the server increments the version
```

`syntaxType` is one of `'none'`, `'javascript'`, `'css'`, `'html'`, `'php'` and `'java'`. A syntax type the SDK doesn't recognise reads as `'unknown (<id>)'`, and saving other changes keeps it.

You can also replace a non-binary file. The stored text becomes the text of the new file, and `content` is refreshed to match:

```typescript
css.file = './new-styles.css';
await css.save();
```

After `save()` the item is re-read from the server, so `version`, `fileName`, `content` and the other stored values are current and you can keep saving the same object. The request uses the values the item held when you called `save()`. Changes you make while it is still running, including a different `file`, or adding, changing or deleting a value inside `fields`, are kept and sent by the next `save()`. If the save succeeds but the re-read fails or doesn't return a complete copy of this media item (id, name, version, status, categories and elements), `save()` throws an error saying so, with the original error on `error.cause`.

## Create and update media

### Create media

The SDK detects the media type from the file extension:

```typescript
const image = await t4.media.create({
  file: './hero-image.jpg',
  name: 'Hero Image',
  category: 391,
  description: 'Homepage hero',
});

const stylesheet = await t4.media.create({
  file: { file: new Blob(['body { color: red; }']), filename: 'styles.css' },
  name: 'Main Stylesheet',
  category: 355,
});
```

### Direct update

Unknown options throw before any request is sent. Supported options: `name`, `description`, `mediaTypeId`, `fields`, `file`, `content`, `syntaxType`.

```typescript
await t4.media.update(10928, {
  name: 'Renamed',
  description: 'Updated',
  file: './replacement.png', // optional replacement
});
```

### Mutable item

```typescript
const media = await t4.media.get(10928);
media.name = 'Updated Cat';
media.description = 'A fast cat';
media.fields['Photo Credit'] = 'New Photographer';
await media.save();
```

Assign `file` to replace the current file. The server increments the version on every save:

```typescript
media.file = './new-image.png';
await media.save();
```

`file` accepts a local path, HTTPS URL, Blob, or `{ file, filename }`. If the replacement has a different file type, such as replacing CSS with PNG, the SDK recalculates the media type and syntax type from the new extension.

## Delete or purge media

```typescript
await t4.media.delete(10928); // selects the category when the media is in one category
await t4.media.delete(10928, { categoryId: 366 }); // required for multiple categories
await t4.media.purge(10928); // permanent removal; media must be deleted first
```

## Media categories

`t4.mediaCategory(id)` creates a lightweight `MediaCategoryRef` without making an API request.

### Read and update a category

#### Direct update

Unknown options throw before any request is sent. Supported options: `name`.

```typescript
await t4.mediaCategory(367).update({ name: 'Renamed' });
```

#### Mutable item

```typescript
const category = await t4.mediaCategory(367).get();
console.log(category.id, category.name, category.path, category.lastModified);

category.name = 'Renamed';
await category.save();
```

`parentId` is the parent category's ID (`null` when there is none). Only `name` can be changed through `save()`; use `t4.mediaCategory(id).move(newParentId)` to change the parent.

### List media and subcategories

```typescript
const items = await t4.mediaCategory(367).list();
// [{ id, name, description, fileName, fileSize, mediaType, language, version, status, lastModified }]

const subcategories = await t4.mediaCategory(366).subcategories();
// [{ id, name, lastModified }]
```

`list()` fetches up to 10,000 items in one request. There is no paging: in a category with more than 10,000 items, the rest are left out of the result without an error.

### Create, delete, purge, or move a category

```typescript
const child = await t4.mediaCategory(367).addCategory({ name: 'New Folder' });

await t4.mediaCategory(500).delete();
await t4.mediaCategory(500).purge();
await t4.mediaCategory(500).move(367); // move under category 367
```

## Media library tree

```typescript
const tree = await t4.mediaLibrary.tree();
```

The result is the full category hierarchy as `MediaCategoryNode` objects with `id`, `name`, and optional `children`. Names in the tree have common HTML entities decoded, so a category stored as `Cats &amp; Dogs` reads as `Cats & Dogs`. `mediaCategory(id).get()` and `subcategories()` return names as stored.

---

**Previous:** [Page Layouts](./page-layouts.md) · **Next:** [Media Types](./media-types.md)
