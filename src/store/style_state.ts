import type {StyleSpecification} from '@maplibre/maplibre-gl-style-spec';
import type {StyleOptions, StyleSwapOptions} from '../style/style.ts';
import type {StyleImage} from '../style/style_image.ts';

/**
 * @internal
 * The state of the map's {@link Style}, held in the `style` field of the map's state: what a style is rebuilt from
 * once the WebGL context or the workers are lost. The style records what it loads from, and the map's
 * `_createStyleSnapshot` replaces that with a snapshot of the style.
 */
export type StyleState = {
    /**
     * The URL or object the style last started loading from, or its serialized form once a snapshot
     * was taken of a loaded style. A style serializes to nothing until it has loaded, so one lost before then loads
     * again from where it started. Null until a style starts loading.
     */
    readonly definition: StyleSpecification | string | null;
    /**
     * The options the style was created and loaded with, so that loading it again goes through the same
     * `transformStyle` and validation.
     */
    readonly options: StyleSwapOptions & StyleOptions;
    /**
     * Copies of the style's images, taken with the snapshot. They are not plain data: an image added with
     * `addImage` keeps its `StyleImageInterface`, which a rebuilt style is handed back as it is.
     */
    readonly images: Record<string, StyleImage>;
    /**
     * Whether the style's load has ended, after its error events if it failed, or before `style.load` if it succeeded.
     * Creating a new style resets it to false.
     */
    readonly loadEnded: boolean;
};

/** @internal The state of a style created with `options` that has not started loading. */
export function createStyleState(options: StyleOptions = {}): StyleState {
    return {definition: null, options, images: {}, loadEnded: false};
}
