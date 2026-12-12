import {describe, beforeEach, test, expect, vi} from 'vitest';
import {createSymbolBucket} from '../../test/unit/lib/create_symbol_layer.ts';
import {FadingDirections, FadingRoles, Tile} from './tile.ts';
import {OverscaledTileID} from './tile_id.ts';
import fs from 'fs';
import path from 'path';
import {type Feature, fromVectorTileJs, GeoJSONWrapper} from '@maplibre/vt-pbf';
import {FeatureIndex, GEOJSON_TILE_LAYER_NAME} from '../data/feature_index.ts';
import {CollisionBoxArray} from '../data/array_types.g.ts';
import {JSON_PREFIX} from '../util/util.ts';
import {serialize, deserialize} from '../util/web_worker_transfer.ts';
import {CRSWorldCoordinateHelper, identityCrs} from '../geo/projection/crs.ts';
import {mercatorWorldCoordinateHelper} from '../geo/mercator_coordinate.ts';
import {CircleBucket} from '../data/bucket/circle_bucket.ts';
import {CircleStyleLayer} from '../style/style_layer/circle_style_layer.ts';
import {createPopulateOptions} from '../../test/unit/lib/tile.ts';

import type {Style} from '../style/style.ts';
import type {BucketParameters} from '../data/bucket.ts';
import type {EvaluationParameters} from '../style/evaluation_parameters.ts';
import type {ZoomHistory} from '../style/zoom_history.ts';
import type {CircleLayerSpecification} from '@maplibre/maplibre-gl-style-spec';

describe('isRenderable', () => {
    test('keeps transparent incoming raster tiles renderable so their fade can advance', () => {
        const tile = new Tile(new OverscaledTileID(1, 0, 1, 0, 0), 512);
        tile.state = 'loaded';
        tile.setCrossFadeLogic({
            fadingRole: FadingRoles.Base,
            fadingDirection: FadingDirections.Incoming,
            fadingParentID: new OverscaledTileID(0, 0, 0, 0, 0),
            fadeEndTime: 300
        });
        tile.fadeOpacity = 0;

        expect(tile.isRenderable(false)).toBe(true);
    });

    test('keeps transparent self-fading raster tiles renderable only after loading', () => {
        const tile = new Tile(new OverscaledTileID(1, 0, 1, 0, 0), 512);
        tile.setSelfFadeLogic(300);
        tile.fadeOpacity = 0;

        expect(tile.isRenderable(false)).toBe(false);
        tile.state = 'loaded';
        expect(tile.isRenderable(false)).toBe(true);
    });

    test('excludes departing raster tiles once they are transparent', () => {
        const tile = new Tile(new OverscaledTileID(1, 0, 1, 0, 0), 512);
        tile.state = 'loaded';
        tile.setCrossFadeLogic({
            fadingRole: FadingRoles.Base,
            fadingDirection: FadingDirections.Departing,
            fadingParentID: new OverscaledTileID(0, 0, 0, 0, 0),
            fadeEndTime: 300
        });

        expect(tile.isRenderable(false)).toBe(true);
        tile.fadeOpacity = 0;
        expect(tile.isRenderable(false)).toBe(false);
    });
});

