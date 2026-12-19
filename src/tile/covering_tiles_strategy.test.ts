import {describe, test, expect} from 'vitest';
import {LayerTileStrategy, TerrainDEMTileStrategy} from './covering_tiles_strategy.ts';
import {createTestCamera} from '../util/test/util.ts';

import type {Source} from '../source/source.ts';

describe('LayerTileStrategy', () => {
    test('picks tiles of a vector source past its maxzoom, up to zoomLevelsToOverscale below the camera max zoom', () => {
        const {projectedCamera, context} = createTestCamera({width: 512, height: 512, zoom: 16, maxZoom: 20});
        const source = {type: 'vector', tileSize: 512, minzoom: 0, maxzoom: 10, reparseOverscaled: true} as Source;
        const view = {projectedCamera, worldCoordinateHelper: context.worldCoordinateHelper, maxContentElevation: 0};

        const zoomOf = (strategy: LayerTileStrategy) => strategy.getTileIDs(view).draw[0].canonical.z;

        expect(zoomOf(new LayerTileStrategy(source))).toBe(10);
        expect(zoomOf(new LayerTileStrategy(source, 4))).toBe(16);
    });
});

describe('TerrainDEMTileStrategy', () => {
    test('gives the terrain tiles in view past the zoom range of the source', () => {
        const {projectedCamera, context} = createTestCamera({width: 512, height: 512, zoom: 16, maxZoom: 20});
        const strategy = new TerrainDEMTileStrategy({type: 'raster-dem', tileSize: 512, minzoom: 4, maxzoom: 10} as Source);
        const elevation = {getMinMaxElevation: () => ({minElevation: null, maxElevation: null})};

        const tileIDs = strategy.getTerrainTileIDs(projectedCamera, context.worldCoordinateHelper, elevation);

        expect(tileIDs.length).toBeGreaterThan(0);
        expect(tileIDs.every(tileID => tileID.canonical.z === 15)).toBe(true);
    });

    test('keeps the terrain tiles of a view until they are reset', () => {
        const {projectedCamera, context} = createTestCamera({width: 512, height: 512, zoom: 8});
        const strategy = new TerrainDEMTileStrategy({type: 'raster-dem', tileSize: 512, minzoom: 0, maxzoom: 10} as Source);
        const tileIDs = strategy.getTerrainTileIDs(projectedCamera, context.worldCoordinateHelper);

        expect(strategy.getTerrainTileIDs(projectedCamera, context.worldCoordinateHelper)).toBe(tileIDs);

        strategy.resetTerrainTileIDs();
        expect(strategy.getTerrainTileIDs(projectedCamera, context.worldCoordinateHelper)).not.toBe(tileIDs);
    });

    test('picks the source tiles under the terrain tiles and their parents, each once', () => {
        const {projectedCamera, context} = createTestCamera({width: 1024, height: 1024, zoom: 9});
        const strategy = new TerrainDEMTileStrategy({type: 'raster-dem', tileSize: 512, minzoom: 0, maxzoom: 7} as Source);

        const {keep: tileIDs} = strategy.getTileIDs({projectedCamera, worldCoordinateHelper: context.worldCoordinateHelper, maxContentElevation: 0});

        expect(new Set(tileIDs.map(({key}) => key)).size).toBe(tileIDs.length);
        expect(new Set(tileIDs.map(({canonical}) => canonical.z))).toEqual(new Set([7, 6, 5]));
    });

    test('picks the source tiles at the zoom the level of detail of the source asks for', () => {
        const {projectedCamera, context} = createTestCamera({width: 512, height: 512, zoom: 9, maxPitch: 85, pitch: 80});
        const source = {type: 'raster-dem', tileSize: 512, minzoom: 6, maxzoom: 10, calculateTileZoom: () => 6} as any as Source;

        const {keep: tileIDs} = new TerrainDEMTileStrategy(source).getTileIDs({projectedCamera, worldCoordinateHelper: context.worldCoordinateHelper, maxContentElevation: 0});

        expect(new Set(tileIDs.map(({canonical}) => canonical.z))).toEqual(new Set([6]));
    });
});
