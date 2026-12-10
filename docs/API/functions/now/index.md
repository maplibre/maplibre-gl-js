# now()

> **now**(): `number`

Defined in: [util/time\_control.ts:61](<https://github.com/maplibre/maplibre-gl-js/blob/cd5c6d5ba649d76824ab4f2c38de42ba3bccc54a/src/util/time_control.ts#L61>)

Returns the current time in milliseconds. When time is frozen via setNow(), returns the frozen timestamp. Otherwise returns real browser time via performance.now().

## Returns

`number`

Current time in milliseconds

## Example

```ts
// Measure elapsed time
const start = maplibregl.now();
// ... later ...
const elapsed = maplibregl.now() - start;

// During frozen time
maplibregl.setNow(16.67);
console.log(maplibregl.now()); // 16.67
maplibregl.restoreNow();
console.log(maplibregl.now()); // real time
```