describe('querySourceFeatures', () => {
    const features = [{
        type: 1,
        geometry: [0, 0],
        tags: {oneway: true}
    } as any as Feature];

    test('not data', () => {
        const tile = new Tile(new OverscaledTileID(3, 0, 2, 1, 2), undefined);
        const result = [];
        tile.querySourceFeatures(result, {worldCoordinateHelper: mercatorWorldCoordinateHelper});
        expect(result).toHaveLength(0);
    });

    describe('geojson tile', () => {
        const tile = new Tile(new OverscaledTileID(3, 0, 2, 1, 2), undefined);
        const geojsonWrapper = new GeoJSONWrapper(features);
        geojsonWrapper.name = GEOJSON_TILE_LAYER_NAME;
        tile.loadVectorData(
            createVectorData({rawTileData: fromVectorTileJs({layers: {[GEOJSON_TILE_LAYER_NAME]: geojsonWrapper}})}),
            createStyle()
        );

        test('query all source features', () => {
            let result = [];
            tile.querySourceFeatures(result, {worldCoordinateHelper: mercatorWorldCoordinateHelper});
            expect(result).toHaveLength(1);
            expect(result[0].geometry.coordinates[0]).toEqual([-90, 0]);
            result = [];
            tile.querySourceFeatures(result, {worldCoordinateHelper: mercatorWorldCoordinateHelper});
            expect(result).toHaveLength(1);
            expect(result[0].properties).toEqual(features[0].tags);
        });

        test('filter source features', () => {
            let result = [];
            tile.querySourceFeatures(result, {worldCoordinateHelper: mercatorWorldCoordinateHelper, sourceLayer: undefined, filter: ['==', 'oneway', true]});
            expect(result).toHaveLength(1);
            result = [];
            tile.querySourceFeatures(result, {worldCoordinateHelper: mercatorWorldCoordinateHelper, sourceLayer: undefined, filter: ['!=', 'oneway', true]});
            expect(result).toHaveLength(0);
            result = [];
            const polygon = {type: 'Polygon',  coordinates: [[[-91, -1], [-89, -1], [-89, 1], [-91, 1], [-91, -1]]]} as GeoJSON.GeoJSON;
            tile.querySourceFeatures(result, {worldCoordinateHelper: mercatorWorldCoordinateHelper, sourceLayer: undefined, filter: ['within', polygon]});
            expect(result).toHaveLength(1);
        });

        test('filter with global-state', () => {
            let result = [];
            tile.querySourceFeatures(result, {worldCoordinateHelper: mercatorWorldCoordinateHelper, sourceLayer: undefined, filter: ['==', ['get', 'oneway'], ['global-state', 'isOneway']] , globalState: {isOneway: true}});
            expect(result).toHaveLength(1);
            result = [];
            tile.querySourceFeatures(result, {worldCoordinateHelper: mercatorWorldCoordinateHelper, sourceLayer: undefined, filter: ['!=', ['get', 'oneway'], ['global-state', 'isOneway']], globalState: {isOneway: true}});
            expect(result).toHaveLength(0);
        });
    });

    test('filter geojson source features on string ids promoted with promoteId', () => {
        const tile = new Tile(new OverscaledTileID(3, 0, 2, 1, 2), undefined);
        const ids = ['ak1', '101', '12-a', 7, 'ak2'];
        const geojsonWrapper = new GeoJSONWrapper(ids.map(id => ({type: 1, id, geometry: [[0, 0]], tags: {id}} as any as Feature)));
        geojsonWrapper.name = GEOJSON_TILE_LAYER_NAME;
        tile.loadVectorData(
            createVectorData({
                featureIndex: deserialize(serialize(new FeatureIndex(new OverscaledTileID(3, 0, 2, 1, 2), 'id'))),
                rawTileData: fromVectorTileJs({layers: {[GEOJSON_TILE_LAYER_NAME]: geojsonWrapper}})
            }),
            createStyle()
        );

        const result = [];
        tile.querySourceFeatures(result, {worldCoordinateHelper: mercatorWorldCoordinateHelper, filter: ['in', ['id'], ['literal', ['ak1', '101', '12-a', 7]]]});
        expect(result.map(feature => feature.id)).toEqual(['ak1', '101', '12-a', 7]);
    });

    test('filter vector tile source features on the tile id with promoteId', () => {
        const tile = new Tile(new OverscaledTileID(1, 0, 1, 1, 1), undefined);
        const layer = new GeoJSONWrapper([{type: 1, id: 5, geometry: [[0, 0]], tags: {id: 'x'}} as any as Feature]);
        layer.name = 'road';
        tile.loadVectorData(
            createVectorData({
                featureIndex: deserialize(serialize(new FeatureIndex(new OverscaledTileID(1, 0, 1, 1, 1), 'id'))),
                rawTileData: fromVectorTileJs({layers: {road: layer}})
            }),
            createStyle()
        );

        let result = [];
        tile.querySourceFeatures(result, {worldCoordinateHelper: mercatorWorldCoordinateHelper, sourceLayer: 'road', filter: ['==', ['id'], 5]});
        expect(result).toHaveLength(1);
        result = [];
        tile.querySourceFeatures(result, {worldCoordinateHelper: mercatorWorldCoordinateHelper, sourceLayer: 'road', filter: ['==', ['id'], 'x']});
        expect(result).toHaveLength(0);
    });

    test('empty geojson tile', () => {
        const tile = new Tile(new OverscaledTileID(1, 0, 1, 1, 1), undefined);
        let result;

        result = [];
        tile.querySourceFeatures(result, {worldCoordinateHelper: mercatorWorldCoordinateHelper});
        expect(result).toHaveLength(0);

        const geojsonWrapper = new GeoJSONWrapper([]);
        geojsonWrapper.name = GEOJSON_TILE_LAYER_NAME;

        result = [];
        expect(() => tile.querySourceFeatures(result, {worldCoordinateHelper: mercatorWorldCoordinateHelper})).not.toThrow();
        expect(result).toHaveLength(0);
    });

    test('vector tile', () => {
        const tile = new Tile(new OverscaledTileID(1, 0, 1, 1, 1), undefined);
        let result;

        result = [];
        tile.querySourceFeatures(result, {worldCoordinateHelper: mercatorWorldCoordinateHelper});
        expect(result).toHaveLength(0);

        tile.loadVectorData(
            createVectorData({rawTileData: createRawTileData()}),
            createStyle()
        );

        result = [];
        tile.querySourceFeatures(result, {worldCoordinateHelper: mercatorWorldCoordinateHelper, sourceLayer: 'does-not-exist', filter: undefined});
        expect(result).toHaveLength(0);

        result = [];
        tile.querySourceFeatures(result, {worldCoordinateHelper: mercatorWorldCoordinateHelper, sourceLayer: 'road', filter: undefined});
        expect(result).toHaveLength(3);

        result = [];
        tile.querySourceFeatures(result, {worldCoordinateHelper: mercatorWorldCoordinateHelper, sourceLayer: 'road', filter: ['==', 'class', 'main']});
        expect(result).toHaveLength(1);
        result = [];
        tile.querySourceFeatures(result, {worldCoordinateHelper: mercatorWorldCoordinateHelper, sourceLayer: 'road', filter: ['!=', 'class', 'main']});
        expect(result).toHaveLength(2);

    });

    test('loadVectorData unloads existing data before overwriting it', () => {
        const tile = new Tile(new OverscaledTileID(1, 0, 1, 1, 1), undefined);
        tile.state = 'loaded';
        const spy = vi.spyOn(tile, 'unloadVectorData');
        const style = createStyle();

        tile.loadVectorData(null, style);

        expect(spy).toHaveBeenCalledWith();
    });

    test('loadVectorData should not do anything if etag was unchanged', () => {
        const tile = new Tile(new OverscaledTileID(1, 0, 1, 1, 1), undefined);
        tile.state = 'loading';
        const style = createStyle();

        tile.loadVectorData({etagUnmodified: true}, style);

        expect(tile.state).toBe('loaded');
    });

    test('loadVectorData preserves the most recent rawTileData', () => {
        const tile = new Tile(new OverscaledTileID(1, 0, 1, 1, 1), undefined);
        tile.state = 'loaded';

        tile.loadVectorData(
            createVectorData({rawTileData: createRawTileData()}),
            createStyle()
        );
        tile.loadVectorData(
            createVectorData(),
            createStyle()
        );

        const features = [];
        tile.querySourceFeatures(features, {worldCoordinateHelper: mercatorWorldCoordinateHelper, sourceLayer: 'road', filter: undefined});
        expect(features).toHaveLength(3);

    });

});

