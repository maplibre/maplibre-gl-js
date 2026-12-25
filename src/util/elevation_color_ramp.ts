import {CompoundExpression, Interpolate, Step, isZoomExpression, type Expression, type StylePropertyExpression} from '@maplibre/maplibre-gl-style-spec';
import {renderColorRamp} from './color_ramp.ts';
import {clamp, nextPowerOfTwo} from './util.ts';

import type {RGBAImage} from './image.ts';
import type {TextureFilter} from '../render/texture_settings.ts';

/** The height that a texel covers, unless the longest ramp is too short for the tallest extrusion. */
const METERS_PER_TEXEL = 0.1;

/** The number of texels of the shortest ramp, enough for extrusions of 25 m. */
const MIN_RAMP_WIDTH = 256;

/** The number of texels of the longest ramp, enough for extrusions of 819 m. */
const MAX_RAMP_WIDTH = 8192;

/** The size of an {@link ElevationColorRamp}. */
export type ElevationColorRampSize = {
    /** The number of texels. */
    width: number;
    /** The height that a texel covers. */
    metersPerTexel: number;
};

/** The colors of an expression that reads `["elevation"]`, from the ground up. */
export type ElevationColorRamp = {
    /** One row of texels, the first of which starts at the ground. */
    image: RGBAImage;
    /** The height that a texel covers. */
    metersPerTexel: number;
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
 * Whether the result never jumps from one height to the next. That is certain for interpolations over the elevation,
 * also where a zoom picks one of them. Any other expression that reads the elevation is taken to jump.
 */
function isContinuous(expression: Expression): boolean {
    if (isElevation(expression) || !containsElevation(expression)) return true;
    if (expression instanceof Interpolate) return isContinuous(expression.input) && expression.outputs.every(isContinuous);
    if (expression instanceof Step) return !containsElevation(expression.input) && expression.outputs.every(isContinuous);
    return false;
}

/**
 * Returns the size of a ramp that reaches beyond `maxHeight` meters.
 *
 * A texel covers 10 cm however long the ramp is, so that a color starts at the same height whatever the tallest
 * extrusion is. Only where the longest ramp is too short, the texels double in height until it reaches the top. An
 * infinite height, which a division by zero gives, is not drawn and does not stretch the texels.
 */
export function getElevationColorRampSize(maxHeight: number, maxTextureSize: number): ElevationColorRampSize {
    const width = clamp(nextPowerOfTwo(maxHeight / METERS_PER_TEXEL + 1), MIN_RAMP_WIDTH, Math.min(MAX_RAMP_WIDTH, maxTextureSize));
    let metersPerTexel = METERS_PER_TEXEL;
    while (maxHeight < Infinity && width * metersPerTexel <= maxHeight) metersPerTexel *= 2;
    return {width, metersPerTexel};
}

/**
 * Evaluates `expression` at `zoom` for the height that each texel covers.
 *
 * A texel holds the color in the middle of its height, which is where a linear filter reads it unblended. Where the
 * color jumps, it holds the color just below its upper end instead. A roof that lies exactly on the edge between two
 * colors then gets the upper one, wherever in the texel that edge is.
 */
export function renderElevationColorRamp(expression: StylePropertyExpression, {width, metersPerTexel}: ElevationColorRampSize, zoom: number): ElevationColorRamp {
    const filter = isZoomExpression(expression) && isContinuous(expression._styleExpression.expression) ? 'linear' : 'nearest';
    const positionInTexel = filter === 'linear' ? 0.5 : 0.99;
    const image = renderColorRamp({
        expression,
        evaluationKey: 'elevation',
        zoom,
        resolution: width,
        clips: [{start: positionInTexel * metersPerTexel, end: (width - 1 + positionInTexel) * metersPerTexel}]
    });
    return {image, metersPerTexel, filter};
}
