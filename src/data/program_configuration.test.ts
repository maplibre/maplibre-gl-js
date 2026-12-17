import {describe, test, expect} from 'vitest';
import {ProgramConfiguration} from './program_configuration.ts';
import {HeatmapStyleLayer} from '../style/style_layer/heatmap_style_layer.ts';

import type {DataDrivenPropertyValueSpecification, Feature} from '@maplibre/maplibre-gl-style-spec';
import type {EvaluationParameters} from '../style/evaluation_parameters.ts';
import type {ZoomHistory} from '../style/zoom_history.ts';

function createHeatmapConfiguration(radius: DataDrivenPropertyValueSpecification<number>): ProgramConfiguration {
    const layer = new HeatmapStyleLayer({id: 'heatmap', type: 'heatmap', source: 'source', paint: {'heatmap-radius': radius}}, {});
    layer.recalculate({zoom: 0, zoomHistory: {} as ZoomHistory} as EvaluationParameters, []);
    return new ProgramConfiguration(layer, 0, () => true, property => property === 'heatmap-radius');
}

function polygonWithRadius(r: number): Feature {
    return {type: 3, properties: {r}};
}

/** Returns the bitmask of `levels`, as `ProgramConfiguration.getValueLevels` gives levels. */
function levelBits(...levels: number[]): number {
    return levels.reduce((bits, level) => bits | 1 << level, 0);
}

describe('ProgramConfiguration', () => {
    test('reports the values of a property that depends on feature properties', () => {
        const configuration = createHeatmapConfiguration(['get', 'r']);

        configuration.populatePaintArrays(4, polygonWithRadius(32), {imagePositions: {}});
        configuration.populatePaintArrays(8, polygonWithRadius(-4), {imagePositions: {}});
        configuration.populatePaintArrays(12, polygonWithRadius(6), {imagePositions: {}});

        expect(configuration.getValueRange('heatmap-radius')).toEqual({min: -4, max: 32});
        expect(configuration.getValueLevels('heatmap-radius')).toBe(levelBits(0, 5, 6, 10));
    });

    test('reports the values over both zooms of a property that depends on feature properties and zoom', () => {
        const configuration = createHeatmapConfiguration(['interpolate', ['linear'], ['zoom'], 0, ['get', 'r'], 1, ['*', 2, ['get', 'r']]]);

        configuration.populatePaintArrays(4, polygonWithRadius(2), {imagePositions: {}});
        configuration.populatePaintArrays(8, polygonWithRadius(16), {imagePositions: {}});

        expect(configuration.getValueRange('heatmap-radius')).toEqual({min: 2, max: 32});
        expect(configuration.getValueLevels('heatmap-radius')).toBe(levelBits(2, 3, 4, 8, 9, 10));
    });

    test('reports no values for a property that depends on feature properties before any feature is added', () => {
        const configuration = createHeatmapConfiguration(['get', 'r']);

        expect(configuration.getValueRange('heatmap-radius')).toEqual({min: Infinity, max: 0});
        expect(configuration.getValueLevels('heatmap-radius')).toBe(0);
    });

    test('records no levels of a property it was not built to record the levels of', () => {
        const layer = new HeatmapStyleLayer({id: 'heatmap', type: 'heatmap', source: 'source', paint: {'heatmap-radius': ['get', 'r']}}, {});
        layer.recalculate({zoom: 0, zoomHistory: {} as ZoomHistory} as EvaluationParameters, []);
        const configuration = new ProgramConfiguration(layer, 0, () => true);

        configuration.populatePaintArrays(4, polygonWithRadius(32), {imagePositions: {}});

        expect(configuration.getValueRange('heatmap-radius')).toEqual({min: 32, max: 32});
        expect(configuration.getValueLevels('heatmap-radius')).toBe(0);
    });

    test('reports the constant a property that does not depend on feature properties was built with', () => {
        const configuration = createHeatmapConfiguration(12);

        configuration.populatePaintArrays(4, polygonWithRadius(24), {imagePositions: {}});

        expect(configuration.getValueRange('heatmap-radius')).toEqual({min: 12, max: 12});
        expect(configuration.getValueLevels('heatmap-radius')).toBe(levelBits(7, 8));
    });
});
