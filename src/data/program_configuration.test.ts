import {describe, test, expect} from 'vitest';
import {ProgramConfiguration} from './program_configuration.ts';
import {HeatmapStyleLayer} from '../style/style_layer/heatmap_style_layer.ts';

import type {DataDrivenPropertyValueSpecification, Feature} from '@maplibre/maplibre-gl-style-spec';
import type {EvaluationParameters} from '../style/evaluation_parameters.ts';
import type {ZoomHistory} from '../style/zoom_history.ts';

function createHeatmapConfiguration(radius: DataDrivenPropertyValueSpecification<number>): ProgramConfiguration {
    const layer = new HeatmapStyleLayer({id: 'heatmap', type: 'heatmap', source: 'source', paint: {'heatmap-radius': radius}}, {});
    layer.recalculate({zoom: 0, zoomHistory: {} as ZoomHistory} as EvaluationParameters, []);
    return new ProgramConfiguration(layer, 0, () => true);
}

function polygonWithRadius(r: number): Feature {
    return {type: 3, properties: {r}};
}

describe('ProgramConfiguration', () => {
    test('reports the smallest and largest value of a property that depends on feature properties', () => {
        const configuration = createHeatmapConfiguration(['get', 'r']);

        configuration.populatePaintArrays(4, polygonWithRadius(24), {imagePositions: {}});
        configuration.populatePaintArrays(8, polygonWithRadius(4), {imagePositions: {}});
        configuration.populatePaintArrays(12, polygonWithRadius(10), {imagePositions: {}});

        expect(configuration.getMinValue('heatmap-radius')).toBe(4);
        expect(configuration.getMaxValue('heatmap-radius')).toBe(24);
    });

    test('reports the extremes over both zooms of a property that depends on feature properties and zoom', () => {
        const configuration = createHeatmapConfiguration(['interpolate', ['linear'], ['zoom'], 0, ['get', 'r'], 1, ['*', 2, ['get', 'r']]]);

        configuration.populatePaintArrays(4, polygonWithRadius(5), {imagePositions: {}});
        configuration.populatePaintArrays(8, polygonWithRadius(20), {imagePositions: {}});

        expect(configuration.getMinValue('heatmap-radius')).toBe(5);
        expect(configuration.getMaxValue('heatmap-radius')).toBe(40);
    });

    test('reports no smallest value for a property that does not depend on feature properties', () => {
        const configuration = createHeatmapConfiguration(12);

        configuration.populatePaintArrays(4, polygonWithRadius(24), {imagePositions: {}});

        expect(configuration.getMinValue('heatmap-radius')).toBe(Infinity);
        expect(configuration.getMaxValue('heatmap-radius')).toBe(0);
    });
});
