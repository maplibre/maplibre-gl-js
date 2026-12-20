import {describe, test, expect} from 'vitest';
import {TerrainGrid} from './terrain_grid.ts';
import {createTestCamera} from '../util/test/util.ts';

describe('TerrainGrid', () => {
    test('gives the tiles in view at the zoom of the camera, twice the size of the raster-dem tiles', () => {
        const {projectedCamera, context} = createTestCamera({width: 512, height: 512, zoom: 16, maxZoom: 20});
        const grid = new TerrainGrid(512);
        const elevationProvider = {getMinMaxElevation: () => ({minElevation: null, maxElevation: null})};

        const tileIDs = grid.getTileIDs(projectedCamera, context.worldCoordinateHelper, elevationProvider);

        expect(grid.tileSize).toBe(1024);
        expect(tileIDs.length).toBeGreaterThan(0);
        expect(tileIDs.every(tileID => tileID.canonical.z === 15)).toBe(true);
    });

    test('keeps the tiles of a view until it is reset', () => {
        const {projectedCamera, context} = createTestCamera({width: 512, height: 512, zoom: 8});
        const grid = new TerrainGrid(512);
        const tileIDs = grid.getTileIDs(projectedCamera, context.worldCoordinateHelper);

        expect(grid.getTileIDs(projectedCamera, context.worldCoordinateHelper)).toBe(tileIDs);

        grid.reset();
        expect(grid.getTileIDs(projectedCamera, context.worldCoordinateHelper)).not.toBe(tileIDs);
    });
});
