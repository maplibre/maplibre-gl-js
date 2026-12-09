import {test} from 'vitest';
import {OverscaledTileID} from './tile_id.ts';
import {Tile} from './tile.ts';
import {TerrainTileManager} from './terrain_tile_manager.ts';
import {createRasterDEMTileManager} from '../util/test/util.ts';
import {createMapStore} from '../store/map_state.ts';

/** 12 terrain tiles at z11. */
const terrainTileIDs: OverscaledTileID[] = [];
for (let x = 1086; x < 1090; x++) {
    for (let y = 710; y < 713; y++) {
        terrainTileIDs.push(new OverscaledTileID(11, 0, 11, x, y));
    }
}

/** The visible tiles of the sources drawn into terrain textures in one frame: a vector source at z12 and z13 and a DEM source at z11. */
const sourceTileIDs: OverscaledTileID[] = [];
for (let x = 2172; x < 2180; x++) {
    for (let y = 1420; y < 1426; y++) {
        sourceTileIDs.push(new OverscaledTileID(12, 0, 12, x, y));
    }
}
for (let x = 4348; x < 4352; x++) {
    for (let y = 2842; y < 2846; y++) {
        sourceTileIDs.push(new OverscaledTileID(13, 0, 13, x, y));
    }
}
sourceTileIDs.push(...terrainTileIDs);

function createTerrainTileManager(): TerrainTileManager {
    const terrainTileManager = new TerrainTileManager(createRasterDEMTileManager(), createMapStore());
    for (const tileID of terrainTileIDs) {
        terrainTileManager._tiles[tileID.key] = new Tile(tileID, 1024);
        terrainTileManager._renderableTilesKeys.push(tileID.key);
    }
    return terrainTileManager;
}

test('getTerrainCoords', async ({bench}) => {
    const terrainTileManager = createTerrainTileManager();
    await bench('the source tiles of one frame', () => {
        for (const tileID of sourceTileIDs) {
            terrainTileManager.getTerrainCoords(tileID);
        }
    }).run();
});
