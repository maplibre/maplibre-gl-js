import {afterEach, describe, expect, test, vi} from 'vitest';
import {ElevationProvider} from './elevation_provider.ts';
import {TileManager} from '../tile/tile_manager.ts';
import {Tile} from '../tile/tile.ts';
import {OverscaledTileID} from '../tile/tile_id.ts';
import {RequestManager} from '../util/request_manager.ts';
import {RGBAImage} from '../util/image.ts';
import {createDEM, createRasterDEMTileManager} from '../util/test/util.ts';

import type {DEMData} from '../data/dem_data.ts';
import type {Map} from '../ui/map.ts';
import type {Dispatcher} from '../util/dispatcher.ts';

describe('ElevationProvider', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    test('Calculate tile minimum and maximum elevation', () => {
        const tileID = new OverscaledTileID(5, 0, 5, 17, 11);
        const tile = new Tile(tileID, 256);
        tile.dem = {
            min: 10,
            max: 100,
            getPixels: () => new RGBAImage({width: 1, height: 1}, new Uint8Array(1 * 4)),
            getUnpackVector: () => [6553.6, 25.6, 0.1, 10000.0],
        } as any as DEMData;
        const tileManager = createRasterDEMTileManager();
        vi.spyOn(tileManager, 'getTileByID').mockReturnValue(tile);
        const elevation = new ElevationProvider(tileManager, 2);

        const {minElevation, maxElevation} = elevation.getMinMaxElevation(tileID);

        expect(minElevation).toBe(20);
        expect(maxElevation).toBe(200);
    });

    test('Return null elevation values when no tile', () => {
        const tileID = new OverscaledTileID(5, 0, 5, 17, 11);
        const elevation = new ElevationProvider(createRasterDEMTileManager(), 2);

        const minMaxNoTile = elevation.getMinMaxElevation(tileID);

        expect(minMaxNoTile.minElevation).toBeNull();
        expect(minMaxNoTile.maxElevation).toBeNull();
    });

    test('Return null elevation values when no DEM', () => {
        const tileID = new OverscaledTileID(5, 0, 5, 17, 11);
        const tile = new Tile(tileID, 256);
        tile.dem = null;
        const tileManager = createRasterDEMTileManager();
        vi.spyOn(tileManager, 'getTileByID').mockReturnValue(tile);
        const elevation = new ElevationProvider(tileManager, 2);
        const minMaxNoDEM = elevation.getMinMaxElevation(tileID);

        expect(minMaxNoDEM.minElevation).toBeNull();
        expect(minMaxNoDEM.maxElevation).toBeNull();
    });

    test('getMinMaxElevation keeps the elevations of a tile until it is reset', () => {
        const tileID = new OverscaledTileID(1, 0, 1, 0, 0);
        const tile = new Tile(tileID, 512);
        const tileManager = createRasterDEMTileManager();
        tileManager.findTile = () => tile;
        const elevation = new ElevationProvider(tileManager, 1);
        expect(elevation.getMinMaxElevation(tileID)).toEqual({minElevation: null, maxElevation: null});

        tile.dem = createDEM(() => 100);
        expect(elevation.getMinMaxElevation(tileID)).toEqual({minElevation: null, maxElevation: null});

        elevation.reset();
        expect(elevation.getMinMaxElevation(tileID)).toEqual({minElevation: 100, maxElevation: 100});
    });

    test('getDEMTile gives the raster-dem tile one zoom below a terrain tile, or with searchForDEM a loaded parent of it', () => {
        const tileManager = createRasterDEMTileManager();
        const tileID = new OverscaledTileID(5, 0, 5, 17, 11);
        const tile = new Tile(tileID, 256);
        tile.dem = {} as DEMData;
        tileManager.findTile = (found) => found.key === tileID.key ? tile : undefined;
        const elevation = new ElevationProvider(tileManager, 1);

        expect(elevation.getDEMTile(tileID)).toBeUndefined();
        expect(elevation.getDEMTile(tileID.children(12)[0])).toBe(tile);
        expect(elevation.getDEMTile(tileID.children(12)[0].children(12)[0])).toBeUndefined();
        expect(elevation.getDEMTile(tileID.children(12)[0].children(12)[0], true)).toBe(tile);
    });

    test('getDEMTile finds the DEM tile of a tile first looked up before the source loaded its zoom range', async () => {
        const tileManager = new TileManager('dem', {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png'], maxzoom: 11}, {getActor() {}} as any as Dispatcher);
        const elevation = new ElevationProvider(tileManager, 1);
        const terrainTileID = new OverscaledTileID(15, 0, 15, 19575, 13242);
        elevation.getDEMTile(terrainTileID);
        const zoomRangeLoaded = tileManager.once('data');
        tileManager.onAdd({_requestManager: new RequestManager(), getPixelRatio() { return 1; }} as any as Map);
        await zoomRangeLoaded;
        const demTile = new Tile(terrainTileID.scaledTo(11), 512);
        demTile.dem = {} as DEMData;
        tileManager.findTile = (found) => found.key === demTile.tileID.key ? demTile : undefined;

        expect(elevation.getDEMTile(terrainTileID)).toBe(demTile);
    });

    test('getDEMTile gives a terrain tile at the source minzoom the source tile at that zoom', () => {
        const tileManager = createRasterDEMTileManager();
        const tileID = new OverscaledTileID(0, 0, 0, 0, 0);
        const tile = new Tile(tileID, 256);
        tileManager.findTile = (found) => found.key === tileID.key ? tile : undefined;
        const elevation = new ElevationProvider(tileManager, 1);

        expect(elevation.getDEMTile(tileID)).toBe(tile);
    });
});
