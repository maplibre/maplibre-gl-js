# StyleOptions

> **StyleOptions** = `object`

Defined in: [style/style.ts:99](<https://github.com/maplibre/maplibre-gl-js/blob/cd5c6d5ba649d76824ab4f2c38de42ba3bccc54a/src/style/style.ts#L99>)

The options object related to the [Map](<https://maplibre.org/maplibre-gl-js/docs/API/classes/Map/index.md>)'s style related methods

## Properties

### globalState?

> `optional` **globalState?**: `Record`\<`string`, `any`\>

Defined in: [style/style.ts:115](<https://github.com/maplibre/maplibre-gl-js/blob/cd5c6d5ba649d76824ab4f2c38de42ba3bccc54a/src/style/style.ts#L115>)

Defines an initial global state for the map style. It overrides the defaults defined in the map style, as if [Map.setGlobalStateProperty](<https://maplibre.org/maplibre-gl-js/docs/API/classes/Map/index.md#setglobalstateproperty>) was called after loading the style.

---

### localIdeographFontFamily?

> `optional` **localIdeographFontFamily?**: `string` | `false`

Defined in: [style/style.ts:111](<https://github.com/maplibre/maplibre-gl-js/blob/cd5c6d5ba649d76824ab4f2c38de42ba3bccc54a/src/style/style.ts#L111>)

Defines a CSS font-family fallback used only for locally generated CJK (Chinese, Japanese and Korean) characters. The layer's `text-font` families are tried first, then this family, then `sans-serif`. Set to `false` or an empty string to disable this fallback. Clusters and styles without a `glyphs` URL can still render locally. Changing this option forces a full style update.

---

### validate?

> `optional` **validate?**: `boolean`

Defined in: [style/style.ts:103](<https://github.com/maplibre/maplibre-gl-js/blob/cd5c6d5ba649d76824ab4f2c38de42ba3bccc54a/src/style/style.ts#L103>)

If false, style validation will be skipped. Useful in production environment.
