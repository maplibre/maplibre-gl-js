import {describe, test, expect} from 'vitest';
import {LayerTileStrategy, TerrainDEMTileStrategy} from './tile_strategy.ts';
import {OverscaledTileID} from './tile_id.ts';
import {createTestCamera} from '../util/test/util.ts';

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

describe('TerrainDEMTileStrategy', () => {
    test('gives the terrain tiles in view past the zoom range of the source', () => {
        const {projectedCamera, context} = createTestCamera({width: 512, height: 512, zoom: 16, maxZoom: 20});
        const strategy = new TerrainDEMTileStrategy({type: 'raster-dem', tileSize: 512, minzoom: 4, maxzoom: 10} as Source);
        const terrain = {getMinMaxElevation: () => ({minElevation: null, maxElevation: null})};

        const tileIDs = strategy.getTerrainTileIDs(projectedCamera, context.worldCoordinateHelper, terrain);

        expect(tileIDs.length).toBeGreaterThan(0);
        expect(tileIDs.every(tileID => tileID.canonical.z === 15)).toBe(true);
    });

    test('has terrain tiles of twice the size of the source tiles, each covered by the source tile one zoom below it', () => {
        const source = {type: 'raster-dem', tileSize: 512, minzoom: 4, maxzoom: 10} as Source;
        const strategy = new TerrainDEMTileStrategy(source);

        expect(strategy.tileSize).toBe(1024);
        expect(strategy.getSourceZoom(new OverscaledTileID(8, 0, 8, 0, 0))).toBe(7);
    });

    test('keeps the zoom of the source tile that covers a terrain tile within the zoom range of the source', () => {
        const source = {type: 'raster-dem', tileSize: 512, minzoom: 4, maxzoom: 10} as Source;
        const strategy = new TerrainDEMTileStrategy(source);

        expect(strategy.getSourceZoom(new OverscaledTileID(14, 0, 14, 0, 0))).toBe(10);
        expect(strategy.getSourceZoom(new OverscaledTileID(4, 0, 4, 0, 0))).toBe(4);
        expect(strategy.getSourceZoom(new OverscaledTileID(3, 0, 3, 0, 0))).toBeUndefined();
    });
});
