import {describe, test, expect} from 'vitest';
import {LayerTileStrategy, getTerrainTileIDs} from './tile_strategy.ts';
import {createTestCamera, createTerrain} from '../util/test/util.ts';

import type {Source} from '../source/source.ts';

describe('LayerTileStrategy', () => {
    test('picks tiles of a vector source past its maxzoom, up to zoomLevelsToOverscale below the camera max zoom', () => {
        const {projectedCamera, context} = createTestCamera({width: 512, height: 512, zoom: 16, maxZoom: 20});
        const source = {type: 'vector', tileSize: 512, minzoom: 0, maxzoom: 10, reparseOverscaled: true} as Source;
        const view = {projectedCamera, worldCoordinateHelper: context.worldCoordinateHelper, maxContentElevation: 0};

        const zoomOf = (strategy: LayerTileStrategy) => strategy.getTileIDs(view)[0].canonical.z;

        expect(zoomOf(new LayerTileStrategy(source))).toBe(10);
        expect(zoomOf(new LayerTileStrategy(source, 4))).toBe(16);
    });
});

describe('getTerrainTileIDs', () => {
    test('gives the tiles of the terrain tile size in view, also past the zoom range of any source', () => {
        const {projectedCamera, context} = createTestCamera({width: 512, height: 512, zoom: 16, maxZoom: 20});

        const tileIDs = getTerrainTileIDs(projectedCamera, context.worldCoordinateHelper, 1024, createTerrain());

        expect(tileIDs.length).toBeGreaterThan(0);
        expect(tileIDs.every(tileID => tileID.canonical.z === 15)).toBe(true);
    });
});
