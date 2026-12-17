import path from 'path';
import {readFileSync} from 'fs';
import {describe, expect, test} from 'vitest';
import {FeatureIndex, GEOJSON_TILE_LAYER_NAME} from './feature_index.ts';
import {toVectorTile, type GeoJSONVTFeature} from '@maplibre/geojson-vt';
import {encodeVectorTile} from '@maplibre/mlt';
import {OverscaledTileID} from '../tile/tile_id.ts';
import {CircleStyleLayer} from '../style/style_layer/circle_style_layer.ts';
import Point from '@mapbox/point-geometry';
import {CRSWorldCoordinateHelper, identityCrs} from '../geo/projection/crs.ts';
import {createIdentityCrsCamera, createTestCamera} from '../util/test/util.ts';

import type {LayerSpecification} from '@maplibre/maplibre-gl-style-spec';
import type {EvaluationParameters} from '../style/evaluation_parameters.ts';
import type {VectorTileFeatureLike, VectorTileLike} from './vector_tile_like.ts';

function createGeoJSONTile(features: GeoJSONVTFeature[]): VectorTileLike {
    return toVectorTile({[GEOJSON_TILE_LAYER_NAME]: {features}});
}

describe('FeatureIndex', () => {
    describe('getId', () => {
        const tileID = new OverscaledTileID(0, 0, 0, 0, 0);

        test('uses cluster_id when cluster is true and id is undefined', () => {
            const featureIndex = new FeatureIndex(tileID, 'someProperty');
            const feature: VectorTileFeatureLike = {
                id: 0,
                properties: {
                    cluster: true,
                    cluster_id: '123',
                    promoteId: 'someProperty',
                    someProperty: undefined
                },
                extent: 4096,
                type: 1,
                loadGeometry: () => [],
            };

            expect(featureIndex.getId(feature, 'sourceLayer')).toBe(123); // cluster_id converted to number
        });
    });

    describe('query', () => {
        const tileID = new OverscaledTileID(3, 0, 2, 1, 2);
        const {projectedCamera, context} = createTestCamera({width: 500, height: 500});

        test('filter with global-state', () => {
            const features: GeoJSONVTFeature[] = [{type: 1, geometry: [[0, 0]], tags: {cluster: true}}];
            const geojsonTile = createGeoJSONTile(features);
            const globalState = {isCluster: true};
            const layer = new CircleStyleLayer({source: 'source', paint: {}} as LayerSpecification, globalState);
            layer.recalculate({} as EvaluationParameters, []);
            const featureIndex = new FeatureIndex(tileID);
            featureIndex.rawTileData = encodeVectorTile(geojsonTile).buffer as ArrayBuffer;
            featureIndex.encoding = 'mlt';
            featureIndex.bucketLayerIDs = [['layer']];
            featureIndex.insert(geojsonTile.layers[GEOJSON_TILE_LAYER_NAME].feature(0), [[new Point(1, 1)]], 0, 0, 0);

            const result = featureIndex.query({
                queryPadding: 0,
                tileSize: 512,
                scale: 1,
                queryGeometry: [new Point(0, 0), new Point(10, 10)],
                cameraQueryGeometry: [new Point(0, 0), new Point(10, 10)],
                params: {
                    filter: ['==', ['get', 'cluster'], ['global-state', 'isCluster']],
                    globalState
                },
                projectedCamera,
                worldCoordinateHelper: context.worldCoordinateHelper
            } as any, {
                layer,
            }, [], undefined);
            expect(result.layer[0].feature.properties).toEqual(features[0].tags);
        });

        test('query mvt tile', () => {
            const layer = new CircleStyleLayer({source: 'source', paint: {}} as LayerSpecification, {});
            layer.recalculate({} as EvaluationParameters, []);
            const featureIndex = new FeatureIndex(tileID);
            featureIndex.rawTileData = new Uint8Array(readFileSync(path.join(__dirname, '../../test/integration/assets/tiles/counties-7-37-48.mvt'))).buffer;
            featureIndex.encoding = 'mvt';
            featureIndex.bucketLayerIDs = [['layer']];
            featureIndex.insert({} as any, [[new Point(1, 1)]], 0, 0, 0);
            const result = featureIndex.query({
                queryPadding: 0,
                tileSize: 512,
                scale: 1,
                queryGeometry: [new Point(0, 0), new Point(0, 2000), new Point(2000, 2000), new Point(2000, 0), new Point(0 ,0)],
                cameraQueryGeometry: [new Point(0, 0), new Point(10, 10)],
                params: {},
                projectedCamera,
                worldCoordinateHelper: context.worldCoordinateHelper
            } as any, {
                layer,
            }, [], undefined);
            expect(result.layer[0].feature.properties.name).toBeDefined();
            expect(result.layer[0].feature.geometry.type).toMatch(/Polygon/);
        });

        test('query mlt tile', () => {
            const layer = new CircleStyleLayer({source: 'source', paint: {}} as LayerSpecification, {});
            layer.recalculate({} as EvaluationParameters, []);
            const featureIndex = new FeatureIndex(tileID);
            featureIndex.rawTileData = new Uint8Array(readFileSync(path.join(__dirname, '../../test/integration/assets/tiles/mlt/5/17/10.mlt'))).buffer;
            featureIndex.encoding = 'mlt';
            featureIndex.bucketLayerIDs = [['layer']];
            featureIndex.insert({} as any, [[new Point(1, 1)]], 0, 0, 0);
            const result = featureIndex.query({
                queryPadding: 0,
                tileSize: 512,
                scale: 1,
                queryGeometry: [new Point(0, 0), new Point(0, 2000), new Point(2000, 2000), new Point(2000, 0), new Point(0 ,0)],
                cameraQueryGeometry: [new Point(0, 0), new Point(10, 10)],
                params: {},
                projectedCamera,
                worldCoordinateHelper: context.worldCoordinateHelper
            } as any, {
                layer,
            }, [], undefined);
            expect(result.layer[0].feature.properties.admin_level).toBeDefined();
            expect(result.layer[0].feature.geometry.type).toBe('LineString');
        });
    });
});

