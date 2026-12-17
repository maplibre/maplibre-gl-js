import {describe, afterEach, test, expect, vi} from 'vitest';
import Point from '@mapbox/point-geometry';
import {Terrain} from './terrain.ts';
import {RGBAImage} from '../util/image.ts';
import {OverscaledTileID} from '../tile/tile_id.ts';
import {Tile} from '../tile/tile.ts';
import {LngLat} from '../geo/lng_lat.ts';
import {createCameraContext} from '../camera/camera_context.ts';
import {getCameraMath} from '../camera/camera_math_factory.ts';
import {projectCamera} from '../camera/project_camera.ts';
import {EXTENT} from '../data/extent.ts';
import {MAX_TILE_ZOOM, MIN_TILE_ZOOM} from '../util/util.ts';
import {createDEM, createDEMTerrain, createRasterDEMTileManager, createRasterDEMTileManagerDrawing, createTestCamera} from '../util/test/util.ts';
import {CRSWorldCoordinateHelper, identityCrs} from '../geo/projection/crs.ts';
import {createMapStore} from '../store/map_state.ts';
import {MapSourceDataEvent} from '../ui/events.ts';
import {TileManager} from '../tile/tile_manager.ts';
import {RequestManager} from '../util/request_manager.ts';

import type {DrawnSurface} from '../camera/camera_terrain.ts';
import type {TerrainSpecification} from '@maplibre/maplibre-gl-style-spec';
import type {DEMData} from '../data/dem_data.ts';
import type {Map} from '../ui/map.ts';
import type {Dispatcher} from '../util/dispatcher.ts';

/** A terrain that is `elevation` high everywhere and draws `tileIDs`, the world at zoom 0 and its copies by default. */
function createFlatTerrain(elevation: number, zoom: number = 0, tileIDs: OverscaledTileID[] = [-2, -1, 0, 1, 2].map(wrap => new OverscaledTileID(0, wrap, 0, 0, 0))) {
    const {projectedCamera, context} = createTestCamera({minZoom: 0, maxZoom: 22, minPitch: 0, maxPitch: 85, renderWorldCopies: true, width: 2048, height: 512, center: new LngLat(0, 0), zoom});
    const tileManager = createRasterDEMTileManagerDrawing(() => tileIDs);
    const terrain = new Terrain(tileManager, {source: 'dem'}, createMapStore());
    const dem = createDEM(() => elevation);
    terrain.update(projectedCamera);
    tileManager.findTile = (tileID) => ({tileID, dem}) as any as Tile;
    return {terrain, tileManager, tileIDs, camera: projectedCamera, worldCoordinateHelper: context.worldCoordinateHelper};
}

