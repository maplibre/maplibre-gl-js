import {describe, test, expect} from 'vitest';
import {createPropertyExpression, latest, type StylePropertyExpression, type StylePropertySpecification} from '@maplibre/maplibre-gl-style-spec';
import {getElevationColorRampSize, readsElevation, renderElevationColorRamp, type ElevationColorRamp} from './elevation_color_ramp.ts';

const MAX_TEXTURE_SIZE = 16384;

function createColorExpression(color: unknown): StylePropertyExpression {
    const specification = latest['paint_fill-extrusion']['fill-extrusion-color'] as StylePropertySpecification;
    return createPropertyExpression(color, 'layers[0].paint.fill-extrusion-color', specification).value as StylePropertyExpression;
}

function getRedAt({image, metersPerTexel}: ElevationColorRamp, elevation: number): number {
    return image.data[Math.floor(elevation / metersPerTexel) * 4];
}

describe('readsElevation', () => {
    test('finds elevation anywhere in the expression', () => {
        expect(readsElevation(createColorExpression(['step', ['%', ['elevation'], 3.5], 'white', 3, 'gray']))).toBe(true);
    });

    test('is false for an expression that reads something else', () => {
        expect(readsElevation(createColorExpression(['interpolate', ['linear'], ['zoom'], 0, 'white', 10, 'gray']))).toBe(false);
    });
});

describe('getElevationColorRampSize', () => {
    test('keeps texels 10 cm high whatever the tallest height is', () => {
        expect(getElevationColorRampSize(21, MAX_TEXTURE_SIZE)).toEqual({width: 256, metersPerTexel: 0.1});
        expect(getElevationColorRampSize(700, MAX_TEXTURE_SIZE)).toEqual({width: 8192, metersPerTexel: 0.1});
    });

    test('doubles the height of the texels where the longest ramp is too short', () => {
        expect(getElevationColorRampSize(1000, MAX_TEXTURE_SIZE)).toEqual({width: 8192, metersPerTexel: 0.2});
    });

    test('fits the ramp to a device with small textures', () => {
        expect(getElevationColorRampSize(700, 2048)).toEqual({width: 2048, metersPerTexel: 0.4});
    });

    test('does not stretch the texels to an infinite height', () => {
        expect(getElevationColorRampSize(Infinity, MAX_TEXTURE_SIZE)).toEqual({width: 8192, metersPerTexel: 0.1});
    });
});

describe('renderElevationColorRamp', () => {
    test('holds the color of each height above the ground', () => {
        const expression = createColorExpression(['interpolate', ['linear'], ['elevation'], 0, 'rgb(90, 90, 90)', 10, 'rgb(160, 160, 160)']);

        const ramp = renderElevationColorRamp(expression, getElevationColorRampSize(21, MAX_TEXTURE_SIZE), 16);

        expect(getRedAt(ramp, 0)).toBe(90);
        expect(getRedAt(ramp, 5)).toBe(125);
        expect(getRedAt(ramp, 10)).toBe(160);
        expect(getRedAt(ramp, 21)).toBe(160);
    });

    test('holds the colors of extrusions that are too tall for texels of 10 cm', () => {
        const expression = createColorExpression(['interpolate', ['linear'], ['elevation'], 0, 'black', 200000, 'white']);

        const ramp = renderElevationColorRamp(expression, getElevationColorRampSize(200000, MAX_TEXTURE_SIZE), 16);

        expect(getRedAt(ramp, 100000)).toBe(128);
        expect(getRedAt(ramp, 200000)).toBe(255);
    });

    test('evaluates a color that depends on the zoom at the given zoom', () => {
        const expression = createColorExpression(['interpolate', ['linear'], ['zoom'], 14, 'black', 18, ['step', ['elevation'], 'rgb(100, 100, 100)', 10, 'rgb(200, 200, 200)']]);

        const ramp = renderElevationColorRamp(expression, getElevationColorRampSize(21, MAX_TEXTURE_SIZE), 16);

        expect(getRedAt(ramp, 5)).toBe(50);
        expect(getRedAt(ramp, 15)).toBe(100);
    });

    test('starts the color of a step at its height', () => {
        const expression = createColorExpression(['step', ['%', ['elevation'], 3.5], 'white', 3, 'black']);

        const ramp = renderElevationColorRamp(expression, getElevationColorRampSize(21, MAX_TEXTURE_SIZE), 16);

        expect(getRedAt(ramp, 2.95)).toBe(255);
        expect(getRedAt(ramp, 3.05)).toBe(0);
        expect(getRedAt(ramp, 3.45)).toBe(0);
        expect(getRedAt(ramp, 3.55)).toBe(255);
        expect(getRedAt(ramp, 20.55)).toBe(0);
    });

    test('gives a height that lies exactly on the edge between two colors the upper one', () => {
        const expression = createColorExpression(['step', ['elevation'], 'black', 3.25, 'white', 2000000, 'black']);

        expect(getRedAt(renderElevationColorRamp(expression, getElevationColorRampSize(21, MAX_TEXTURE_SIZE), 16), 3.25)).toBe(255);
        expect(getRedAt(renderElevationColorRamp(expression, getElevationColorRampSize(3000000, MAX_TEXTURE_SIZE), 16), 2000000)).toBe(0);
    });

    test('gives the tallest extrusion the upper color when its height lies on an edge and would just fill the ramp', () => {
        const expression = createColorExpression(['step', ['elevation'], 'black', 25.6, 'white']);

        expect(getRedAt(renderElevationColorRamp(expression, getElevationColorRampSize(25.6, MAX_TEXTURE_SIZE), 16), 25.6)).toBe(255);
    });

    test('blends between texels when the color never jumps', () => {
        const expression = createColorExpression(['interpolate', ['linear'], ['elevation'], 0, 'black', 10, 'white']);

        expect(renderElevationColorRamp(expression, getElevationColorRampSize(21, MAX_TEXTURE_SIZE), 16).filter).toBe('linear');
    });

    test('does not blend between texels when the color jumps', () => {
        const expression = createColorExpression(['step', ['elevation'], 'black', 10, 'white']);

        expect(renderElevationColorRamp(expression, getElevationColorRampSize(21, MAX_TEXTURE_SIZE), 16).filter).toBe('nearest');
    });

    test('does not blend between texels when a color inside an interpolation jumps', () => {
        const expression = createColorExpression(['interpolate', ['linear'], ['elevation'], 0, 'black', 10, ['step', ['elevation'], 'red', 5, 'white']]);

        expect(renderElevationColorRamp(expression, getElevationColorRampSize(21, MAX_TEXTURE_SIZE), 16).filter).toBe('nearest');
    });

    test('does not blend between texels when the color jumps at a value that is interpolated over the elevation', () => {
        const expression = createColorExpression(['step', ['interpolate', ['linear'], ['elevation'], 0, 0, 100, 1], 'black', 0.1, 'white']);

        expect(renderElevationColorRamp(expression, getElevationColorRampSize(21, MAX_TEXTURE_SIZE), 16).filter).toBe('nearest');
    });

    test('does not blend between texels when an interpolation starts over', () => {
        const expression = createColorExpression(['interpolate', ['linear'], ['%', ['elevation'], 3.5], 0, 'black', 3.5, 'white']);

        expect(renderElevationColorRamp(expression, getElevationColorRampSize(21, MAX_TEXTURE_SIZE), 16).filter).toBe('nearest');
    });
});