describe('Tile.isLessThan', () => {
    test('correctly sorts tiles', () => {
        const tiles = [
            new OverscaledTileID(9, 0, 9, 146, 195),
            new OverscaledTileID(9, 0, 9, 147, 195),
            new OverscaledTileID(9, 0, 9, 148, 195),
            new OverscaledTileID(9, 0, 9, 149, 195),
            new OverscaledTileID(9, 1, 9, 144, 196),
            new OverscaledTileID(9, 0, 9, 145, 196),
            new OverscaledTileID(9, 0, 9, 146, 196),
            new OverscaledTileID(9, 1, 9, 147, 196),
            new OverscaledTileID(9, 0, 9, 145, 194),
            new OverscaledTileID(9, 0, 9, 149, 196),
            new OverscaledTileID(10, 0, 10, 293, 391),
            new OverscaledTileID(10, 0, 10, 291, 390),
            new OverscaledTileID(10, 1, 10, 293, 390),
            new OverscaledTileID(10, 0, 10, 294, 390),
            new OverscaledTileID(10, 0, 10, 295, 390),
            new OverscaledTileID(10, 0, 10, 291, 391),
        ];

        const sortedTiles = tiles.sort((a, b) => { return a.isLessThan(b) ? -1 : b.isLessThan(a) ? 1 : 0; });

        expect(sortedTiles).toEqual([
            new OverscaledTileID(9, 0, 9, 145, 194),
            new OverscaledTileID(9, 0, 9, 145, 196),
            new OverscaledTileID(9, 0, 9, 146, 195),
            new OverscaledTileID(9, 0, 9, 146, 196),
            new OverscaledTileID(9, 0, 9, 147, 195),
            new OverscaledTileID(9, 0, 9, 148, 195),
            new OverscaledTileID(9, 0, 9, 149, 195),
            new OverscaledTileID(9, 0, 9, 149, 196),
            new OverscaledTileID(10, 0, 10, 291, 390),
            new OverscaledTileID(10, 0, 10, 291, 391),
            new OverscaledTileID(10, 0, 10, 293, 391),
            new OverscaledTileID(10, 0, 10, 294, 390),
            new OverscaledTileID(10, 0, 10, 295, 390),
            new OverscaledTileID(9, 1, 9, 144, 196),
            new OverscaledTileID(9, 1, 9, 147, 196),
            new OverscaledTileID(10, 1, 10, 293, 390),
        ]);
    });
});

