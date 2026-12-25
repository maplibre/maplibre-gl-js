import {CompoundExpression, Interpolate, isZoomExpression, type Expression, type StylePropertyExpression} from '@maplibre/maplibre-gl-style-spec';
import {renderColorRamp} from './color_ramp.ts';
import {clamp, nextPowerOfTwo} from './util.ts';

import type {RGBAImage} from './image.ts';
import type {TextureFilter} from '../render/texture_settings.ts';

/**
 * The height that a texel of a ramp covers. It does not depend on the tallest extrusion, so that a color starts at the
 * same height however long the ramp is. Only where the longest ramp is too short for the tallest extrusion, it doubles
 * until the ramp reaches the top.
 */
const METERS_PER_TEXEL = 0.1;

const MIN_RAMP_WIDTH = 256;
const MAX_RAMP_WIDTH = 8192;

/** The tallest extrusion, in meters, that a ramp covers without making its texels taller. */
export const MAX_DETAILED_HEIGHT: number = MAX_RAMP_WIDTH * METERS_PER_TEXEL;

/** The colors of an expression that reads `["elevation"]`, from the ground up. */
export type ElevationColorRamp = {
    /** One row of texels, each of which covers the same height. */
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

/**
 * Evaluates `expression` at `zoom` for every height from the ground to at least `maxHeight` meters.
 *
 * A texel holds the color in the middle of the height it covers, which is where a linear filter reads it unblended.
 * Where the color jumps, it holds the color just below its upper end instead. A roof that lies exactly on the edge
 * between two colors then gets the upper one, wherever in the texel that edge is.
 */
export function renderElevationColorRamp(expression: StylePropertyExpression, maxHeight: number, zoom: number, maxTextureSize: number): ElevationColorRamp {
    const width = clamp(nextPowerOfTwo(maxHeight / METERS_PER_TEXEL), MIN_RAMP_WIDTH, Math.min(MAX_RAMP_WIDTH, maxTextureSize));
    let metersPerTexel = METERS_PER_TEXEL;
    while (width * metersPerTexel < maxHeight) metersPerTexel *= 2;
    const maxElevation = width * metersPerTexel;
    const filter = isZoomExpression(expression) && jumpsWithElevation(expression._styleExpression.expression) ? 'nearest' : 'linear';
    const positionInTexel = filter === 'linear' ? 0.5 : 0.99;
    const image = renderColorRamp({
        expression,
        evaluationKey: 'elevation',
        zoom,
        resolution: width,
        clips: [{start: positionInTexel * metersPerTexel, end: (width - 1 + positionInTexel) * metersPerTexel}]
    });
    return {image, maxElevation, filter};
}
