# Section Meta Info

Output the value of one section metadata tag.

[Terminalfour Documentation](https://docs.terminalfour.com/documentation/navigation/create-a-new-navigation-object/section-meta-info-navigation-object/)

## Create

```typescript
await t4.navigation.create({
  type: 'section-meta-info',
  name: 'OG Description',
  properties: {
    metaType: 'og:description',
    dateFormat: 'dd.MM.yyyy',
    beforeHtml: '<meta content="',
    afterHtml: '">',
  },
});
```

## Properties

| Property | Type | Default | Description |
|---|---|---|---|
| `metaType` | `string` | *required* | Meta tag name, such as `'description'` or `'og:title'`. |
| `dateFormat` | `string` | `''` | Date format string, such as `'dd.MM.yyyy'`. |
| `beforeHtml` | `string` | `''` | HTML before the output. |
| `afterHtml` | `string` | `''` | HTML after the output. |

## Validation

`metaType` is required and validated against the meta tag definitions from `GET /meta/level`.

## Read behavior

The SDK resolves the numeric ID back to the metadata tag name.

## Save behavior

`save()` and `navigation.update()` resolve the `metaType` name back to its ID, as `create()` does. An unknown name throws before anything is sent, listing the valid names. A stored ID that matches no metadata tag reads as the ID and is sent back unchanged if you don't change it.

[Back to Navigation](../navigation.md)
