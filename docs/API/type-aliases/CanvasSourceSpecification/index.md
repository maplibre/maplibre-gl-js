# CanvasSourceSpecification

> **CanvasSourceSpecification** = `object`

Defined in: [source/canvas\_source.ts:13](<https://github.com/maplibre/maplibre-gl-js/blob/4598385389ccba024dff049ff39e7925ae555e29/src/source/canvas_source.ts#L13>)

Options to add a canvas source type to the map.

## Properties

### animate?

> `optional` **animate?**: `boolean`

Defined in: [source/canvas\_source.ts:26](<https://github.com/maplibre/maplibre-gl-js/blob/4598385389ccba024dff049ff39e7925ae555e29/src/source/canvas_source.ts#L26>)

Whether the canvas source is animated. If the canvas is static (i.e. pixels do not need to be re-read on every frame), `animate` should be set to `false` to improve performance.

#### Default Value

```ts
true
```

---

### canvas?

> `optional` **canvas?**: `string` | `HTMLCanvasElement`

Defined in: [source/canvas\_source.ts:30](<https://github.com/maplibre/maplibre-gl-js/blob/4598385389ccba024dff049ff39e7925ae555e29/src/source/canvas_source.ts#L30>)

Canvas source from which to read pixels. Can be a string representing the ID of the canvas element, or the `HTMLCanvasElement` itself.

---

### coordinates

> **coordinates**: \[\[`number`, `number`\], \[`number`, `number`\], \[`number`, `number`\], \[`number`, `number`\]\]

Defined in: [source/canvas\_source.ts:21](<https://github.com/maplibre/maplibre-gl-js/blob/4598385389ccba024dff049ff39e7925ae555e29/src/source/canvas_source.ts#L21>)

Four geographical coordinates denoting where to place the corners of the canvas, specified in `[longitude, latitude]` pairs.

---

### type

> **type**: `"canvas"`

Defined in: [source/canvas\_source.ts:17](<https://github.com/maplibre/maplibre-gl-js/blob/4598385389ccba024dff049ff39e7925ae555e29/src/source/canvas_source.ts#L17>)

Source type. Must be `"canvas"`.
