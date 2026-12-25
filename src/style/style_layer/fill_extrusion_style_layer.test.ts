import {describe, test, expect, vi} from 'vitest';
import {FillExtrusionStyleLayer} from './fill_extrusion_style_layer.ts';
import {Context} from '../../webgl/context.ts';
import {createNullGL} from '../../util/test/null_gl.ts';
import {EvaluationParameters} from '../evaluation_parameters.ts';
import {Color, type LayerSpecification} from '@maplibre/maplibre-gl-style-spec';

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

    test('keeps the elevation color ramp when the zoom changes beyond the last zoom that the color depends on', () => {
        const layer = createFillExtrusionLayer(['interpolate', ['linear'], ['zoom'], 14, 'white', 18, ['step', ['elevation'], 'black', 10, 'white']]);
        const context = new Context(createNullGL());
        const ramp = layer.getElevationColorRamp(context, 20, 18.5);

        expect(layer.getElevationColorRamp(context, 20, 19)).toBe(ramp);
    });

    test('draws the elevation color ramp in full detail again when a very tall extrusion is gone', () => {
        const layer = createFillExtrusionLayer(['step', ['elevation'], 'black', 10, 'white']);
        const context = new Context(createNullGL());
        const detailed = layer.getElevationColorRamp(context, 20, 16);
        layer.getElevationColorRamp(context, 50000, 16);

        expect(layer.getElevationColorRamp(context, 20, 16)).toEqual(detailed);
    });

    test('warns that an elevation color cannot depend on the feature', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

        const layer = createFillExtrusionLayer(['interpolate', ['linear'], ['elevation'], 0, ['get', 'color'], 10, 'white']);

        expect(layer.hasElevationColor).toBe(false);
        expect(warn).toHaveBeenCalledExactlyOnceWith('layers[buildings].paint.fill-extrusion-color: "elevation" is not supported in an expression that depends on the feature. The extrusions take the color for an elevation of 0.');
    });

    test('changes from an elevation color to a plain one without a transition', () => {
        const layer = createFillExtrusionLayer(['step', ['elevation'], 'black', 10, 'white']);

        layer.setPaintProperty('fill-extrusion-color', 'red');
        layer.updateTransitions({now: 0, transition: {duration: 300, delay: 0}});
        layer.recalculate(new EvaluationParameters(16, {now: 150}), []);

        expect(layer.paint.get('fill-extrusion-color').constantOr(undefined)).toEqual(new Color(1, 0, 0, 1));
        expect(layer.hasTransition()).toBe(false);
    });

    test('changes from a plain color to an elevation color without a transition', () => {
        const layer = createFillExtrusionLayer('red');

        layer.setPaintProperty('fill-extrusion-color', ['step', ['elevation'], 'black', 10, 'white']);
        layer.updateTransitions({now: 0, transition: {duration: 300, delay: 0}});
        layer.recalculate(new EvaluationParameters(16, {now: 150}), []);

        expect(layer.hasElevationColor).toBe(true);
        expect(layer.hasTransition()).toBe(false);
    });
});
