import {describe, beforeEach, afterEach, test, expect, vi} from 'vitest';
import Point from '@mapbox/point-geometry';
import {Terrain} from './terrain.ts';
import {sampleAt, type TerrainCoverageIndex} from './terrain_coverage.ts';
import {Context} from '../webgl/context.ts';
import {RGBAImage} from '../util/image.ts';
import {OverscaledTileID} from '../tile/tile_id.ts';
import {Tile} from '../tile/tile.ts';
import {LngLat} from '../geo/lng_lat.ts';
import {EXTENT} from '../data/extent.ts';
import {MAX_TILE_ZOOM, MIN_TILE_ZOOM} from '../util/util.ts';
import {createCameraContext} from '../camera/camera_context.ts';
import {getCameraMath} from '../camera/camera_math_factory.ts';
import {projectCamera} from '../camera/project_camera.ts';
import {createCameraViewState} from '../store/camera_view_state.ts';
import {resize, setCenter, setZoom} from '../camera/camera_updates.ts';
import {createNullGL} from '../util/test/null_gl.ts';
import {createDEM, createDEMTerrain, createPainter, createRasterDEMTileManager, createTestCamera} from '../util/test/util.ts';
import {CRSWorldCoordinateHelper, identityCrs} from '../geo/projection/crs.ts';
import {createMapStore} from '../store/map_state.ts';
import {MapSourceDataEvent} from '../ui/events.ts';
import {TileManager} from '../tile/tile_manager.ts';
import {RequestManager} from '../util/request_manager.ts';

import type {TerrainSpecification} from '@maplibre/maplibre-gl-style-spec';
import type {DEMData} from '../data/dem_data.ts';
import type {Painter, RTTObject} from './painter.ts';
import type {Map} from '../ui/map.ts';
import type {Dispatcher} from '../util/dispatcher.ts';

function createTerrainWithRTTObjects() {
    const parent = new OverscaledTileID(1, 0, 1, 0, 0);
    const same = new OverscaledTileID(2, 0, 2, 1, 1);
    const child = new OverscaledTileID(3, 0, 3, 3, 2);
    const sibling = new OverscaledTileID(2, 0, 2, 0, 0);

    const tiles = {
        [parent.key]: new Tile(parent, 256),
        [same.key]: new Tile(same, 256),
        [child.key]: new Tile(child, 256),
        [sibling.key]: new Tile(sibling, 256),
    };

    const rttObjects: Record<string, RTTObject> = {};
    for (const key in tiles) {
        rttObjects[key] = {texture: {}, size: 512, _key: key} as unknown as RTTObject;
        tiles[key].rttObjects[0] = rttObjects[key];
    }

    const painter = {releaseRTT: vi.fn()} as unknown as Painter;
    const terrain = new Terrain(painter, createRasterDEMTileManager(), {source: 'dem'}, createMapStore());
    terrain._tiles = tiles;

    return {terrain, parent, same, child, sibling, tiles, rttObjects, painter};
}

