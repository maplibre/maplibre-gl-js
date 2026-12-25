import {describe, test, expect} from 'vitest';
import {FillExtrusionStyleLayer} from './fill_extrusion_style_layer.ts';
import {Context} from '../../webgl/context.ts';
import {createNullGL} from '../../util/test/null_gl.ts';

import type {LayerSpecification} from '@maplibre/maplibre-gl-style-spec';

function createFillExtrusionLayer(color: unknown): FillExtrusionStyleLayer {
    return new FillExtrusionStyleLayer({
        id: 'buildings',
        type: 'fill-extrusion',
        source: 'source',
        paint: {'fill-extrusion-color': color}
    } as LayerSpecification, {});
}

describe('FillExtrusionStyleLayer', () => {
    test('draws the elevation color ramp again when the zoom changes and the color depends on it', () => {
        const layer = createFillExtrusionLayer(['interpolate', ['linear'], ['zoom'], 14, 'white', 18, ['step', ['elevation'], 'black', 10, 'white']]);
        const context = new Context(createNullGL());
        const ramp = layer.getElevationColorRamp(context, 20, 16);

        expect(layer.getElevationColorRamp(context, 20, 16)).toBe(ramp);
        expect(layer.getElevationColorRamp(context, 20, 16.5)).not.toBe(ramp);
        expect(context.gl.createTexture).toHaveBeenCalledTimes(1);
    });

    test('keeps the elevation color ramp when the zoom changes and the color does not depend on it', () => {
        const layer = createFillExtrusionLayer(['step', ['elevation'], 'black', 10, 'white']);
        const context = new Context(createNullGL());
        const ramp = layer.getElevationColorRamp(context, 20, 16);

        expect(layer.getElevationColorRamp(context, 20, 16.5)).toBe(ramp);
    });
});
