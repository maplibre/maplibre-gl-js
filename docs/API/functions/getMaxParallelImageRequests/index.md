# getMaxParallelImageRequests()

> **getMaxParallelImageRequests**(): `number`

Defined in: [index.ts:163](<https://github.com/maplibre/maplibre-gl-js/blob/cd5c6d5ba649d76824ab4f2c38de42ba3bccc54a/src/index.ts#L163>)

Gets and sets the maximum number of images (raster tiles, sprites, icons) to load in parallel, which affects performance in raster-heavy maps. 16 by default.

## Returns

`number`

Number of parallel requests currently configured.

## Example

```ts
getMaxParallelImageRequests();
```
