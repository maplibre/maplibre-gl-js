import {describe, test, expect} from 'vitest';
import {ProgramConfiguration} from './program_configuration.ts';
import {FeaturePositionMap} from './feature_position_map.ts';
import {FillStyleLayer} from '../style/style_layer/fill_style_layer.ts';
import {CanonicalTileID} from '../tile/tile_id.ts';

import type {EvaluationParameters} from '../style/evaluation_parameters.ts';
import type {ZoomHistory} from '../style/zoom_history.ts';
import type {VectorTileLayerLike} from '@maplibre/vt-pbf';

function createFillLayer(): FillStyleLayer {
    return new FillStyleLayer({
        id: 'fill',
        type: 'fill',
        source: 'source',
        paint: {'fill-color': ['case', ['boolean', ['feature-state', 'hover'], false], '#f00', '#00f']}
    }, undefined);
}

describe('ProgramConfiguration.updatePaintArrays', () => {
    test('skips a layer whose paint properties are not evaluated yet', () => {
        const options = {canonical: new CanonicalTileID(0, 0, 0)} as Parameters<ProgramConfiguration['updatePaintArrays']>[4];
        const feature = {type: 3 as const, id: 1, properties: {}};
        const evaluationParameters = {zoom: 0, zoomHistory: {} as ZoomHistory} as EvaluationParameters;

        const layer = createFillLayer();
        layer.recalculate(evaluationParameters, []);
        const configuration = new ProgramConfiguration(layer, 0, () => true);
        configuration.populatePaintArrays(3, feature, options);

        const featureMap = new FeaturePositionMap();
        featureMap.add(1, 0, 0, 3);
        featureMap.indexed = true;

        const readdedLayer = createFillLayer();
        const vtLayer = {feature: () => feature} as unknown as VectorTileLayerLike;

        expect(() => configuration.updatePaintArrays([{id: '1', state: {hover: true}}], featureMap, vtLayer, readdedLayer, options)).not.toThrow();
    });
});
