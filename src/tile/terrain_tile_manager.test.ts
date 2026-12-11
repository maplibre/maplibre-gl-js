import {describe, beforeAll, afterAll, test, expect, vi} from 'vitest';
import {TerrainTileManager} from './terrain_tile_manager.ts';
import {Style} from '../style/style.ts';
import {RequestManager} from '../util/request_manager.ts';
import {fakeServer, type FakeServer} from 'nise';
import {RasterDEMTileSource} from '../source/raster_dem_tile_source.ts';
import {OverscaledTileID} from './tile_id.ts';
import {Tile} from './tile.ts';
import {createCameraContext} from '../camera/camera_context.ts';
import {createCameraViewState} from '../store/camera_view_state.ts';
import {projectCamera} from '../camera/project_camera.ts';
import {resize, setCenter, setZoom} from '../camera/camera_updates.ts';
import {LngLat} from '../geo/lng_lat.ts';
import {StubMap, beforeMapTest, createMap, createRasterDEMTileManager} from '../util/test/util.ts';
import {TileManager} from './tile_manager.ts';
import {createMapStore} from '../store/map_state.ts';
import {MapSourceDataEvent} from '../ui/events.ts';

import type {DEMData} from '../data/dem_data.ts';
import type {Dispatcher} from '../util/dispatcher.ts';
import type {Painter, RTTObject} from '../render/painter.ts';
import type {Map} from '../ui/map.ts';

function createSource(options, transformCallback?) {
    const source = new RasterDEMTileSource('id', options, {send() {}} as any as Dispatcher, null);
    source.onAdd({
        _requestManager: new RequestManager(transformCallback),
        getPixelRatio() { return 1; }
    } as any);

    source.on('error', (e) => {
        throw e.error;
    });

    return source;
}

