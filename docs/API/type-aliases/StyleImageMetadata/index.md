# StyleImageMetadata

> **StyleImageMetadata** = `object`

Defined in: [style/style\_image.ts:52](<https://github.com/maplibre/maplibre-gl-js/blob/1c43feb97a909379160d7310643d67e79bb81780/src/style/style_image.ts#L52>)

The style's image metadata

## Properties

### content?

> `optional` **content?**: \[`number`, `number`, `number`, `number`\]

Defined in: [style/style\_image.ts:72](<https://github.com/maplibre/maplibre-gl-js/blob/1c43feb97a909379160d7310643d67e79bb81780/src/style/style_image.ts#L72>)

If `icon-text-fit` is used in a layer with this image, this option defines the part of the image that can be covered by the content in `text-field`.

---

### pixelRatio

> **pixelRatio**: `number`

Defined in: [style/style\_image.ts:56](<https://github.com/maplibre/maplibre-gl-js/blob/1c43feb97a909379160d7310643d67e79bb81780/src/style/style_image.ts#L56>)

The ratio of pixels in the image to physical pixels on the screen

---

### sdf

> **sdf**: `boolean`

Defined in: [style/style\_image.ts:60](<https://github.com/maplibre/maplibre-gl-js/blob/1c43feb97a909379160d7310643d67e79bb81780/src/style/style_image.ts#L60>)

Whether the image should be interpreted as an SDF image

---

### stretchX?

> `optional` **stretchX?**: \[`number`, `number`\]\[\]

Defined in: [style/style\_image.ts:64](<https://github.com/maplibre/maplibre-gl-js/blob/1c43feb97a909379160d7310643d67e79bb81780/src/style/style_image.ts#L64>)

If `icon-text-fit` is used in a layer with this image, this option defines the part(s) of the image that can be stretched horizontally.

---

### stretchY?

> `optional` **stretchY?**: \[`number`, `number`\]\[\]

Defined in: [style/style\_image.ts:68](<https://github.com/maplibre/maplibre-gl-js/blob/1c43feb97a909379160d7310643d67e79bb81780/src/style/style_image.ts#L68>)

If `icon-text-fit` is used in a layer with this image, this option defines the part(s) of the image that can be stretched vertically.

---

### textFitHeight?

> `optional` **textFitHeight?**: [`TextFit`](<https://maplibre.org/maplibre-gl-js/docs/API/type-aliases/TextFit/index.md>)

Defined in: [style/style\_image.ts:80](<https://github.com/maplibre/maplibre-gl-js/blob/1c43feb97a909379160d7310643d67e79bb81780/src/style/style_image.ts#L80>)

If `icon-text-fit` is used in a layer with this image, this option defines constraints on the vertical scaling of the image.

---

### textFitWidth?

> `optional` **textFitWidth?**: [`TextFit`](<https://maplibre.org/maplibre-gl-js/docs/API/type-aliases/TextFit/index.md>)

Defined in: [style/style\_image.ts:76](<https://github.com/maplibre/maplibre-gl-js/blob/1c43feb97a909379160d7310643d67e79bb81780/src/style/style_image.ts#L76>)

If `icon-text-fit` is used in a layer with this image, this option defines constraints on the horizontal scaling of the image.