describe('Terrain', () => {
    let gl: WebGL2RenderingContext;

    beforeEach(() => {
        gl = createNullGL();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    function createFlatTerrain(elevation: number, zoom: number = 0) {
        const {projectedCamera, context} = createTestCamera({minZoom: 0, maxZoom: 22, minPitch: 0, maxPitch: 85, renderWorldCopies: true, width: 2048, height: 512, center: new LngLat(0, 0), zoom});
        const painter = {
            context: new Context(gl),
            width: 2048,
            height: 512,
        } as any as Painter;
        const tileManager = createRasterDEMTileManager();
        const terrain = new Terrain(painter, tileManager, {source: 'dem'}, createMapStore());
        const dem = createDEM(() => elevation);
        const tileIDs = [-2, -1, 0, 1, 2].map(wrap => new OverscaledTileID(0, wrap, 0, 0, 0));
        terrain.coverage.setTileIDs(tileIDs);
        tileManager.findTile = (tileID) => ({tileID, dem}) as any as Tile;
        return {terrain, tileManager, tileIDs, camera: projectedCamera, worldCoordinateHelper: context.worldCoordinateHelper};
    }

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

    test('getCoverageIndex sees newly renderable tiles after resetElevationCache', () => {
        const {terrain, tileIDs} = createFlatTerrain(0);
        terrain.coverage.setTileIDs([]);
        expect(terrain.getCoverageIndex()).toBeNull();

        terrain.coverage.setTileIDs(tileIDs);
        expect(terrain.getCoverageIndex()).toBeNull();

        terrain.resetElevationCache();
        expect(terrain.getCoverageIndex()).not.toBeNull();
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
        const painter = {
            context: new Context(gl),
            width: 1,
            height: 1,
            getTileTexture: () => null
        } as any as Painter;
        const tileManager = createRasterDEMTileManager();
        vi.spyOn(tileManager, 'getTileByID').mockReturnValue(tile);
        const terrain = new Terrain(
            painter,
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
        const painter = {
            context: new Context(gl),
            width: 1,
            height: 1,
            getTileTexture: () => null
        } as any as Painter;
        const terrain = new Terrain(
            painter,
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
        const painter = {
            context: new Context(gl),
            width: 1,
            height: 1,
            getTileTexture: () => null
        } as any as Painter;
        const tileManager = createRasterDEMTileManager();
        vi.spyOn(tileManager, 'getTileByID').mockReturnValue(tile);
        const terrain = new Terrain(
            painter,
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
        const terrain = new Terrain(null, tileManager, {source: 'dem'}, createMapStore());
        expect(terrain.getMinMaxElevation(tileID)).toEqual({minElevation: null, maxElevation: null});

        tile.dem = createDEM(() => 100);
        expect(terrain.getMinMaxElevation(tileID)).toEqual({minElevation: null, maxElevation: null});

        terrain.resetElevationCache();
        expect(terrain.getMinMaxElevation(tileID)).toEqual({minElevation: 100, maxElevation: 100});
    });

    test('create mesh with border', () => {
        let actualIndexArray;
        let actualVertexArray;
        const painter = {
            context: {
                createIndexBuffer: array => { actualIndexArray = Array.from(array.uint16); },
                createVertexBuffer: array => { actualVertexArray = Array.from(array.int16); }
            },
            width: 1,
            height: 1,
        } as any as Painter;
        const terrain = new Terrain(
            painter,
            createRasterDEMTileManager(),
            {exaggeration: 1} as any as TerrainSpecification,
            createMapStore(),
        );
        terrain.meshSize = 4;
        terrain.getTerrainMesh(new OverscaledTileID(2, 0, 2, 1, 1), false);
        expect(terrain.getSkirtLength(16)).toBe(122.16256373312942);
        expect(actualIndexArray).toStrictEqual([0, 5, 6, 0, 6, 1, 1, 6, 7, 1, 7, 2, 2, 7, 8, 2, 8, 3, 3, 8, 9, 3, 9, 4, 5, 10, 11, 5, 11, 6, 6, 11, 12, 6, 12, 7, 7, 12, 13, 7, 13, 8, 8, 13, 14, 8, 14, 9, 10, 15, 16, 10, 16, 11, 11, 16, 17, 11, 17, 12, 12, 17, 18, 12, 18, 13, 13, 18, 19, 13, 19, 14, 15, 20, 21, 15, 21, 16, 16, 21, 22, 16, 22, 17, 17, 22, 23, 17, 23, 18, 18, 23, 24, 18, 24, 19, 20, 30, 31, 20, 31, 21, 0, 26, 25, 0, 1, 26, 21, 31, 32, 21, 32, 22, 1, 27, 26, 1, 2, 27, 22, 32, 33, 22, 33, 23, 2, 28, 27, 2, 3, 28, 23, 33, 34, 23, 34, 24, 3, 29, 28, 3, 4, 29, 35, 36, 38, 35, 38, 37, 45, 48, 46, 45, 47, 48, 37, 38, 40, 37, 40, 39, 47, 50, 48, 47, 49, 50, 39, 40, 42, 39, 42, 41, 49, 52, 50, 49, 51, 52, 41, 42, 44, 41, 44, 43, 51, 54, 52, 51, 53, 54, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        expect(actualVertexArray).toStrictEqual([0, 0, 0, 2048, 0, 0, 4096, 0, 0, 6144, 0, 0, 8192, 0, 0, 0, 2048, 0, 2048, 2048, 0, 4096, 2048, 0, 6144, 2048, 0, 8192, 2048, 0, 0, 4096, 0, 2048, 4096, 0, 4096, 4096, 0, 6144, 4096, 0, 8192, 4096, 0, 0, 6144, 0, 2048, 6144, 0, 4096, 6144, 0, 6144, 6144, 0, 8192, 6144, 0, 0, 8192, 0, 2048, 8192, 0, 4096, 8192, 0, 6144, 8192, 0, 8192, 8192, 0, 0, 0, 1, 2048, 0, 1, 4096, 0, 1, 6144, 0, 1, 8192, 0, 1, 0, 8192, 1, 2048, 8192, 1, 4096, 8192, 1, 6144, 8192, 1, 8192, 8192, 1, 0, 0, 0, 0, 0, 1, 0, 2048, 0, 0, 2048, 1, 0, 4096, 0, 0, 4096, 1, 0, 6144, 0, 0, 6144, 1, 0, 8192, 0, 0, 8192, 1, 8192, 0, 0, 8192, 0, 1, 8192, 2048, 0, 8192, 2048, 1, 8192, 4096, 0, 8192, 4096, 1, 8192, 6144, 0, 8192, 6144, 1, 8192, 8192, 0, 8192, 8192, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    });

    test('getElevation interpolates DEM cell centres and reuses sampling setup until reset', () => {
        const tileManager = createRasterDEMTileManager();
        const terrain = new Terrain(null, tileManager, {source: 'dem', exaggeration: 2}, createMapStore());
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
        const terrain = new Terrain(null, tileManager, {source: 'dem'}, createMapStore());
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
        const terrain = new Terrain(null, tileManager, {source: 'dem'}, createMapStore());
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
        const terrain = new Terrain(null, tileManager, {source: 'dem', exaggeration: 1}, createMapStore());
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

    test('getElevationForLngLat samples the rendered tile where its DEM is loaded', () => {
        const {terrain, tileManager, camera: projectedCamera} = createFlatTerrain(500, 3); // renders z0 tiles, covering tiles are z3
        terrain.minzoom = 0;
        terrain.maxzoom = 22;
        const renderedDEM = createDEM(() => 500);
        const coveringDEM = createDEM(() => 100);
        tileManager.findTile = (tileID) => ({tileID, dem: tileID.canonical.z === 0 ? renderedDEM : coveringDEM}) as any as Tile;

        expect(terrain.getElevationForLngLat(new LngLat(0, 40), projectedCamera.tileZoom)).toBeCloseTo(500, 6);
    });

    test('getElevationForLngLat traverses the covering tiles while the rendered tile\'s DEM is loading', () => {
        const {terrain, tileManager, camera: projectedCamera} = createFlatTerrain(500, 3); // renders z0 tiles, covering tiles are z3
        terrain.minzoom = 0;
        terrain.maxzoom = 22;
        const coveringDEM = createDEM(() => 100);
        tileManager.findTile = (tileID) => tileID.canonical.z === 0 ? undefined : ({tileID, dem: coveringDEM}) as any as Tile;

        expect(terrain.getElevationForLngLat(new LngLat(0, 40), projectedCamera.tileZoom)).toBeCloseTo(100, 6);
    });

    test('getElevationForLngLat traverses the covering tiles outside the rendered tiles', () => {
        const {terrain, tileManager, camera: projectedCamera} = createFlatTerrain(500, 3); // renders z0 tiles, covering tiles are z3
        terrain.minzoom = 0;
        terrain.maxzoom = 22;
        const renderedDEM = createDEM(() => 500);
        const coveringDEM = createDEM(() => 100);
        tileManager.findTile = (tileID) => ({tileID, dem: tileID.canonical.z === 0 ? renderedDEM : coveringDEM}) as any as Tile;
        terrain.coverage.setTileIDs([new OverscaledTileID(1, 0, 1, 0, 0)]);

        expect(terrain.getElevationForLngLat(new LngLat(90, -40), projectedCamera.tileZoom)).toBeCloseTo(100, 6);
    });

    test('getElevationForLngLat reads at the tile zoom outside the drawn tiles', () => {
        const zoom = 10;
        const painter = {
            context: new Context(gl),
            width: 1,
            height: 1,
            getTileTexture: () => null
        } as any as Painter;
        const tileManager = createRasterDEMTileManager();
        vi.spyOn(tileManager, 'getTileByID').mockReturnValue(new Tile(new OverscaledTileID(zoom, 0, 0, 0, 0), 256));
        const terrain = new Terrain(
            painter,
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
        const terrain = new Terrain(createPainter(), tileManager, {source: 'dem'}, createMapStore());

        expect(terrain.getElevationForLngLat(projectedCamera.center, projectedCamera.tileZoom)).toBe(demElevation);
    });

    test('getElevationForLngLatZoom with lng less than -180 wraps correctly', () => {
        const terrain = new Terrain(createPainter(), createRasterDEMTileManager(), {source: 'dem'}, createMapStore());

        terrain.getElevation = () => 1;
        expect(terrain.getElevationForLngLatZoom(new LngLat(-183, 40), 0)).toBe(1);
    });

    test('getMinTileElevationForLngLatZoom with lng less than -180 wraps correctly', () => {
        const terrain = new Terrain(createPainter(), createRasterDEMTileManager(), {source: 'dem'}, createMapStore());

        terrain.getMinMaxElevation = () => ({minElevation: 1, maxElevation: 42});
        expect(terrain.getMinTileElevationForLngLatZoom(new LngLat(-183, 40), 0)).toBe(1);
    });

    test('getDEMElevation normalizes out-of-bounds coordinates to neighbor tile', () => {
        const tileManager = createRasterDEMTileManager();
        const terrain = new Terrain(null, tileManager, {source: 'dem'}, createMapStore());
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
        const terrain = new Terrain(null, tileManager, {source: 'dem'}, createMapStore());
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
            return new Terrain(createPainter(), createRasterDEMTileManager(), {source: 'dem'}, createMapStore());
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

    test('getDEMTile gives the raster-dem tile one zoom below a terrain tile, or with searchForDEM a loaded parent of it', () => {
        const tileManager = createRasterDEMTileManager();
        const tileID = new OverscaledTileID(5, 0, 5, 17, 11);
        const tile = new Tile(tileID, 256);
        tile.dem = {} as DEMData;
        tileManager.findTile = (found) => found.key === tileID.key ? tile : undefined;
        const terrain = new Terrain(null, tileManager, {source: 'dem'}, createMapStore());

        expect(terrain.getDEMTile(tileID)).toBeUndefined();
        expect(terrain.getDEMTile(tileID.children(12)[0])).toBe(tile);
        expect(terrain.getDEMTile(tileID.children(12)[0].children(12)[0])).toBeUndefined();
        expect(terrain.getDEMTile(tileID.children(12)[0].children(12)[0], true)).toBe(tile);
    });

    test('getDEMTile finds the DEM tile of a tile first looked up before the source loaded its zoom range', async () => {
        const tileManager = new TileManager('dem', {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png'], maxzoom: 11}, {getActor() {}} as any as Dispatcher);
        const terrain = new Terrain(null, tileManager, {source: 'dem'}, createMapStore());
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
        const terrain = new Terrain(null, tileManager, {source: 'dem'}, createMapStore());

        expect(terrain.getDEMTile(tileID)).toBe(tile);
    });

    test('isWaitingForDEMTile is false where the source tile under the terrain tile failed to load', () => {
        const tileManager = createRasterDEMTileManager();
        const terrainTileID = new OverscaledTileID(6, 0, 6, 23, 33);
        const sourceTile = new Tile(terrainTileID.scaledTo(5), 256);
        sourceTile.state = 'errored';
        tileManager.findTile = (found) => found.key === sourceTile.tileID.key ? sourceTile : undefined;
        const terrain = new Terrain(null, tileManager, {source: 'dem'}, createMapStore());

        expect(terrain.isWaitingForDEMTile(terrainTileID)).toBe(false);
    });

    test('isWaitingForDEMTile is true for a terrain tile at the source minzoom while its source tile loads', () => {
        const tileManager = createRasterDEMTileManager();
        const tileID = new OverscaledTileID(0, 0, 0, 0, 0);
        const sourceTile = new Tile(tileID, 256);
        sourceTile.state = 'loading';
        tileManager.findTile = (found) => found.key === tileID.key ? sourceTile : undefined;
        const terrain = new Terrain(null, tileManager, {source: 'dem'}, createMapStore());

        expect(terrain.isWaitingForDEMTile(tileID)).toBe(true);
    });

    test('isWaitingForDEMTile is false for a terrain tile below the source minzoom', async () => {
        const tileManager = new TileManager('dem', {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png'], minzoom: 5}, {getActor() {}} as any as Dispatcher);
        const zoomRangeLoaded = tileManager.once('data');
        tileManager.onAdd({_requestManager: new RequestManager(), getPixelRatio() { return 1; }} as any as Map);
        await zoomRangeLoaded;
        const terrain = new Terrain(null, tileManager, {source: 'dem'}, createMapStore());

        expect(terrain.isWaitingForDEMTile(new OverscaledTileID(4, 0, 4, 5, 8))).toBe(false);
    });

    test('has tiles twice the size of the tiles of its DEM source', () => {
        const tileManager = createRasterDEMTileManager();
        const terrain = new Terrain(null, tileManager, {source: 'dem'}, createMapStore());

        expect(terrain.tileSize).toBe(tileManager.getSource().tileSize * 2);
    });

    test('update keeps the renderable tiles until the camera sees other tiles, and then resets the elevation cache', () => {
        const terrain = new Terrain(null, createRasterDEMTileManager(), {source: 'dem'}, createMapStore());
        const resetElevationCache = vi.spyOn(terrain, 'resetElevationCache');
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 512, 512);
        view = setCenter(view, context, new LngLat(-46, -6));
        view = setZoom(view, context, 8);
        const renderableKeys = () => terrain.getRenderableTiles().map(tile => tile.tileID.key);

        terrain.update(projectCamera(view, context), context.worldCoordinateHelper);
        const keys = renderableKeys();
        expect(keys.length).toBeGreaterThan(0);
        expect(resetElevationCache).toHaveBeenCalledTimes(1);

        terrain.update(projectCamera(view, context), context.worldCoordinateHelper);
        expect(renderableKeys()).toEqual(keys);
        expect(resetElevationCache).toHaveBeenCalledTimes(1);

        view = setZoom(view, context, 9);
        terrain.update(projectCamera(view, context), context.worldCoordinateHelper);
        expect(renderableKeys()).not.toEqual(keys);
        expect(resetElevationCache).toHaveBeenCalledTimes(2);
    });

    test('releaseAllRTT releases every cached tile', () => {
        const {terrain, tiles, rttObjects, painter} = createTerrainWithRTTObjects();

        terrain.releaseAllRTT();

        expect((vi.mocked(painter.releaseRTT))).toHaveBeenCalledTimes(Object.keys(tiles).length);
        for (const key in rttObjects) {
            expect(painter.releaseRTT).toHaveBeenCalledWith(rttObjects[key]);
            expect(tiles[key].getRTT(0)).toBeUndefined();
        }
    });

    test('releaseRTT releases the matching tile, its ancestors, and its descendants', () => {
        const {terrain, parent, same, child, sibling, tiles, rttObjects, painter} = createTerrainWithRTTObjects();

        terrain.releaseRTT(same);

        expect(tiles[parent.key].getRTT(0)).toBeUndefined();
        expect(tiles[same.key].getRTT(0)).toBeUndefined();
        expect(tiles[child.key].getRTT(0)).toBeUndefined();
        expect(tiles[sibling.key].getRTT(0)).toBeTruthy();

        expect(painter.releaseRTT).toHaveBeenCalledWith(rttObjects[parent.key]);
        expect(painter.releaseRTT).toHaveBeenCalledWith(rttObjects[same.key]);
        expect(painter.releaseRTT).toHaveBeenCalledWith(rttObjects[child.key]);
        expect(painter.releaseRTT).not.toHaveBeenCalledWith(rttObjects[sibling.key]);
    });

    test('raises the DEM revision when a DEM tile loads, until it is destroyed', () => {
        const store = createMapStore();
        const tileManager = createRasterDEMTileManager();
        const terrain = new Terrain(null, tileManager, {source: 'dem'}, store);
        const tileID = new OverscaledTileID(0, 0, 0, 0, 0);

        tileManager.fire(new MapSourceDataEvent('data', {tile: new Tile(tileID, 512), coord: tileID}));
        const revision = store.getState().terrain.demRevision;
        terrain.destroy();
        tileManager.fire(new MapSourceDataEvent('data', {tile: new Tile(tileID, 512), coord: tileID}));

        expect(revision).toBe(1);
        expect(store.getState().terrain.demRevision).toBe(1);
    });

    test('destroy does not throw', () => {
        const context = new Context(gl);
        const painter = {
            context,
            width: 100,
            height: 100,
            pixelRatio: 1,
        } as any as Painter;
        const terrain = new Terrain(painter, createRasterDEMTileManager(), {source: 'dem'}, createMapStore());

        terrain.getFramebuffer();
        terrain.getTerrainMesh(new OverscaledTileID(0, 0, 0, 0, 0), false);

        expect(() => terrain.destroy()).not.toThrow();
    });

    test('stops resetting its elevation cache after destroy', () => {
        const tileManager = createRasterDEMTileManager();
        const terrain = new Terrain(null, tileManager, {source: 'dem'}, createMapStore());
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
        return new Terrain(createPainter(), createRasterDEMTileManager(), {source: 'dem'}, createMapStore(), 'auto', () => identityCrsWorld);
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

    test('skirt length is a fifth of the tile width in CRS meters, 36 at zoom 0 of the 180 meter identity world and 18 at zoom 1', () => {
        const terrain = createPlanarTerrain();

        expect(terrain.getSkirtLength(0)).toBe(36);
        expect(terrain.getSkirtLength(1)).toBe(18);
    });
});

describe('sampleAt', () => {
    const elevation = 5;

    function createIndexOfTileZeroInTwoWorldCopies(): TerrainCoverageIndex {
        const tileIDs = [new OverscaledTileID(0, 0, 0, 0, 0), new OverscaledTileID(0, 1, 0, 0, 0)];
        return createDEMTerrain(tileIDs, createDEM(() => elevation)).getCoverageIndex();
    }

    test('wraps x into world copies when the projection wraps', () => {
        const index = createIndexOfTileZeroInTwoWorldCopies();
        expect(sampleAt(index, 1, 0.5, 0.5, true)).toMatchObject({covered: true, elevation});
        expect(sampleAt(index, 1, 1.5, 0.5, true)).toMatchObject({covered: true, elevation});
    });

    test('is not covered outside the world square when the projection does not wrap', () => {
        const index = createIndexOfTileZeroInTwoWorldCopies();
        expect(sampleAt(index, 1, 0.5, 0.5, false)).toMatchObject({covered: true, elevation});
        expect(sampleAt(index, 1, 1.5, 0.5, false)).toMatchObject({covered: false, elevation: 0});
        expect(sampleAt(index, 1, -0.1, 0.5, false)).toMatchObject({covered: false, elevation: 0});
    });
});
