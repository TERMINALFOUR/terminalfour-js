# Error Handling

The SDK distinguishes API failures from client-side validation errors. Enable debug logging when you need request-level detail.

## Handle API errors

API failures throw `T4ApiError`. Check its properties to identify the failed request and response:

```typescript
import { T4Client, T4ApiError } from '@terminalfour/terminalfour-js';

try {
  await t4.section(482).content.get(99999);
} catch (error) {
  if (error instanceof T4ApiError) {
    console.error(error.statusCode);    // 404
    console.error(error.statusText);    // '404'
    console.error(error.requestMethod); // 'GET'
    console.error(error.requestUrl);    // full URL
    console.error(error.responseBody);  // parsed response body
    console.error(error.cause);         // original error for network failures
  }
}
```

| Property | Description |
|---|---|
| `statusCode` | HTTP status code |
| `statusText` | HTTP status text |
| `requestMethod` | Request method |
| `requestUrl` | Full request URL |
| `responseBody` | Parsed JSON when the error body is JSON, otherwise the raw text (e.g. a plain-text or HTML `502` from a proxy) |
| `cause` | Original error for network failures |
| `bodyReadFailed` | `true` when response headers arrived but reading the body failed |

### Transport-level failures

Two failures have no usable HTTP result, so the SDK reports both with `statusCode: 0` rather than a misleading HTTP status:

| Situation | `statusCode` | `statusText` | `bodyReadFailed` |
|---|---|---|---|
| `fetch` never connects (DNS failure, connection refused, timeout before response) | `0` | `'Network Error'` | `false` |
| Headers arrived, then the body read failed (stream dropped or timed out mid-body) | `0` | `'Response Stream Error'` | `true` |

A thrown `T4ApiError` therefore **never** carries a 2xx `statusCode`, so retry logic that branches on `statusCode` (for example "retry on network or 5xx") behaves predictably.

The second case needs extra care: because the server already sent `200` headers, the server-side operation may have **completed** even though the SDK could not read the body — common for long operations such as section duplication. Check `bodyReadFailed` before retrying a write, so you don't duplicate work:

```typescript
try {
  await t4.section(482).duplicate(500);
} catch (error) {
  if (error instanceof T4ApiError && error.bodyReadFailed) {
    // Headers came back but the body read failed. The duplicate may already
    // exist server-side — verify before retrying rather than blindly retrying.
  } else if (error instanceof T4ApiError && error.statusCode === 0) {
    // Never connected — safe to retry.
  }
}
```

Prefer the `bodyReadFailed` flag over inspecting `statusText`: the flag is the stable, machine-checkable signal.

### Automatic retry

The SDK retries transient failures for **GET** requests automatically — `429`/`502`/`503`/`504` and network errors (`statusCode: 0`) — with exponential backoff, so a `T4ApiError` from a GET surfaces only after the retry budget is exhausted. A body-read failure (`bodyReadFailed`) is never retried, because the server may already have acted. Non-GET methods are never auto-retried. This is on by default and configurable (or disabled) via the `retry` client option — see [Automatic retry for transient failures](./getting-started.md#automatic-retry-for-transient-failures).

## Handle validation errors

Client-side validation throws standard `Error` instances. Messages include the value that failed and valid options when available.

```typescript
await t4.section(482).content.create({
  type: 44,
  name: 'Test',
  fields: { Nonexistent: 'value' },
});
// Error: Unknown field "Nonexistent" on this content type.
//        Valid fields are: "Title", "Body", "Category"
```

Other examples:

```text
Error: Invalid list value "Medium" for field "Size".
       Valid options are: "Large", "Small"

Error: Username is required
```

The final error can result from a call such as:

```typescript
await t4.users.create({ username: '', ... });
```

### Required fields

Creating an asset without its required `name` (or other required input) throws before any request is sent, so you get a clear message instead of an opaque API error:

```text
Error: Section name is required
Error: Content name is required
Error: Layout name is required
Error: Media name is required
Error: Media file is required
```

The same protection applies on update: you cannot blank out a name that is already set. Omitting `name` leaves it unchanged, but setting it to an empty or whitespace-only string is rejected — through both the resource `update()` method and the mutable `get()` → modify → `save()` pattern:

```typescript
const section = await t4.section(482).get();
section.name = '';
await section.save();
// Error: Section name is required

await t4.section(482).update({ name: '   ' });
// Error: Section name cannot be empty
```

This covers content types, content items, sections, lists, groups, page layouts, media, media types, media categories, navigation objects, and Handlebars helpers/partials.

## Unknown update options

Every `update()` rejects an option it does not support before any request is sent, so a misspelt or unsupported option fails straight away:

```typescript
await t4.section(233).update({ title: 'News' });
// Error: Unknown option "title" for section.update(). Supported options: name, show, status, outputUri, filename, archive, customFields
```

`contentTypes.update()` also checks the keys of each `addFields` and `updateFields` entry.

## Unknown option values

An option that takes one of a fixed set of values throws when it's given anything else, before any request is sent. The value is never replaced by a default:

```typescript
await t4.section(233).content.create({ type: 44, name: 'News', fields: {}, status: 'aproved' });
// Error: Unknown status "aproved". Valid options: approved, pending, inactive, draft
```

This applies to content and section `status`, content type `minUserLevel`, user `userLevel`, media `syntaxType`, and navigation properties such as `menuDisplayType`, `subNavigationType`, `sortType` and `fetchMethod` (`Invalid menuDisplayType "sideways". Valid options: normal, dropdown`), on create and on save. When you save content, a section, a content type or a media item, an unchanged `status`, `minUserLevel` or `syntaxType` read from Terminalfour is sent back as it is, even one the SDK doesn't recognise, such as a status read as `'unknown (5)'` or a syntax type read as `'unknown (9)'`. User `save()` always checks `userLevel`, changed or not.

## Enable debug logging

Set `T4_DEBUG=1` to print HTTP requests and internal warnings:

```bash
T4_DEBUG=1 node my-script.js
```

Graceful degradation paths, including failed media lookups and group name resolution, log through `debugWarn`. These messages appear only when `T4_DEBUG=1`.

## Clear stale cache data

Content type writes through the SDK — `contentTypes.create()`, `contentTypes.update()`, `contentTypes.delete()`, and `ContentType.save()` (including `addField`/`removeField`) — clear the SDK's caches automatically, so a content type edit is reflected on the next read without any extra step.

You still need to clear the cache manually when configuration changes **outside** this SDK instance — for example content type, list, or other changes made in the T4 UI or by another process while your client is running:

```typescript
t4.clearCache();
```

This clears cached content type templates, list values, element types, meta tags, group trees, and media types immediately.

---

**Previous:** [Handlebars](./handlebars.md) · **Next:** [TypeScript Reference](./typescript.md)