describe('TerrainTileManager', () => {
    let server: FakeServer;
    let style: Style;
    let tsc: TerrainTileManager;

    beforeAll(async () => {
        global.fetch = null;
        server = fakeServer.create();
        server.respondWith('/source.json', JSON.stringify({
            minzoom: 5,
            maxzoom: 12,
            attribution: 'MapLibre',
            tiles: ['http://example.com/{z}/{x}/{y}.pngraw'],
            bounds: [-47, -7, -45, -5]
        }));
        const map = new StubMap();
        style = new Style(map as any, createMapStore());
        const loadPromise = style.once('style.load');
        style.loadJSON({
            'version': 8,
            'sources': {},
            'layers': []
        });
        await loadPromise;
        const source = createSource({url: '/source.json'});
        server.respond();
        style.addSource('terrain', source.serialize());
        tsc = new TerrainTileManager(style.tileManagers.terrain, createMapStore());
    });

    afterAll(() => {
        server.restore();
    });

    test('constructor', () => {
        expect(tsc.tileManager.hasStrategy()).toBe(true);
        expect(tsc.tileSize).toBe(tsc.tileManager.getSource().tileSize * 2 ** tsc.deltaZoom);
    });

    test('getSourceTile', () => {
        const tileID = new OverscaledTileID(5, 0, 5, 17, 11);
        const tile = new Tile(tileID, 256);
        tile.dem = {} as DEMData;
        tsc.tileManager._inViewTiles.setTile(tileID.key, tile);
        expect(tsc.deltaZoom).toBe(1);
        expect(tsc.getSourceTile(tileID)).toBeFalsy();
        expect(tsc.getSourceTile(tileID.children(12)[0])).toBeTruthy();
        expect(tsc.getSourceTile(tileID.children(12)[0].children(12)[0])).toBeFalsy();
        expect(tsc.getSourceTile(tileID.children(12)[0].children(12)[0], true)).toBeTruthy();
    });

    test('getSourceTile finds the DEM tile of a tile first looked up before the source loaded its zoom range', async () => {
        const tileManager = new TileManager('dem', {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png'], maxzoom: 11}, {getActor() {}} as any as Dispatcher);
        const terrainTileManager = new TerrainTileManager(tileManager, createMapStore());
        const terrainTileID = new OverscaledTileID(15, 0, 15, 19575, 13242);
        terrainTileManager.getSourceTile(terrainTileID);
        const zoomRangeLoaded = tileManager.once('data');
        tileManager.onAdd({_requestManager: new RequestManager(), getPixelRatio() { return 1; }} as any as Map);
        await zoomRangeLoaded;
        const demTile = new Tile(terrainTileID.scaledTo(11), 512);
        demTile.dem = {} as DEMData;
        tileManager._inViewTiles.setTile(demTile.tileID.key, demTile);

        expect(terrainTileManager.getSourceTile(terrainTileID)).toBe(demTile);
    });

    test('getSourceTile gives a terrain tile at the source minzoom the source tile at that zoom', () => {
        const tileID = new OverscaledTileID(0, 0, 0, 0, 0);
        const tile = new Tile(tileID, 256);
        tsc.tileManager._inViewTiles.setTile(tileID.key, tile);

        expect(tsc.getSourceTile(tileID)).toBe(tile);
    });

    test('getSourceTile should get tile from out of view cache when tile in not in view', () => {
        const tileID = new OverscaledTileID(6, 0, 6, 0, 0);
        const underzoomTileID = tileID.scaledTo(tileID.canonical.z - tsc.deltaZoom);
        const tile = new Tile(underzoomTileID, 256);
        tile.dem = {} as DEMData;
        tsc.tileManager._outOfViewCache.setMaxSize(1);
        tsc.tileManager._outOfViewCache.add(underzoomTileID, tile);
        expect(tsc.tileManager._inViewTiles.getTileById(underzoomTileID.key)).toBeUndefined();
        expect(tsc.getSourceTile(tileID, true).tileID.key).toBe(underzoomTileID.key);
    });

    test('isStillWaitingForDEM is false where the source tile under the terrain tile failed to load', () => {
        const terrainTileInsideTheBounds = new OverscaledTileID(6, 0, 6, 23, 33);
        const sourceTile = new Tile(terrainTileInsideTheBounds.scaledTo(5), 256);
        sourceTile.state = 'errored';
        tsc.tileManager._inViewTiles.setTile(sourceTile.tileID.key, sourceTile);

        expect(tsc.isStillWaitingForDEM(terrainTileInsideTheBounds)).toBe(false);
    });

    test('isStillWaitingForDEM is true for a terrain tile at the source minzoom while its source tile loads', () => {
        const tileID = new OverscaledTileID(0, 0, 0, 0, 0);
        const sourceTile = new Tile(tileID, 256);
        sourceTile.state = 'loading';
        tsc.tileManager._inViewTiles.setTile(tileID.key, sourceTile);

        expect(tsc.isStillWaitingForDEM(tileID)).toBe(true);
    });

    test('isStillWaitingForDEM is false for a terrain tile below the source minzoom', async () => {
        beforeMapTest();
        const map = createMap();
        await map.once('style.load');
        map.addSource('dem', {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png'], minzoom: 5});
        await map.style.tileManagers.dem.once('data');
        const terrainTileManager = new TerrainTileManager(map.style.tileManagers.dem, createMapStore());

        expect(terrainTileManager.isStillWaitingForDEM(new OverscaledTileID(4, 0, 4, 5, 8))).toBe(false);
        map.remove();
    });

    describe('update', () => {
        test('reports whether the renderable tiles changed', () => {
            const manager = new TerrainTileManager(style.tileManagers.terrain, createMapStore());
            const context = createCameraContext();
            let view = createCameraViewState();
            view = resize(view, context, 512, 512);
            view = setCenter(view, context, new LngLat(-46, -6));
            view = setZoom(view, context, 8);
            const renderableKeys = () => manager.getRenderableTiles().map(tile => tile.tileID.key);

            expect(manager.update(projectCamera(view, context), context.worldCoordinateHelper, null)).toBe(true);
            const keys = renderableKeys();
            expect(keys.length).toBeGreaterThan(0);

            expect(manager.update(projectCamera(view, context), context.worldCoordinateHelper, null)).toBe(false);
            expect(renderableKeys()).toEqual(keys);

            view = setZoom(view, context, 9);
            expect(manager.update(projectCamera(view, context), context.worldCoordinateHelper, null)).toBe(true);
            expect(renderableKeys()).not.toEqual(keys);
        });

        test('leaves loading the DEM tiles to the update of their source', async () => {
            beforeMapTest();
            const map = createMap();
            await map.once('style.load');
            map.addSource('dem', {type: 'raster-dem', tiles: ['http://example.com/{z}/{x}/{y}.png']});
            await map.style.tileManagers.dem.once('data');
            const manager = new TerrainTileManager(map.style.tileManagers.dem, createMapStore());
            const context = createCameraContext();
            let view = createCameraViewState();
            view = resize(view, context, 512, 512);
            view = setZoom(view, context, 8);

            manager.update(projectCamera(view, context), context.worldCoordinateHelper, null);

            expect(manager.getRenderableTiles().length).toBeGreaterThan(0);
            expect(map.style.tileManagers.dem.getIds()).toEqual([]);
            map.remove();
        });
    });

    describe('getTerrainCoords', () => {
        describe('tile without custom range', () => {
            test('includes only overlapping tiles', () => {
                const testTile = new OverscaledTileID(2, 0, 2, 1, 1);
                const terrainChildTile = new OverscaledTileID(3, 0, 3, 3, 2);
                const terrainParentTile = new OverscaledTileID(1, 0, 1, 0, 0);
                const terrainSameTile = new OverscaledTileID(2, 0, 2, 1, 1);
                const terrainNonOverlappingTile = new OverscaledTileID(3, 0, 3, 0, 0);

                tsc._tiles = {
                    [terrainChildTile.key]: new Tile(terrainChildTile, 256),
                    [terrainParentTile.key]: new Tile(terrainParentTile, 256),
                    [terrainSameTile.key]: new Tile(terrainSameTile, 256),
                    [terrainNonOverlappingTile.key]: new Tile(terrainNonOverlappingTile, 256),
                };
                tsc._renderableTilesKeys = [
                    terrainChildTile.key,
                    terrainParentTile.key,
                    terrainSameTile.key,
                    terrainNonOverlappingTile.key
                ];

                const result = tsc.getTerrainCoords(testTile);
                expect(result[terrainChildTile.key]).toBeTruthy();
                expect(result[terrainParentTile.key]).toBeTruthy();
                expect(result[terrainSameTile.key]).toBeTruthy();
                expect(result[terrainNonOverlappingTile.key]).toBeFalsy();
            });

            test('includes only renderable tiles', () => {
                const testTile = new OverscaledTileID(2, 0, 2, 1, 1);
                const terrainRenderableTile = new OverscaledTileID(3, 0, 3, 3, 2);
                const terrainNonRenderableTile = new OverscaledTileID(3, 0, 3, 2, 2);

                tsc._tiles = {
                    [terrainRenderableTile.key]: new Tile(terrainRenderableTile, 256),
                    [terrainNonRenderableTile.key]: new Tile(terrainNonRenderableTile, 256)
                };
                tsc._renderableTilesKeys = [terrainRenderableTile.key];

                const result = tsc.getTerrainCoords(testTile);
                expect(result[terrainRenderableTile.key]).toBeTruthy();
                expect(result[terrainNonRenderableTile.key]).toBeFalsy();
            });
        });

        describe('tile with custom range', () => {
            test('includes overlapping terrain tiles', () => {
                const testTileOverlapping = new OverscaledTileID(2, 0, 2, 0, 0);
                const terrainTileRenderable = new OverscaledTileID(3, 0, 3, 3, 2);
                tsc._tiles = {
                    [terrainTileRenderable.key]: new Tile(terrainTileRenderable, 256)
                };
                tsc._renderableTilesKeys = [terrainTileRenderable.key];

                const terrainTileRanges = {
                    3: {
                        minTileX: 2,
                        maxTileX: 4,
                        minTileY: 1,
                        maxTileY: 3,
                        minTileXWrapped: 2,
                        maxTileXWrapped: 4,
                        minWrap: 0,
                        maxWrap: 0
                    }
                };
                const resultOverlapping = tsc.getTerrainCoords(testTileOverlapping, terrainTileRanges);
                expect(resultOverlapping[terrainTileRenderable.key]).toBeTruthy();
            });

            test('ignores non-overlapping terrain tiles', () => {
                const testTileOverlapping = new OverscaledTileID(2, 0, 2, 0, 0);
                const terrainTileRenderable = new OverscaledTileID(3, 0, 3, 3, 2);
                tsc._tiles = {
                    [terrainTileRenderable.key]: new Tile(terrainTileRenderable, 256)
                };
                tsc._renderableTilesKeys = [terrainTileRenderable.key];

                const terrainTileRanges = {
                    3: {
                        minTileX: 4,
                        maxTileX: 6,
                        minTileY: 1,
                        maxTileY: 3,
                        minTileXWrapped: 4,
                        maxTileXWrapped: 6,
                        minWrap: 0,
                        maxWrap: 0
                    }
                };
                const resultOverlapping = tsc.getTerrainCoords(testTileOverlapping, terrainTileRanges);
                expect(resultOverlapping[terrainTileRenderable.key]).toBeFalsy();
            });

            test('includes only renderable tiles', () => {
                const testTile = new OverscaledTileID(2, 0, 2, 1, 1);
                const terrainRenderableTile = new OverscaledTileID(3, 0, 3, 3, 2);
                const terrainNonRenderableTile = new OverscaledTileID(3, 0, 3, 2, 2);

                tsc._tiles = {
                    [terrainRenderableTile.key]: new Tile(terrainRenderableTile, 256),
                    [terrainNonRenderableTile.key]: new Tile(terrainNonRenderableTile, 256)
                };
                tsc._renderableTilesKeys = [terrainRenderableTile.key];

                const terrainTileRanges = {
                    3: {
                        minTileX: 2,
                        maxTileX: 4,
                        minTileY: 1,
                        maxTileY: 3,
                        minTileXWrapped: 2,
                        maxTileXWrapped: 4,
                        minWrap: 0,
                        maxWrap: 0
                    }
                };
                const result = tsc.getTerrainCoords(testTile, terrainTileRanges);
                expect(result[terrainRenderableTile.key]).toBeTruthy();
                expect(result[terrainNonRenderableTile.key]).toBeFalsy();
            });
        });
    });

    describe('releaseRTT', () => {
        function setupTilesWithRttObjects() {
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

            tsc._tiles = tiles;
            const painter = {releaseRTT: vi.fn()} as unknown as Painter;
            tsc.tileManager.map.painter = painter;

            return {parent, same, child, sibling, tiles, rttObjects, painter};
        }

        test('with no tileID releases every cached tile', () => {
            const {tiles, rttObjects, painter} = setupTilesWithRttObjects();

            tsc.releaseAllRTT();

            expect((vi.mocked(painter.releaseRTT))).toHaveBeenCalledTimes(Object.keys(tiles).length);
            for (const key in rttObjects) {
                expect(painter.releaseRTT).toHaveBeenCalledWith(rttObjects[key]);
                expect(tiles[key].getRTT(0)).toBeUndefined();
            }
        });

        test('with a tileID releases the matching tile, its ancestors, and its descendants', () => {
            const {parent, same, child, sibling, tiles, rttObjects, painter} = setupTilesWithRttObjects();

            tsc.releaseRTT(same);

            expect(tiles[parent.key].getRTT(0)).toBeUndefined();
            expect(tiles[same.key].getRTT(0)).toBeUndefined();
            expect(tiles[child.key].getRTT(0)).toBeUndefined();
            expect(tiles[sibling.key].getRTT(0)).toBeTruthy();

            expect(painter.releaseRTT).toHaveBeenCalledWith(rttObjects[parent.key]);
            expect(painter.releaseRTT).toHaveBeenCalledWith(rttObjects[same.key]);
            expect(painter.releaseRTT).toHaveBeenCalledWith(rttObjects[child.key]);
            expect(painter.releaseRTT).not.toHaveBeenCalledWith(rttObjects[sibling.key]);
        });
    });

    test('stops raising the DEM revision after destruct', () => {
        const store = createMapStore();
        const tileManager = createRasterDEMTileManager();
        new TerrainTileManager(tileManager, store).destruct();
        const revision = store.getState().terrain.demRevision;
        const tileID = new OverscaledTileID(0, 0, 0, 0, 0);

        tileManager.fire(new MapSourceDataEvent('data', {tile: new Tile(tileID, 512), coord: tileID}));

        expect(store.getState().terrain.demRevision).toBe(revision);
    });

    test('removes its strategy from the DEM source after destruct', () => {
        const tileManager = createRasterDEMTileManager();

        new TerrainTileManager(tileManager, createMapStore()).destruct();

        expect(tileManager.hasStrategy()).toBe(false);
    });
});
