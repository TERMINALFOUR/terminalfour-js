# Sections

`t4.section(id)` creates a lightweight `SectionRef` without making an API request. Use the reference to read or change that section.

## Contents

- [Read and update a section](#read-and-update-a-section)
- [Create, delete, purge, move, or mirror](#create-delete-purge-move-or-mirror)
- [Navigate the section tree](#navigate-the-section-tree)
- [Manage section configuration](#manage-section-configuration)
- [Publish](#publish)

## Read and update a section

```typescript
const section = await t4.section(233).get();
```

`get()` returns a mutable `SectionItem`:

| Property | Type | Mutable | Description |
|---|---|---|---|
| `id` | `number` | no | Section ID |
| `parentId` | `number \| null` | no | Parent section ID |
| `name` | `string` | yes | Section name |
| `show` | `boolean` | yes | Visible in navigation |
| `status` | `string` | yes | `'approved'`, `'pending'`, or `'inactive'` |
| `outputUri` | `string` | yes | Output URI for publishing |
| `filename` | `string` | yes | Output filename |
| `archive` | `boolean` | yes | Whether this is an archive section |
| `path` | `string \| null` | no | Breadcrumb path (`'Home » Site » Section'`) |
| `pathMembers` | `number[]` | no | Section IDs in the path |
| `lastModified` | `Date \| null` | no | Last modification date |
| `accessControl` | `{ active, enabled }` | no | Access control state |
| `mirrorOf` | `number \| null` | no | Source section ID when this section is a mirror; `null` otherwise |
| `mirrorOfPath` | `string \| null` | no | Breadcrumb of the mirror source; `null` when not a mirror |
| `customFields` | `Record<string, unknown> \| null` | yes | Resolved metadata content fields, or `null` |
| `metaDataTypeId` | `number \| null` | no | ID of the content type `customFields` come from; `null` when the instance has no section metadata content type, or when it couldn't be read |

### Direct update

Unknown options throw before any request is sent. Supported options: `name`, `show`, `status`, `outputUri`, `filename`, `archive`, `customFields`. These are the same properties the mutable item exposes.

Use `update()` when you already know the values to change. It loads the section, applies what you pass and saves it the same way `save()` does, so both patterns apply the same validation. An option you leave out keeps its current value, and only the custom fields you pass are changed:

```typescript
await t4.section(233).update({
  name: 'Renamed',
  show: false,
  status: 'pending',
  outputUri: 'new-uri',
  filename: 'new-file',
  archive: true,
  customFields: {
    Title: 'New Title',
  },
});
```

### Mutable item

Use `get()` and `save()` when you need to inspect the current section first:

```typescript
const section = await t4.section(233).get();
section.name = 'Renamed Section';
section.show = false;
section.outputUri = 'new-uri';
section.filename = 'new-file';
section.archive = true;
await section.save();
```
`customFields` is `null` when the instance has no section metadata content type configured, or when the section has no metadata content yet. Otherwise it is an object (empty if no fields are set). Assigning `customFields` on a section with no metadata content yet creates that content on `save()`.

Saving `customFields` throws `Cannot save customFields: no Section Meta Data content type is configured on this T4 instance` when the instance has no metadata content type. The SDK checks this before it saves anything, so the section is left unchanged.

The section and its custom fields are written in two steps: the section is saved first, then the custom fields. If writing the custom fields fails (for example a field value is invalid), the section changes have already been saved and are not rolled back. This applies to both `update()` and `save()`.

### Custom field types

`metaDataTypeId` is the content type that holds the section's custom fields. Read it with `contentTypes.get()` to find out what kind of element each field is, for example to pick the right form control:

```typescript
const section = await t4.section(233).get();
if (section.metaDataTypeId !== null) {
  const metaDataType = await t4.contentTypes.get(section.metaDataTypeId);
  for (const [name, field] of Object.entries(metaDataType.fields)) {
    console.log(name, field.type); // e.g. 'Title' 'Plain Text', 'Banner' 'Media'
  }
}
```

The content type also has a `Name` field. `customFields` leaves it out because it holds the section name.

`metaDataTypeId` is set on sections returned by `get()`, `update()`, `addSection()` and `duplicate()`. When a section has no metadata content type of its own, it falls back to the instance's section metadata content type, which is the type `save()` writes `customFields` with. If the SDK can't read the instance's section metadata content type, `get()` and `update()` still return the section, with `metaDataTypeId` set to `null`. `addSection()`, `duplicate()`, and `save()` or `update()` with changed `customFields` throw `Could not read the Section Meta Data content type from the instance configuration` before they change anything, with the original error as `cause`. Set `T4_DEBUG=1` to log the failure behind a `null`.

`save()` writes only the custom fields you changed. Changing a list in place (`section.customFields.Tags.push('Events')`) counts as a change, as does assigning a new value.

### Field length limits

T4 limits how long a section's name, filename, and output URI can be. The SDK checks these lengths before it sends anything and throws a clear error instead, so a too-long value fails fast:

```typescript
await t4.section(233).addSection({
  name: 'x'.repeat(51),
});
// Error: Section name is too long (51 characters). The maximum is 50.
```

The limits are read live from the T4 instance (they are instance-wide, so they are fetched once and cached), which means the SDK always uses whatever your instance enforces. On a typical instance they are:

| Field | Maximum length |
|---|---|
| Section name | 50 |
| Section filename | 50 |
| Section output URI | 50 |
| SEO keyphrases | 600 |

## Create, delete, purge, move, or mirror

### Create a child section

```typescript
const child = await t4.section(233).addSection({
  name: 'New Section',
  show: true,                              // default: true
  status: 'approved',                      // default: 'approved'
  customFields: { Title: 'Custom Title' }, // optional
});
```

The new section inherits channels, page layouts, access control, and metadata types from its parent.

When the instance has a section metadata content type configured, `addSection()` always creates a metadata content instance for the new section, whether or not you pass `customFields`. When you pass `customFields` and no metadata content type is configured, it throws before the section is created.

### Delete, purge, or move

```typescript
await t4.section(500).delete();   // soft delete (leaves the section inactive)
await t4.section(500).purge();    // permanent removal; section must be inactive first
await t4.section(500).move(233);  // move under section 233
```

`delete()` uses Terminalfour's dedicated delete endpoint, so the server applies its own rules: it checks your permissions and deletes every mirror of the section too. By default it refuses when other content links to the section; pass `{ mandatory: true }` to force it:

```typescript
await t4.section(500).delete({ mandatory: true });
```

`delete()` removes the whole section across **all languages** — the endpoint is not language-scoped, so there is no `language` option (passing one would be misleading).

`delete()` doesn't change the section's child sections. Only the section you delete becomes inactive; its children keep their status, for example approved. Because of that, `purge()` on one of those children throws (`Only inactive sections can be purged`). To remove the whole branch, call `purge()` on the deleted section: it removes the section and all of its child sections.

```typescript
await t4.section(500).delete();
await t4.section(500).purge();    // also removes every child section of 500
```

`move()` refuses when the destination is a mirror (a read-only section), since content placed there couldn't be edited or moved back out.

### Mirror a branch

Mirror this section's entire branch under a destination parent. A mirror is a read-only reflection of the source — the mirrored sections and their content stay in sync with the source.

```typescript
await t4.section(8817).mirror(8331); // mirror section 8817's branch under section 8331
```

The second argument retains link targets if needed:

```typescript
await t4.section(8817).mirror(8331, {
  retainLinkTargets: true,   // keep section/content link targets; default false
});
```

Whether access-control and section-metadata content is mirrored is governed by instance configuration (`hierarchy.mirrorAccessControlContent`, `hierarchy.mirrorSectionMetaData`), not by this call.

Mirroring must be enabled on the T4 instance. The SDK checks this first and throws a clear error if it is disabled, before attempting the operation. It also refuses when the destination is itself a mirror. Mirroring always applies to the whole branch below the source section.

#### Mirrored sections are read-only

A mirror reflects its source, so the SDK blocks edits to a mirrored section and its content, throwing an error that names the source section:

```typescript
await t4.section(8820).update({ name: 'x' });
// Error: Cannot modify section 8820: it is a mirror of section 8817 and is read-only.
//        Edit the source section instead.
```

Blocked on a mirror: `update`, `addSection`, `setPageLayouts`, `setMetaDatas`, `setEditRights`, `removeEditRights`, `setOwner`, `setContentTypes`, `removeContentTypes`, `SectionItem.save()`, and all content writes in the section (`content.create`/`update`/`delete`/`purge`/`approveAll`, and a content item's `save`/`approve`/`move`/`duplicate`).

Still allowed: `delete()` and `purge()` (how you remove a mirror), `move()`, `publish()`, and all reads. Detect a mirror via `mirrorOf` (see [Read and update a section](#read-and-update-a-section)).

The same read-only rule applies to the **destination** of a `move`, `mirror`, or `duplicate`: the SDK refuses to place a section or content into a mirror, since it would then be unremovable through these same guards.

### Duplicate a branch

Duplicate this section's entire branch under a destination parent. Unlike mirroring, this creates independent copies. The call returns the new branch root as a `SectionItem`.

```typescript
const copy = await t4.section(236).duplicate(794);
console.log(copy.id); // the new branch's root section ID
```

The second argument controls what is copied:

```typescript
await t4.section(236).duplicate(794, {
  content: 'duplicate',          // 'ignore' (default, structure only), 'duplicate', or 'mirror'
  copyPageLayouts: true,          // default true
  copyUserAccess: true,           // default true
  copyContentTypeAccess: true,    // default true
  retainLinkTargets: true,        // keep section/content link targets; default false
  language: 'fr',                 // optional; defaults to the client language
  timeoutMs: 15 * 60 * 1000,      // optional; defaults to 10 minutes
});
```

All options live in a single object (`DuplicateOptions`), including `language` and `timeoutMs`. `content` chooses how content is handled: `'ignore'` copies structure only, `'duplicate'` copies the content, `'mirror'` mirrors it.

> Duplicating a large branch can take some time — especially with `content: 'duplicate'` — because the server completes the whole copy before responding. The request times out after `timeoutMs` (10 minutes by default; raise it for very large branches). If it times out, the duplicate may have completed server-side regardless, so check the destination before retrying to avoid creating a second copy.

> `duplicate()` throws if the source section is a mirror, or if the destination is a mirror.

## Navigate the section tree

### Direct children

Use `subsections()` for a one-level lookup:

```typescript
const children = await t4.section(233).subsections();
// [{ id: 500, name: 'Child', lastModified: Date }]
```

`subsections()` returns a `SubsectionList` — an array of child-section summaries that also carries `setOrder()` and `reorder()` (see [Reorder subsections](#reorder-subsections)). It behaves like a normal array everywhere else.

### Reorder subsections

The `SubsectionList` returned by `subsections()` can reorder the direct children of a section. Both methods call the API immediately and keep the list's in-memory order in sync.

Move a single subsection with `reorder(sectionId, options)` — exactly one of `position`, `before`, `after`, or `to`:

```typescript
const children = await t4.section(233).subsections();

await children.reorder(500, { position: 2 });  // move to the 2nd position (1-based)
await children.reorder(500, { before: 540 });   // place immediately before another child
await children.reorder(500, { after: 560 });    // place immediately after another child
await children.reorder(500, { to: 'first' });   // move to the front
await children.reorder(500, { to: 'last' });     // move to the end
```

Replace the whole order with `setOrder(ids)`, passing every child section ID exactly once:

```typescript
const children = await t4.section(233).subsections();
await children.setOrder([560, 500, 540]);
```

If the array omits a child that is present, includes an unknown ID, or repeats one, `setOrder()` throws a descriptive error and makes no changes. `reorder()` sends one move request; `setOrder()` sends one move per child in sequence, so it is **not atomic** — a mid-sequence failure leaves earlier moves applied.

> **Auto-sorted parents and pinned children.** A parent can sort its children automatically (alphabetically, by date). You can still pin a few children to the top or bottom and order those manually. The SDK lets you reorder pinned children and children of manually-sorted parents. If you try a move the parent won't allow (a non-pinned child in an auto-sorted parent, or a pinned child outside its block), Terminalfour rejects it and the SDK throws a clear error.
>
> The list reflects the children in the requested language. For a parent that mixes languages, reorder one language at a time.

> A mirrored section is read-only, so reordering its children (`setOrder()`/`reorder()`) throws when the parent section is a mirror.

### Find mirror sections

When a section is the source of one or more mirrors, `mirrors()` returns a `SectionRef` for each section that mirrors it:

```typescript
const mirrors = await t4.section(1413).mirrors();
for (const ref of mirrors) {
  const section = await ref.get();
  console.log(section.id, section.path);
}
```

A section can be mirrored to several places, so this is always an array. If the section is not a mirror source, `mirrors()` throws:

```
Section 1413 is not the source of any mirror (sourceOfMirror is false).
```

(Detect a source without calling `mirrors()` by reading `sourceOfMirror` — not currently surfaced on `SectionItem`; `mirrors()` checks it internally.)

### Full tree or subtree

```typescript
const tree = await t4.siteStructure.tree(); // full site structure
const subTree = await t4.section(6758).tree(); // subtree from section 6758
```

Tree nodes contain `id`, `name`, `status`, and the optional properties below. `siteStructure.tree()` retrieves the entire hierarchy in one request, so prefer `subsections()` for lighter lookups on large sites.

| Property | Description |
|----------|-------------|
| `show` | `true` when the section is shown in navigation (same as `show` on a section). |
| `link` | `true` when the section is a link. |
| `mirrorType` | `'none'` (not a mirror), `'source'` (the source of one or more mirrors) or `'mirror'`. |
| `archive` | `true` when the section is archived. |
| `children` | Child nodes. Left out on leaf sections. |

`show`, `link`, `mirrorType` and `archive` are left out when the server does not return them.

Find sections hidden from navigation without a request per section:

```typescript
import type { SectionTreeNode } from '@terminalfour/terminalfour-js';

function findHidden(node: SectionTreeNode): SectionTreeNode[] {
  const hidden = node.show === false ? [node] : [];
  return hidden.concat((node.children ?? []).flatMap(findHidden));
}

const hiddenSections = findHidden(await t4.siteStructure.tree());
```

## Manage section configuration

### Channels

```typescript
const channels = await t4.section(233).channels();
// [{ id: 1, name: 'Default Channel' }]
```

### Owner

```typescript
const owner = await t4.section(233).owner();
// { id: 30, type: 'admin', username: 'j.smith',
//   firstName: 'Jane', lastName: 'Smith', emailAddress: 'jane@example.com' }
```
`type` is the user's level: `'admin'`, `'power-user'`, `'moderator'`, `'contributor'`, or `'visitor'`.

`owner()` returns `null` when the section has no owner. Owners are set per language, so pass `{ language }` to read another language's owner. A section doesn't inherit its parent's owner.

Set or clear the owner with `setOwner()`. It changes one language at a time; other languages keep their own owner.

```typescript
await t4.section(233).setOwner(30);                      // user 30 owns section 233 in the default language
await t4.section(233).setOwner(30, { language: 'es' });  // the Spanish owner
await t4.section(233).setOwner(null);                    // remove the owner
```

`setOwner()` checks that the user exists before saving, so it needs an API key that can read users, such as an administrator key. It throws when the user doesn't exist or the ID isn't a positive whole number. Disabled users can be owners.

A section can only have an owner in a language it has a name in. To set the owner in another language, name the section in that language first:

```typescript
await t4.section(233).update({ name: 'Noticias' }, { language: 'es' });
await t4.section(233).setOwner(30, { language: 'es' });
```

### Metadata

```typescript
const meta = await t4.section(233).metaDatas();
// { 'og:title': 'Page Title', 'description': 'A description' }

await t4.section(233).setMetaDatas({
  'og:title': 'New Title',
  'description': 'Updated description',
});
```

`setMetaDatas()` merges the supplied values with existing metadata. It does not replace the whole object. Invalid tag names produce an error that lists the valid options.

### Page layouts

```typescript
const layouts = await t4.section(233).pageLayouts();
// [
//   {
//     channel: { id: 1, name: 'Default Channel' },
//     pageLayout: { id: 5, name: 'Main Layout', inherited: false },
//     childPageLayout: { id: 10, name: 'Child Layout' },
//   },
//   {
//     channel: { id: 3, name: 'Preview' },
//     pageLayout: { id: 3446, name: 'Preview Layout', inherited: true },
//     childPageLayout: null,
//   },
// ]
```

| Value | Meaning |
|---|---|
| `pageLayout` | Layout applied to this section. `inherited: true` means it comes from a parent. |
| `childPageLayout` | Layout that descendant sections inherit. |

Set layouts by channel. The operation is additive, so it changes only the channels you pass:

```typescript
await t4.section(233).setPageLayouts([
  { channelId: 1, pageLayout: 99 },
  { channelId: 3, childPageLayout: 200 },
]);

await t4.section(233).setPageLayouts([
  { channelId: 1, pageLayout: null }, // clear this layout
]);
```

### Edit rights

```typescript
const rights = await t4.section(233).editRights();
// {
//   users: [{ id, username, firstName, lastName, emailAddress, inherited: false }],
//   groups: [{ id, name, inherited: true }]
// }

await t4.section(233).setEditRights({ users: [30, 61], groups: [1] });
await t4.section(233).removeEditRights({ users: [30] });
```

`setEditRights()` adds and deduplicates rights.

### Content types

```typescript
const types = await t4.section(233).contentTypes();
// [{ id: 44, name: 'Article', description: '...', scope: 'branch', inherited: false }]

await t4.section(233).setContentTypes([
  { id: 44, scope: 'branch' },
  { id: 343, scope: 'section' },
]);

await t4.section(233).removeContentTypes([44]);
```

`setContentTypes()` merges the supplied types with the existing configuration.

`inherited: true` marks a content type the section gets from a parent section. Changes to the parent's content types carry through to it, and saving the section through the SDK doesn't change that. To stop a type following the parent, pass it to `setContentTypes()`: it becomes the section's own and stays when the parent removes it. `removeContentTypes()` throws for an inherited type and writes nothing; remove it from the section it is inherited from. Removing a type the section set itself, when a parent also passes it down, leaves it on the section as inherited. IDs that aren't on the section are ignored; if none of them is, the section isn't saved.

## Publish

```typescript
await t4.section(237).publish(); // single section; selects the channel if there is only one
await t4.section(237).publish({ branch: true }); // entire branch
await t4.section(237).publish({ channelId: 1, branch: true }); // selected channel
```

When a section belongs to multiple channels, you must supply `channelId`. Otherwise, the SDK throws an error that lists the available channels.

---

**Previous:** [Getting Started](./getting-started.md) · **Next:** [Content](./content.md)
