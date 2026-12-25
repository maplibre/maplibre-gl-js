import {CompoundExpression, Interpolate, isZoomExpression, type Expression, type StylePropertyExpression} from '@maplibre/maplibre-gl-style-spec';
import {renderColorRamp} from './color_ramp.ts';
import {clamp, nextPowerOfTwo} from './util.ts';

import type {RGBAImage} from './image.ts';
import type {TextureFilter} from '../render/texture_settings.ts';

/** Every texel of a ramp covers 10 cm of height, so that a color starts at the same height however long the ramp is. */
const METERS_PER_TEXEL = 0.1;

const MIN_RAMP_WIDTH = 256;
const MAX_RAMP_WIDTH = 8192;

/** The colors of an expression that reads `["elevation"]`, from the ground up. */
export type ElevationColorRamp = {
    /** One row of texels. Each holds the color in the middle of the height it covers. */
    image: RGBAImage;
    /** The height above the ground, in meters, at the end of the row. */
    maxElevation: number;
    /** How to read a height between two texels: `linear` if the color never jumps, `nearest` to keep its edges sharp. */
    filter: TextureFilter;
};

/** Whether an expression reads `["elevation"]`, which gives it a color per height instead of a single color. */
export function readsElevation(expression: StylePropertyExpression): boolean {
    return isZoomExpression(expression) && containsElevation(expression._styleExpression.expression);
}

function isElevation(expression: Expression): boolean {
    return expression instanceof CompoundExpression && expression.name === 'elevation';
}

function containsElevation(expression: Expression): boolean {
    if (isElevation(expression)) return true;
    let isFound = false;
    expression.eachChild(child => {
        isFound ||= containsElevation(child);
    });
    return isFound;
}

/**
 * Whether the result can jump from one height to the next. It cannot where the elevation is only ever the input of
 * an `interpolate`. Anything else that reads it, such as `step`, `case` or `%`, is taken to jump.
 */
function jumpsWithElevation(expression: Expression): boolean {
    if (isElevation(expression)) return true;
    if (expression instanceof Interpolate && isElevation(expression.input)) return expression.outputs.some(jumpsWithElevation);
    let jumps = false;
    expression.eachChild(child => {
        jumps ||= jumpsWithElevation(child);
    });
    return jumps;
}

/** Evaluates `expression` at `zoom` for every height from the ground to at least `maxHeight` meters. */
export function renderElevationColorRamp(expression: StylePropertyExpression, maxHeight: number, zoom: number, maxTextureSize: number): ElevationColorRamp {
    const width = clamp(nextPowerOfTwo(maxHeight / METERS_PER_TEXEL), MIN_RAMP_WIDTH, Math.min(MAX_RAMP_WIDTH, maxTextureSize));
    const maxElevation = width * METERS_PER_TEXEL;
    const image = renderColorRamp({
        expression,
        evaluationKey: 'elevation',
        zoom,
        resolution: width,
        clips: [{start: METERS_PER_TEXEL / 2, end: maxElevation - METERS_PER_TEXEL / 2}]
    });
    const filter = isZoomExpression(expression) && jumpsWithElevation(expression._styleExpression.expression) ? 'nearest' : 'linear';
    return {image, maxElevation, filter};
}
