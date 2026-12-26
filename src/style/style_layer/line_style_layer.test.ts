import {describe, test, expect} from 'vitest';
import {createStyleLayer} from '../create_style_layer.ts';
import {EvaluationParameters} from '../evaluation_parameters.ts';

import type {LineStyleLayer} from './line_style_layer.ts';

describe('LineStyleLayer', () => {
    function createLineLayer(layer?) {
        return {
            type: 'line',
            source: 'line',
            id: 'line',
            paint: {
                'line-color': 'red',
                'line-width': 14,
                'line-gradient': [
                    'interpolate',
                    ['linear'],
                    ['line-progress'],
                    0,
                    'blue',
                    1,
                    'red'
                ]
            },
            ...layer,
        };
    }

    test('updating with valid line-gradient updates this.gradientVersion', () => {
        const lineLayer = createStyleLayer(createLineLayer(), {}) as LineStyleLayer;
        const gradientVersion = lineLayer.gradientVersion;

        lineLayer.setPaintProperty('line-gradient', [
            'interpolate',
            ['linear'],
            ['line-progress'],
            0,
            'red',
            1,
            'blue'
        ]);
        expect(lineLayer.gradientVersion).toBeGreaterThan(gradientVersion);
    });

    test('updating with invalid line-gradient updates this.gradientVersion', () => {
        const lineLayer = createStyleLayer(createLineLayer(), {}) as LineStyleLayer;
        const gradientVersion = lineLayer.gradientVersion;

        lineLayer.setPaintProperty('line-gradient', null);
        expect(lineLayer.gradientVersion).toBeGreaterThan(gradientVersion);
    });

    test('is drawn in 3D with a height mode', () => {
        const lineLayer = createStyleLayer(createLineLayer({paint: {}}), {}, 'absolute') as LineStyleLayer;
        lineLayer.recalculate(new EvaluationParameters(0), []);

        expect(lineLayer.is3D()).toBe(true);
        expect(lineLayer.isRenderedToTexture()).toBe(false);
    });

    test('is drawn flat with a height mode and layer opacity below 1', () => {
        const lineLayer = createStyleLayer(createLineLayer({paint: {'line-layer-opacity': 0.5}}), {}, 'absolute') as LineStyleLayer;
        lineLayer.recalculate(new EvaluationParameters(0), []);

        expect(lineLayer.is3D()).toBe(false);
    });

    test.each([
        [{}, true],
        [{'line-opacity': 0.5}, false],
        [{'line-color': 'rgba(0, 0, 255, 0.5)'}, false],
        [{'line-opacity': ['get', 'opacity']}, false]
    ])('is opaque with paint %j: %s', (paint, expected) => {
        const lineLayer = createStyleLayer(createLineLayer({paint}), {}) as LineStyleLayer;
        lineLayer.recalculate(new EvaluationParameters(0), []);

        expect(lineLayer.isOpaque()).toBe(expected);
    });
});
