# TextFit

> **TextFit** = `"stretchOrShrink"` | `"stretchOnly"` | `"proportional"`

Defined in: [style/style\_image.ts:44](<https://github.com/maplibre/maplibre-gl-js/blob/1c43feb97a909379160d7310643d67e79bb81780/src/style/style_image.ts#L44>)

Possible values for StyleImageMetadata.textFitWidth and textFitHeight.

- `stretchOrShrink`: The image will be resized on the specified axis to tightly fit the content rectangle to target text. This is the same as not being defined.
- `stretchOnly`: The image will be resized on the specified axis to fit the content rectangle to the target text, but will not fall below the aspect ratio of the original content rectangle if the other axis is set to proportional.
- `proportional`: The image will be resized on the specified axis to fit the content rectangle to the target text and will resize the other axis to maintain the aspect ratio of the content rectangle.
