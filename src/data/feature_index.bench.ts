import {test} from 'vitest';
import {FeatureIndex} from './feature_index.ts';
import {mercatorWorldCoordinateHelper} from '../geo/mercator_coordinate.ts';
import {OverscaledTileID} from '../tile/tile_id.ts';

import type {FeatureFilter} from '@maplibre/maplibre-gl-style-spec';
import type {VectorTileFeatureLike, VectorTileLayerLike} from './vector_tile_like.ts';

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
