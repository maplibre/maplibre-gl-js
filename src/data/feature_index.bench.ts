import {test} from 'vitest';
import Point from '@mapbox/point-geometry';
import {derefLayers} from '@maplibre/maplibre-gl-style-spec';
import {fixtureTiles, parseTile} from '../../test/bench/lib/parse_tile.ts';
import {createStyleLayer} from '../style/create_style_layer.ts';
import {EvaluationParameters} from '../style/evaluation_parameters.ts';
import {SourceFeatureState} from '../source/source_state.ts';
import {EXTENT} from './extent.ts';
import {FeatureIndex} from './feature_index.ts';
import brightV9 from '../../test/integration/assets/styles/bright-v9.json' with {type: 'json'};
import {mercatorWorldCoordinateHelper} from '../geo/mercator_coordinate.ts';
import {OverscaledTileID} from '../tile/tile_id.ts';

import type {FeatureFilter, StyleSpecification} from '@maplibre/maplibre-gl-style-spec';
import type {ProjectedCamera} from '../camera/projected_camera.ts';
import type {WorkerTileWithData} from '../source/worker_source.ts';
import type {StyleLayer} from '../style/style_layer.ts';
import type {TransitionParameters} from '../style/properties.ts';
import type {VectorTileFeatureLike, VectorTileLayerLike} from '@maplibre/vt-pbf';

const layerCount = 100;
const filter = {needGeometry: false} as FeatureFilter;

const featureIndex = new FeatureIndex(new OverscaledTileID(0, 0, 0, 0, 0));
featureIndex.bucketLayerIDs = [Array.from({length: layerCount}, (_, i) => `layer-${i}`)];
featureIndex.vtLayers = {
    '0': {feature: () => ({} as VectorTileFeatureLike)} as unknown as VectorTileLayerLike
};

const layerIdsToTest = new Set(Array.from({length: layerCount}, (_, i) => `non-existing-layer-${i}`));

test('FeatureIndex.loadMatchingFeature', async ({bench}) => {
    await bench('FeatureIndex.loadMatchingFeature', () => {
        featureIndex.loadMatchingFeature({}, 0, 0, 0, filter, layerIdsToTest, [], {}, {}, mercatorWorldCoordinateHelper);
    }).run();
});

/** Creates the style's layers as they are after a render at the given zoom. */
function createLayers(zoom: number): Record<string, StyleLayer> {
    const layers: Record<string, StyleLayer> = {};
    for (const specification of derefLayers((brightV9 as StyleSpecification).layers)) {
        const layer = createStyleLayer(specification, {});
        layer.updateTransitions({now: 0} as TransitionParameters);
        layer.recalculate(new EvaluationParameters(zoom), []);
        layers[layer.id] = layer;
    }
    return layers;
}

test('FeatureIndex.query', async ({bench}) => {
    const tile = fixtureTiles[2];
    const layers = createLayers(tile.tileID.overscaledZ);
    const serializedLayers = Object.fromEntries(Object.values(layers).map(layer => [layer.id, layer.serialize()]));
    const {featureIndex: tileIndex} = await parseTile(tile, false) as WorkerTileWithData;
    tileIndex.rawTileData = new Uint8Array(tile.buffer).buffer;
    const featureState = new SourceFeatureState();
    const steps = [0.1, 0.3, 0.5, 0.7, 0.9];
    const points = steps.flatMap(x => steps.map(y => new Point(x * EXTENT, y * EXTENT)));

    await bench('25 points on a z10 tile', () => {
        for (const point of points) {
            tileIndex.query({
                queryGeometry: [point],
                cameraQueryGeometry: [point],
                queryPadding: 10,
                scale: 1,
                tileSize: 512,
                projectedCamera: {} as ProjectedCamera,
                worldCoordinateHelper: mercatorWorldCoordinateHelper,
                getElevation: undefined,
                params: {layers: undefined, availableImages: []}
            }, layers, serializedLayers, featureState);
        }
    }).run();
});
