# Channels

Use `t4.channels` to list, inspect, create, update, delete and publish channels and microsites. A microsite is a channel that sits under a parent channel.

## List channels

```typescript
const channels = await t4.channels.list();
// [{ id: 1, name: 'Sample Site', description: '...', rootSectionId: 233 }]
```

A channel with microsites includes a `microSites` array. The property is omitted when the channel has no microsites.

```typescript
const channel = channels.find(item => item.microSites);
if (channel?.microSites) {
  for (const microsite of channel.microSites) {
    console.log(microsite.id, microsite.name, microsite.rootSectionId, microsite.parentId);
  }
}
```

## Get channel details

```typescript
const channel = await t4.channels.get(1);
```

| Property | Example or meaning |
|---|---|
| `name` | `'Sample Site'` |
| `description` | Channel description |
| `defaultLayout` | `'text/html'` |
| `defaultLanguage` | `'en'` |
| `rootSectionId` | `233` |
| `fileOutputPath` | `'/web/stage/htdocs/'` |
| `indexFileName` | `'index.php'` |
| `baseHref` | `'https://example.com'` |
| `siteRoot` | `'/'` |
| `publishUrl` | `'https://example.com'` |
| `defaultFullTextLayout` | Default fulltext layout |
| `fullTextExtension` | Fulltext file extension |
| `fileExtensions` | `['php', 'xml', 'json']`, sorted by priority |
| `languages` | `[{ code: 'en', name: 'English', charset: 'ISO-8859-15' }]` |
| `microSites` | `[{ id: 6, name: 'Microsite Test' }]` or `undefined` |
| `secondaryPublishLanguage` | `'es'`, or `''` for none |
| `pageLayout` | Name of the page layout applied to the root section, such as `'Homepage'` |
| `parentId` | The parent channel's ID for a microsite, otherwise `undefined` |

A page layout the instance doesn't recognise reads as `unknown (<id>)`. A channel with no page layout reads as `''` and must be given one before it can be saved.

## Create a channel

A channel publishes an existing section, so create the section first. Languages are given as codes (list them with [`t4.languages.list()`](./languages.md)) and the page layout by name.

```typescript
const channel = await t4.channels.create({
  name: 'Intranet',
  defaultLayout: 'text/html',
  rootSection: 8225,
  languages: ['en', 'es'],
  defaultLanguage: 'en',
  fileOutputPath: '/web/stage/htdocs/',
  indexFileName: 'index.html',
  siteRoot: '/',
  pageLayout: 'Homepage',
  defaultFullTextLayout: 'text/fulltext',
  fullTextExtension: 'html',
});
```

These options are required, as in the Terminalfour UI. The optional ones are `description`, `baseHref`, `publishUrl` and `secondaryPublishLanguage`.

Everything is checked before anything is sent. The call throws if a required option is blank, the root section doesn't exist, a language or the page layout can't be found, or the default or secondary language isn't one of the published languages. Errors list the available languages or page layouts.

## Create a microsite

Pass `parent` to create a microsite under a channel. A microsite takes its layout and languages from its parent, so those options aren't accepted.

```typescript
const microsite = await t4.channels.create({
  parent: channel.id,
  name: 'Campaign',
  rootSection: 8268,
  pageLayout: 'Homepage',
});
```

The root section must be the parent's root section or one of its descendants. The optional options are `description`, `baseHref`, `publishUrl`, `fileOutputPath`, `indexFileName`, `siteRoot`, `defaultFullTextLayout` and `fullTextExtension`.

## Update a channel

Both patterns work for channels and microsites, and send the same request.

```typescript
await t4.channels.update(channel.id, {
  description: 'Updated',
  languages: ['en'],
  pageLayout: 'Campaign',
});

const existing = await t4.channels.get(channel.id);
existing.description = 'Updated';
existing.languages = ['en', 'es'];
await existing.save();
```

| Option | Property |
|---|---|
| `name`, `description` | Same name |
| `defaultLayout`, `defaultLanguage`, `secondaryPublishLanguage` | Same name (channels only) |
| `languages` | Same name. Assign codes; names and charsets are filled in when you save (channels only) |
| `rootSection` | `rootSectionId` |
| `fileOutputPath`, `indexFileName`, `baseHref`, `siteRoot`, `publishUrl` | Same name |
| `defaultFullTextLayout`, `fullTextExtension` | Same name |
| `pageLayout` | Same name |

`update()` and `save()` apply the same checks as `create()`, but only to values you change. Settings you don't touch, including ones the SDK doesn't expose, are sent back as they were read. A channel's root section can only move to a section that is at or above the root section of each of its microsites. A microsite can't change the settings it inherits from its parent.

The SDK doesn't expose several channel settings, including language disclaimers, access control, personalisation, the pre-publish processor, media publish rules, the path case modifier, the convert-spaces options, channel cleanup, the pending version paths, publishing sections without content, the publish report level, the override extension, allowing scripts in direct edit and the file part separator. `save()` and `update()` send them back unchanged, and `create()` gives a new channel default values for them. `fileExtensions` can be read but not changed. Change these settings in the Terminalfour UI.

## Delete a channel

```typescript
await t4.channels.delete(channel.id);
```

Deleting a channel also deletes its microsites. The root sections are never deleted.

## Publish a channel

```typescript
const channel = await t4.channels.get(1);
await channel.publish();

await channel.publish({
  includeArchives: true,
  overridePublishPeriodRestriction: true,
  language: 'fr',
});
```

---

**Previous:** [Media Types](./media-types.md) · **Next:** [Navigation](./navigation.md)