describe('FeatureIndex in a planar projection', () => {
    function createIndexWithFeature() {
        const geojsonTile = createGeoJSONTile([{type: 1, geometry: [[0, 0]], tags: {}}]);
        const layer = new CircleStyleLayer({source: 'source', paint: {}} as LayerSpecification, {});
        layer.recalculate({} as EvaluationParameters, []);
        const featureIndex = new FeatureIndex(new OverscaledTileID(3, 0, 2, 1, 2));
        featureIndex.rawTileData = encodeVectorTile(geojsonTile).buffer as ArrayBuffer;
        featureIndex.encoding = 'mlt';
        featureIndex.bucketLayerIDs = [['layer']];
        featureIndex.insert(geojsonTile.layers[GEOJSON_TILE_LAYER_NAME].feature(0), [[new Point(1, 1)]], 0, 0, 0);
        return {featureIndex, layer};
    }

    test('query returns geometry through the transform projection', () => {
        const {featureIndex, layer} = createIndexWithFeature();
        const {projectedCamera, context} = createIdentityCrsCamera(500, 500);

        const result = featureIndex.query({
            queryPadding: 0,
            tileSize: 512,
            scale: 1,
            queryGeometry: [new Point(0, 0), new Point(10, 10)],
            cameraQueryGeometry: [new Point(0, 0), new Point(10, 10)],
            params: {},
            projectedCamera,
            worldCoordinateHelper: context.worldCoordinateHelper
        } as any, {layer}, [], undefined);
        expect(result.layer[0].feature.geometry).toEqual({type: 'Point', coordinates: [-45, 0]});
    });

    test('lookupSymbolFeatures returns geometry through the helper in its filter params', () => {
        const {featureIndex, layer} = createIndexWithFeature();
        const worldCoordinateHelper = new CRSWorldCoordinateHelper(identityCrs);
        const result = featureIndex.lookupSymbolFeatures([0], {}, 0, 0, {filterSpec: undefined, globalState: {}, worldCoordinateHelper}, null, [], {layer});
        expect(result.layer[0].feature.geometry).toEqual({type: 'Point', coordinates: [-45, 0]});
    });
});
