import {afterEach, describe, expect, test, vi} from 'vitest';
import {ElevationProvider} from './elevation_provider.ts';
import {TileManager} from './tile_manager.ts';
import {Tile} from './tile.ts';
import {OverscaledTileID} from './tile_id.ts';
import {RequestManager} from '../util/request_manager.ts';
import {RGBAImage} from '../util/image.ts';
import {EXTENT} from '../data/extent.ts';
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

    test('getDEMTile gives the raster-dem tile one zoom below a terrain tile, and getDEMTileOrParent a loaded parent of it', () => {
        const tileManager = createRasterDEMTileManager();
        const tileID = new OverscaledTileID(5, 0, 5, 17, 11);
        const tile = new Tile(tileID, 256);
        tile.dem = {} as DEMData;
        tileManager.findTile = (found) => found.key === tileID.key ? tile : undefined;
        const elevation = new ElevationProvider(tileManager, 1);

        expect(elevation.getDEMTile(tileID)).toBeUndefined();
        expect(elevation.getDEMTile(tileID.children(12)[0])).toBe(tile);
        expect(elevation.getDEMTile(tileID.children(12)[0].children(12)[0])).toBeUndefined();
        expect(elevation.getDEMTileOrParent(tileID.children(12)[0].children(12)[0])).toBe(tile);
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

    test('getElevation interpolates DEM cell centres and reuses sampling setup until reset', () => {
        const tileManager = createRasterDEMTileManager();
        const elevationProvider = new ElevationProvider(tileManager, 2);
        const tileID = new OverscaledTileID(1, 0, 1, 0, 0);
        const sourceTile = {
            tileID,
            dem: {
                dim: 2,
                sampleBilinear: (x: number, y: number) => 100 * x + 10 * y
            }
        } as any as Tile;
        tileManager.findTile = vi.fn(() => sourceTile);

        expect(elevationProvider.getDEMElevation(tileID, 0, 0)).toBe(-55);
        expect(elevationProvider.getDEMElevation(tileID, EXTENT * 0.75, EXTENT * 0.25)).toBeCloseTo(100);
        expect(elevationProvider.getElevation(tileID, EXTENT / 2, EXTENT / 2)).toBeCloseTo(110);
        expect(elevationProvider.getElevation(tileID, EXTENT / 2, EXTENT / 2)).toBeCloseTo(110);
        expect(tileManager.findTile).toHaveBeenCalledTimes(1);

        elevationProvider.reset();
        expect(elevationProvider.getElevation(tileID, EXTENT / 2, EXTENT / 2)).toBeCloseTo(110);

        expect(tileManager.findTile).toHaveBeenCalledTimes(2);
    });

    test('getDEMElevation samples parent DEM cell centres', () => {
        const tileManager = createRasterDEMTileManager();
        const elevationProvider = new ElevationProvider(tileManager, 1);
        const childTileID = new OverscaledTileID(2, 0, 2, 3, 3);
        const parentTileID = new OverscaledTileID(1, 0, 1, 1, 1);
        const sampleBilinear = vi.fn(() => 42);

        tileManager.findTile = vi.fn(() => ({
            tileID: parentTileID,
            dem: {dim: 4, sampleBilinear}
        }) as any as Tile);

        expect(elevationProvider.getDEMElevation(childTileID, EXTENT / 2, EXTENT / 2)).toBe(42);
        expect(sampleBilinear).toHaveBeenCalledWith(2.5, 2.5);
    });

    test('getDEMElevation samples loaded parent DEM cell centres for an overscaled tile', () => {
        const tileManager = createRasterDEMTileManager();
        const elevationProvider = new ElevationProvider(tileManager, 1);
        const overscaledTileID = new OverscaledTileID(3, 0, 2, 3, 3);
        const loadedParentTileID = new OverscaledTileID(1, 0, 1, 1, 1);
        const sampleBilinear = vi.fn(() => 42);

        tileManager.findTile = vi.fn(() => ({
            tileID: loadedParentTileID,
            dem: {dim: 4, sampleBilinear}
        }) as any as Tile);

        expect(elevationProvider.getDEMElevation(overscaledTileID, EXTENT / 2, EXTENT / 2)).toBe(42);
        expect(sampleBilinear).toHaveBeenCalledWith(2.5, 2.5);
    });

    test('getElevation retries sampling setup when DEM data becomes available', () => {
        const tileManager = createRasterDEMTileManager();
        const elevationProvider = new ElevationProvider(tileManager, 1);
        const tileID = new OverscaledTileID(1, 0, 1, 0, 0);
        let tileHasDem = false;

        tileManager.findTile = vi.fn(() => ({
            tileID,
            dem: tileHasDem ? {
                dim: 2,
                sampleBilinear: (x: number, y: number) => 100 * x + 10 * y
            } : undefined
        }) as any as Tile);

        expect(elevationProvider.getElevation(tileID, EXTENT / 2, EXTENT / 2)).toBe(0);

        tileHasDem = true;
        expect(elevationProvider.getElevation(tileID, EXTENT / 2, EXTENT / 2)).toBeCloseTo(55);
    });

    test('getDEMElevation normalizes out-of-bounds coordinates to neighbor tile', () => {
        const tileManager = createRasterDEMTileManager();
        const elevationProvider = new ElevationProvider(tileManager, 1);
        const findTile = vi.fn();
        tileManager.findTile = findTile;

        // tile (1,0,2) with x beyond EXTENT should normalize to tile (2,0,2), which the DEM tile (1,0,1) covers
        const tileID = new OverscaledTileID(2, 0, 2, 1, 0);
        elevationProvider.getDEMElevation(tileID, EXTENT + 100, 50);

        const [calledTileID] = findTile.mock.calls[0];
        expect(calledTileID.canonical.x).toBe(1);
        expect(calledTileID.canonical.y).toBe(0);
        expect(calledTileID.canonical.z).toBe(1);
    });

    test('getDEMElevation returns 0 for coordinates beyond tile grid', () => {
        const tileManager = createRasterDEMTileManager();
        const elevationProvider = new ElevationProvider(tileManager, 1);
        const findTile = vi.fn();
        tileManager.findTile = findTile;

        // tile (0,0,0) with y beyond EXTENT — no tile exists below at z=0
        const tileID = new OverscaledTileID(0, 0, 0, 0, 0);
        const result = elevationProvider.getDEMElevation(tileID, 100, EXTENT + 100);

        expect(result).toBe(0);
        expect(findTile).not.toHaveBeenCalled();
    });
});
