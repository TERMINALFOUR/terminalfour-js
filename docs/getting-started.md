# Getting Started

Install and configure terminalfour-js in server-side TypeScript code, then verify the connection and choose language and cache settings.

## Install

```bash
npm install @terminalfour/terminalfour-js
```

The package includes TypeScript declarations and supports both ESM (`import`) and CommonJS (`require`). It requires **Node 18 or later** because it uses the built-in `fetch`, `FormData`, and `Error.cause`. We recommend using the latest LTS release of Node.

## Create a client

```typescript
import { T4Client } from '@terminalfour/terminalfour-js';

const t4 = new T4Client({
  baseUrl: 'https://mysite.edu/terminalfour/rs',
  apiToken: 'your-api-token',
});
```

### Configuration

| Option | Type | Default | Description |
|---|---|---|---|
| `baseUrl` | `string` | required | T4 instance REST API URL |
| `apiToken` | `string` | required | API authentication token |
| `language` | `string` | `'en'` | Default language for supported operations |
| `concurrency` | `number` | `10` | Maximum parallel HTTP requests. Must be a positive integer; anything else throws at construction |
| `userAgent` | `string` | — | Identifier prepended to the SDK's `User-Agent` header |
| `retry` | `RetryConfig \| false` | on (conservative) | Automatic retry with backoff for transient GET failures. See [Automatic retry](#automatic-retry-for-transient-failures) |

### `baseUrl` requirements

`baseUrl` must be an absolute `http` or `https` URL. The client strips trailing slashes, so these values are equivalent:

```typescript
baseUrl: 'https://mysite.edu/terminalfour/rs'
baseUrl: 'https://mysite.edu/terminalfour/rs/'
```

The constructor rejects a value that is not a parseable absolute URL or uses a protocol other than `http` or `https`:

```typescript
new T4Client({ baseUrl: 'mysite.edu/terminalfour/rs', apiToken: '...' });
// Error: T4Client baseUrl "mysite.edu/terminalfour/rs" is not a valid absolute URL.
```

**Important:** An `http://` URL logs a warning because every request sends the API token in an `Authorization` header, and plain HTTP transmits it in cleartext. Always use `https://` unless you are testing against a local instance.

## Keep the client server-side

The `apiToken` grants full read/write access to your T4 instance. Browser bundles are publicly readable, so sending the token to front-end code exposes it to every visitor, regardless of your application's authentication.

The SDK prevents this by throwing when code constructs a client in a browser. You cannot disable this check.

```typescript
// Browser code: throws
new T4Client({ baseUrl, apiToken });
// Error: T4Client cannot be used in a browser. The apiToken is a full-privilege
// credential and anything in front-end code is publicly readable...
```

Construct the client in an API route, serverless function, or backend service. Return only the data the browser needs:

```typescript
const t4 = new T4Client({
  baseUrl: process.env.T4_BASE_URL!,
  apiToken: process.env.T4_API_TOKEN!,
});

const items = await t4.section(482).content.list();
// Return `items` from your server endpoint. The token stays on the server.
```

The guard checks for both `window` and `window.document`, so it blocks only browser environments. Node, Deno, Bun, Cloudflare Workers, similar edge runtimes, and Web Workers continue to work.

CI runs on Node only, so Deno, Bun and edge runtimes are untested. The SDK relies on standard globals that those runtimes provide (`fetch`, `FormData`, `Blob`, `URL`, `URLSearchParams`, `AbortSignal.timeout`, `structuredClone`, `setTimeout` and `Error.cause`), so they are expected to work. A local file path (`'./photo.jpg'`) and a Node.js readable stream need Node; on other runtimes, pass a URL or a `Blob` instead.

## Set the language

Configure a client default when you need a language other than `en`:

```typescript
const t4 = new T4Client({
  baseUrl: 'https://mysite.edu/terminalfour/rs',
  apiToken: 'your-api-token',
  language: 'fr',
  concurrency: 5,
});
```

For sections, content, and lists, the SDK resolves language in this order:

1. Per-call `{ language }` option
2. Client `language`
3. `'en'`

```typescript
await t4.section(482).content.list();                  // uses client default 'fr'
await t4.section(482).content.list({ language: 'de' }); // overrides this call
```

Other resources use fixed languages:

| Resource | Language |
|---|---|
| Media items | `smxx` (language-independent) |
| Media categories and media library | `en` |
| Page layouts, content layouts, channels, groups, and users | `en` |

## Identify your traffic with a User-Agent

Every request the SDK makes carries a `User-Agent` header identifying the SDK and its version, so your T4 instance's access logs can distinguish SDK traffic from other API consumers and attribute it to a specific SDK release:

```
User-Agent: Terminalfour-JS-SDK/<version>
```

The version is baked in from the SDK's `package.json` when the package is built, so it always matches the installed release — nothing to update by hand, and it stays correct even when the SDK is bundled into your application.

To attribute traffic to a particular downstream application, pass a `userAgent`. It is **prepended** before the SDK default (separated by a single space), never a replacement. Your application leads, so logs identify the application first and the SDK second, while the SDK identity and version always stay present for diagnostics:

```typescript
const t4 = new T4Client({
  baseUrl: 'https://mysite.edu/terminalfour/rs',
  apiToken: 'your-api-token',
  userAgent: 'MyCustomApplication/1.0.1',
});

// Resulting header:
// User-Agent: MyCustomApplication/1.0.1 Terminalfour-JS-SDK/<version>
```

Follow the usual `User-Agent` convention of whitespace-separated `product/version` tokens. Blank or whitespace-only values are ignored, leaving just the SDK default. The header applies to every request, including multipart media uploads, and cannot be overridden per request.

## Automatic retry for transient failures

Transient failures — rate limiting (`429`), momentary unavailability (`502`/`503`/`504`), and network blips (dropped connections, DNS hiccups) — happen on real instances and networks. The SDK retries these automatically with exponential backoff, so a brief blip doesn't abort a whole operation. Retry is **on by default** with a conservative budget.

Only **GET** requests are retried. GETs are safe to repeat; other methods (`POST`, `PUT`, `DELETE`) are never auto-retried, so a write that may have taken effect server-side is never duplicated by a retry.

```typescript
const t4 = new T4Client({
  baseUrl: 'https://mysite.edu/terminalfour/rs',
  apiToken: 'your-api-token',
  retry: {
    maxRetries: 2,                  // retries after the first attempt (0 disables)
    retryOn: [429, 502, 503, 504],  // status codes treated as transient
    baseDelayMs: 500,               // exponential backoff base
    maxDelayMs: 10_000,             // cap on any single backoff
    respectRetryAfter: true,        // honour a Retry-After header, overriding backoff
  },
});
```

| Option | Type | Default | Description |
|---|---|---|---|
| `maxRetries` | `number` | `2` | Retries after the initial attempt. `0` disables retry |
| `retryOn` | `number[]` | `[429, 502, 503, 504]` | Status codes retried (GET only) |
| `baseDelayMs` | `number` | `500` | Exponential backoff base |
| `maxDelayMs` | `number` | `10000` | Maximum delay any single backoff can reach |
| `respectRetryAfter` | `boolean` | `true` | Honour a `Retry-After` header (seconds or HTTP-date), overriding the computed delay |

Behaviour notes:

- **Network errors** (a `T4ApiError` with `statusCode: 0`) are always retried for GET, regardless of `retryOn` — except a body-read failure after the server already responded (`bodyReadFailed`), which is never retried because the operation may have completed.
- **Backoff uses full jitter** — a random delay in `[0, min(maxDelayMs, baseDelayMs × 2^attempt)]` — to avoid retry storms when many requests fail at once.
- **`Retry-After`** (on a `429`/`503`) overrides the computed backoff when `respectRetryAfter` is on, clamped to `maxDelayMs`.
- **Timeouts stay per-attempt:** `timeoutMs` applies to each attempt, so total time is bounded by the attempts plus their backoff.
- Retries cooperate with the concurrency limiter — a request waiting out its backoff releases its slot so other requests keep flowing.

Disable retry entirely with `retry: false` (or `maxRetries: 0`):

```typescript
const t4 = new T4Client({ baseUrl, apiToken, retry: false });
```

## Inspect the T4 instance

The client provides five read-only platform methods:

| Method | Returned data | Example property |
|---|---|---|
| `about()` | T4 version, uptime, OS, Java, and servlet details | `info.t4.version` is `'8.4.2-FINAL'`; `info.t4.uptime` is a `Date`; `info.os.name` is `'Linux'`; `info.java.version` is `'11.0.18'` |
| `database()` | Database connection details | `db.name` is `'MySQL'`; `db.version` is `'8.0.32'` |
| `environment()` | Environment configuration | `env['max_upload_size']` is `'50000'` |
| `config()` | Preview & Publish and advanced settings, typed | `config.retainFullFilenames` is `true`; `config.advanced.fileManagement?.maximumUploadSize` is `50000` |
| `licence()` | Licence usage | `lic.remaining` may be `14121` content items |

```typescript
const info = await t4.about();
const db = await t4.database();
const env = await t4.environment();
const lic = await t4.licence();
const config = await t4.config();
```

### Instance configuration

`config()` returns every option on the Preview & Publish configuration page, plus the Advanced configuration page, as one read-only object with friendly names and typed values (booleans, numbers, strings and arrays). It cannot change settings.

```typescript
const config = await t4.config();

config.retainFullFilenames;              // true
config.avoidFilenameClashes;             // true
config.generateMediaCategories;          // true
config.mediaOutputDirectory;             // ''
config.replaceSpacesInFilenamesWith;     // '-'
config.filenameMaxNumberChars;           // 0
config.ignoreNamesOnPublish;             // ['T4 Footer', 'Sidebar']
config.instantPublish.enabledChannels;   // [1]
config.advanced.fileManagement?.maximumUploadSize;  // 50000
```

- Preview & Publish options sit at the top level. The `publish`, `general`, `preview`, `schedule` and `notifications` group names are dropped. `instantPublish` stays nested.
- Advanced options are nested under `advanced` by group.
- An option your T4 version does not have is `undefined`.
- Options the SDK cannot map are returned under `other`, keyed by their original names, so nothing is lost.
- `ignoreNamesOnPublish` is stored per channel. When one channel has a list, it is returned as `ignoreNamesOnPublish`. When several channels have lists, `ignoreNamesOnPublish` is `undefined` and every list is in `ignoreNamesOnPublishByChannel`, keyed by channel ID.
- Options whose names would collide, options the SDK can't convert, and options that would replace a property the SDK creates (`other`, `advanced`, `instantPublish` or `ignoreNamesOnPublishByChannel`) are kept under `other` with their original names instead of failing the read.
- Only the Preview & Publish setting `ignoreNamesOnPublish-<channel>` is read as a per-channel setting. Any other name that ends in `-1`, `-2` and so on keeps that ending, for example `advanced.brand['label-1']`.
- Advanced groups can contain subgroups, such as `config.advanced.sso?.saml?.maxAuthenticationAge`.
- Lists of channel, content type and integer IDs are arrays of numbers.
- If a configuration page returns something other than an options list (for example a login page), `config()` throws and the next call tries again. Nothing is cached.
- The configuration objects have no prototype, so read them by property name and don't call `hasOwnProperty` on them.
- Every value is read-only, and an Advanced group your T4 version doesn't have is `undefined`, so use `config.advanced.fileManagement?.maximumUploadSize`.
- The result is cached for 5 minutes. `t4.clearCache()` forces a fresh read.

## Content approval and default status

Terminalfour has an approval workflow, and the SDK follows the UI's default: content you create or save **without** an explicit `status` is set to `'pending'`, not approved. Pending content is held for review and is **not published** until it is approved.

```typescript
// Defaults to 'pending' — held for review, not published
await t4.section(482).content.create({ type: 44, name: 'Draft Post', fields: { Title: 'Hi' } });

// Explicitly approved — ready to publish
await t4.section(482).content.create({ type: 44, name: 'Live Post', status: 'approved', fields: { Title: 'Hi' } });
```

This applies to `content.create()`, `content.update()`, and a content item's `save()`. Pass `status: 'approved'` (or call `item.approve()`) when you want content to be approved. See [Content](./content.md) for the full status model.

## Debug requests

Set `T4_DEBUG=1` to log HTTP requests and internal warnings:

```bash
T4_DEBUG=1 node my-script.js
```

## Refresh cached data

The SDK caches content type templates, list values, element type definitions, and other lookup data for five minutes. You can clear every SDK cache after changing configuration during with:

```typescript
t4.clearCache();
```

These caches are shared across the whole client, so reuse a single `T4Client` instance for the life of your task. Traversing the hierarchy — for example fetching and updating content across many sections with `t4.section(id)` — reuses cached element types and content type definitions instead of re-fetching them for each section. Creating a new `T4Client` per section would defeat this, so avoid that in loops.

Editing a content type through this client (`contentTypes.update()`, `ContentType.save()`, and so on) clears these caches for you, so your changes show up on the next read. Call `clearCache()` manually only for changes made outside this client instance.

A lookup that fails, for example because of a timeout, is never cached. The call that needed it throws, and the next call tries again.

---

**Next:** [Sections](./sections.md)
