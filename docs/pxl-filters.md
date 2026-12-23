# PXL Filters

Use `t4.pxlFilters` to manage the PXL filters set up in Administration > Settings > CDN/PXL. Layouts refer to a filter by its ID (`pxl-filter-id`), so a build can create the filters it needs and check an ID exists before writing it into a layout.

## PXL must be enabled

Every operation first checks that PXL is enabled and connected on the instance, using the same check the Terminalfour UI uses before it shows PXL options. When PXL is not enabled, the call throws before any other request:

```
PXL is not enabled on this Terminalfour instance. Enable and connect PXL in Administration > Settings > CDN/PXL before managing PXL filters.
```

The answer is cached for five minutes, because Terminalfour contacts AWS to work it out. `t4.clearCache()` clears it, and a failed check is never cached.

PXL filters can only be managed by administrators.

## List and read PXL filters

```typescript
const filters = await t4.pxlFilters.list();
// [{ id: 2, name: 'WebP 640', description: 'Responsive images' }]

const filter = await t4.pxlFilters.get(2);
console.log(filter.filterUrl); // 'fit-in/640x2000/filters:format(webp)'
```

The list has `id`, `name` and `description`. Use `get()` for the `filterUrl`.

| Property | Meaning |
|---|---|
| `name` | Filter name |
| `description` | Filter description |
| `filterUrl` | The filter rule PXL applies, such as `'fit-in/640x2000/filters:format(webp)'` |

## Create a PXL filter

```typescript
const filter = await t4.pxlFilters.create({
  name: 'WebP 960',
  filterUrl: 'fit-in/960x2000/filters:format(webp)',
  description: 'Responsive images', // optional; default: ''
});
console.log(filter.id);
```

`name` and `filterUrl` are required. A blank value throws before any request is sent.

A name can only contain letters, digits and spaces, as in the admin screen, so `WebP/640` or `WebP-640` throws `PXL filter name "WebP/640" can only contain letters, digits and spaces` before any request. Letters and digits from any language are accepted.

Names must also be unique, ignoring letter case and surrounding spaces, as in the admin screen. The Terminalfour API itself accepts any name and duplicates, so the SDK checks: `create()`, and `update()` or `save()` with a changed name, throw `A PXL filter named "WebP 960" already exists (id 3). PXL filter names must be unique.` before anything is written. A filter can keep its own name, or change only its letter case. Both name rules apply only to a new or changed name, so a filter created elsewhere with a name that breaks them can still be saved.

## Update a PXL filter

### Direct update

Unknown options throw before any request is sent. Supported options: `name`, `description`, `filterUrl`.

```typescript
await t4.pxlFilters.update(2, { filterUrl: 'fit-in/960x4000/filters:format(webp)' });
```

### Mutable item

```typescript
const filter = await t4.pxlFilters.get(2);
filter.name = 'WebP 960 tall';
await filter.save();
```

## Delete a PXL filter

```typescript
await t4.pxlFilters.delete(2);
```

---

**Previous:** [Handlebars](./handlebars.md) · **Next:** [Error Handling](./error-handling.md)
