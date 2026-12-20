import {describe, test, expect} from 'vitest';
import {LayerTileStrategy, TerrainDEMTileStrategy} from './covering_tiles_strategy.ts';
import {TerrainGrid} from './terrain_grid.ts';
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
    test('picks the source tiles under the terrain tiles and their parents, each once', () => {
        const {projectedCamera, context} = createTestCamera({width: 1024, height: 1024, zoom: 9});
        const strategy = new TerrainDEMTileStrategy({type: 'raster-dem', tileSize: 512, minzoom: 0, maxzoom: 7} as Source, new TerrainGrid(512));

        const {keep: tileIDs} = strategy.getTileIDs({projectedCamera, worldCoordinateHelper: context.worldCoordinateHelper, maxContentElevation: 0});

        expect(new Set(tileIDs.map(({key}) => key)).size).toBe(tileIDs.length);
        expect(new Set(tileIDs.map(({canonical}) => canonical.z))).toEqual(new Set([7, 6, 5]));
    });

    test('picks the source tiles at the zoom the level of detail of the source asks for', () => {
        const {projectedCamera, context} = createTestCamera({width: 512, height: 512, zoom: 9, maxPitch: 85, pitch: 80});
        const source = {type: 'raster-dem', tileSize: 512, minzoom: 6, maxzoom: 10, calculateTileZoom: () => 6} as any as Source;

        const {keep: tileIDs} = new TerrainDEMTileStrategy(source, new TerrainGrid(512)).getTileIDs({projectedCamera, worldCoordinateHelper: context.worldCoordinateHelper, maxContentElevation: 0});

        expect(new Set(tileIDs.map(({canonical}) => canonical.z))).toEqual(new Set([6]));
    });
});
