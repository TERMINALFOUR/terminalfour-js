# Languages

Use `t4.languages` to list, read, add, change and delete the languages configured on the instance (*System Administration > Languages* in Terminalfour). Channels publish a subset of these languages; see [Channels](./channels.md).

## List languages

```typescript
const languages = await t4.languages.list();
// [{ code: 'en', name: 'English', charset: 'ISO-8859-15', disclaimer: '' },
//  { code: 'es', name: 'Spanish', charset: 'UTF-8', disclaimer: '' }]
```

Use the codes wherever the SDK takes a language, such as `languages` and `defaultLanguage` in `channels.create()`.

| Property | Example or meaning |
|---|---|
| `code` | `'en'`. Identifies the language and can't be changed |
| `name` | `'English'` |
| `charset` | Character encoding used when publishing, such as `'UTF-8'` |
| `disclaimer` | Default text shown where content isn't translated, or `''`. A channel can set its own disclaimer instead |

Every method matches codes without case, as Terminalfour does, so `get('ES')`, `update('ES', ...)` and `delete('ES')` all act on `es`. A language you get back always has the code as stored.

## Get a language

```typescript
const spanish = await t4.languages.get('es');
```

`get()` returns a mutable `Language` with the same properties. `get('ES')` returns `{ code: 'es', ... }`.

## Add a language

```typescript
const french = await t4.languages.create({ code: 'fr', name: 'French' });
// { code: 'fr', name: 'French', charset: 'UTF-8', disclaimer: '' }

await t4.languages.create({
  code: 'ja',
  name: 'Japanese',
  charset: 'Shift_JIS',
  disclaimer: 'This page has not been translated yet.',
});
```

`code` and `name` are required. `charset` defaults to `'UTF-8'` and `disclaimer` to `''`. Code, name and charset are trimmed. The charset isn't checked against a list of encodings, so make sure it's one your site can publish.

`create()` throws before anything is sent when:

- the code, name or charset is blank,
- the code contains anything other than letters, digits, `-` and `_`,
- a value is longer than the instance allows (for example, 7 characters for the code and 30 for the name), or
- a language with the same code already exists. Codes are compared without case, so `FR` matches `fr`.

## Update a language

The code can't be changed. Update the name, charset or disclaimer.

### Direct update

```typescript
await t4.languages.update('es', { disclaimer: 'Esta página aún no está traducida.' });
```

`update()` accepts `name`, `charset` and `disclaimer`, and returns the saved `Language`. An unknown option throws.

### Mutable item

```typescript
const spanish = await t4.languages.get('es');
spanish.name = 'Español';
await spanish.save();
```

The name and charset are trimmed and can't be blank. Values longer than the instance allows throw before anything is sent.

## Delete a language

```typescript
await t4.languages.delete('fr');
```

Deleting a language works as it does in the Terminalfour UI. Translated versions of content are removed from published pages on the next publish. They stay in Terminalfour, but you can't edit them until the language is added again with the same code.

### Channels that publish the language

The language is also removed from the languages of every channel that publishes it, so those channels stop listing it. Adding the language back doesn't add it to those channels again; add it with `t4.channels.update()` (see [Channels](./channels.md)).

If the language was a channel's default or secondary publish language, the channel keeps naming it there. Saving a channel whose default language was deleted fails until you choose one the channel publishes:

```typescript
await t4.channels.update(channel.id, { defaultLanguage: 'en', secondaryPublishLanguage: '' });
```

To avoid this, change those channels' default and secondary publish languages before you delete the language.