describe('expiring tiles', () => {
    test('regular tiles do not expire', () => {
        const tile = new Tile(new OverscaledTileID(1, 0, 1, 1, 1), undefined);
        tile.state = 'loaded';
        tile.timeAdded = Date.now();

        expect(tile.getExpiryTimeout()).toBeFalsy();

    });

    test('set, get expiry', () => {
        const tile = new Tile(new OverscaledTileID(1, 0, 1, 1, 1), undefined);
        tile.state = 'loaded';
        tile.timeAdded = Date.now();

        tile.setExpiryData({
            cacheControl: 'max-age=60'
        });

        // times are fuzzy, so we'll give this a little leeway:
        let expiryTimeout = tile.getExpiryTimeout();
        expect(expiryTimeout >= 56000 && expiryTimeout <= 60000).toBeTruthy();

        const date = new Date();
        date.setMinutes(date.getMinutes() + 10);
        date.setMilliseconds(0);

        tile.setExpiryData({
            expires: date.toString()
        });

        expiryTimeout = tile.getExpiryTimeout();
        expect(expiryTimeout > 598000 && expiryTimeout < 600000).toBeTruthy();

    });

    test('exponential backoff handling', () => {
        const tile = new Tile(new OverscaledTileID(1, 0, 1, 1, 1), undefined);
        tile.state = 'loaded';
        tile.timeAdded = Date.now();

        tile.setExpiryData({
            cacheControl: 'max-age=10'
        });

        const expiryTimeout = tile.getExpiryTimeout();
        expect(expiryTimeout >= 8000 && expiryTimeout <= 10000).toBeTruthy();

        const justNow = new Date();
        justNow.setSeconds(justNow.getSeconds() - 1);

        // every time we set a tile's expiration to a date already expired,
        // it assumes it comes from a new HTTP response, so this is counted
        // as an extra expired tile request
        tile.setExpiryData({
            expires: justNow
        });
        expect(tile.getExpiryTimeout()).toBe(1000);

        tile.setExpiryData({
            expires: justNow
        });
        expect(tile.getExpiryTimeout()).toBe(2000);
        tile.setExpiryData({
            expires: justNow
        });
        expect(tile.getExpiryTimeout()).toBe(4000);

        tile.setExpiryData({
            expires: justNow
        });
        expect(tile.getExpiryTimeout()).toBe(8000);

    });

});

describe('rtl text detection', () => {
    test('Tile.hasRTLText is true when a tile loads a symbol bucket with rtl text', () => {
        const tile = new Tile(new OverscaledTileID(1, 0, 1, 1, 1), undefined);
        // Create a stub symbol bucket
        const symbolBucket = createSymbolBucket('test', 'Test', 'test', new CollisionBoxArray());
        // symbolBucket has not been populated yet so we force override the value in the stub
        symbolBucket.hasRTLText = true;
        tile.loadVectorData(
            createVectorData({rawTileData: createRawTileData(), buckets: [symbolBucket]}),
            createStyle({
                getLayer() {
                    return symbolBucket.layers[0];
                }
            })
        );

        expect(tile.hasRTLText).toBeTruthy();
    });

});

