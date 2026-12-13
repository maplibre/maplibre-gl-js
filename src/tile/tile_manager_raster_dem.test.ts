import {describe, test, expect, vi} from 'vitest';
import {backfillDEM, getNeighboringTiles} from './tile_manager_raster_dem.ts';
import {Tile} from './tile.ts';
import {OverscaledTileID} from './tile_id.ts';
import {InViewTiles} from './tile_manager_in_view_tiles.ts';
import {DEMData} from '../data/dem_data.ts';
import {RGBAImage} from '../util/image.ts';

function createFlatDEM(tile: Tile, elevation: number): DEMData {
    const pixels = new Uint8Array(6 * 6 * 4).fill(elevation);
    const image = new RGBAImage({width: 6, height: 6}, pixels);
    return new DEMData(tile.uid, image, 'custom', 1, 0, 0);
}

describe('backfillDEM', () => {

    test('do not backfill when no neighboring tiles information exists', () => {
        const tile = new Tile(new OverscaledTileID(1, 0, 1, 0, 0), 512);
        tile.state = 'loaded';
        tile.dem = {
            backfillBorder: vi.fn()
        } as any as DEMData;

        backfillDEM(tile, new InViewTiles());

        expect(tile.dem.backfillBorder).toHaveBeenCalledTimes(0);
    });

    test('backfill when needed', () => {
        const tile = new Tile(new OverscaledTileID(1, 0, 1, 0, 0), 512);
        tile.state = 'loaded';
        tile.dem = {
            backfillBorder: vi.fn()
        } as any as DEMData;
        
        const neighbor = new Tile(new OverscaledTileID(1, 0, 1, 1, 0), 512);
        neighbor.state = 'loaded';
        neighbor.dem = {
            backfillBorder: vi.fn()
        } as any as DEMData;

        // Setup neighboringTiles
        tile.neighboringTiles = {
            [neighbor.tileID.key]: {backfilled: false}
        };
        neighbor.neighboringTiles = {
            [tile.tileID.key]: {backfilled: false}
        };

        const inViewTiles = new InViewTiles();
        inViewTiles.setTile(tile.tileID.key, tile);
        inViewTiles.setTile(neighbor.tileID.key, neighbor);

        backfillDEM(tile, inViewTiles);

        expect(tile.dem.backfillBorder).toHaveBeenCalledTimes(1);
        expect(neighbor.dem.backfillBorder).toHaveBeenCalledTimes(1);
    });

    test('backfills a tile that a wrap jump moved to another world copy while it was loading', () => {
        const tile = new Tile(new OverscaledTileID(1, 0, 1, 0, 0), 512);
        const neighbor = new Tile(new OverscaledTileID(1, 0, 1, 1, 0), 512);
        tile.neighboringTiles = {
            [neighbor.tileID.key]: {backfilled: false}
        };
        neighbor.neighboringTiles = {
            [tile.tileID.key]: {backfilled: false}
        };

        const inViewTiles = new InViewTiles();
        inViewTiles.setTile(tile.tileID.key, tile);
        inViewTiles.setTile(neighbor.tileID.key, neighbor);
        inViewTiles.handleWrapJump(1);

        tile.state = 'loaded';
        tile.dem = {
            backfillBorder: vi.fn()
        } as any as DEMData;
        neighbor.state = 'loaded';
        neighbor.dem = {
            backfillBorder: vi.fn()
        } as any as DEMData;

        backfillDEM(tile, inViewTiles);

        expect(tile.dem.backfillBorder).toHaveBeenCalledTimes(1);
        expect(neighbor.dem.backfillBorder).toHaveBeenCalledTimes(1);
    });

    test('avoids redundant backfilling', () => {
        const tile = new Tile(new OverscaledTileID(1, 0, 1, 0, 0), 512);
        tile.state = 'loaded';
        tile.dem = {
            backfillBorder: vi.fn()
        } as any as DEMData;
        
        const neighbor = new Tile(new OverscaledTileID(1, 0, 1, 1, 0), 512);
        neighbor.state = 'loaded';
        neighbor.dem = {
            backfillBorder: vi.fn()
        } as any as DEMData;

        // Setup neighboringTiles
        tile.neighboringTiles = {
            [neighbor.tileID.key]: {backfilled: false}
        };
        neighbor.neighboringTiles = {
            [tile.tileID.key]: {backfilled: false}
        };

        const inViewTiles = new InViewTiles();
        inViewTiles.setTile(tile.tileID.key, tile);
        inViewTiles.setTile(neighbor.tileID.key, neighbor);

        backfillDEM(tile, inViewTiles);
        backfillDEM(neighbor, inViewTiles);

        expect(tile.dem.backfillBorder).toHaveBeenCalledTimes(1);
        expect(neighbor.dem.backfillBorder).toHaveBeenCalledTimes(1);
        expect(tile.neighboringTiles[neighbor.tileID.key].backfilled).toBe(true);
    });

    test('updates both borders when only one tile receives new elevation data', () => {
        const tile = new Tile(new OverscaledTileID(2, 0, 2, 1, 1), 256);
        const neighbor = new Tile(new OverscaledTileID(2, 0, 2, 2, 1), 256);
        tile.state = neighbor.state = 'loaded';
        tile.dem = createFlatDEM(tile, 10);
        neighbor.dem = createFlatDEM(neighbor, 20);
        tile.neighboringTiles = getNeighboringTiles(tile.tileID);
        neighbor.neighboringTiles = getNeighboringTiles(neighbor.tileID);
        const inViewTiles = new InViewTiles();
        inViewTiles.setTile(tile.tileID.key, tile);
        inViewTiles.setTile(neighbor.tileID.key, neighbor);
        backfillDEM(tile, inViewTiles);

        tile.dem = createFlatDEM(tile, 30);
        tile.neighboringTiles = getNeighboringTiles(tile.tileID);
        backfillDEM(tile, inViewTiles);

        expect([tile.dem.get(tile.dem.dim, 0), neighbor.dem.get(-1, 0)]).toEqual([20, 30]);
    });
});

describe('getNeighboringTiles', () => {
    test('returns the neighboring tiles', () => {
        expect(Object.keys(getNeighboringTiles(new OverscaledTileID(10, 0, 10, 5, 5)))).toEqual([
            new OverscaledTileID(10, 0, 10, 4, 5).key,
            new OverscaledTileID(10, 0, 10, 6, 5).key,
            new OverscaledTileID(10, 0, 10, 4, 4).key,
            new OverscaledTileID(10, 0, 10, 5, 4).key,
            new OverscaledTileID(10, 0, 10, 6, 4).key,
            new OverscaledTileID(10, 0, 10, 4, 6).key,
            new OverscaledTileID(10, 0, 10, 5, 6).key,
            new OverscaledTileID(10, 0, 10, 6, 6).key
        ]);
    });

    test('returns the neighboring tiles with wrapped tiles', () => {
        expect(Object.keys(getNeighboringTiles(new OverscaledTileID(5, 0, 5, 31, 5)))).toEqual([
            new OverscaledTileID(5, 0, 5, 30, 6).key,
            new OverscaledTileID(5, 0, 5, 31, 6).key,
            new OverscaledTileID(5, 0, 5, 30, 5).key,
            new OverscaledTileID(5, 1, 5, 0,  5).key,
            new OverscaledTileID(5, 0, 5, 30, 4).key,
            new OverscaledTileID(5, 0, 5, 31, 4).key,
            new OverscaledTileID(5, 1, 5, 0,  4).key,
            new OverscaledTileID(5, 1, 5, 0,  6).key
        ]);
    });
});
