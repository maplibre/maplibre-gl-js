# Tile

Defined in: [tile/tile.ts:69](<https://github.com/maplibre/maplibre-gl-js/blob/09dcd1c147916f91a2c83849f4e41623a99df579/src/tile/tile.ts#L69>)

A tile object is the combination of a Coordinate, which defines its place, as well as a unique ID and data tracking for its content

## Methods

### isRenderable()

> **isRenderable**(`symbolLayer`: `boolean`): `boolean`

Defined in: [tile/tile.ts:167](<https://github.com/maplibre/maplibre-gl-js/blob/09dcd1c147916f91a2c83849f4e41623a99df579/src/tile/tile.ts#L167>)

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

Defined in: [tile/tile.ts:268](<https://github.com/maplibre/maplibre-gl-js/blob/09dcd1c147916f91a2c83849f4e41623a99df579/src/tile/tile.ts#L268>)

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

Defined in: [tile/tile.ts:191](<https://github.com/maplibre/maplibre-gl-js/blob/09dcd1c147916f91a2c83849f4e41623a99df579/src/tile/tile.ts#L191>)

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

Defined in: [tile/tile.ts:350](<https://github.com/maplibre/maplibre-gl-js/blob/09dcd1c147916f91a2c83849f4e41623a99df579/src/tile/tile.ts#L350>)

Release any data or WebGL resources referenced by this tile.

#### Returns

`void`
