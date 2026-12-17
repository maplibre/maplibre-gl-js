import {describe, test, expect} from 'vitest';
import {
    getGroundQueryGeometry,
    queryRenderedFeatures,
    querySourceFeatures
} from './query_features.ts';
import {TileManager} from '../tile/tile_manager.ts';
import {mercatorWorldCoordinateHelper} from '../geo/mercator_coordinate.ts';
import Point from '@mapbox/point-geometry';
import {OverscaledTileID} from '../tile/tile_id.ts';
import {createDEM, createDEMTerrain, createTestCamera} from '../util/test/util.ts';

describe('QueryFeatures.rendered', () => {
    test('returns empty object if source returns no tiles', () => {
        const mockTileManager = {tilesIn () { return []; }} as any as TileManager;
        const {projectedCamera, context} = createTestCamera();
        const result = queryRenderedFeatures(mockTileManager, {}, undefined, [] as Point[], undefined, projectedCamera, context.worldCoordinateHelper, undefined);
        expect(result).toEqual({});
    });

});

describe('getGroundQueryGeometry', () => {
    test('finds where a point meets the terrain', () => {
        const {projectedCamera, context} = createTestCamera({width: 512, height: 512, zoom: 0});
        const terrain = createDEMTerrain([new OverscaledTileID(0, 0, 0, 0, 0)], createDEM(() => 1000));
        const points = [new Point(256, 256)];

        const onTerrain = getGroundQueryGeometry(points, false, projectedCamera, context.worldCoordinateHelper, terrain);
        const withoutTerrain = getGroundQueryGeometry(points, false, projectedCamera, context.worldCoordinateHelper);

        expect(onTerrain.queryGeometry[0].z).toBeCloseTo(1000, 6);
        expect(withoutTerrain.queryGeometry[0].z).toBe(0);
    });
});

describe('QueryFeatures.source', () => {
    test('returns empty result when source has no features', () => {
        const tileManager = new TileManager('test', {
            type: 'geojson',
            data: {type: 'FeatureCollection', features: []}
        }, {
            getActor() {}
        } as any);
        const result = querySourceFeatures(tileManager, {worldCoordinateHelper: mercatorWorldCoordinateHelper});
        expect(result).toEqual([]);
    });

});
