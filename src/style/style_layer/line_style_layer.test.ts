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

    test('is drawn in 3D only with a height mode and full layer opacity', () => {
        const lineLayer = createStyleLayer(createLineLayer({paint: {}}), {}) as LineStyleLayer;
        const parameters = new EvaluationParameters(0);
        lineLayer.recalculate(parameters, []);
        expect(lineLayer.is3D()).toBe(false);

        lineLayer.heightMode = 'absolute';
        expect(lineLayer.is3D()).toBe(true);

        lineLayer.setPaintProperty('line-layer-opacity', 0.5);
        lineLayer.updateTransitions(parameters);
        lineLayer.recalculate(parameters, []);
        expect(lineLayer.is3D()).toBe(false);
    });
});