describe('Terrain', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    test('screenPointToMercatorCoordinate returns the terrain hit instead of the flat plane', () => {
        const {terrain, camera: projectedCamera, worldCoordinateHelper} = createFlatTerrain(1000);
        const p = new Point(1024, 256);

        expect(getCameraMath(projectedCamera).screenPointToMercatorCoordinate(projectedCamera, worldCoordinateHelper, p).z).toBe(0);
        expect(getCameraMath(projectedCamera).screenPointToMercatorCoordinate(projectedCamera, worldCoordinateHelper, p, terrain).z).toBeCloseTo(1000, 6);
    });

    test('a globe transform that renders mercator picks with the mercator raycast', () => {
        const {terrain} = createFlatTerrain(0);
        const {projectedCamera, context} = createTestCamera({width: 2048, height: 512, zoom: 0}, {projection: 'globe', projectionTransition: 0});

        const coordinate = getCameraMath(projectedCamera).screenTerrainPointToMercatorCoordinate(projectedCamera, context.worldCoordinateHelper, new Point(1024, 256), terrain);

        expect(coordinate).not.toBeNull();
        expect(coordinate.x).toBeCloseTo(0.5, 10);
        expect(coordinate.y).toBeCloseTo(0.5, 10);
        expect(coordinate.z).toBeCloseTo(0, 10);
    });

    test('a globe transform that renders the globe picks with the globe raycast', () => {
        const {terrain} = createFlatTerrain(0);
        const {state: view, projectedCamera, context} = createTestCamera({width: 2048, height: 512, zoom: 1}, {projection: 'globe'});
        const p = new Point(1100, 280);

        const coordinate = getCameraMath(projectedCamera).screenTerrainPointToMercatorCoordinate(projectedCamera, context.worldCoordinateHelper, p, terrain);
        const verticalPerspective = createCameraContext({projection: 'vertical-perspective'});
        const verticalPerspectiveCamera = projectCamera(view, verticalPerspective);
        const expected = getCameraMath(verticalPerspectiveCamera).screenTerrainPointToMercatorCoordinate(verticalPerspectiveCamera, verticalPerspective.worldCoordinateHelper, p, terrain);

        expect(expected).not.toBeNull();
        expect(coordinate).not.toBeNull();
        expect(coordinate.x).toBeCloseTo(expected.x, 12);
        expect(coordinate.y).toBeCloseTo(expected.y, 12);
        expect(coordinate.z).toBeCloseTo(expected.z, 12);
    });

    test('the deprecated tileManager reads the tiles of the terrain and of its source', () => {
        const {terrain, tileManager, tileIDs} = createFlatTerrain(500);

        expect(terrain.tileManager).toMatchObject({tileManager, minzoom: 0, maxzoom: 22, tileSize: terrain.tileSize, deltaZoom: 1});
        expect(terrain.tileManager.getSource()).toBe(tileManager.getSource());
        expect(terrain.tileManager.getRenderableTiles().map(({tileID}) => tileID)).toEqual(tileIDs);
        expect(terrain.tileManager.getSourceTile(tileIDs[0], true).dem).toBe(terrain.getDEMTile(tileIDs[0], true).dem);
    });

    test('getDrawnSurface sees the tiles that come into view', () => {
        const tileManager = createRasterDEMTileManagerDrawing(() => [new OverscaledTileID(0, 0, 0, 0, 0), new OverscaledTileID(0, 1, 0, 0, 0)]);
        const terrain = new Terrain(tileManager, {source: 'dem'}, createMapStore());
        expect(terrain.getDrawnSurface()).toBeNull();

        terrain.update(createTestCamera().projectedCamera);
        expect(terrain.getDrawnSurface().sampleAt(0.5, 0.5, true).covered).toBe(true);
        expect(terrain.getDrawnSurface().sampleAt(1.5, 0.5, true).covered).toBe(true);
    });

    test('getDrawnSurface sees the DEM data that lands once the terrain has reset its elevation cache', () => {
        const tileManager = createRasterDEMTileManagerDrawing(() => [new OverscaledTileID(0, 0, 0, 0, 0)]);
        const terrain = new Terrain(tileManager, {source: 'dem'}, createMapStore());
        terrain.update(createTestCamera().projectedCamera);
        expect(terrain.getDrawnElevationForLngLat(new LngLat(0, 0))).toBeUndefined();

        const dem = createDEM(() => 700);
        tileManager.findTile = (tileID) => ({tileID, dem}) as any as Tile;
        expect(terrain.getDrawnElevationForLngLat(new LngLat(0, 0))).toBeUndefined();

        terrain.resetElevationCache();
        expect(terrain.getDrawnElevationForLngLat(new LngLat(0, 0))).toBeCloseTo(700, 6);
    });

    test('getDrawnElevationForLngLat leaves out the DEM data of a loaded parent when only the own DEM data of a tile counts', () => {
        const tileID = new OverscaledTileID(4, 0, 4, 8, 8);
        const ownTileID = tileID.scaledTo(3);
        const location = new LngLat(5, -5);
        const dem = createDEM(() => 700);
        const tileManager = createRasterDEMTileManagerDrawing(() => [tileID]);
        const terrain = new Terrain(tileManager, {source: 'dem'}, createMapStore());
        terrain.update(createTestCamera().projectedCamera);

        tileManager.findTile = (tileID) => tileID.key === ownTileID.key ? undefined : {tileID, dem} as Tile;
        terrain.resetElevationCache();
        expect(terrain.getDrawnElevationForLngLat(location)).toBeCloseTo(700, 6);
        expect(terrain.getDrawnElevationForLngLat(location, true)).toBeUndefined();

        tileManager.findTile = (tileID) => ({tileID, dem}) as Tile;
        terrain.resetElevationCache();
        expect(terrain.getDrawnElevationForLngLat(location, true)).toBeCloseTo(700, 6);
    });

    test('getDrawnSurface keeps the surface until the tiles in view change', () => {
        const first = new OverscaledTileID(8, 0, 8, 95, 131);
        const {projectedCamera} = createTestCamera();
        let tileIDs = [first, new OverscaledTileID(8, 0, 8, 95, 132)];
        const terrain = new Terrain(createRasterDEMTileManagerDrawing(() => tileIDs), {source: 'dem'}, createMapStore());
        terrain.update(projectedCamera);
        const surface = terrain.getDrawnSurface();

        tileIDs = [new OverscaledTileID(8, 0, 8, 95, 131), new OverscaledTileID(8, 0, 8, 95, 132)];
        terrain.update(projectedCamera);
        expect(terrain.getDrawnSurface()).toBe(surface);
        expect(surface.sampleAt(96.5 / 256, 131.5 / 256, true).covered).toBe(false);

        tileIDs = [first, new OverscaledTileID(8, 0, 8, 96, 131)];
        terrain.update(projectedCamera);
        expect(terrain.getDrawnSurface().sampleAt(96.5 / 256, 131.5 / 256, true).covered).toBe(true);
        expect(terrain.getDrawnSurface().sampleAt(95.5 / 256, 132.5 / 256, true).covered).toBe(false);
    });

    test('getElevationForLngLat samples the rendered tile where its DEM is loaded', () => {
        const {terrain, tileManager, camera: projectedCamera} = createFlatTerrain(500, 3); // renders z0 tiles, covering tiles are z3
        const renderedDEM = createDEM(() => 500);
        const coveringDEM = createDEM(() => 100);
        tileManager.findTile = (tileID) => ({tileID, dem: tileID.canonical.z === 0 ? renderedDEM : coveringDEM}) as any as Tile;

        expect(terrain.getElevationForLngLat(new LngLat(0, 40), projectedCamera.tileZoom)).toBeCloseTo(500, 6);
    });

    test('getElevationForLngLat traverses the covering tiles while the rendered tile\'s DEM is loading', () => {
        const {terrain, tileManager, camera: projectedCamera} = createFlatTerrain(500, 3); // renders z0 tiles, covering tiles are z3
        const coveringDEM = createDEM(() => 100);
        tileManager.findTile = (tileID) => tileID.canonical.z === 0 ? undefined : ({tileID, dem: coveringDEM}) as any as Tile;

        expect(terrain.getElevationForLngLat(new LngLat(0, 40), projectedCamera.tileZoom)).toBeCloseTo(100, 6);
    });

    test('getElevationForLngLat traverses the covering tiles outside the rendered tiles', () => {
        const {terrain, tileManager, camera: projectedCamera} = createFlatTerrain(500, 3, [new OverscaledTileID(1, 0, 1, 0, 0)]); // covering tiles are z3
        const renderedDEM = createDEM(() => 500);
        const coveringDEM = createDEM(() => 100);
        tileManager.findTile = (tileID) => ({tileID, dem: tileID.canonical.z === 0 ? renderedDEM : coveringDEM}) as any as Tile;

        expect(terrain.getElevationForLngLat(new LngLat(90, -40), projectedCamera.tileZoom)).toBeCloseTo(100, 6);
    });

    test('getElevationForLngLat reads at the tile zoom outside the drawn tiles', () => {
        const zoom = 10;
        const tileManager = createRasterDEMTileManager();
        vi.spyOn(tileManager, 'getTileByID').mockReturnValue(new Tile(new OverscaledTileID(zoom, 0, 0, 0, 0), 256));
        const terrain = new Terrain(
            tileManager,
            {exaggeration: 2} as any as TerrainSpecification,
            createMapStore(),
        );

        const spy = vi.fn();
        terrain.getElevation = spy;
        const {projectedCamera} = createTestCamera({minZoom: 3, maxZoom: 22, minPitch: 0, maxPitch: 85, renderWorldCopies: true, width: 200, height: 200, zoom});
        terrain.getElevationForLngLat(new LngLat(0, 0), projectedCamera.tileZoom);

        expect(spy).toHaveBeenCalled();
        expect((spy.mock.calls[0][0] as OverscaledTileID).canonical.z).toBe(zoom);
    });

    test('getElevationForLngLat reads the DEM tiles of the tile zoom where no drawn tile covers the point', () => {
        const demElevation = 3000;
        const dem = createDEM(() => demElevation);
        const {projectedCamera} = createTestCamera({minZoom: 0, maxZoom: 22, minPitch: 0, maxPitch: 85, renderWorldCopies: true, width: 800, height: 600, zoom: 14.6, center: new LngLat(11.4, 47.3)});
        const tileManager = createRasterDEMTileManager();
        tileManager.findTile = (tileID) => tileID.canonical.z === projectedCamera.tileZoom - 1 ? {tileID, dem} as Tile : undefined;
        const terrain = new Terrain(tileManager, {source: 'dem'}, createMapStore());

        expect(terrain.getElevationForLngLat(projectedCamera.center, projectedCamera.tileZoom)).toBe(demElevation);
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
        const terrain = new Terrain(
            tileManager,
            {exaggeration: 2} as any as TerrainSpecification,
            createMapStore(),
        );

        const {minElevation, maxElevation} = terrain.getMinMaxElevation(tileID);

        expect(minElevation).toBe(20);
        expect(maxElevation).toBe(200);
    });

    test('Return null elevation values when no tile', () => {
        const tileID = new OverscaledTileID(5, 0, 5, 17, 11);
        const terrain = new Terrain(
            createRasterDEMTileManager(),
            {exaggeration: 2} as any as TerrainSpecification,
            createMapStore(),
        );

        const minMaxNoTile = terrain.getMinMaxElevation(tileID);

        expect(minMaxNoTile.minElevation).toBeNull();
        expect(minMaxNoTile.maxElevation).toBeNull();
    });

    test('Return null elevation values when no DEM', () => {
        const tileID = new OverscaledTileID(5, 0, 5, 17, 11);
        const tile = new Tile(tileID, 256);
        tile.dem = null;
        const tileManager = createRasterDEMTileManager();
        vi.spyOn(tileManager, 'getTileByID').mockReturnValue(tile);
        const terrain = new Terrain(
            tileManager,
            {exaggeration: 2} as any as TerrainSpecification,
            createMapStore(),
        );
        const minMaxNoDEM = terrain.getMinMaxElevation(tileID);

        expect(minMaxNoDEM.minElevation).toBeNull();
        expect(minMaxNoDEM.maxElevation).toBeNull();
    });

    test('getMinMaxElevation keeps the elevations of a tile until resetElevationCache', () => {
        const tileID = new OverscaledTileID(1, 0, 1, 0, 0);
        const tile = new Tile(tileID, 512);
        const tileManager = createRasterDEMTileManager();
        tileManager.findTile = () => tile;
        const terrain = new Terrain(tileManager, {source: 'dem'}, createMapStore());
        expect(terrain.getMinMaxElevation(tileID)).toEqual({minElevation: null, maxElevation: null});

        tile.dem = createDEM(() => 100);
        expect(terrain.getMinMaxElevation(tileID)).toEqual({minElevation: null, maxElevation: null});

        terrain.resetElevationCache();
        expect(terrain.getMinMaxElevation(tileID)).toEqual({minElevation: 100, maxElevation: 100});
    });

    test('getElevation interpolates DEM cell centres and reuses sampling setup until reset', () => {
        const tileManager = createRasterDEMTileManager();
        const terrain = new Terrain(tileManager, {source: 'dem', exaggeration: 2}, createMapStore());
        const tileID = new OverscaledTileID(1, 0, 1, 0, 0);
        const sourceTile = {
            tileID,
            dem: {
                dim: 2,
                sampleBilinear: (x: number, y: number) => 100 * x + 10 * y
            }
        } as any as Tile;
        tileManager.findTile = vi.fn(() => sourceTile);

        expect(terrain.getDEMElevation(tileID, 0, 0)).toBe(-55);
        expect(terrain.getDEMElevation(tileID, EXTENT * 0.75, EXTENT * 0.25)).toBeCloseTo(100);
        expect(terrain.getElevation(tileID, EXTENT / 2, EXTENT / 2)).toBeCloseTo(110);
        expect(terrain.getElevation(tileID, EXTENT / 2, EXTENT / 2)).toBeCloseTo(110);
        expect(tileManager.findTile).toHaveBeenCalledTimes(1);

        terrain.resetElevationCache();
        expect(terrain.getElevation(tileID, EXTENT / 2, EXTENT / 2)).toBeCloseTo(110);

        expect(tileManager.findTile).toHaveBeenCalledTimes(2);
    });

    test('getDEMElevation samples parent DEM cell centres', () => {
        const tileManager = createRasterDEMTileManager();
        const terrain = new Terrain(tileManager, {source: 'dem'}, createMapStore());
        const childTileID = new OverscaledTileID(2, 0, 2, 3, 3);
        const parentTileID = new OverscaledTileID(1, 0, 1, 1, 1);
        const sampleBilinear = vi.fn(() => 42);

        tileManager.findTile = vi.fn(() => ({
            tileID: parentTileID,
            dem: {dim: 4, sampleBilinear}
        }) as any as Tile);

        expect(terrain.getDEMElevation(childTileID, EXTENT / 2, EXTENT / 2)).toBe(42);
        expect(sampleBilinear).toHaveBeenCalledWith(2.5, 2.5);
    });

    test('getDEMElevation samples loaded parent DEM cell centres for an overscaled tile', () => {
        const tileManager = createRasterDEMTileManager();
        const terrain = new Terrain(tileManager, {source: 'dem'}, createMapStore());
        const overscaledTileID = new OverscaledTileID(3, 0, 2, 3, 3);
        const loadedParentTileID = new OverscaledTileID(1, 0, 1, 1, 1);
        const sampleBilinear = vi.fn(() => 42);

        tileManager.findTile = vi.fn(() => ({
            tileID: loadedParentTileID,
            dem: {dim: 4, sampleBilinear}
        }) as any as Tile);

        expect(terrain.getDEMElevation(overscaledTileID, EXTENT / 2, EXTENT / 2)).toBe(42);
        expect(sampleBilinear).toHaveBeenCalledWith(2.5, 2.5);
    });

    test('getElevation retries sampling setup when DEM data becomes available', () => {
        const tileManager = createRasterDEMTileManager();
        const terrain = new Terrain(tileManager, {source: 'dem', exaggeration: 1}, createMapStore());
        const tileID = new OverscaledTileID(1, 0, 1, 0, 0);
        let tileHasDem = false;

        tileManager.findTile = vi.fn(() => ({
            tileID,
            dem: tileHasDem ? {
                dim: 2,
                sampleBilinear: (x: number, y: number) => 100 * x + 10 * y
            } : undefined
        }) as any as Tile);

        expect(terrain.getElevation(tileID, EXTENT / 2, EXTENT / 2)).toBe(0);

        tileHasDem = true;
        expect(terrain.getElevation(tileID, EXTENT / 2, EXTENT / 2)).toBeCloseTo(55);
    });

    test('getElevationForLngLatZoom with lng less than -180 wraps correctly', () => {
        const terrain = new Terrain(createRasterDEMTileManager(), {source: 'dem'}, createMapStore());

        terrain.getElevation = () => 1;
        expect(terrain.getElevationForLngLatZoom(new LngLat(-183, 40), 0)).toBe(1);
    });

    test('getMinTileElevationForLngLatZoom with lng less than -180 wraps correctly', () => {
        const terrain = new Terrain(createRasterDEMTileManager(), {source: 'dem'}, createMapStore());

        terrain.getMinMaxElevation = () => ({minElevation: 1, maxElevation: 42});
        expect(terrain.getMinTileElevationForLngLatZoom(new LngLat(-183, 40), 0)).toBe(1);
    });

    test('getDEMElevation normalizes out-of-bounds coordinates to neighbor tile', () => {
        const tileManager = createRasterDEMTileManager();
        const terrain = new Terrain(tileManager, {source: 'dem'}, createMapStore());
        const findTile = vi.fn();
        tileManager.findTile = findTile;

        // tile (1,0,2) with x beyond EXTENT should normalize to tile (2,0,2), which the DEM tile (1,0,1) covers
        const tileID = new OverscaledTileID(2, 0, 2, 1, 0);
        terrain.getDEMElevation(tileID, EXTENT + 100, 50);

        const [calledTileID] = findTile.mock.calls[0];
        expect(calledTileID.canonical.x).toBe(1);
        expect(calledTileID.canonical.y).toBe(0);
        expect(calledTileID.canonical.z).toBe(1);
    });

    test('getDEMElevation returns 0 for coordinates beyond tile grid', () => {
        const tileManager = createRasterDEMTileManager();
        const terrain = new Terrain(tileManager, {source: 'dem'}, createMapStore());
        const findTile = vi.fn();
        tileManager.findTile = findTile;

        // tile (0,0,0) with y beyond EXTENT — no tile exists below at z=0
        const tileID = new OverscaledTileID(0, 0, 0, 0, 0);
        const result = terrain.getDEMElevation(tileID, 100, EXTENT + 100);

        expect(result).toBe(0);
        expect(findTile).not.toHaveBeenCalled();
    });

    describe('getElevationForLngLatZoom returns 0 for out of bounds', () => {
        function createMercatorTerrain(): Terrain {
            return new Terrain(createRasterDEMTileManager(), {source: 'dem'}, createMapStore());
        }

        test('lng', () => {
            expect(createMercatorTerrain().getElevationForLngLatZoom(new LngLat(180, 0), 0)).toBe(0);
        });

        test('lat', () => {
            expect(createMercatorTerrain().getElevationForLngLatZoom(new LngLat(0, 88), 0)).toBe(0);
        });

        test('zoom below the minimum', () => {
            expect(createMercatorTerrain().getElevationForLngLatZoom(new LngLat(0, 0), MIN_TILE_ZOOM - 1)).toBe(0);
        });

        test('zoom above the maximum', () => {
            expect(createMercatorTerrain().getElevationForLngLatZoom(new LngLat(0, 0), MAX_TILE_ZOOM + 1)).toBe(0);
        });
    });

    test('has its raster-dem source keep the tiles it reads until it is destroyed', () => {
        const tileManager = createRasterDEMTileManager();
        expect(tileManager.isNeeded()).toBe(false);

        const terrain = new Terrain(tileManager, {source: 'dem'}, createMapStore());
        expect(tileManager.isNeeded()).toBe(true);

        terrain.destroy();
        expect(tileManager.isNeeded()).toBe(false);
    });

    test('getDEMTile gives the raster-dem tile one zoom below a terrain tile, or with searchForDEM a loaded parent of it', () => {
        const tileManager = createRasterDEMTileManager();
        const tileID = new OverscaledTileID(5, 0, 5, 17, 11);
        const tile = new Tile(tileID, 256);
        tile.dem = {} as DEMData;
        tileManager.findTile = (found) => found.key === tileID.key ? tile : undefined;
        const terrain = new Terrain(tileManager, {source: 'dem'}, createMapStore());

        expect(terrain.getDEMTile(tileID)).toBeUndefined();
        expect(terrain.getDEMTile(tileID.children(12)[0])).toBe(tile);
        expect(terrain.getDEMTile(tileID.children(12)[0].children(12)[0])).toBeUndefined();
        expect(terrain.getDEMTile(tileID.children(12)[0].children(12)[0], true)).toBe(tile);
    });

    test('getDEMTile finds the DEM tile of a tile first looked up before the source loaded its zoom range', async () => {
        const tileManager = new TileManager('dem', {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png'], maxzoom: 11}, {getActor() {}} as any as Dispatcher);
        const terrain = new Terrain(tileManager, {source: 'dem'}, createMapStore());
        const terrainTileID = new OverscaledTileID(15, 0, 15, 19575, 13242);
        terrain.getDEMTile(terrainTileID);
        const zoomRangeLoaded = tileManager.once('data');
        tileManager.onAdd({_requestManager: new RequestManager(), getPixelRatio() { return 1; }} as any as Map);
        await zoomRangeLoaded;
        const demTile = new Tile(terrainTileID.scaledTo(11), 512);
        demTile.dem = {} as DEMData;
        tileManager.findTile = (found) => found.key === demTile.tileID.key ? demTile : undefined;

        expect(terrain.getDEMTile(terrainTileID)).toBe(demTile);
    });

    test('getDEMTile gives a terrain tile at the source minzoom the source tile at that zoom', () => {
        const tileManager = createRasterDEMTileManager();
        const tileID = new OverscaledTileID(0, 0, 0, 0, 0);
        const tile = new Tile(tileID, 256);
        tileManager.findTile = (found) => found.key === tileID.key ? tile : undefined;
        const terrain = new Terrain(tileManager, {source: 'dem'}, createMapStore());

        expect(terrain.getDEMTile(tileID)).toBe(tile);
    });

    test('getElevationAndDEMStateForLngLat tells DEM data that has loaded from DEM data that is loading and DEM data that will not come', () => {
        const tileManager = createRasterDEMTileManager();
        const terrain = new Terrain(tileManager, {source: 'dem'}, createMapStore());
        const sourceTile = new Tile(new OverscaledTileID(0, 0, 0, 0, 0), 256);
        tileManager.findTile = () => sourceTile;

        sourceTile.state = 'loading';
        expect(terrain.getElevationAndDEMStateForLngLat(new LngLat(0, 0), 0)).toEqual({elevation: 0, demState: 'loading'});

        sourceTile.state = 'errored';
        expect(terrain.getElevationAndDEMStateForLngLat(new LngLat(0, 0), 0)).toEqual({elevation: 0, demState: 'none'});

        sourceTile.dem = createDEM(() => 0);
        expect(terrain.getElevationAndDEMStateForLngLat(new LngLat(0, 0), 0)).toEqual({elevation: 0, demState: 'loaded'});
    });

    test('getElevationAndDEMStateForLngLat looks for the source tile one zoom below the terrain tile', () => {
        const tileManager = createRasterDEMTileManager();
        const sourceTile = new Tile(new OverscaledTileID(5, 0, 5, 16, 16), 256);
        sourceTile.state = 'errored';
        tileManager.findTile = (found) => found.key === sourceTile.tileID.key ? sourceTile : undefined;
        const terrain = new Terrain(tileManager, {source: 'dem'}, createMapStore());

        expect(terrain.getElevationAndDEMStateForLngLat(new LngLat(1, -1), 6).demState).toBe('none');
        expect(terrain.getElevationAndDEMStateForLngLat(new LngLat(1, -1), 7).demState).toBe('loading');
    });

    test('getElevationAndDEMStateForLngLat expects no DEM data below the source minzoom', async () => {
        const tileManager = new TileManager('dem', {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png'], minzoom: 5}, {getActor() {}} as any as Dispatcher);
        const zoomRangeLoaded = tileManager.once('data');
        tileManager.onAdd({_requestManager: new RequestManager(), getPixelRatio() { return 1; }} as any as Map);
        await zoomRangeLoaded;
        const terrain = new Terrain(tileManager, {source: 'dem'}, createMapStore());

        expect(terrain.getElevationAndDEMStateForLngLat(new LngLat(1, -1), 4).demState).toBe('none');
    });

    test('has tiles twice the size of the tiles of its DEM source', () => {
        const tileManager = createRasterDEMTileManager();
        const terrain = new Terrain(tileManager, {source: 'dem'}, createMapStore());

        expect(terrain.tileSize).toBe(tileManager.getSource().tileSize * 2);
    });

    test('raises the DEM revision when a DEM tile loads, until it is destroyed', () => {
        const store = createMapStore();
        const tileManager = createRasterDEMTileManager();
        const terrain = new Terrain(tileManager, {source: 'dem'}, store);
        const tileID = new OverscaledTileID(0, 0, 0, 0, 0);

        tileManager.fire(new MapSourceDataEvent('data', {tile: new Tile(tileID, 512), coord: tileID}));
        const revision = store.getState().terrain.demRevision;
        terrain.destroy();
        tileManager.fire(new MapSourceDataEvent('data', {tile: new Tile(tileID, 512), coord: tileID}));

        expect(revision).toBe(1);
        expect(store.getState().terrain.demRevision).toBe(1);
    });

    test('stops resetting its elevation cache after destroy', () => {
        const tileManager = createRasterDEMTileManager();
        const terrain = new Terrain(tileManager, {source: 'dem'}, createMapStore());
        terrain.destroy();
        const resetElevationCache = vi.spyOn(terrain, 'resetElevationCache');
        const tileID = new OverscaledTileID(0, 0, 0, 0, 0);

        tileManager.fire(new MapSourceDataEvent('data', {tile: new Tile(tileID, 512), coord: tileID}));

        expect(resetElevationCache).not.toHaveBeenCalled();
    });

});

describe('Terrain in a planar projection', () => {
    function createPlanarTerrain() {
        const identityCrsWorld = new CRSWorldCoordinateHelper(identityCrs);
        return new Terrain(createRasterDEMTileManager(), {source: 'dem'}, createMapStore(), () => identityCrsWorld);
    }

    test('getElevationForLngLatZoom samples tile 1/1/0 at its center for 45,45 at zoom 1', () => {
        const terrain = createPlanarTerrain();
        const getElevation = vi.spyOn(terrain, 'getElevation').mockReturnValue(0);
        const tileCenter = 4096;

        terrain.getElevationForLngLatZoom(new LngLat(45, 45), 1);

        expect(getElevation).toHaveBeenCalledWith(expect.objectContaining({canonical: expect.objectContaining({z: 1, x: 1, y: 0})}), tileCenter, tileCenter, EXTENT);
    });

    test('getElevationForLngLatZoom returns 0 outside the world square instead of wrapping the longitude', () => {
        const terrain = createPlanarTerrain();
        terrain.getElevation = () => 1;

        expect(terrain.getElevationForLngLatZoom(new LngLat(-183, 40), 0)).toBe(0);
        expect(terrain.getElevationForLngLatZoom(new LngLat(100, 0), 0)).toBe(0);
        expect(terrain.getElevationForLngLatZoom(new LngLat(0, 0), 0)).toBe(1);
    });

    test('getMinTileElevationForLngLatZoom returns 0 outside the world square instead of wrapping the longitude', () => {
        const terrain = createPlanarTerrain();
        terrain.getMinMaxElevation = () => ({minElevation: 1, maxElevation: 42});

        expect(terrain.getMinTileElevationForLngLatZoom(new LngLat(-183, 40), 0)).toBe(0);
        expect(terrain.getMinTileElevationForLngLatZoom(new LngLat(0, 0), 0)).toBe(1);
    });

});

describe('TerrainCoverage', () => {
    const elevation = 5;

    function createSurfaceOfTileZeroInTwoWorldCopies(): DrawnSurface {
        const tileIDs = [new OverscaledTileID(0, 0, 0, 0, 0), new OverscaledTileID(0, 1, 0, 0, 0)];
        return createDEMTerrain(tileIDs, createDEM(() => elevation)).getDrawnSurface();
    }

    test('sampleAt wraps x into world copies when the projection wraps', () => {
        const surface = createSurfaceOfTileZeroInTwoWorldCopies();
        expect(surface.sampleAt(0.5, 0.5, true)).toMatchObject({covered: true, elevation});
        expect(surface.sampleAt(1.5, 0.5, true)).toMatchObject({covered: true, elevation});
    });

    test('sampleAt finds nothing outside the world square when the projection does not wrap', () => {
        const surface = createSurfaceOfTileZeroInTwoWorldCopies();
        expect(surface.sampleAt(0.5, 0.5, false)).toMatchObject({covered: true, elevation});
        expect(surface.sampleAt(1.5, 0.5, false)).toMatchObject({covered: false, elevation: 0});
        expect(surface.sampleAt(-0.1, 0.5, false)).toMatchObject({covered: false, elevation: 0});
    });
});
