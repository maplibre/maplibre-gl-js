# Tile

Defined in: [tile/tile.ts:71](<https://github.com/maplibre/maplibre-gl-js/blob/cd5c6d5ba649d76824ab4f2c38de42ba3bccc54a/src/tile/tile.ts#L71>)

A tile object is the combination of a Coordinate, which defines its place, as well as a unique ID and data tracking for its content

## Methods

### isRenderable()

> **isRenderable**(`symbolLayer`: `boolean`): `boolean`

Defined in: [tile/tile.ts:169](<https://github.com/maplibre/maplibre-gl-js/blob/cd5c6d5ba649d76824ab4f2c38de42ba3bccc54a/src/tile/tile.ts#L169>)

Incoming and self-fading raster tiles must remain renderable at zero opacity because drawing advances their opacity. Only transparent departing tiles have finished fading.

#### Parameters

| Parameter | Type |
| --- | --- |
| `symbolLayer` | `boolean` |

#### Returns

`boolean`

---

### loadVectorData()

> **loadVectorData**(`data`: `WorkerTileResult`, `style`: [`Style`](<https://maplibre.org/maplibre-gl-js/docs/API/classes/Style/index.md>), `justReloaded?`: `boolean`): `void`

Defined in: [tile/tile.ts:270](<https://github.com/maplibre/maplibre-gl-js/blob/cd5c6d5ba649d76824ab4f2c38de42ba3bccc54a/src/tile/tile.ts#L270>)

Given a data object with a 'buffers' property, load it into this tile's elementGroups and buffers properties and set loaded to true. If the data is null, like in the case of an empty GeoJSON tile, no-op but still set loaded to true.

#### Parameters

| Parameter | Type | Description |
| --- | --- | --- |
| `data` | `WorkerTileResult` | The data from the worker |
| `style` | [`Style`](<https://maplibre.org/maplibre-gl-js/docs/API/classes/Style/index.md>) | the style the tile's layers belong to |
| `justReloaded?` | `boolean` | `true` to just reload |

#### Returns

`void`

---

### setSelfFadeLogic()

> **setSelfFadeLogic**(`fadeEndTime`: `number`): `void`

Defined in: [tile/tile.ts:193](<https://github.com/maplibre/maplibre-gl-js/blob/cd5c6d5ba649d76824ab4f2c38de42ba3bccc54a/src/tile/tile.ts#L193>)

Self fading for edge tiles (when panning map)

#### Parameters

| Parameter | Type |
| --- | --- |
| `fadeEndTime` | `number` |

#### Returns

`void`

---

### unloadVectorData()

> **unloadVectorData**(): `void`

Defined in: [tile/tile.ts:352](<https://github.com/maplibre/maplibre-gl-js/blob/cd5c6d5ba649d76824ab4f2c38de42ba3bccc54a/src/tile/tile.ts#L352>)

Release any data or WebGL resources referenced by this tile.

#### Returns

`void`
