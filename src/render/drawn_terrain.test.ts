import {describe, afterEach, test, expect, vi} from 'vitest';
import Point from '@mapbox/point-geometry';
import {DrawnTerrain} from './drawn_terrain.ts';
import {Terrain} from './terrain.ts';
import {OverscaledTileID} from '../tile/tile_id.ts';
import {Tile} from '../tile/tile.ts';
import {LngLat} from '../geo/lng_lat.ts';
import {createCameraContext} from '../camera/camera_context.ts';
import {getCameraMath} from '../camera/camera_math_factory.ts';
import {projectCamera} from '../camera/project_camera.ts';
import {createDEM, createRasterDEMTileManager, createTestCamera} from '../util/test/util.ts';
import {createMapStore} from '../store/map_state.ts';

import type {TerrainSpecification} from '@maplibre/maplibre-gl-style-spec';

/** A terrain that is `elevation` high everywhere and draws `tileIDs`, the world at zoom 0 and its copies by default. */
function createFlatTerrain(elevation: number, zoom: number = 0, tileIDs: OverscaledTileID[] = [-2, -1, 0, 1, 2].map(wrap => new OverscaledTileID(0, wrap, 0, 0, 0))) {
    const {projectedCamera, context} = createTestCamera({minZoom: 0, maxZoom: 22, minPitch: 0, maxPitch: 85, renderWorldCopies: true, width: 2048, height: 512, center: new LngLat(0, 0), zoom});
    const tileManager = createRasterDEMTileManager();
    const terrain = new DrawnTerrain(new Terrain(tileManager, {source: 'dem'}, createMapStore()), undefined, () => tileIDs);
    const dem = createDEM(() => elevation);
    terrain.update(projectedCamera);
    tileManager.findTile = (tileID) => ({tileID, dem}) as any as Tile;
    return {terrain, tileManager, tileIDs, camera: projectedCamera, worldCoordinateHelper: context.worldCoordinateHelper};
}

describe('DrawnTerrain', () => {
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

    test('update finds the terrain tiles in view of the camera', () => {
        const {projectedCamera} = createTestCamera({width: 512, height: 512, zoom: 16, maxZoom: 20});
        const terrain = new Terrain(createRasterDEMTileManager(), {source: 'dem'}, createMapStore());
        const drawnTerrain = new DrawnTerrain(terrain);

        const tileIDs = drawnTerrain.update(projectedCamera);

        expect(tileIDs.length).toBeGreaterThan(0);
        expect(drawnTerrain.getCoverageIndex().samplerPerTile.size).toBe(tileIDs.length);
    });

    test('getCoverageIndex sees the tiles that come into view', () => {
        const {projectedCamera} = createTestCamera();
        let tileIDs: OverscaledTileID[] = [];
        const terrain = new Terrain(createRasterDEMTileManager(), {source: 'dem'}, createMapStore());
        const drawnTerrain = new DrawnTerrain(terrain, undefined, () => tileIDs);
        drawnTerrain.update(projectedCamera);
        expect(drawnTerrain.getCoverageIndex()).toBeNull();

        tileIDs = [new OverscaledTileID(0, 0, 0, 0, 0), new OverscaledTileID(0, 1, 0, 0, 0)];
        drawnTerrain.update(projectedCamera);
        expect(drawnTerrain.getCoverageIndex().samplerPerTile.size).toBe(tileIDs.length);
    });

    test('getCoverageIndex sees the DEM data that lands once the terrain has reset its elevation cache', () => {
        const tileManager = createRasterDEMTileManager();
        const terrain = new Terrain(tileManager, {source: 'dem'}, createMapStore());
        const drawnTerrain = new DrawnTerrain(terrain, undefined, () => [new OverscaledTileID(0, 0, 0, 0, 0)]);
        drawnTerrain.update(createTestCamera().projectedCamera);
        expect(drawnTerrain.getDrawnElevationForLngLat(new LngLat(0, 0))).toBeUndefined();

        const dem = createDEM(() => 700);
        tileManager.findTile = (tileID) => ({tileID, dem}) as any as Tile;
        expect(drawnTerrain.getDrawnElevationForLngLat(new LngLat(0, 0))).toBeUndefined();

        terrain.resetElevationCache();
        expect(drawnTerrain.getDrawnElevationForLngLat(new LngLat(0, 0))).toBeCloseTo(700, 6);
    });

    test('update resets the elevation cache of the terrain only when the tiles in view change', () => {
        const {projectedCamera} = createTestCamera();
        const first = new OverscaledTileID(8, 0, 8, 95, 131);
        let tileIDs = [first, new OverscaledTileID(8, 0, 8, 95, 132)];
        const terrain = new Terrain(createRasterDEMTileManager(), {source: 'dem'}, createMapStore());
        const drawnTerrain = new DrawnTerrain(terrain, undefined, () => tileIDs);

        drawnTerrain.update(projectedCamera);
        expect(terrain.elevationCacheRevision).toBe(1);

        tileIDs = [new OverscaledTileID(8, 0, 8, 95, 131), new OverscaledTileID(8, 0, 8, 95, 132)];
        drawnTerrain.update(projectedCamera);
        expect(terrain.elevationCacheRevision).toBe(1);

        tileIDs = [first];
        drawnTerrain.update(projectedCamera);
        expect(terrain.elevationCacheRevision).toBe(2);

        tileIDs = [first, new OverscaledTileID(8, 0, 8, 96, 131)];
        drawnTerrain.update(projectedCamera);
        expect(terrain.elevationCacheRevision).toBe(3);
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
        new DrawnTerrain(terrain).getElevationForLngLat(new LngLat(0, 0), projectedCamera.tileZoom);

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

        expect(new DrawnTerrain(terrain).getElevationForLngLat(projectedCamera.center, projectedCamera.tileZoom)).toBe(demElevation);
    });
});
