import type {StyleSpecification} from '@maplibre/maplibre-gl-style-spec';
import type {StyleOptions, StyleSetterOptions, StyleSwapOptions} from './style.ts';

/**
 * @internal
 * The state of the map's {@link Style}, as immutable plain data, held in the `style` field of the map's state. Only
 * the style changes it.
 */
export type StyleState = {
    /** The options the style was created with. */
    readonly options: StyleOptions;
    /**
     * What the style was last loaded from. A style serializes to nothing until it has loaded, so a style that the
     * WebGL context is lost under before then is rebuilt from this. Null until a style starts loading.
     */
    readonly requested: RequestedStyle | null;
};

/**
 * @internal
 * The URL or object a style was loaded from, with the options it was loaded with. Loading it again with these on top
 * of {@link StyleState.options} goes through the same `transformStyle` and validation.
 */
export type RequestedStyle = {
    readonly style: StyleSpecification | string;
    readonly options: StyleSwapOptions & StyleSetterOptions;
};

/** @internal The state of a style created with `options` that has not started loading. */
export function createStyleState(options: StyleOptions = {}): StyleState {
    return {options, requested: null};
}
