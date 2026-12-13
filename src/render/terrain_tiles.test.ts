import {describe, test, expect} from 'vitest';
import {getTerrainTileIDs} from './terrain_tiles.ts';
import {createTestCamera, createTerrain} from '../util/test/util.ts';

import type {Terrain} from './terrain.ts';

describe('getTerrainTileIDs', () => {
    test('gives the tiles of the terrain tile size in view, also past the zoom range of any source', () => {
        const {projectedCamera, context} = createTestCamera({width: 512, height: 512, zoom: 16, maxZoom: 20});
        const terrain = {...createTerrain(), tileSize: 1024} as Terrain;

        const tileIDs = getTerrainTileIDs(projectedCamera, context.worldCoordinateHelper, terrain);

        expect(tileIDs.length).toBeGreaterThan(0);
        expect(tileIDs.every(tileID => tileID.canonical.z === 15)).toBe(true);
    });
});
