import {CompoundExpression, isZoomExpression, type Expression, type StylePropertyExpression} from '@maplibre/maplibre-gl-style-spec';
import {renderColorRamp} from './color_ramp.ts';
import {clamp, nextPowerOfTwo} from './util.ts';

import type {RGBAImage} from './image.ts';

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
};

/** Whether an expression reads `["elevation"]`, which gives it a color per height instead of a single color. */
export function readsElevation(expression: StylePropertyExpression): boolean {
    return isZoomExpression(expression) && containsElevation(expression._styleExpression.expression);
}

function containsElevation(expression: Expression): boolean {
    if (expression instanceof CompoundExpression && expression.name === 'elevation') return true;
    let isFound = false;
    expression.eachChild(child => {
        isFound ||= containsElevation(child);
    });
    return isFound;
}

/** Evaluates `expression` for every height from the ground to at least `maxHeight` meters. */
export function renderElevationColorRamp(expression: StylePropertyExpression, maxHeight: number, maxTextureSize: number): ElevationColorRamp {
    const width = clamp(nextPowerOfTwo(maxHeight / METERS_PER_TEXEL), MIN_RAMP_WIDTH, Math.min(MAX_RAMP_WIDTH, maxTextureSize));
    const maxElevation = width * METERS_PER_TEXEL;
    const image = renderColorRamp({
        expression,
        evaluationKey: 'elevation',
        resolution: width,
        clips: [{start: METERS_PER_TEXEL / 2, end: maxElevation - METERS_PER_TEXEL / 2}]
    });
    return {image, maxElevation};
}
