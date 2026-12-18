import {beforeAll, describe, test, expect} from 'vitest';
import Point from '@mapbox/point-geometry';
import {FillExtrusionBucket} from './fill_extrusion_bucket.ts';
import {FillExtrusionBucketBuilder} from './fill_extrusion_bucket_builder.ts';
import {FillExtrusionStyleLayer} from '../../style/style_layer/fill_extrusion_style_layer.ts';
import {CanonicalTileID} from '../../tile/tile_id.ts';
import {SubdivisionGranularitySetting} from '../../render/subdivision_granularity_settings.ts';
import {type CreateBucketParameters, createPopulateOptions, getFeaturesFromLayer, loadVectorTile} from '../../../test/unit/lib/tile.ts';

import type {LayerSpecification} from '@maplibre/maplibre-gl-style-spec';
import type {EvaluationParameters} from '../../style/evaluation_parameters.ts';
import type {ZoomHistory} from '../../style/zoom_history.ts';
import type {BucketFeature, BucketParameters} from '../bucket.ts';
import type {VectorTileLayerLike} from '@maplibre/vt-pbf';

function createFillExtrusionBucket({id, layout, paint, globalState, availableImages}: CreateBucketParameters): FillExtrusionBucket {
    const layer = new FillExtrusionStyleLayer({
        id,
        type: 'fill-extrusion',
        layout,
        paint
    } as LayerSpecification, globalState);
    layer.recalculate({zoom: 0, zoomHistory: {} as ZoomHistory} as EvaluationParameters,
        availableImages);

    return new FillExtrusionBucket({layers: [layer]} as BucketParameters<FillExtrusionStyleLayer>);
}

describe('FillExtrusionBucket', () => {
    let sourceLayer: VectorTileLayerLike;
    beforeAll(() => {
        // Load fill extrusion features from fixture tile.
        sourceLayer = loadVectorTile().layers.water;
    });

    test('FillExtrusionBucket fill-pattern with global-state', () => {
        const availableImages = [];
        const bucket = createFillExtrusionBucket({id: 'test',
            paint: {'fill-extrusion-pattern': ['coalesce', ['get', 'pattern'], ['global-state', 'pattern']]},
            globalState: {pattern: 'test-pattern'},
            availableImages
        });
        const builder = new FillExtrusionBucketBuilder(bucket);

        builder.populate(getFeaturesFromLayer(sourceLayer), createPopulateOptions(availableImages), undefined);

        expect(builder.features.length).toBeGreaterThan(0);
        expect(builder.features[0].patterns).toEqual({
            test: {min: 'test-pattern', mid: 'test-pattern', max: 'test-pattern'}
        });
    });

    test('FillExtrusionBucket populates vertices with fill-extrusion-rounded-corner-distance layout property', () => {
        const bucketWithoutRounding = createFillExtrusionBucket({
            id: 'test-no-rounding',
            layout: {'fill-extrusion-rounded-corner-distance': 0},
            paint: {'fill-extrusion-height': 10}
        });
        const builderWithoutRounding = new FillExtrusionBucketBuilder(bucketWithoutRounding);
        const bucketWithRounding = createFillExtrusionBucket({
            id: 'test-rounding',
            layout: {'fill-extrusion-rounded-corner-distance': 5},
            paint: {'fill-extrusion-height': 10}
        });
        const builderWithRounding = new FillExtrusionBucketBuilder(bucketWithRounding);

        const features = getFeaturesFromLayer(sourceLayer);
        const populateOptions = createPopulateOptions([]);

        builderWithoutRounding.populate(features, populateOptions, {x: 0, y: 0, z: 14} as any);
        builderWithRounding.populate(features, populateOptions, {x: 0, y: 0, z: 14} as any);

        expect(bucketWithoutRounding.layoutVertexArray.length).toBeGreaterThan(0);
        expect(bucketWithRounding.layoutVertexArray.length).toBeGreaterThan(bucketWithoutRounding.layoutVertexArray.length);
    });

    test('FillExtrusionBucket clamps the stored length of a wall longer than the normal can hold', () => {
        const bucket = createFillExtrusionBucket({id: 'test', paint: {'fill-extrusion-height': 10}});
        const geometry = [[new Point(0, 0), new Point(20000, 0), new Point(20000, 100), new Point(0, 100), new Point(0, 0)]];
        const feature = {id: 0, index: 0, sourceLayerIndex: 0, geometry, properties: {}, type: 3, patterns: {}} as BucketFeature;
        new FillExtrusionBucketBuilder(bucket).addFeature(feature, geometry, 0, new CanonicalTileID(0, 0, 0), {}, SubdivisionGranularitySetting.noSubdivision);

        const int16 = bucket.layoutVertexArray.int16;
        expect([int16[4], int16[2 * 6 + 4]]).toEqual([2 * 16383, -(2 * 16383 + 1)]);
    });
});