describe('setFeatureState', () => {
    test('skips bucket updates when revision has already been processed', () => {
        const tile = new Tile(new OverscaledTileID(1, 0, 1, 1, 1), undefined);
        tile.loadVectorData(
            createVectorData({rawTileData: createRawTileData()}),
            createStyle()
        );

        const loadVTLayersSpy = vi.spyOn(tile.latestFeatureIndex, 'loadVTLayers');
        const states = {road: [{id: '1', state: {hover: true}}]};
        const style = createStyle({
            hasLayer: () => true,
            getLayer: () => ({queryRadius: () => 0}),
        });

        // Simulate that revision 5 was already processed
        tile.featureStateRevision = 5;

        // Calling with the same revision should not trigger any work
        tile.setFeatureState(states, style, 5);
        expect(loadVTLayersSpy).not.toHaveBeenCalled();
    });

    test('re-evaluates state-dependent paint with the original array property of a geojson feature', () => {
        const geojsonWrapper = new GeoJSONWrapper([{type: 1, id: 1, geometry: [[0, 0]], tags: {attributeIds: [1, 37]}}]);
        const layer = createCircleLayer({
            'circle-radius': ['case', ['in', 7, ['get', 'attributeIds']], 10, ['coalesce', ['feature-state', 'r'], 5]]
        });
        const bucket = new CircleBucket({layers: [layer], zoom: 0, overscaling: 1, index: 0} as BucketParameters<CircleStyleLayer>);
        bucket.populate([{feature: geojsonWrapper.feature(0), id: 1, index: 0, sourceLayerIndex: 0}], createPopulateOptions([]), undefined);
        const style = createStyle({hasLayer: () => true, getLayer: () => layer});
        const tile = new Tile(new OverscaledTileID(1, 0, 1, 1, 1), undefined);
        tile.loadVectorData(
            createVectorData({
                rawTileData: fromVectorTileJs(geojsonWrapper, JSON_PREFIX),
                buckets: [deserialize(serialize(bucket))]
            }),
            style
        );

        tile.setFeatureState({[GEOJSON_TILE_LAYER_NAME]: [{id: '1', state: {r: 6}}]}, style, 1);

        const loadedBucket = tile.buckets.circle as CircleBucket<CircleStyleLayer>;
        expect(loadedBucket.programConfigurations.get('circle').getMaxValue('circle-radius')).toBe(6);
    });
});

function createCircleLayer(paint: CircleLayerSpecification['paint']): CircleStyleLayer {
    const layer = new CircleStyleLayer({id: 'circle', type: 'circle', source: 'geojson', paint}, {});
    layer.recalculate({zoom: 0, zoomHistory: {} as ZoomHistory} as EvaluationParameters, []);
    return layer;
}

function createRawTileData() {
    return fs.readFileSync(path.join(__dirname, '../../test/unit/assets/mbsv5-6-18-23.vector.pbf'));
}

function createVectorData(options?) {
    const collisionBoxArray = new CollisionBoxArray();
    return {
        collisionBoxArray: deserialize(serialize(collisionBoxArray)),
        featureIndex: deserialize(serialize(new FeatureIndex(new OverscaledTileID(1, 0, 1, 1, 1)))),
        buckets: [],
        ...options,
    };
}

function createStyle(styleStub = {}): Style {
    return styleStub as Style;
}

describe('querySourceFeatures geometry of the top-left point of tile 2/1/2', () => {
    let tile: Tile;

    beforeEach(() => {
        tile = new Tile(new OverscaledTileID(3, 0, 2, 1, 2), undefined);
        const geojsonWrapper = new GeoJSONWrapper([{type: 1, geometry: [0, 0], tags: {}} as any as Feature]);
        geojsonWrapper.name = GEOJSON_TILE_LAYER_NAME;
        tile.loadVectorData(
            createVectorData({rawTileData: fromVectorTileJs({layers: {[GEOJSON_TILE_LAYER_NAME]: geojsonWrapper}})}),
            createStyle()
        );
    });

    test('is mercator lng/lat on a mercator map', () => {
        const result = [];

        tile.querySourceFeatures(result, {worldCoordinateHelper: mercatorWorldCoordinateHelper});

        expect(result[0].geometry.coordinates[0]).toEqual([-90, 0]);
    });

    test('is lng/lat in the map projection on a planar map', () => {
        const result = [];

        tile.querySourceFeatures(result, {worldCoordinateHelper: new CRSWorldCoordinateHelper(identityCrs)});

        expect(result[0].geometry.coordinates[0]).toEqual([-45, 0]);
    });
});
