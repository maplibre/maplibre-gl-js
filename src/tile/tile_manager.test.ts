import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {TileManager} from './tile_manager.ts';
import {addSourceType, type Source} from '../source/source.ts';
import {FadingDirections, FadingRoles, Tile, type TileState} from './tile.ts';
import {CanonicalTileID, OverscaledTileID} from './tile_id.ts';
import {LngLat} from '../geo/lng_lat.ts';
import Point from '@mapbox/point-geometry';
import {ErrorEvent, Event, Evented} from '../util/evented.ts';
import {TileBounds} from './tile_bounds.ts';
import {mercatorWorldCoordinateHelper} from '../geo/mercator_coordinate.ts';
import {beforeMapTest, createMap as globalCreateMap, createPolarStereographicCrs, createTestCamera, sleep, waitForEvent} from '../util/test/util.ts';
import {now, restoreNow, setNow} from '../util/time_control.ts';
import {createCameraContext} from '../camera/camera_context.ts';
import {createCameraViewState} from '../store/camera_view_state.ts';
import {projectCamera} from '../camera/project_camera.ts';
import {resize, setBearing, setCenter, setMaxPitch, setPitch, setZoom} from '../camera/camera_updates.ts';
import {coveringTiles} from '../geo/projection/covering_tiles.ts';
import {CRSWorldCoordinateHelper} from '../geo/projection/crs.ts';

import type {Map} from '../ui/map.ts';
import type {Dispatcher} from '../util/dispatcher.ts';
import type {SourceSpecification, StyleSpecification} from '@maplibre/maplibre-gl-style-spec';
import type {LoadTileResult} from '../source/vector_tile_source.ts';
import type {SymbolBucket} from '../data/bucket/symbol_bucket.ts';

/**
 * The specification a {@link SourceMock} is created from. Besides the fields of a source, it sets how the mock
 * behaves, and can replace any of the source methods it lists.
 */
type SourceMockOptions = Partial<Pick<Source, 'minzoom' | 'maxzoom' | 'tileSize' | 'reparseOverscaled' | 'hasTile' | 'loaded' | 'loadTile' | 'unloadTile' | 'onRemove'>> & {
    type?: string;
    /** Makes the mock a raster source. */
    raster?: boolean;
    /** The expiry the mock sets on every tile it loads. */
    expires?: Date;
    /** Keeps the mock from firing its metadata event when it is added. */
    noLoad?: boolean;
    /** The error the mock fires instead of its metadata event when it is added. */
    error?: Error;
};

class SourceMock extends Evented implements Source {
    id: string;
    minzoom: number;
    maxzoom: number;
    hasTile: (tileID: OverscaledTileID) => boolean;
    sourceOptions: SourceMockOptions;
    type: string;
    tileSize: number;
    reparseOverscaled?: boolean;
    onRemove?: (map: Map) => void;

    constructor(id: string, sourceOptions: SourceMockOptions, _dispatcher: Dispatcher, eventedParent: Evented) {
        super();
        this.id = id;
        this.type = sourceOptions.type;
        this.minzoom = sourceOptions.minzoom ?? 0;
        this.maxzoom = sourceOptions.maxzoom ?? 22;
        this.tileSize = sourceOptions.tileSize;
        this.reparseOverscaled = sourceOptions.reparseOverscaled;
        this.sourceOptions = sourceOptions;
        this.setEventedParent(eventedParent);
        if (sourceOptions.hasTile) this.hasTile = sourceOptions.hasTile;
        if (sourceOptions.loaded) this.loaded = sourceOptions.loaded;
        if (sourceOptions.loadTile) this.loadTile = sourceOptions.loadTile;
        if (sourceOptions.unloadTile) this.unloadTile = sourceOptions.unloadTile;
        if (sourceOptions.onRemove) this.onRemove = sourceOptions.onRemove;
        if (sourceOptions.raster) {
            this.type = 'raster';
        }
    }
    loadTile(tile: Tile): Promise<LoadTileResult | void> {
        if (this.sourceOptions.expires) {
            tile.setExpiryData({
                expires: this.sourceOptions.expires
            });
        }
        return sleep(0);
    }
    loaded() {
        return true;
    }
    onAdd() {
        if (this.sourceOptions.noLoad) return;
        if (this.sourceOptions.error) {
            this.fire(new ErrorEvent(this.sourceOptions.error));
        } else {
            this.fire(new Event('data', {dataType: 'source', sourceDataType: 'metadata'}));
        }
    }
    async abortTile() {}
    async unloadTile(_tile: Tile) {}
    serialize() {}
    hasTransition(): boolean {
        return false;
    }
}

// Add a mocked source type for use in these tests
function createSource(id: string, sourceOptions: SourceMockOptions, _dispatcher: Dispatcher, eventedParent: Evented) {
    // allow tests to override mocked methods/properties by providing
    // them in the source definition object that's given to Source.create()
    return new SourceMock(id, sourceOptions, _dispatcher, eventedParent);
}

addSourceType('mock-source-type', createSource as any);

function createTileManager(options?: SourceMockOptions, used?: boolean) {
    const specification: SourceMockOptions = {
        tileSize: 512,
        minzoom: 0,
        maxzoom: 14,
        type: 'mock-source-type',
        ...options,
    };
    const sc = new TileManager('id', specification as unknown as SourceSpecification, {} as Dispatcher);
    sc.used = typeof used === 'boolean' ? used : true;
    return sc;
}

function addCachedTile(tileManager: TileManager, tileID: OverscaledTileID, state: TileState = 'loaded'): Tile {
    const tile = new Tile(tileID, undefined);
    tile.state = state;
    tileManager._outOfViewCache.setMaxSize(100);
    tileManager._outOfViewCache.add(tileID, tile, undefined);
    return tile;
}

type MapOptions = {
    style: StyleSpecification;
};

function createMap(options: MapOptions) {
    const container = window.document.createElement('div');
    window.document.body.appendChild(container);
    Object.defineProperty(container, 'clientWidth', {value: 512});
    Object.defineProperty(container, 'clientHeight', {value: 512});
    return globalCreateMap({container, ...options});
}

beforeEach(() => {
    beforeMapTest();
});

afterEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
    restoreNow();
});

describe('TileManager.addTile', () => {
    test('loads tile when uncached', () => {
        const tileID = new OverscaledTileID(0, 0, 0, 0, 0);
        const tileManager = createTileManager();
        const spy = vi.fn();
        tileManager._source.loadTile = spy;

        tileManager.onAdd(undefined);
        tileManager._addTile(tileID);
        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy.mock.calls[0][0].tileID).toEqual(tileID);
        expect(spy.mock.calls[0][0].uses).toBe(1);
    });

    test('adds tile when uncached', async () => {
        const tileID = new OverscaledTileID(0, 0, 0, 0, 0);
        const tileManager = createTileManager({});
        const dataLoadingPromise = tileManager.once('dataloading');
        tileManager.onAdd(undefined);
        tileManager._addTile(tileID);
        const data = await dataLoadingPromise;
        expect(data.tile.tileID).toEqual(tileID);
        expect(data.tile.uses).toBe(1);
    });

    test('updates feature state on added uncached tile', async () => {
        const tileID = new OverscaledTileID(0, 0, 0, 0, 0);
        let updateFeaturesSpy;
        const tileManager = createTileManager({});
        let dataPromise: any;
        tileManager._source.loadTile = async (tile) => {
            dataPromise = tileManager.once('data');
            updateFeaturesSpy = vi.spyOn(tile, 'setFeatureState');
            tile.state = 'loaded';
        };
        tileManager.onAdd(undefined);
        tileManager._addTile(tileID);
        await dataPromise;
        expect(updateFeaturesSpy).toHaveBeenCalledTimes(1);
    });

    test('uses cached tile', () => {
        const tileID = new OverscaledTileID(0, 0, 0, 0, 0);
        let load = 0,
            add = 0;

        const tileManager = createTileManager({});
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loaded';
            load++;
        };
        tileManager.on('dataloading', () => add++);

        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 512, 512);
        tileManager.updateCacheSize(projectCamera(view, context));
        tileManager._addTile(tileID);
        tileManager._removeTile(tileID.key);
        tileManager._addTile(tileID);

        expect(load).toBe(1);
        expect(add).toBe(1);

    });

    test('updates feature state on cached tile', () => {
        const tileID = new OverscaledTileID(0, 0, 0, 0, 0);

        const tileManager = createTileManager({});
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loaded';
        };

        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 512, 512);
        tileManager.updateCacheSize(projectCamera(view, context));

        const tile = tileManager._addTile(tileID);
        const updateFeaturesSpy = vi.spyOn(tile, 'setFeatureState');

        tileManager._removeTile(tileID.key);
        tileManager._addTile(tileID);

        expect(updateFeaturesSpy).toHaveBeenCalledTimes(1);

    });

    test('moves timers when adding tile from cache', () => {
        const tileID = new OverscaledTileID(0, 0, 0, 0, 0);
        const time = new Date();
        time.setSeconds(time.getSeconds() + 5);

        const tileManager = createTileManager();
        tileManager._setTileReloadTimer = (id) => {
            tileManager._timers[id] = setTimeout(() => {}, 0);
        };
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loaded';
            tile.getExpiryTimeout = () => 1000 * 60;
            tileManager._setTileReloadTimer(tileID.key, tile);
        };

        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 512, 512);
        tileManager.updateCacheSize(projectCamera(view, context));

        const id = tileID.key;
        expect(tileManager._timers[id]).toBeFalsy();
        expect(tileManager._outOfViewCache.has(tileID)).toBeFalsy();

        tileManager._addTile(tileID);

        expect(tileManager._timers[id]).toBeTruthy();
        expect(tileManager._outOfViewCache.has(tileID)).toBeFalsy();

        tileManager._removeTile(tileID.key);

        expect(tileManager._timers[id]).toBeFalsy();
        expect(tileManager._outOfViewCache.has(tileID)).toBeTruthy();

        tileManager._addTile(tileID);

        expect(tileManager._timers[id]).toBeTruthy();
        expect(tileManager._outOfViewCache.has(tileID)).toBeFalsy();

    });

    test('does not reuse wrapped tile', () => {
        const tileID = new OverscaledTileID(0, 0, 0, 0, 0);
        let load = 0,
            add = 0;

        const tileManager = createTileManager();
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loaded';
            load++;
        };
        tileManager.on('dataloading', () => add++);

        const t1 = tileManager._addTile(tileID);
        const t2 = tileManager._addTile(new OverscaledTileID(0, 1, 0, 0, 0));

        expect(load).toBe(2);
        expect(add).toBe(2);
        expect(t1).not.toBe(t2);

    });

    test('should load tiles with identical overscaled Z but different canonical Z', () => {
        const tileManager = createTileManager();

        const tileIDs = [
            new OverscaledTileID(1, 0, 0, 0, 0),
            new OverscaledTileID(1, 0, 1, 0, 0),
            new OverscaledTileID(1, 0, 1, 1, 0),
            new OverscaledTileID(1, 0, 1, 0, 1),
            new OverscaledTileID(1, 0, 1, 1, 1)
        ];

        for (const tileID of tileIDs)
            tileManager._addTile(tileID);

        for (const id of tileIDs) {
            const key = id.key;

            expect(tileManager._inViewTiles.getTileById(key)).toBeTruthy();
            expect(tileManager._inViewTiles.getTileById(key).tileID).toEqual(id);
        }

    });
});

describe('TileManager.removeTile', () => {
    test('removes tile', async () => {
        const tileID = new OverscaledTileID(0, 0, 0, 0, 0);
        const tileManager = createTileManager({});
        tileManager._addTile(tileID);
        await tileManager.once('data');
        tileManager._removeTile(tileID.key);
        expect(tileManager._inViewTiles.getTileById(tileID.key)).toBeFalsy();
    });

    test('caches (does not unload) loaded tile', () => {
        const tileID = new OverscaledTileID(0, 0, 0, 0, 0);
        const tileManager = createTileManager();
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loaded';
        };
        tileManager._source.unloadTile = vi.fn();

        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 512, 512);
        tileManager.updateCacheSize(projectCamera(view, context));

        tileManager._addTile(tileID);
        tileManager._removeTile(tileID.key);

        expect(tileManager._source.unloadTile).not.toHaveBeenCalled();
    });

    test('aborts and unloads unfinished tile', () => {
        const tileID = new OverscaledTileID(0, 0, 0, 0, 0);
        let abort = 0,
            unload = 0;

        const tileManager = createTileManager();
        tileManager._source.abortTile = async (tile) => {
            expect(tile.tileID).toEqual(tileID);
            abort++;
        };
        tileManager._source.unloadTile = async (tile) => {
            expect(tile.tileID).toEqual(tileID);
            unload++;
        };

        tileManager._addTile(tileID);
        tileManager._removeTile(tileID.key);

        expect(abort).toBe(1);
        expect(unload).toBe(1);

    });

    test('_tileLoaded after _removeTile skips tile.added', async () => {
        const tileID = new OverscaledTileID(0, 0, 0, 0, 0);

        const tileManager = createTileManager();
        let releaseLoad: () => void;
        const tileRegistered = new Promise<void>((resolve) => { releaseLoad = resolve; });
        tileManager._source.loadTile = async () => {
            await tileRegistered;
            tileManager._removeTile(tileID.key);
        };
        tileManager.map = {painter: {crossTileSymbolIndex: '', tileExtentVAO: {}}} as any;

        const abortPromise = tileManager.once('dataabort');
        const tile = tileManager._addTile(tileID);
        releaseLoad();
        await abortPromise;

        expect(tile.aborted).toBe(true);
    });

    test('fires dataabort event', async () => {
        const tileManager = createTileManager();
        tileManager._source.loadTile = () => {
            // Do not call back in order to make sure the tile is removed before it is loaded.
            return new Promise(() => {});
        };
        const tileID = new OverscaledTileID(0, 0, 0, 0, 0);
        const tile = tileManager._addTile(tileID);
        const abortPromise = tileManager.once('dataabort');
        tileManager._removeTile(tileID.key);
        const event = await abortPromise;
        expect(event.dataType).toBe('source');
        expect(event.tile).toBe(tile);
        expect(event.coord).toBe(tileID);
    });

    test('does not fire dataabort event when the tile has already been loaded', () => {
        const tileManager = createTileManager();
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loaded';
        };
        const tileID = new OverscaledTileID(0, 0, 0, 0, 0);
        tileManager._addTile(tileID);
        const onAbort = vi.fn();
        tileManager.once('dataabort', onAbort);
        tileManager._removeTile(tileID.key);
        expect(onAbort).toHaveBeenCalledTimes(0);
    });

    test('does not fire data event when the tile has already been aborted', () => {
        const onData = vi.fn();
        const tileManager = createTileManager();
        tileManager._source.loadTile = async (tile) => {
            tileManager.once('dataabort', () => {
                tile.state = 'loaded';
                expect(onData).toHaveBeenCalledTimes(0);
            });
        };
        tileManager.once('data', onData);
        const tileID = new OverscaledTileID(0, 0, 0, 0, 0);
        tileManager._addTile(tileID);
        tileManager._removeTile(tileID.key);
    });

    test('resets raster fade timer upon load of unloaded edge tiles', async () => {
        const tileManager = createTileManager();
        tileManager._rasterFadeDuration = 300;
        let tile: Tile;
        let endMs: number;
        tileManager._source.loadTile = async (_tile) => {
            tile = _tile;
            tile.selfFading = true;
            tile.fadeEndTime = now() + tileManager._rasterFadeDuration;
            await sleep(100);
            endMs = now();
        };
        tileManager._addTile(new OverscaledTileID(0, 0, 0, 0, 0));
        await sleep(200);
        const deltaMs = tile.fadeEndTime - endMs;
        expect(deltaMs).toBeGreaterThanOrEqual(290);
        expect(deltaMs).toBeLessThanOrEqual(310);
    });
});

describe('TileManager / Source lifecycle', () => {
    test('does not fire load or change before source load event', async () => {
        const tileManager = createTileManager({noLoad: true});
        const spy = vi.fn();
        tileManager.on('data', spy);
        tileManager.onAdd(undefined);
        await sleep(1);
        expect(spy).not.toHaveBeenCalled();
    });

    test('forward load event', async () => {
        const tileManager = createTileManager({});
        const dataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');
        tileManager.onAdd(undefined);
        await expect(dataPromise).resolves.toBeDefined();
    });

    test('forward change event', async () => {
        const tileManager = createTileManager();
        const dataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');
        tileManager.onAdd(undefined);
        tileManager.getSource().fire(new Event('data'));
        await expect(dataPromise).resolves.toBeDefined();
    });

    test('forward error event', async () => {
        const tileManager = createTileManager({error: new Error('Error loading source')});
        const errorPromise = tileManager.once('error');
        tileManager.onAdd(undefined);
        const err = await errorPromise;
        expect(err.error.message).toBe('Error loading source');
    });

    test('suppress 404 errors', () => {
        const tileManager = createTileManager();
        const errorListener = vi.fn();
        tileManager.on('error', errorListener);
        tileManager.onAdd(undefined);

        expect(errorListener).not.toHaveBeenCalled();
    });

    test('loaded() true after source error', async () => {
        const tileManager = createTileManager({error: new Error('Error loading source')});
        const errorPromise = tileManager.once('error');
        tileManager.onAdd(undefined);
        await errorPromise;
        expect(tileManager.loaded()).toBeTruthy();
    });

    test('loaded() true after tile error', async () => {
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 511, 511);
        view = setZoom(view, context, 0);
        const tileManager = createTileManager();
        tileManager._source.loadTile = async () => {
            throw new Error('Error loading tile');
        };
        tileManager.on('data', (e) => {
            if (e.dataType === 'source' && e.sourceDataType === 'metadata') {
                tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
            }
        });
        const errorPromise = tileManager.once('error');

        tileManager.onAdd(undefined);
        await errorPromise;
        expect(tileManager.loaded()).toBeTruthy();
    });

    test('loaded() false after source begins loading following error', async () => {
        const tileManager = createTileManager({error: new Error('Error loading source')});
        const errorPromise = tileManager.once('error');
        tileManager.onAdd(undefined);
        await errorPromise;
        const dataLoadingProimse = tileManager.once('dataloading');
        tileManager.getSource().fire(new Event('dataloading'));
        await dataLoadingProimse;
        expect(tileManager.loaded()).toBeFalsy();
    });

    test('loaded() false when error occurs while source is not loaded', async () => {
        const tileManager = createTileManager({
            error: new Error('Error loading source'),

            loaded() {
                return false;
            }
        });
        const errorPromise = tileManager.once('error');
        tileManager.onAdd(undefined);
        await errorPromise;
        expect(tileManager.loaded()).toBeFalsy();
    });

    test('reloads tiles after a data event where source is updated', () => {
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 511, 511);
        view = setZoom(view, context, 0);

        const expected = [new OverscaledTileID(0, 0, 0, 0, 0).key, new OverscaledTileID(0, 0, 0, 0, 0).key];
        expect.assertions(expected.length);

        const tileManager = createTileManager();
        tileManager._source.loadTile = async (tile) => {
            expect(tile.tileID.key).toBe(expected.shift());
            tile.state = 'loaded';
        };

        tileManager.on('data', (e) => {
            if (e.dataType === 'source' && e.sourceDataType === 'metadata') {
                tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
                tileManager.getSource().fire(new Event('data', {dataType: 'source', sourceDataType: 'content'}));
            }
        });

        tileManager.onAdd(undefined);
    });

    test('does not reload errored tiles', () => {
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 511, 511);
        view = setZoom(view, context, 1);

        const tileManager = createTileManager();
        tileManager._source.loadTile = async (tile) => {
            // this camera will try to load the four tiles at z1 and a single z0 tile
            // we only expect _reloadTile to be called with the 'loaded' z0 tile
            tile.state = tile.tileID.canonical.z === 1 ? 'errored' : 'loaded';
        };

        const reloadTileSpy = vi.spyOn(tileManager, '_reloadTile');
        tileManager.on('data', (e) => {
            if (e.dataType === 'source' && e.sourceDataType === 'metadata') {
                tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
                tileManager.getSource().fire(new Event('data', {dataType: 'source', sourceDataType: 'content'}));
            }
        });
        tileManager.onAdd(undefined);
        // we expect the tile manager to have five tiles, but only to have reloaded one
        expect(tileManager._inViewTiles.getAllIds()).toHaveLength(5);
        expect(reloadTileSpy).toHaveBeenCalledTimes(1);

    });

    test('does reload errored tiles, if event is source data change', () => {
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 511, 511);
        view = setZoom(view, context, 1);

        const tileManager = createTileManager();
        tileManager._source.loadTile = async (tile) => {
            // this camera will try to load the four tiles at z1 and a single z0 tile
            // we only expect _reloadTile to be called with the 'loaded' z0 tile
            tile.state = tile.tileID.canonical.z === 1 ? 'errored' : 'loaded';
        };

        const reloadTileSpy = vi.spyOn(tileManager, '_reloadTile');
        tileManager.on('data', (e) => {
            if (e.dataType === 'source' && e.sourceDataType === 'metadata') {
                tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
                tileManager.getSource().fire(new Event('data', {dataType: 'source', sourceDataType: 'content', sourceDataChanged: true}));
            }
        });
        tileManager.onAdd(undefined);
        // We expect the tile manager to have five tiles, and for all of them
        // to be reloaded
        expect(tileManager._inViewTiles.getAllIds()).toHaveLength(5);
        expect(reloadTileSpy).toHaveBeenCalledTimes(5);

    });

    test('reloads errored tiles as loading, not expired, on source data change', () => {
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 511, 511);
        view = setZoom(view, context, 1);

        const tileManager = createTileManager();
        tileManager._source.loadTile = async (tile) => {
            // the four z1 tiles error, the single z0 tile loads
            tile.state = tile.tileID.canonical.z === 1 ? 'errored' : 'loaded';
        };

        tileManager.on('data', (e) => {
            if (e.dataType === 'source' && e.sourceDataType === 'metadata') {
                tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
                // hold the reload in-flight so the state each tile is reloaded into stays observable
                tileManager._source.loadTile = () => new Promise<void>(() => {});
                tileManager.getSource().fire(new Event('data', {dataType: 'source', sourceDataType: 'content', sourceDataChanged: true}));
            }
        });
        tileManager.onAdd(undefined);

        // errored tiles have no texture; reloaded as 'expired' they'd count as renderable and
        // crash the raster renderer, so only the z0 tile that had data should be renderable.
        const renderableZooms = tileManager.getRenderableIds().map((id) => tileManager.getTileByID(id).tileID.canonical.z);
        expect(renderableZooms).toEqual([0]);

    });

    test('keeps the self fade timer when reloading a tile that has data', async () => {
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 511, 511);
        view = setZoom(view, context, 0);
        const tileID = new OverscaledTileID(0, 0, 0, 0, 0);

        const tileManager = createTileManager();
        tileManager.setRasterFadeDuration(300);
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loaded';
        };
        const metadataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');
        tileManager.onAdd(undefined);
        await metadataPromise;

        setNow(1000);
        const loadPromise = waitForEvent(tileManager, 'data', e => e.tile?.tileID.key === tileID.key);
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
        await loadPromise;
        const tile = tileManager.getTile(tileID);
        tile.setSelfFadeLogic(now() + 300);
        setNow(1010);
        const reloadPromise = waitForEvent(tileManager, 'data', e => e.tile?.tileID.key === tileID.key);

        tileManager.getSource().fire(new Event('data', {dataType: 'source', sourceDataType: 'content'}));

        await reloadPromise;
        expect(tile.selfFading).toBe(true);
        expect(tile.timeAdded).toBe(1000);
        expect(tile.fadeEndTime).toBe(1300);
    });

    test('bases the self fade timer on when tile data lands, even if a reload was requested prior to arrival', async () => {
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 511, 511);
        view = setZoom(view, context, 0);
        const tileID = new OverscaledTileID(0, 0, 0, 0, 0);

        const tileManager = createTileManager();
        tileManager.setRasterFadeDuration(300);
        let respond: () => void;
        const responded = new Promise<void>(resolve => { respond = resolve; });
        tileManager._source.loadTile = async (tile) => {
            await responded;
            tile.state = 'loaded';
        };
        const metadataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');
        tileManager.onAdd(undefined);
        await metadataPromise;

        setNow(1000);
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
        const tile = tileManager.getTile(tileID);
        tile.setSelfFadeLogic(now() + 300);
        const loadPromise = waitForEvent(tileManager, 'data', e => e.tile?.tileID.key === tileID.key);

        tileManager.getSource().fire(new Event('data', {dataType: 'source', sourceDataType: 'content'}));

        expect(tile.state).toBe('loading');
        setNow(1010);
        respond();
        await loadPromise;
        expect(tile.selfFading).toBe(true);
        expect(tile.timeAdded).toBe(1010);
        expect(tile.fadeEndTime).toBe(1310);
    });

});

describe('TileManager.update', () => {
    test('loads no tiles if used is false', async () => {
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 512, 512);
        view = setZoom(view, context, 0);

        const tileManager = createTileManager({}, false);
        const dataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');

        tileManager.onAdd(undefined);
        await dataPromise;
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
        expect(tileManager.getIds()).toEqual([]);
    });

    test('loads covering tiles', async () => {
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 511, 511);
        view = setZoom(view, context, 0);

        const tileManager = createTileManager({});
        const dataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');
        tileManager.onAdd(undefined);
        await dataPromise;
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
        expect(tileManager.getIds()).toEqual([new OverscaledTileID(0, 0, 0, 0, 0).key]);
    });

    test('does not load tiles again when the center of a registered projection crosses 180°', async () => {
        const context = createCameraContext({worldCoordinateHelper: new CRSWorldCoordinateHelper(createPolarStereographicCrs())});
        let view = createCameraViewState();
        view = resize(view, context, 512, 512);
        view = setZoom(view, context, 2);
        view = setCenter(view, context, new LngLat(179.9, 72));
        const tileManager = createTileManager();
        const loadTile = vi.spyOn(tileManager.getSource(), 'loadTile');
        const dataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');
        tileManager.onAdd(undefined);
        await dataPromise;
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
        expect(loadTile).toHaveBeenCalledTimes(4);

        view = setCenter(view, context, new LngLat(-179.9, 72));
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);

        expect(loadTile).toHaveBeenCalledTimes(4);
    });

    test('adds ideal (covering) tiles only once for zoom level on raster maps', async () => {
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 512, 512);
        view = setZoom(view, context, 1);

        const tileManager = createTileManager({raster: true});
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loaded';
        };

        const addSpy = vi.spyOn(tileManager, '_addTile');
        const dataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');
        tileManager.onAdd(undefined);
        await dataPromise;

        // on update at zoom 1 there should be 4 ideal tiles added through _addTiles
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
        expect(addSpy).toHaveBeenCalledTimes(4);
    });

    test('bypasses fading logic when raster fading is disabled', async () => {
        const map = createMap({
            style: {
                version: 8,
                sources: {rasterSource: {type: 'raster', tiles: [], tileSize: 256}},
                layers: [{id: 'rasterLayer', type: 'raster', source: 'rasterSource',
                    paint: {'raster-fade-duration': 0}
                }]
            }
        });
        await map.once('styledata');

        const style = map.style;
        const tileManager = style.tileManagers['rasterSource'];

        tileManager._loadTile = async () => {};

        const fakeTile = new Tile(new OverscaledTileID(3, 0, 3, 1, 2), undefined);
        fakeTile.resetFadeLogic = vi.fn();
        (fakeTile as any).texture = {bind: () => {}, size: [256, 256]};
        fakeTile.state = 'loaded';
        tileManager._inViewTiles.setTile(fakeTile.tileID.key, fakeTile);

        await map.once('render');
        map.setZoom(3);
        await map.once('render');

        expect(fakeTile.resetFadeLogic).not.toHaveBeenCalled();
    });

    test('respects Source.hasTile method if it is present', async () => {
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 511, 511);
        view = setZoom(view, context, 1);

        const tileManager = createTileManager({
            hasTile: (coord) => (coord.canonical.x !== 0)
        });
        const dataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');

        tileManager.onAdd(undefined);
        await dataPromise;
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
        expect(tileManager.getIds().sort()).toEqual([
            new OverscaledTileID(1, 0, 1, 1, 0).key,
            new OverscaledTileID(1, 0, 1, 1, 1).key
        ].sort());
    });

    test('removes unused tiles', async () => {
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 511, 511);
        view = setZoom(view, context, 0);

        const tileManager = createTileManager();
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loaded';
        };

        const dataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');
        tileManager.onAdd(undefined);
        await dataPromise;
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
        expect(tileManager.getIds()).toEqual([new OverscaledTileID(0, 0, 0, 0, 0).key]);

        view = setZoom(view, context, 1);
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);

        expect(tileManager.getIds()).toEqual([
            new OverscaledTileID(1, 0, 1, 1, 1).key,
            new OverscaledTileID(1, 0, 1, 0, 1).key,
            new OverscaledTileID(1, 0, 1, 1, 0).key,
            new OverscaledTileID(1, 0, 1, 0, 0).key
        ]);
    });

    test('retains parent tiles for pending children', async () => {
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 511, 511);
        view = setZoom(view, context, 0);

        const tileManager = createTileManager();
        tileManager._source.loadTile = async (tile) => {
            tile.state = (tile.tileID.key === new OverscaledTileID(0, 0, 0, 0, 0).key) ? 'loaded' : 'loading';
        };

        const dataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');

        tileManager.onAdd(undefined);
        await dataPromise;
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
        expect(tileManager.getIds()).toEqual([new OverscaledTileID(0, 0, 0, 0, 0).key]);

        view = setZoom(view, context, 1);
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);

        expect(tileManager.getIds()).toEqual([
            new OverscaledTileID(0, 0, 0, 0, 0).key,
            new OverscaledTileID(1, 0, 1, 1, 1).key,
            new OverscaledTileID(1, 0, 1, 0, 1).key,
            new OverscaledTileID(1, 0, 1, 1, 0).key,
            new OverscaledTileID(1, 0, 1, 0, 0).key
        ]);
    });

    test('retains parent tiles for pending children (wrapped)', async () => {
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 511, 511);
        view = setZoom(view, context, 0);
        view = setCenter(view, context, new LngLat(360, 0));

        const tileManager = createTileManager();
        tileManager._source.loadTile = async (tile) => {
            tile.state = (tile.tileID.key === new OverscaledTileID(0, 1, 0, 0, 0).key) ? 'loaded' : 'loading';
        };

        const dataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');
        tileManager.onAdd(undefined);
        await dataPromise;
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
        expect(tileManager.getIds()).toEqual([new OverscaledTileID(0, 1, 0, 0, 0).key]);

        view = setZoom(view, context, 1);
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);

        expect(tileManager.getIds()).toEqual([
            new OverscaledTileID(0, 1, 0, 0, 0).key,
            new OverscaledTileID(1, 1, 1, 1, 1).key,
            new OverscaledTileID(1, 1, 1, 0, 1).key,
            new OverscaledTileID(1, 1, 1, 1, 0).key,
            new OverscaledTileID(1, 1, 1, 0, 0).key
        ]);
    });

    test('retains a cached parent tile for pending tiles when zooming out', async () => {
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 511, 511);
        view = setZoom(view, context, 0);

        const tileManager = createTileManager({
            loadTile: async (tile: Tile) => {
                tile.state = tile.tileID.overscaledZ === 1 ? 'loading' : 'loaded';
            }
        });

        const dataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');
        tileManager.onAdd(undefined);
        await dataPromise;
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
        view = setZoom(view, context, 2);
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
        view = setZoom(view, context, 1);
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);

        expect(tileManager.getIds()).toContain(new OverscaledTileID(0, 0, 0, 0, 0).key);
    });

    test('retains children tiles for pending parents', async () => {
        const context = createCameraContext({projection: 'globe'});
        let view = createCameraViewState();
        view = resize(view, context, 511, 511);
        view = setZoom(view, context, 1);
        view = setCenter(view, context, new LngLat(360, 0));

        const tileManager = createTileManager();
        tileManager._source.loadTile = async (tile) => {
            tile.state = (tile.tileID.key === new OverscaledTileID(0, 1, 0, 0, 0).key) ? 'loading' : 'loaded';
        };

        const metadataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');
        tileManager.onAdd(undefined);
        await metadataPromise;

        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
        expect(tileManager.getIds()).toEqual([
            new OverscaledTileID(1, 1, 1, 1, 1).key,
            new OverscaledTileID(1, 1, 1, 0, 1).key,
            new OverscaledTileID(1, 1, 1, 1, 0).key,
            new OverscaledTileID(1, 1, 1, 0, 0).key
        ]);

        view = setZoom(view, context, 0);
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);

        expect(tileManager.getIds()).toEqual([
            new OverscaledTileID(0, 1, 0, 0, 0).key,
            new OverscaledTileID(1, 1, 1, 1, 1).key,
            new OverscaledTileID(1, 1, 1, 0, 1).key,
            new OverscaledTileID(1, 1, 1, 1, 0).key,
            new OverscaledTileID(1, 1, 1, 0, 0).key
        ]);
    });

    test('retains overscaled loaded children', async () => {
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 511, 511);
        view = setZoom(view, context, 16);

        // use slightly offset center so that sort order is better defined
        view = setCenter(view, context, new LngLat(-0.001, 0.001));

        const tileManager = createTileManager({reparseOverscaled: true});
        tileManager._source.loadTile = async (tile) => {
            tile.state = tile.tileID.overscaledZ === 16 ? 'loaded' : 'loading';
        };

        const dataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');
        tileManager.onAdd(undefined);
        await dataPromise;
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
        expect(tileManager.getRenderableIds()).toEqual([
            new OverscaledTileID(16, 0, 14, 8192, 8192).key,
            new OverscaledTileID(16, 0, 14, 8191, 8192).key,
            new OverscaledTileID(16, 0, 14, 8192, 8191).key,
            new OverscaledTileID(16, 0, 14, 8191, 8191).key
        ]);

        view = setZoom(view, context, 15);
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);

        expect(tileManager.getRenderableIds()).toEqual([
            new OverscaledTileID(16, 0, 14, 8192, 8192).key,
            new OverscaledTileID(16, 0, 14, 8191, 8192).key,
            new OverscaledTileID(16, 0, 14, 8192, 8191).key,
            new OverscaledTileID(16, 0, 14, 8191, 8191).key
        ]);
    });

    test('reassigns tiles for large jumps in longitude', async () => {

        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 511, 511);
        view = setZoom(view, context, 0);

        const tileManager = createTileManager({});
        const dataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');
        tileManager.onAdd(undefined);
        await dataPromise;
        view = setCenter(view, context, new LngLat(360, 0));
        const tileID = new OverscaledTileID(0, 1, 0, 0, 0);
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
        expect(tileManager.getIds()).toEqual([tileID.key]);
        const tile = tileManager.getTile(tileID);

        view = setCenter(view, context, new LngLat(0, 0));
        const wrappedTileID = new OverscaledTileID(0, 0, 0, 0, 0);
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
        expect(tileManager.getIds()).toEqual([wrappedTileID.key]);
        expect(tileManager.getTile(wrappedTileID)).toBe(tile);
    });

    test('retains fading children and applies fading logic when zooming out', async () => {
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 1024, 1024);
        view = setZoom(view, context, 10);

        const tileManager = createTileManager({raster: true});
        const loadedTiles: Record<string, Tile> = {};
        tileManager._source.loadTile = async (tile) => {
            loadedTiles[tile.tileID.key] = tile;
            tile.state = 'loaded';
        };
        tileManager.on('data', (e) => {
            if (e.dataType === 'source' && e.sourceDataType === 'metadata') {
                tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
            }
        });
        tileManager.setRasterFadeDuration(300);
        tileManager.onAdd(undefined);

        // get default zoom ideal tiles at zoom specified above
        await sleep(0);
        // ideal tiles will become fading children when zooming out
        const children: Tile[] = Object.values(loadedTiles);

        // zoom out 1 level - ideal tiles (new children) should fade out
        view = setZoom(view, context, 9);
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
        await sleep(0);

        // ensure that the loaded child was retained and fading logic was applied
        for (const child of children) {
            expect(loadedTiles).toHaveProperty(child.tileID.key);
            expect(child.fadingRole).toEqual(FadingRoles.Base);
            expect(child.fadingDirection).toEqual(FadingDirections.Departing);
            expect(child.fadingParentID).toBeInstanceOf(OverscaledTileID);
        }
    });

    test('keeps fading in a tile that just loaded where the children it replaces do not cover it', async () => {
        const context = createCameraContext();
        let view = setZoom(resize(createCameraViewState(), context, 1024, 1024), context, 10);
        const tileManager = createTileManager({raster: true});
        tileManager._source.loadTile = async (tile) => {
            await sleep(0);
            tile.state = 'loaded';
        };
        const metadataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');
        tileManager.setRasterFadeDuration(300);
        tileManager.onAdd(undefined);
        await metadataPromise;
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
        await sleep(10);

        view = setZoom(view, context, 9);
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
        await sleep(10);
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);

        const parents = tileManager.getIds().map(id => tileManager.getTileByID(id)).filter(tile => tile.fadingRole === FadingRoles.Parent);
        expect(parents.length).toBeGreaterThan(0);
        for (const parent of parents) {
            expect(parent.fadingDirection).toBe(FadingDirections.Incoming);
            expect(parent.selfFading).toBe(true);
        }
    });

    test('fades in every loading tile, not only those at the edge of the view', async () => {
        const context = createCameraContext();
        const view = setZoom(resize(createCameraViewState(), context, 2048, 2048), context, 10);
        const tileManager = createTileManager({raster: true});
        const metadataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');
        tileManager.setRasterFadeDuration(300);
        tileManager.onAdd(undefined);
        await metadataPromise;
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);

        const tiles = tileManager.getIds().map(id => tileManager.getTileByID(id));
        expect(tiles.length).toBeGreaterThan(8);
        expect(tiles.every(tile => tile.selfFading)).toBe(true);
    });

    test('does not fade in a tile again when it comes back from the cache', async () => {
        const context = createCameraContext();
        let view = setZoom(resize(createCameraViewState(), context, 512, 512), context, 10);
        const tileManager = createTileManager({raster: true});
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loaded';
        };
        const metadataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');
        tileManager.setRasterFadeDuration(300);
        tileManager.onAdd(undefined);
        await metadataPromise;
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
        await sleep(0);
        const firstIds = tileManager.getIds();

        view = setCenter(view, context, new LngLat(10, 10));
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
        view = setCenter(view, context, new LngLat(0, 0));
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);

        const tiles = tileManager.getIds().map(id => tileManager.getTileByID(id));
        expect(tileManager.getIds().sort()).toEqual(firstIds.sort());
        expect(tiles.every(tile => tile.hasData() && !tile.selfFading)).toBe(true);
    });

    test('shows faded-out tiles again when the fade duration drops to 0', async () => {
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 1024, 1024);
        view = setZoom(view, context, 10);

        const tileManager = createTileManager({raster: true});
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loaded';
        };
        const metadataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');
        tileManager.setRasterFadeDuration(300);
        tileManager.onAdd(undefined);
        await metadataPromise;
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
        await sleep(0);
        const ids = tileManager.getRenderableIds();
        expect(ids.length).toBeGreaterThan(0);

        tileManager.update(projectCamera(setZoom(view, context, 9), context), context.worldCoordinateHelper);
        await sleep(0);
        for (const id of ids) {
            tileManager.getTileByID(id).fadeOpacity = 0;
        }

        tileManager.setRasterFadeDuration(0);
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);

        expect(tileManager.getRenderableIds()).toEqual(expect.arrayContaining(ids));
    });

    test('fades children out with the new ideal tile when the one they were fading with is gone', async () => {
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 512, 512);
        view = setZoom(view, context, 10);

        const tileManager = createTileManager({raster: true});
        const loadedTiles: Tile[] = [];
        tileManager._source.loadTile = async (tile) => {
            loadedTiles.push(tile);
            tile.state = 'loaded';
        };
        const metadataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');
        tileManager.setRasterFadeDuration(300);
        tileManager.onAdd(undefined);
        await metadataPromise;
        const zoomTo = async (zoom: number) => {
            view = setZoom(view, context, zoom);
            tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
            await sleep(0);
            tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
        };
        await zoomTo(10);
        const [hidden, ...visible] = loadedTiles.splice(0);
        await zoomTo(9);
        hidden.fadeOpacity = 0;
        for (const tile of loadedTiles) tile.state = 'errored';

        await zoomTo(8);

        expect(visible.length).toBeGreaterThan(0);
        for (const tile of visible) {
            expect(tile.fadingDirection).toBe(FadingDirections.Departing);
            expect(tile.fadingParentID.overscaledZ).toBe(8);
        }
        expect(hidden.fadeOpacity).toBe(0);
    });

    test('keeps repainting until a fade ends when the fade duration grows', async () => {
        const context = createCameraContext();
        const view = resize(createCameraViewState(), context, 1024, 1024);
        const tileManager = createTileManager({raster: true});
        const metadataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');
        tileManager.setRasterFadeDuration(100);
        tileManager.onAdd(undefined);
        await metadataPromise;
        setNow(1000);
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);

        tileManager.setRasterFadeDuration(500);
        setNow(1400);
        expect(tileManager.hasTransition()).toBe(true);

        setNow(1600);
        expect(tileManager.hasTransition()).toBe(false);
    });

    test('ends the fade of loading tiles when the fade duration drops to 0', async () => {
        const context = createCameraContext();
        const view = resize(createCameraViewState(), context, 1024, 1024);
        const tileManager = createTileManager({raster: true});
        const metadataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');
        tileManager.setRasterFadeDuration(300);
        tileManager.onAdd(undefined);
        await metadataPromise;
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
        const tiles = tileManager.getIds().map(id => tileManager.getTileByID(id));
        expect(tiles.some(tile => tile.selfFading)).toBe(true);

        tileManager.setRasterFadeDuration(0);
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);

        expect(tiles.some(tile => tile.selfFading)).toBe(false);
    });

    test('retains fading children and applies fading logic when zooming out from the source maxzoom', async () => {
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 1024, 1024);
        view = setZoom(view, context, 10);

        const tileManager = createTileManager({raster: true, maxzoom: 10});
        const loadedTiles: Record<string, Tile> = {};
        tileManager._source.loadTile = async (tile) => {
            loadedTiles[tile.tileID.key] = tile;
            tile.state = 'loaded';
        };
        tileManager.on('data', (e) => {
            if (e.dataType === 'source' && e.sourceDataType === 'metadata') {
                tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
            }
        });
        tileManager.setRasterFadeDuration(300);
        tileManager.onAdd(undefined);

        await sleep(0);
        const children: Tile[] = Object.values(loadedTiles);

        view = setZoom(view, context, 9);
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
        await sleep(0);

        for (const child of children) {
            expect(loadedTiles).toHaveProperty(child.tileID.key);
            expect(child.fadingRole).toEqual(FadingRoles.Base);
            expect(child.fadingDirection).toEqual(FadingDirections.Departing);
            expect(child.fadingParentID).toBeInstanceOf(OverscaledTileID);
        }
    });

    test('retains fading grandchildren and applies fading logic when zooming out', async () => {
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 512, 512);
        view = setZoom(view, context, 10);

        const tileManager = createTileManager({raster: true});
        const loadedTiles: Record<string, Tile> = {};
        tileManager._source.loadTile = async (tile) => {
            loadedTiles[tile.tileID.key] = tile;
            tile.state = 'loaded';
        };
        tileManager.on('data', (e) => {
            if (e.dataType === 'source' && e.sourceDataType === 'metadata') {
                tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
            }
        });
        tileManager.setRasterFadeDuration(300);
        tileManager.onAdd(undefined);

        // get default zoom ideal tiles at zoom specified above
        await sleep(0);
        // ideal tiles will become fading grandchildren when zooming out
        const grandChildren: Tile[] = Object.values(loadedTiles);

        // zoom out 2 levels - ideal tiles (new grandchildren) should fade out
        view = setZoom(view, context, 8);
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
        await sleep(0);

        // ensure that the loaded grandchild was retained and fading logic was applied
        for (const grandChild of grandChildren) {
            expect(loadedTiles).toHaveProperty(grandChild.tileID.key);
            expect(grandChild.fadingRole).toEqual(FadingRoles.Base);
            expect(grandChild.fadingDirection).toEqual(FadingDirections.Departing);
            expect(grandChild.fadingParentID).toBeInstanceOf(OverscaledTileID);
        }
    });

    test('retains fading grandchildren and applies fading logic when zooming out from the source maxzoom', async () => {
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 512, 512);
        view = setZoom(view, context, 10);

        const tileManager = createTileManager({raster: true, maxzoom: 10});
        const loadedTiles: Record<string, Tile> = {};
        tileManager._source.loadTile = async (tile) => {
            loadedTiles[tile.tileID.key] = tile;
            tile.state = 'loaded';
        };
        tileManager.on('data', (e) => {
            if (e.dataType === 'source' && e.sourceDataType === 'metadata') {
                tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
            }
        });
        tileManager.setRasterFadeDuration(300);
        tileManager.onAdd(undefined);

        await sleep(0);
        const grandChildren: Tile[] = Object.values(loadedTiles);

        view = setZoom(view, context, 8);
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
        await sleep(0);

        for (const grandChild of grandChildren) {
            expect(loadedTiles).toHaveProperty(grandChild.tileID.key);
            expect(grandChild.fadingRole).toEqual(FadingRoles.Base);
            expect(grandChild.fadingDirection).toEqual(FadingDirections.Departing);
            expect(grandChild.fadingParentID).toBeInstanceOf(OverscaledTileID);
        }
    });

    test('retains fading parent and applies fading logic when zooming in', async () => {
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 512, 512);
        view = setZoom(view, context, 10);

        const tileManager = createTileManager({raster: true});
        const loadedTiles: Record<string, Tile> = {};
        tileManager._source.loadTile = async (tile) => {
            loadedTiles[tile.tileID.key] = tile;
            tile.state = 'loaded';
        };
        tileManager.on('data', (e) => {
            if (e.dataType === 'source' && e.sourceDataType === 'metadata') {
                tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
            }
        });
        tileManager.setRasterFadeDuration(300);
        tileManager.onAdd(undefined);

        // get default zoom ideal tiles at zoom specified above
        await sleep(0);
        // ideal tiles will become fading parent when zooming in
        const parents: Tile[] = Object.values(loadedTiles);
        const parentKeys = new Set(parents.map(p => p.tileID.key));

        // zoom in 1 level - ideal tiles (new parent) should fade out
        view = setZoom(view, context, 11);
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
        await sleep(0);

        // ensure that the loaded parents were retained and fading logic was applied
        for (const parent of parents) {
            expect(loadedTiles).toHaveProperty(parent.tileID.key);
            expect(parent.fadingRole).toEqual(FadingRoles.Parent);
            expect(parent.fadingDirection).toEqual(FadingDirections.Departing);
        }

        // check incoming tiles
        const incoming = Object.values(loadedTiles).filter(tile => !parentKeys.has(tile.tileID.key));
        for (const tile of incoming) {
            expect(tile.fadingRole).toEqual(FadingRoles.Base);
            expect(tile.fadingDirection).toEqual(FadingDirections.Incoming);
            expect(tile.fadingParentID).toBeInstanceOf(OverscaledTileID);
        }
    });

    test('retains fading grandparent and applies fading logic when zooming in', async () => {
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 512, 512);
        view = setZoom(view, context, 10);

        const tileManager = createTileManager({raster: true});
        const loadedTiles: Record<string, Tile> = {};
        tileManager._source.loadTile = async (tile) => {
            loadedTiles[tile.tileID.key] = tile;
            tile.state = 'loaded';
        };
        tileManager.on('data', (e) => {
            if (e.dataType === 'source' && e.sourceDataType === 'metadata') {
                tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
            }
        });
        tileManager.setRasterFadeDuration(300);
        tileManager.onAdd(undefined);

        // get default zoom ideal tiles at zoom specified above
        await sleep(0);
        // ideal tiles will become fading grandparent when zooming in
        const grandParents: Tile[] = Object.values(loadedTiles);
        const grandParentKeys = new Set(grandParents.map(p => p.tileID.key));

        // zoom in 2 levels - ideal tiles (new grandparent) should fade out
        view = setZoom(view, context, 12);
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
        await sleep(0);

        // ensure that the loaded grandparents were retained and fading logic was applied
        for (const grandParent of grandParents) {
            expect(loadedTiles).toHaveProperty(grandParent.tileID.key);
            expect(grandParent.fadingRole).toEqual(FadingRoles.Parent);
            expect(grandParent.fadingDirection).toEqual(FadingDirections.Departing);
        }

        // check incoming tiles
        const incoming = Object.values(loadedTiles).filter(tile => !grandParentKeys.has(tile.tileID.key));
        for (const tile of incoming) {
            expect(tile.fadingRole).toEqual(FadingRoles.Base);
            expect(tile.fadingDirection).toEqual(FadingDirections.Incoming);
            expect(tile.fadingParentID).toBeInstanceOf(OverscaledTileID);
        }
    });
});

describe('TileManager._updateRetainedTiles', () => {

    test('loads ideal tiles if they exist', () => {
        const stateCache = {};
        const tileManager = createTileManager();
        tileManager._source.loadTile = async (tile) => {
            tile.state = stateCache[tile.tileID.key] || 'errored';
        };

        const getTileSpy = vi.spyOn(tileManager, 'getTile');
        const idealTile = new OverscaledTileID(1, 0, 1, 1, 1);
        stateCache[idealTile.key] = 'loaded';
        tileManager._updateRetainedTiles([idealTile], 1);
        expect(getTileSpy).not.toHaveBeenCalled();
        expect(tileManager.getIds()).toEqual([idealTile.key]);
    });

    test('_updateRetainedTiles retains all loaded children (and parent when coverage is incomplete)', () => {
        const tileManager = createTileManager();
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'errored';
        };

        const idealTile = new OverscaledTileID(3, 0, 3, 1, 2);
        tileManager._inViewTiles.setTile(idealTile.key, new Tile(idealTile, undefined));
        tileManager._inViewTiles.getTileById(idealTile.key).state = 'errored';

        const loadedTiles = [
            // loaded children - topmost zoom partially covered
            new OverscaledTileID(4, 0, 4, 2, 4),  //topmost child
            new OverscaledTileID(4, 0, 4, 3, 4),  //topmost child
            new OverscaledTileID(4, 0, 4, 2, 5),  //topmost child
            // loaded children - 2nd topmost zoom fully covered
            new OverscaledTileID(5, 0, 5, 6, 10),
            new OverscaledTileID(5, 0, 5, 7, 10),
            new OverscaledTileID(5, 0, 5, 6, 11),
            new OverscaledTileID(5, 0, 5, 7, 11),
            // loaded parents - to be requested because ideal tile is not completely covered by children (z=4)
            new OverscaledTileID(0, 0, 0, 0, 0),
            new OverscaledTileID(2, 0, 2, 0, 1),  //parent
            new OverscaledTileID(1, 0, 1, 0, 0)
        ];
        for (const t of loadedTiles) {
            tileManager._inViewTiles.setTile(t.key, new Tile(t, undefined));
            tileManager._inViewTiles.getTileById(t.key).state = 'loaded';
        }

        const expectedTiles = [
            new OverscaledTileID(4, 0, 4, 2, 4),  //topmost child
            new OverscaledTileID(4, 0, 4, 3, 4),  //topmost child
            new OverscaledTileID(4, 0, 4, 2, 5),  //topmost child
            new OverscaledTileID(2, 0, 2, 0, 1),  //parent
            idealTile
        ];

        const retained = tileManager._updateRetainedTiles([idealTile], 3);
        expect(Object.keys(retained).sort()).toEqual(expectedTiles.map(t => t.key).sort());
    });

    test('_updateRetainedTiles does not retain parents when 2nd generation children are loaded', () => {
        const tileManager = createTileManager();
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'errored';
        };

        const idealTile = new OverscaledTileID(3, 0, 3, 1, 2);
        tileManager._inViewTiles.setTile(idealTile.key, new Tile(idealTile, undefined));
        tileManager._inViewTiles.getTileById(idealTile.key).state = 'errored';

        const secondGeneration = idealTile
            .children(10)
            .flatMap(child => child.children(10));
        expect(secondGeneration).toHaveLength(16);

        for (const id of secondGeneration) {
            tileManager._inViewTiles.setTile(id.key, new Tile(id, undefined));
            tileManager._inViewTiles.getTileById(id.key).state = 'loaded';
        }
        const expectedTiles = [...secondGeneration, idealTile];

        const retained = tileManager._updateRetainedTiles([idealTile], 3);
        expect(Object.keys(retained).sort()).toEqual(expectedTiles.map(t => t.key).sort());
    });

    for (const pitch of [0, 20, 40, 65, 75, 85]) {
        test(`retains loaded children for pitch: ${pitch}`, () => {
            const context = createCameraContext();
            let view = createCameraViewState();
            view = resize(view, context, 512, 512);
            view = setZoom(view, context, 10);
            view = setMaxPitch(view, 90);
            view = setPitch(view, pitch);

            const tileManager = createTileManager();
            tileManager._source.loadTile = async (tile) => {
                tile.state = 'errored';  //all ideal tiles generated from coveringTiles should be unavailable
            };

            //see covering tile logic in tile_manager.update
            const idealTileIDs = coveringTiles(projectCamera(view, context), context.worldCoordinateHelper, {
                tileSize: tileManager.usedForTerrain ? tileManager.tileSize : tileManager._source.tileSize,
                minzoom: tileManager._source.minzoom,
                maxzoom: tileManager._source.maxzoom,
                roundZoom: tileManager._source.roundZoom,
                reparseOverscaled: tileManager._source.reparseOverscaled,
                calculateTileZoom: tileManager._source.calculateTileZoom
            });

            const idealChildIDs = idealTileIDs.flatMap(id => id.children(tileManager._source.maxzoom));
            for (const idealID of idealChildIDs) {
                const tile = new Tile(idealID, undefined);
                tile.state = 'loaded';  //all children are loaded to be retained for missing ideal tiles
                tileManager._inViewTiles.setTile(idealID.key, tile);
            }

            const retain: {[key: string]: OverscaledTileID} = {};
            const missingTiles = new Set<OverscaledTileID>();

            // mark all ideal tiles as retained and also as missing with no data for child retainment
            for (const idealID of idealTileIDs) {
                retain[idealID.key] = idealID;
                missingTiles.add(idealID);
            }
            tileManager._retainLoadedChildren(retain, missingTiles);

            expect(Object.keys(retain).sort()).toEqual(idealChildIDs.concat(idealTileIDs).map(id => id.key).sort());
        });
    }

    test('retains only uppermost zoom children when multiple zoom levels are loaded', () => {
        const tileManager = createTileManager();
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'errored';
        };

        const idealTileID = new OverscaledTileID(2, 0, 2, 1, 1);
        const idealTiles = new Set<OverscaledTileID>([idealTileID]);

        const children = [
            new OverscaledTileID(3, 0, 3, 2, 2),  //keep
            new OverscaledTileID(3, 0, 3, 3, 2),  //keep
            new OverscaledTileID(4, 0, 4, 4, 4),  //discard
            new OverscaledTileID(5, 0, 5, 8, 8),  //discard
        ];
        for (const child of children) {
            const tile = new Tile(child, undefined);
            tile.state = 'loaded';
            tileManager._inViewTiles.setTile(child.key, tile);
        }

        const retain: {[key: string]: OverscaledTileID} = {};
        tileManager._retainLoadedChildren(retain, idealTiles);

        const expectedKeys = children
            .filter(child => child.overscaledZ === 3)
            .map(child => child.key)
            .sort();

        expect(Object.keys(retain).sort()).toEqual(expectedKeys);
    });

    test('retains overscaled loaded children with coveringZoom < maxzoom', () => {
        const tileManager = createTileManager({maxzoom: 3});
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'errored';
        };

        const idealTile = new OverscaledTileID(3, 0, 3, 1, 2);
        tileManager._inViewTiles.setTile(idealTile.key, new Tile(idealTile, undefined));
        tileManager._inViewTiles.getTileById(idealTile.key).state = 'errored';

        const loadedChildren = [
            new OverscaledTileID(4, 0, 3, 1, 2)
        ];

        for (const t of loadedChildren) {
            tileManager._inViewTiles.setTile(t.key, new Tile(t, undefined));
            tileManager._inViewTiles.getTileById(t.key).state = 'loaded';
        }

        const retained = tileManager._updateRetainedTiles([idealTile], 2);
        expect(Object.keys(retained).sort()).toEqual([idealTile].concat(loadedChildren).map(t => t.key).sort());
    });

    test('_areDescendentsComplete returns true when descendents fully cover a generation', () => {
        const tileManager = createTileManager();
        const idealTile = new OverscaledTileID(3, 0, 3, 1, 2);

        const firstGen = idealTile.children(10);
        expect(tileManager._areDescendentsComplete(firstGen, 4, 3)).toBe(true);

        const secondGen = idealTile.children(10).flatMap(c => c.children(10));
        expect(tileManager._areDescendentsComplete(secondGen, 5, 3)).toBe(true);
    });

    test('_areDescendentsComplete returns false when descendents are incomplete', () => {
        const tileManager = createTileManager();
        const idealTile = new OverscaledTileID(3, 0, 3, 1, 2);

        const firstGenPartial = idealTile.children(10).slice(0, 3);
        expect(tileManager._areDescendentsComplete(firstGenPartial, 4, 3)).toBe(false);

        const secondGenPartial = idealTile.children(10).flatMap(c => c.children(10)).slice(0, 15);
        expect(tileManager._areDescendentsComplete(secondGenPartial, 5, 3)).toBe(false);
    });

    test('_areDescendentsComplete properly handles overscaled tiles', () => {
        const tileManager = createTileManager();

        const correct = new OverscaledTileID(4, 0, 3, 1, 2);
        expect(tileManager._areDescendentsComplete([correct], 4, 3)).toBe(true);

        const wrong = new OverscaledTileID(5, 0, 3, 1, 2);
        expect(tileManager._areDescendentsComplete([wrong], 4, 3)).toBe(false);
    });

    test('adds parent tile if ideal tile errors and no child tiles are loaded', () => {
        const stateCache = {};
        const tileManager = createTileManager();
        tileManager._source.loadTile = async (tile) => {
            tile.state = stateCache[tile.tileID.key] || 'errored';
        };

        vi.spyOn(tileManager, '_addTile');
        const getTileSpy = vi.spyOn(tileManager, 'getTile');

        const idealTiles = [new OverscaledTileID(1, 0, 1, 1, 1), new OverscaledTileID(1, 0, 1, 0, 1)];
        stateCache[idealTiles[0].key] = 'loaded';
        const retained = tileManager._updateRetainedTiles(idealTiles, 1);
        expect(getTileSpy.mock.calls.map((c) => c[0])).toEqual([
            // when child tiles aren't found, check and request parent tile
            new OverscaledTileID(0, 0, 0, 0, 0)
        ]);

        // retained tiles include all ideal tiles and any parents that were loaded to cover
        // non-existent tiles
        expect(retained).toEqual({
            // 1/0/1
            '211': new OverscaledTileID(1, 0, 1, 0, 1),
            // 1/1/1
            '311': new OverscaledTileID(1, 0, 1, 1, 1),
            // parent
            '000': new OverscaledTileID(0, 0, 0, 0, 0)
        });
    });

    test('don\'t use wrong parent tile', () => {
        const tileManager = createTileManager();
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'errored';
        };

        const idealTile = new OverscaledTileID(2, 0, 2, 0, 0);
        tileManager._inViewTiles.setTile(idealTile.key, new Tile(idealTile, undefined));
        tileManager._inViewTiles.getTileById(idealTile.key).state = 'errored';

        const nonIdealTile = new OverscaledTileID(1, 0, 1, 1, 0);
        tileManager._inViewTiles.setTile(nonIdealTile.key, new Tile(nonIdealTile, undefined));
        tileManager._inViewTiles.getTileById(nonIdealTile.key).state = 'loaded';

        const addTileSpy = vi.spyOn(tileManager, '_addTile');
        const getTileSpy = vi.spyOn(tileManager, 'getTile');

        tileManager._updateRetainedTiles([idealTile], 2);
        expect(getTileSpy.mock.calls.map((c) => c[0])).toEqual([
            // parents
            new OverscaledTileID(1, 0, 1, 0, 0), // not found
            new OverscaledTileID(0, 0, 0, 0, 0)  // not found
        ]);

        expect(addTileSpy.mock.calls.map((c) => c[0])).toEqual([
            // ideal tile
            new OverscaledTileID(2, 0, 2, 0, 0),
            // parents
            new OverscaledTileID(1, 0, 1, 0, 0), // not found
            new OverscaledTileID(0, 0, 0, 0, 0)  // not found
        ]);
    });

    test('use parent tile when ideal tile is not loaded', () => {
        const tileManager = createTileManager();
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loading';
        };
        const idealTile = new OverscaledTileID(1, 0, 1, 0, 1);
        const parentTile = new OverscaledTileID(0, 0, 0, 0, 0);
        tileManager._inViewTiles.setTile(idealTile.key, new Tile(idealTile, undefined));
        tileManager._inViewTiles.getTileById(idealTile.key).state = 'loading';
        tileManager._inViewTiles.setTile(parentTile.key, new Tile(parentTile, undefined));
        tileManager._inViewTiles.getTileById(parentTile.key).state = 'loaded';

        const addTileSpy = vi.spyOn(tileManager, '_addTile');
        const getTileSpy = vi.spyOn(tileManager, 'getTile');

        const retained = tileManager._updateRetainedTiles([idealTile], 1);

        expect(getTileSpy.mock.calls.map((c) => c[0])).toEqual([
            // parents
            new OverscaledTileID(0, 0, 0, 0, 0), // found
        ]);

        expect(retained).toEqual({
            // parent of ideal tile 0/0/0
            '000': new OverscaledTileID(0, 0, 0, 0, 0),
            // ideal tile id 1/0/1
            '211': new OverscaledTileID(1, 0, 1, 0, 1)
        });

        addTileSpy.mockClear();
        getTileSpy.mockClear();

        // now make sure we don't retain the parent tile when the ideal tile is loaded
        tileManager._inViewTiles.getTileById(idealTile.key).state = 'loaded';
        const retainedLoaded = tileManager._updateRetainedTiles([idealTile], 1);

        expect(getTileSpy).not.toHaveBeenCalled();
        expect(retainedLoaded).toEqual({
            // only ideal tile retained
            '211': new OverscaledTileID(1, 0, 1, 0, 1)
        });
    });

    test('don\'t load parent if all immediate children are loaded', () => {
        const tileManager = createTileManager();
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loading';
        };

        const idealTile = new OverscaledTileID(2, 0, 2, 1, 1);
        const loadedTiles = [new OverscaledTileID(3, 0, 3, 2, 2), new OverscaledTileID(3, 0, 3, 3, 2), new OverscaledTileID(3, 0, 3, 2, 3), new OverscaledTileID(3, 0, 3, 3, 3)];
        for (const t of loadedTiles) {
            tileManager._inViewTiles.setTile(t.key, new Tile(t, undefined));
            tileManager._inViewTiles.getTileById(t.key).state = 'loaded';
        }

        const getTileSpy = vi.spyOn(tileManager, 'getTile');
        const retained = tileManager._updateRetainedTiles([idealTile], 2);
        // parent tile isn't requested because all covering children are loaded
        expect(getTileSpy).not.toHaveBeenCalled();
        expect(Object.keys(retained)).toEqual([idealTile.key].concat(loadedTiles.map(t => t.key)));
    });

    test('prefer loaded child tiles to parent tiles', () => {
        const tileManager = createTileManager();
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loading';
        };
        const idealTile = new OverscaledTileID(1, 0, 1, 0, 0);
        const loadedTiles = [new OverscaledTileID(0, 0, 0, 0, 0), new OverscaledTileID(2, 0, 2, 0, 0)];
        for (const t of loadedTiles) {
            tileManager._inViewTiles.setTile(t.key, new Tile(t, undefined));
            tileManager._inViewTiles.getTileById(t.key).state = 'loaded';
        }

        const getTileSpy = vi.spyOn(tileManager, 'getTile');
        let retained = tileManager._updateRetainedTiles([idealTile], 1);
        expect(getTileSpy.mock.calls.map((c) => c[0])).toEqual([
            // parent
            new OverscaledTileID(0, 0, 0, 0, 0)
        ]);

        expect(retained).toEqual({
            // parent of ideal tile (0, 0, 0) (only partially covered by loaded child
            // tiles, so we still need to load the parent)
            '000': new OverscaledTileID(0, 0, 0, 0, 0),
            // ideal tile id (1, 0, 0)
            '011': new OverscaledTileID(1, 0, 1, 0, 0),
            // loaded child tile (2, 0, 0)
            '022': new OverscaledTileID(2, 0, 2, 0, 0)
        });

        getTileSpy.mockClear();
        // remove child tile and check that it only uses parent tile
        tileManager._inViewTiles.deleteTileById('022');
        retained = tileManager._updateRetainedTiles([idealTile], 1);

        expect(retained).toEqual({
            // parent of ideal tile (0, 0, 0) (only partially covered by loaded child
            // tiles, so we still need to load the parent)
            '000': new OverscaledTileID(0, 0, 0, 0, 0),
            // ideal tile id (1, 0, 0)
            '011': new OverscaledTileID(1, 0, 1, 0, 0)
        });

    });

    test('don\'t use tiles below minzoom', () => {
        const tileManager = createTileManager({minzoom: 2});
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loading';
        };
        const idealTile = new OverscaledTileID(2, 0, 2, 0, 0);
        const loadedTiles = [new OverscaledTileID(1, 0, 1, 0, 0)];
        for (const t of loadedTiles) {
            tileManager._inViewTiles.setTile(t.key, new Tile(t, undefined));
            tileManager._inViewTiles.getTileById(t.key).state = 'loaded';
        }

        const getTileSpy = vi.spyOn(tileManager, 'getTile');
        const retained = tileManager._updateRetainedTiles([idealTile], 2);

        sleep(10);

        expect(getTileSpy.mock.calls.map((c) => c[0])).toEqual([]);

        expect(retained).toEqual({
            // ideal tile id (2, 0, 0)
            '022': new OverscaledTileID(2, 0, 2, 0, 0)
        });

    });

    test('use overzoomed tile above maxzoom', () => {
        const tileManager = createTileManager({maxzoom: 2});
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loading';
        };
        const idealTile = new OverscaledTileID(2, 0, 2, 0, 0);

        const loadedTiles = [
            new OverscaledTileID(3, 0, 2, 0, 0),  // overzoomed child
            new OverscaledTileID(1, 0, 1, 0, 0),  // parent
            new OverscaledTileID(0, 0, 0, 0, 0)   // parent
        ];
        for (const t of loadedTiles) {
            tileManager._inViewTiles.setTile(t.key, new Tile(t, undefined));
            tileManager._inViewTiles.getTileById(t.key).state = 'loaded';
        }

        const retained = tileManager._updateRetainedTiles([idealTile], 2);

        expect(retained).toEqual({
            '022': new OverscaledTileID(2, 0, 2, 0, 0),  // ideal
            '023': new OverscaledTileID(3, 0, 2, 0, 0)   // overzoomed
        });
    });

    test('don\'t ascend multiple times if a tile is not found', () => {
        const tileManager = createTileManager();
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loading';
        };
        const idealTiles = [new OverscaledTileID(8, 0, 8, 0, 0), new OverscaledTileID(8, 0, 8, 1, 0)];

        const getTileSpy = vi.spyOn(tileManager, 'getTile');
        tileManager._updateRetainedTiles(idealTiles, 8);
        expect(getTileSpy.mock.calls.map((c) => c[0])).toEqual([
            // parent tile ascent
            new OverscaledTileID(7, 0, 7, 0, 0),
            new OverscaledTileID(6, 0, 6, 0, 0),
            new OverscaledTileID(5, 0, 5, 0, 0),
            new OverscaledTileID(4, 0, 4, 0, 0),
            new OverscaledTileID(3, 0, 3, 0, 0),
            new OverscaledTileID(2, 0, 2, 0, 0),
            new OverscaledTileID(1, 0, 1, 0, 0),
            new OverscaledTileID(0, 0, 0, 0, 0),
        ]);

        getTileSpy.mockClear();

        const loadedTiles = [new OverscaledTileID(4, 0, 4, 0, 0)];
        for (const t of loadedTiles) {
            tileManager._inViewTiles.setTile(t.key, new Tile(t, undefined));
            tileManager._inViewTiles.getTileById(t.key).state = 'loaded';
        }

        tileManager._updateRetainedTiles(idealTiles, 8);
        expect(getTileSpy.mock.calls.map((c) => c[0])).toEqual([
            // parent tile ascent
            new OverscaledTileID(7, 0, 7, 0, 0),
            new OverscaledTileID(6, 0, 6, 0, 0),
            new OverscaledTileID(5, 0, 5, 0, 0),
            new OverscaledTileID(4, 0, 4, 0, 0), // tile is loaded, stops ascent
        ]);

    });

    test('Retain, then cancel loading tiles when zooming in', () => {
        const tileManager = createTileManager();
        // Disabling pending tile canceling (thus retaining) in Map mock:
        const map = {cancelPendingTileRequestsWhileZooming: false} as Map;
        tileManager.onAdd(map);
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loading';
        };

        let idealTiles = [new OverscaledTileID(9, 0, 9, 0, 0), new OverscaledTileID(9, 0, 9, 1, 0)];
        tileManager._updateRetainedTiles(idealTiles, 9);
        idealTiles = [new OverscaledTileID(10, 0, 10, 0, 0), new OverscaledTileID(10, 0, 10, 1, 0)];
        let retained = tileManager._updateRetainedTiles(idealTiles, 10);
        expect(Object.keys(retained).sort()).toEqual([
            new OverscaledTileID(9, 0, 9, 0, 0).key,    // retained
            new OverscaledTileID(10, 0, 10, 0, 0).key,
            new OverscaledTileID(10, 0, 10, 1, 0).key
        ]);

        // Canceling pending tiles now via runtime map property:
        map.cancelPendingTileRequestsWhileZooming = true;
        retained = tileManager._updateRetainedTiles(idealTiles, 10);
        // Parent loading tiles from z=9 not retained:
        expect(Object.keys(retained).sort()).toEqual([
            new OverscaledTileID(10, 0, 10, 0, 0).key,
            new OverscaledTileID(10, 0, 10, 1, 0).key
        ]);
    });

    test('Cancel, then retain, then cancel loading tiles when zooming in', () => {
        const tileManager = createTileManager();
        // Applying tile canceling default behavior in Map mock:
        const map = {cancelPendingTileRequestsWhileZooming: true} as Map;
        tileManager.onAdd(map);
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loading';
        };

        let idealTiles = [new OverscaledTileID(9, 0, 9, 0, 0), new OverscaledTileID(9, 0, 9, 1, 0)];
        let retained = tileManager._updateRetainedTiles(idealTiles, 9);
        // Parent loading tiles from z=8 not retained
        expect(Object.keys(retained).sort()).toEqual(
            idealTiles.map((tile) => tile.key).sort()
        );

        idealTiles = [new OverscaledTileID(10, 0, 10, 0, 0), new OverscaledTileID(10, 0, 10, 1, 0)];
        retained = tileManager._updateRetainedTiles(idealTiles, 10);
        // Parent loading tiles from z=9 not retained
        expect(Object.keys(retained).sort()).toEqual(
            idealTiles.map((tile) => tile.key).sort()
        );

        // Stopping tile canceling via runtime map property:
        map.cancelPendingTileRequestsWhileZooming = false;
        retained = tileManager._updateRetainedTiles(idealTiles, 10);

        expect(Object.keys(retained).sort()).toEqual([
            new OverscaledTileID(9, 0, 9, 0, 0).key,    // retained
            new OverscaledTileID(10, 0, 10, 0, 0).key,
            new OverscaledTileID(10, 0, 10, 1, 0).key
        ]);

        // Resuming tile canceling via runtime map property:
        map.cancelPendingTileRequestsWhileZooming = true;

        const loadedTiles = idealTiles;
        for (const t of loadedTiles) {
            tileManager._inViewTiles.setTile(t.key, new Tile(t, undefined));
            tileManager._inViewTiles.getTileById(t.key).state = 'loaded';
        }

        idealTiles = [new OverscaledTileID(11, 0, 11, 0, 0), new OverscaledTileID(11, 0, 11, 1, 0)];
        retained = tileManager._updateRetainedTiles(idealTiles, 11);
        // Parent loaded tile in the view port from z=10 was retained
        expect(Object.keys(retained).sort()).toEqual([
            new OverscaledTileID(10, 0, 10, 0, 0).key, // Parent loaded tile
            new OverscaledTileID(11, 0, 11, 0, 0).key,
            new OverscaledTileID(11, 0, 11, 1, 0).key
        ].sort());

    });

    test('Only retain loaded child tile when zooming out', () => {
        const tileManager = createTileManager();
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loading';
        };

        let idealTiles = [new OverscaledTileID(7, 0, 7, 0, 0), new OverscaledTileID(7, 0, 7, 1, 0)];
        let retained = tileManager._updateRetainedTiles(idealTiles, 7);
        // Client tiles from z=6 not retained
        expect(Object.keys(retained).sort()).toEqual(
            idealTiles.map((tile) => tile.key).sort()
        );

        idealTiles = [new OverscaledTileID(6, 0, 6, 0, 0), new OverscaledTileID(6, 0, 6, 1, 0)];
        retained = tileManager._updateRetainedTiles(idealTiles, 6);
        // Client tiles from z=6 not retained
        expect(Object.keys(retained).sort()).toEqual(
            idealTiles.map((tile) => tile.key).sort()
        );

        const loadedTiles = idealTiles;
        for (const t of loadedTiles) {
            tileManager._inViewTiles.setTile(t.key, new Tile(t, undefined));
            tileManager._inViewTiles.getTileById(t.key).state = 'loaded';
        }

        idealTiles = [new OverscaledTileID(5, 0, 5, 0, 0), new OverscaledTileID(5, 0, 5, 1, 0)];
        retained = tileManager._updateRetainedTiles(idealTiles, 5);
        // Child loaded tile in the view port from z=6 was retained
        expect(Object.keys(retained).sort()).toEqual([
            new OverscaledTileID(6, 0, 6, 0, 0).key,
            new OverscaledTileID(6, 0, 6, 1, 0).key,
            new OverscaledTileID(5, 0, 5, 0, 0).key,
            new OverscaledTileID(5, 0, 5, 1, 0).key
        ].sort());
    });

    test('adds correct loaded parent tiles for overzoomed tiles', () => {
        const tileManager = createTileManager({maxzoom: 7});
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loading';
        };
        const loadedTiles = [new OverscaledTileID(7, 0, 7, 0, 0), new OverscaledTileID(7, 0, 7, 1, 0)];
        for (const t of loadedTiles) {
            tileManager._inViewTiles.setTile(t.key, new Tile(t, undefined));
            tileManager._inViewTiles.getTileById(t.key).state = 'loaded';
        }

        const idealTiles = [new OverscaledTileID(8, 0, 7, 0, 0), new OverscaledTileID(8, 0, 7, 1, 0)];
        const retained = tileManager._updateRetainedTiles(idealTiles, 8);

        expect(Object.keys(retained)).toEqual([
            new OverscaledTileID(7, 0, 7, 1, 0).key,
            new OverscaledTileID(8, 0, 7, 1, 0).key,
            new OverscaledTileID(8, 0, 7, 0, 0).key,
            new OverscaledTileID(7, 0, 7, 0, 0).key
        ]);

    });

    test('brings back the cached generation that covers the ideal tile instead of seeking a parent', () => {
        const tileManager = createTileManager();
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loading';
        };
        const idealTile = new OverscaledTileID(2, 0, 2, 1, 1);
        const children = idealTile.children(14);
        const grandchildren = children.flatMap(id => id.children(14));
        for (const id of [children[0], ...grandchildren]) addCachedTile(tileManager, id);

        const getTileSpy = vi.spyOn(tileManager, 'getTile');
        const retained = tileManager._updateRetainedTiles([idealTile], 2);

        expect(getTileSpy).not.toHaveBeenCalled();
        expect(Object.keys(retained).sort()).toEqual([idealTile, ...grandchildren].map(id => id.key).sort());
        expect(grandchildren.filter(id => tileManager._outOfViewCache.has(id))).toEqual([]);
        expect(tileManager._outOfViewCache.has(children[0])).toBe(true);
    });

    test('uses a cached generation no deeper than maxOverzooming and seeks a parent for the uncovered part', () => {
        const tileManager = createTileManager();
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loading';
        };
        const idealTile = new OverscaledTileID(2, 0, 2, 0, 0);
        const withinRange = new OverscaledTileID(5, 0, 5, 0, 0);
        const tooDeep = [new OverscaledTileID(5, 0, 5, 1, 0), new OverscaledTileID(5, 0, 5, 0, 1)].flatMap(id => id.children(14));
        addCachedTile(tileManager, withinRange);
        for (const id of tooDeep) addCachedTile(tileManager, id);

        const getTileSpy = vi.spyOn(tileManager, 'getTile');
        const retained = tileManager._updateRetainedTiles([idealTile], 2);

        expect(Object.keys(retained).sort()).toEqual([idealTile, withinRange].map(id => id.key).sort());
        expect(tooDeep.every(id => tileManager._outOfViewCache.has(id))).toBe(true);
        expect(getTileSpy.mock.calls.map((c) => c[0])).toEqual([
            new OverscaledTileID(1, 0, 1, 0, 0),
            new OverscaledTileID(0, 0, 0, 0, 0)
        ]);
    });

    test('gives a cached child to one world copy only', () => {
        const tileManager = createTileManager();
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loading';
        };
        const idealTiles = [new OverscaledTileID(1, 1, 1, 0, 0), new OverscaledTileID(1, 2, 1, 0, 0)];
        const cachedTile = addCachedTile(tileManager, new OverscaledTileID(2, 0, 2, 0, 0));

        const retained = tileManager._updateRetainedTiles(idealTiles, 1);

        const firstCopy = new OverscaledTileID(2, 1, 2, 0, 0);
        const secondCopy = new OverscaledTileID(2, 2, 2, 0, 0);
        expect(retained[firstCopy.key]).toEqual(firstCopy);
        expect(tileManager.getTile(firstCopy)).toBe(cachedTile);
        expect(cachedTile.tileID).toEqual(firstCopy);
        expect(retained[secondCopy.key]).toBeUndefined();
        expect(tileManager.getTile(secondCopy)).toBeUndefined();
    });

});

describe('TileManager.clearTiles', () => {
    test('unloads tiles', () => {
        const coord = new OverscaledTileID(0, 0, 0, 0, 0);
        let abort = 0,
            unload = 0;

        const tileManager = createTileManager();
        tileManager._source.abortTile = async (tile) => {
            expect(tile.tileID).toEqual(coord);
            abort++;
        };
        tileManager._source.unloadTile = async (tile) => {
            expect(tile.tileID).toEqual(coord);
            unload++;
        };
        tileManager.onAdd(undefined);

        tileManager._addTile(coord);
        tileManager.clearTiles();

        expect(abort).toBe(1);
        expect(unload).toBe(1);

    });
});

describe('TileManager.tilesIn', () => {
    test('graceful response before source loaded', () => {
        const {projectedCamera, context} = createTestCamera({width: 512, height: 512});
        const tileManager = createTileManager({noLoad: true});
        tileManager.onAdd(undefined);
        expect(tileManager.tilesIn([
            new Point(0, 0),
            new Point(512, 256)
        ], 10, true, projectedCamera, context.worldCoordinateHelper)).toEqual([]);

    });

    function round(queryGeometry) {
        return queryGeometry.map((p) => {
            return p.round();
        });
    }

    test('regular tiles', async () => {
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 512, 512);
        view = setZoom(view, context, 1);
        view = setCenter(view, context, new LngLat(0, 1));

        const tileManager = createTileManager();
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loaded';
        };

        const dataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');
        tileManager.onAdd(undefined);
        await dataPromise;
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);

        expect(tileManager.getIds()).toEqual([
            new OverscaledTileID(1, 0, 1, 1, 1).key,
            new OverscaledTileID(1, 0, 1, 0, 1).key,
            new OverscaledTileID(1, 0, 1, 1, 0).key,
            new OverscaledTileID(1, 0, 1, 0, 0).key
        ]);

        const tiles = tileManager.tilesIn([
            new Point(0, 0),
            new Point(512, 256)
        ], 1, true);

        tiles.sort((a, b) => { return a.tile.tileID.canonical.x - b.tile.tileID.canonical.x; });
        for (const result of tiles) {
            delete result.tile.uid;
        }

        expect(tiles[0].tile.tileID.key).toBe('011');
        expect(tiles[0].tile.tileSize).toBe(512);
        expect(tiles[0].scale).toBe(1);
        expect(round(tiles[0].queryGeometry)).toEqual([{x: 4096, y: 4050}, {x: 12288, y: 8146}]);

        expect(tiles[1].tile.tileID.key).toBe('111');
        expect(tiles[1].tile.tileSize).toBe(512);
        expect(tiles[1].scale).toBe(1);
        expect(round(tiles[1].queryGeometry)).toEqual([{x: -4096, y: 4050}, {x: 4096, y: 8146}]);
    });

    test('reparsed overscaled tiles', async () => {
        const tileManager = createTileManager({
            reparseOverscaled: true,
            minzoom: 1,
            maxzoom: 1,
            tileSize: 512
        });
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loaded';
        };

        const metadataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');
        tileManager.onAdd(undefined);
        await metadataPromise;

        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 1024, 1024);
        view = setZoom(view, context, 2);
        view = setCenter(view, context, new LngLat(0, 1));
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);

        expect(tileManager.getIds()).toEqual([
            new OverscaledTileID(2, 0, 1, 1, 1).key,
            new OverscaledTileID(2, 0, 1, 0, 1).key,
            new OverscaledTileID(2, 0, 1, 1, 0).key,
            new OverscaledTileID(2, 0, 1, 0, 0).key
        ]);

        const tiles = tileManager.tilesIn([
            new Point(0, 0),
            new Point(1024, 512)
        ], 1, true);

        tiles.sort((a, b) => { return a.tile.tileID.canonical.x - b.tile.tileID.canonical.x; });
        for (const result of tiles) {
            delete result.tile.uid;
        }

        expect(tiles[0].tile.tileID.key).toBe('012');
        expect(tiles[0].tile.tileSize).toBe(1024);
        expect(tiles[0].scale).toBe(1);
        expect(round(tiles[0].queryGeometry)).toEqual([{x: 4096, y: 4050}, {x: 12288, y: 8146}]);

        expect(tiles[1].tile.tileID.key).toBe('112');
        expect(tiles[1].tile.tileSize).toBe(1024);
        expect(tiles[1].scale).toBe(1);
        expect(round(tiles[1].queryGeometry)).toEqual([{x: -4096, y: 4050}, {x: 4096, y: 8146}]);
    });

    test('overscaled tiles', async () => {
        const tileManager = createTileManager({
            reparseOverscaled: false,
            minzoom: 1,
            maxzoom: 1,
            tileSize: 512
        });
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loaded';
        };

        const dataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');
        tileManager.onAdd(undefined);
        await dataPromise;
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 512, 512);
        view = setZoom(view, context, 2.0);
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);

        expect(tileManager.getIds()).toEqual([
            new OverscaledTileID(1, 0, 1, 1, 1).key,
            new OverscaledTileID(1, 0, 1, 0, 1).key,
            new OverscaledTileID(1, 0, 1, 1, 0).key,
            new OverscaledTileID(1, 0, 1, 0, 0).key
        ]);
    });

    test('globe wrap', async () => {
        const context = createCameraContext({projection: 'globe'});
        let view = createCameraViewState();
        view = resize(view, context, 512, 512);
        view = setZoom(view, context, 1.05);
        view = setCenter(view, context, new LngLat(179.9, 0.1));

        const tileManager = createTileManager();
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loaded';
        };

        const dataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');
        tileManager.onAdd(undefined);
        await dataPromise;

        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);

        expect(tileManager.getIds()).toEqual([
            new OverscaledTileID(1, 1, 1, 0, 1).key,
            new OverscaledTileID(1, 1, 1, 0, 0).key,
            new OverscaledTileID(1, 0, 1, 1, 1).key,
            new OverscaledTileID(1, 0, 1, 1, 0).key,
        ]);

        expect(tileManager.tilesIn([new Point(200, 200),], 1, false).map(tile => tile.tileID.key))
            .toEqual([new OverscaledTileID(1, 0, 1, 1, 0).key]);
        expect(tileManager.tilesIn([new Point(300, 200),], 1, false).map(tile => tile.tileID.key))
            .toEqual([new OverscaledTileID(1, 0, 1, 0, 0).key]);
        expect(tileManager.tilesIn([new Point(200, 300),], 1, false).map(tile => tile.tileID.key))
            .toEqual([new OverscaledTileID(1, 0, 1, 1, 1).key]);
        expect(tileManager.tilesIn([new Point(300, 300),], 1, false).map(tile => tile.tileID.key))
            .toEqual([new OverscaledTileID(1, 0, 1, 0, 1).key]);

        view = setCenter(view, context, new LngLat(-179.9, 0.1));
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);

        expect(tileManager.getIds()).toEqual([
            new OverscaledTileID(1, -1, 1, 1, 1).key,
            new OverscaledTileID(1, -1, 1, 1, 0).key,
            new OverscaledTileID(1, 0, 1, 0, 1).key,
            new OverscaledTileID(1, 0, 1, 0, 0).key,
        ]);

        expect(tileManager.tilesIn([new Point(200, 200),], 1, false).map(tile => tile.tileID.key))
            .toEqual([new OverscaledTileID(1, 0, 1, 1, 0).key]);
        expect(tileManager.tilesIn([new Point(300, 200),], 1, false).map(tile => tile.tileID.key))
            .toEqual([new OverscaledTileID(1, 0, 1, 0, 0).key]);
        expect(tileManager.tilesIn([new Point(200, 300),], 1, false).map(tile => tile.tileID.key))
            .toEqual([new OverscaledTileID(1, 0, 1, 1, 1).key]);
        expect(tileManager.tilesIn([new Point(300, 300),], 1, false).map(tile => tile.tileID.key))
            .toEqual([new OverscaledTileID(1, 0, 1, 0, 1).key]);
    });

    test('globe wrap bounding box spanning antimeridian from 179.9°E', async () => {
        const context = createCameraContext({projection: 'globe'});
        let view = createCameraViewState();
        view = resize(view, context, 512, 512);
        view = setZoom(view, context, 1.05);
        view = setCenter(view, context, new LngLat(179.9, 0.1));

        const tileManager = createTileManager();
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loaded';
        };

        const dataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');
        tileManager.onAdd(undefined);
        await dataPromise;

        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);

        expect(tileManager.tilesIn([
            new Point(200, 200),
            new Point(300, 200),
            new Point(300, 300),
            new Point(200, 300),
            new Point(200, 200),
        ], 1, false).map(tile => [tile.tileID.key, tile.queryGeometry.map(p => p.round())]))
            .toEqual([
                [new OverscaledTileID(1, 0, 1, 0, 1).key, [
                    new Point(-973, -931),
                    new Point(745, -925),
                    new Point(721, 703),
                    new Point(-941, 707),
                    new Point(-973, -931),
                ]],
                [new OverscaledTileID(1, 0, 1, 0, 0).key, [
                    new Point(-973, 7261),
                    new Point(745, 7267),
                    new Point(721, 8895),
                    new Point(-941, 8899),
                    new Point(-973, 7261),
                ]],
                [new OverscaledTileID(1, 0, 1, 1, 1).key, [
                    new Point(7219, -931),
                    new Point(8937, -925),
                    new Point(8913, 703),
                    new Point(7251, 707),
                    new Point(7219, -931),
                ]],
                [new OverscaledTileID(1, 0, 1, 1, 0).key, [
                    new Point(7219, 7261),
                    new Point(8937, 7267),
                    new Point(8913, 8895),
                    new Point(7251, 8899),
                    new Point(7219, 7261),
                ]]
            ]);
    });

    test('globe does not wrap a camera query line crossing the prime meridian', async () => {
        const context = createCameraContext({projection: 'globe'});
        let view = createCameraViewState();
        view = resize(view, context, 600, 400);
        view = setZoom(view, context, 10);
        view = setCenter(view, context, new LngLat(0.02, 0.02));
        view = setPitch(view, 60);
        view = setBearing(view, 30);

        const tileManager = createTileManager();
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loaded';
        };

        const dataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');
        tileManager.onAdd(undefined);
        await dataPromise;

        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);

        const tile = tileManager.tilesIn([new Point(290, 170)], 1, true)
            .find(({tileID}) => tileID.key === new OverscaledTileID(10, 0, 10, 512, 512).key);
        expect(tile.queryGeometry.map(p => p.round())).toEqual([new Point(840, -1465)]);
        expect([tile.cameraQueryGeometry[0].round(), tile.cameraQueryGeometry.at(-1).round()])
            .toEqual([new Point(840, -1465), new Point(-3676, 6708)]);
    });

    test('globe wrap bounding box spanning antimeridian from 179.9°W', async () => {
        const context = createCameraContext({projection: 'globe'});
        let view = createCameraViewState();
        view = resize(view, context, 512, 512);
        view = setZoom(view, context, 1.05);
        view = setCenter(view, context, new LngLat(-179.9, 0.1));

        const tileManager = createTileManager();
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loaded';
        };

        const dataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');
        tileManager.onAdd(undefined);
        await dataPromise;

        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);

        expect(tileManager.tilesIn([
            new Point(200, 200),
            new Point(300, 200),
            new Point(300, 300),
            new Point(200, 300),
            new Point(200, 200),
        ], 1, false).map(tile => [tile.tileID.key, tile.queryGeometry.map(p => p.round())]))
            .toEqual([
                [new OverscaledTileID(1, 0, 1, 1, 1).key, [
                    new Point(7228, -931),
                    new Point(8946, -925),
                    new Point(8922, 703),
                    new Point(7260, 707),
                    new Point(7228, -931),
                ]],
                [new OverscaledTileID(1, 0, 1, 1, 0).key, [
                    new Point(7228, 7261),
                    new Point(8946, 7267),
                    new Point(8922, 8895),
                    new Point(7260, 8899),
                    new Point(7228, 7261),
                ]],
                [new OverscaledTileID(1, 0, 1, 0, 1).key, [
                    new Point(-964, -931),
                    new Point(754, -925),
                    new Point(730, 703),
                    new Point(-932, 707),
                    new Point(-964, -931),
                ]],
                [new OverscaledTileID(1, 0, 1, 0, 0).key, [
                    new Point(-964, 7261),
                    new Point(754, 7267),
                    new Point(730, 8895),
                    new Point(-932, 8899),
                    new Point(-964, 7261),
                ]]
            ]);
    });

    test('mercator wrap', async () => {
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 512, 512);
        view = setZoom(view, context, 1.05);
        view = setCenter(view, context, new LngLat(179.9, 0.1));

        const tileManager = createTileManager();
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loaded';
        };

        const dataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');
        tileManager.onAdd(undefined);
        await dataPromise;

        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);

        expect(tileManager.getIds()).toEqual([
            new OverscaledTileID(1, 1, 1, 0, 1).key,
            new OverscaledTileID(1, 1, 1, 0, 0).key,
            new OverscaledTileID(1, 0, 1, 1, 1).key,
            new OverscaledTileID(1, 0, 1, 1, 0).key,
        ]);

        expect(tileManager.tilesIn([new Point(200, 200),], 1, false).map(tile => tile.tileID.key))
            .toEqual([new OverscaledTileID(1, 0, 1, 1, 0).key]);
        expect(tileManager.tilesIn([new Point(300, 200),], 1, false).map(tile => tile.tileID.key))
            .toEqual([new OverscaledTileID(1, 1, 1, 0, 0).key]);
        expect(tileManager.tilesIn([new Point(200, 300),], 1, false).map(tile => tile.tileID.key))
            .toEqual([new OverscaledTileID(1, 0, 1, 1, 1).key]);
        expect(tileManager.tilesIn([new Point(300, 300),], 1, false).map(tile => tile.tileID.key))
            .toEqual([new OverscaledTileID(1, 1, 1, 0, 1).key]);

        view = setCenter(view, context, new LngLat(-179.9, 0.1));
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);

        expect(tileManager.getIds()).toEqual([
            new OverscaledTileID(1, -1, 1, 1, 1).key,
            new OverscaledTileID(1, -1, 1, 1, 0).key,
            new OverscaledTileID(1, 0, 1, 0, 1).key,
            new OverscaledTileID(1, 0, 1, 0, 0).key,
        ]);

        expect(tileManager.tilesIn([new Point(200, 200),], 1, false).map(tile => tile.tileID.key))
            .toEqual([new OverscaledTileID(1, -1, 1, 1, 0).key]);
        expect(tileManager.tilesIn([new Point(300, 200),], 1, false).map(tile => tile.tileID.key))
            .toEqual([new OverscaledTileID(1, 0, 1, 0, 0).key]);
        expect(tileManager.tilesIn([new Point(200, 300),], 1, false).map(tile => tile.tileID.key))
            .toEqual([new OverscaledTileID(1, -1, 1, 1, 1).key]);
        expect(tileManager.tilesIn([new Point(300, 300),], 1, false).map(tile => tile.tileID.key))
            .toEqual([new OverscaledTileID(1, 0, 1, 0, 1).key]);
    });

    test('mercator wrap bounding box spanning antimeridian from 179.9°E', async () => {
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 512, 512);
        view = setZoom(view, context, 1.05);
        view = setCenter(view, context, new LngLat(179.9, 0.1));

        const tileManager = createTileManager();
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loaded';
        };

        const dataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');
        tileManager.onAdd(undefined);
        await dataPromise;

        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);

        expect(tileManager.tilesIn([
            new Point(200, 200),
            new Point(300, 200),
            new Point(300, 300),
            new Point(200, 300),
            new Point(200, 200),
        ], 1, false).map(tile => [tile.tileID.key, tile.queryGeometry.map(p => p.round())]))
            .toEqual([
                [new OverscaledTileID(1, 1, 1, 0, 1).key, [
                    new Point(-870, -870),
                    new Point(675, -870),
                    new Point(675, 675),
                    new Point(-870, 675),
                    new Point(-870, -870),
                ]],
                [new OverscaledTileID(1, 1, 1, 0, 0).key, [
                    new Point(-870, 7322),
                    new Point(675, 7322),
                    new Point(675, 8867),
                    new Point(-870, 8867),
                    new Point(-870, 7322),
                ]],
                [new OverscaledTileID(1, 0, 1, 1, 1).key, [
                    new Point(7322, -870),
                    new Point(8867, -870),
                    new Point(8867, 675),
                    new Point(7322, 675),
                    new Point(7322, -870),
                ]],
                [new OverscaledTileID(1, 0, 1, 1, 0).key, [
                    new Point(7322, 7322),
                    new Point(8867, 7322),
                    new Point(8867, 8867),
                    new Point(7322, 8867),
                    new Point(7322, 7322),
                ]],
            ]);
    });

    test('mercator wrap bounding box spanning antimeridian from 179.9°W', async () => {
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 512, 512);
        view = setZoom(view, context, 1.05);
        view = setCenter(view, context, new LngLat(-179.9, 0.1));

        const tileManager = createTileManager();
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loaded';
        };

        const dataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');
        tileManager.onAdd(undefined);
        await dataPromise;

        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);

        expect(tileManager.tilesIn([
            new Point(200, 200),
            new Point(300, 200),
            new Point(300, 300),
            new Point(200, 300),
            new Point(200, 200),
        ], 1, false).map(tile => [tile.tileID.key, tile.queryGeometry.map(p => p.round())]))
            .toEqual([
                [new OverscaledTileID(1, -1, 1, 1, 1).key, [
                    new Point(7331, -870),
                    new Point(8877, -870),
                    new Point(8877, 675),
                    new Point(7331, 675),
                    new Point(7331, -870),
                ]],
                [new OverscaledTileID(1, -1, 1, 1, 0).key, [
                    new Point(7331, 7322),
                    new Point(8877, 7322),
                    new Point(8877, 8867),
                    new Point(7331, 8867),
                    new Point(7331, 7322),
                ]],
                [new OverscaledTileID(1, 0, 1, 0, 1).key, [
                    new Point(-861, -870),
                    new Point(685, -870),
                    new Point(685, 675),
                    new Point(-861, 675),
                    new Point(-861, -870),
                ]],
                [new OverscaledTileID(1, 0, 1, 0, 0).key, [
                    new Point(-861, 7322),
                    new Point(685, 7322),
                    new Point(685, 8867),
                    new Point(-861, 8867),
                    new Point(-861, 7322),
                ]],
            ]);
    });
});

describe('tile manager loaded', () => {
    test('TileManager.loaded (no errors)', async () => {
        const tileManager = createTileManager();
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loaded';
        };

        const dataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');
        tileManager.onAdd(undefined);
        await dataPromise;
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 512, 512);
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);

        const coord = new OverscaledTileID(0, 0, 0, 0, 0);
        tileManager._addTile(coord);

        expect(tileManager.loaded()).toBeTruthy();
    });

    test('TileManager.loaded (with errors)', async () => {
        const tileManager = createTileManager();
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'errored';
            throw new Error('Error');
        };

        const dataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');
        tileManager.onAdd(undefined);
        await dataPromise;
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 512, 512);
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);

        const coord = new OverscaledTileID(0, 0, 0, 0, 0);
        tileManager._addTile(coord);

        expect(tileManager.loaded()).toBeTruthy();
    });

    test('TileManager.loaded (unused)', async () => {
        const tileManager = createTileManager(undefined, false);
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'errored';
            throw new Error('Error');
        };

        const dataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');
        tileManager.onAdd(undefined);
        await dataPromise;
        expect(tileManager.loaded()).toBeTruthy();
    });

    test('TileManager.loaded (unusedForTerrain)', async () => {
        const tileManager = createTileManager(undefined, false);
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'errored';
            throw new Error('Error');
        };
        tileManager.usedForTerrain = false;

        const dataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');
        tileManager.onAdd(undefined);
        await dataPromise;
        expect(tileManager.loaded()).toBeTruthy();
    });

    test('TileManager.loaded (not loaded when no update)', async () => {
        const tileManager = createTileManager();
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'errored';
            throw new Error('Error');
        };

        const dataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');
        tileManager.onAdd(undefined);
        await dataPromise;
        expect(tileManager.loaded()).toBeFalsy();
    });

    test('TileManager.loaded (on last tile load)', async () => {
        const tileManager = createTileManager();
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loading';
            return new Promise((resolve) => {
                setTimeout(() => {
                    tile.state = 'loaded';
                    resolve();
                });
            });
        };
        tileManager._source.hasTile = function (tileID: OverscaledTileID) {
            return !this.tileBounds || this.tileBounds.contains(tileID.canonical);
        };

        const context = createCameraContext();
        let view = createCameraViewState();
        view = setZoom(view, context, 10);
        view = resize(view, context, 512, 512);

        const sourceLoadedPromise = waitForEvent(tileManager, 'data', () => tileManager.loaded());
        const spy = vi.fn();
        tileManager.on('data', spy);

        tileManager.onAdd(undefined);
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);

        await sourceLoadedPromise;
        expect(spy).toHaveBeenCalledTimes(5); // 4 tiles + 1 source loaded
    });

    test('TileManager.loaded (tiles outside bounds, idle)', async () => {
        const japan = new TileBounds([122.74, 19.33, 149.0, 45.67], null, null, mercatorWorldCoordinateHelper);
        const tileManager = createTileManager();
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loading';
            return new Promise((resolve) => {
                setTimeout(() => {
                    tile.state = 'loaded';
                    resolve();
                });
            });
        };
        tileManager._source.onAdd = function() {
            if (this.sourceOptions.noLoad) return;
            if (this.sourceOptions.error) {
                this.fire(new ErrorEvent(this.sourceOptions.error));
            } else {
                this.fire(new Event('data', {dataType: 'source', sourceDataType: 'metadata'}));
                this.fire(new Event('data', {dataType: 'source', sourceDataType: 'content'}));
            }
        };
        tileManager._source.hasTile = (tileID: OverscaledTileID) => {
            return japan.contains(tileID.canonical);
        };

        const sourceLoadedPromise = waitForEvent(tileManager, 'data', () => tileManager.loaded());

        tileManager.on('data', (e) => {
            if (e.sourceDataType === 'idle') return;
            expect(tileManager.loaded()).toBe(false);
        });

        tileManager.onAdd(undefined);
        const context = createCameraContext();
        let view = createCameraViewState();
        view = setZoom(view, context, 10);
        view = resize(view, context, 512, 512);
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
        await sourceLoadedPromise;
    });
});

describe('tile manager get ids', () => {
    test('TileManager.getIds (ascending order by zoom level)', () => {
        const ids = [
            new OverscaledTileID(0, 0, 0, 0, 0),
            new OverscaledTileID(3, 0, 3, 0, 0),
            new OverscaledTileID(1, 0, 1, 0, 0),
            new OverscaledTileID(2, 0, 2, 0, 0)
        ];

        const tileManager = createTileManager({});
        tileManager.projectedCamera = createTestCamera().projectedCamera;
        for (const id of ids) {
            tileManager._inViewTiles.setTile(id.key, {tileID: id} as any as Tile);
        }
        expect(tileManager.getIds()).toEqual([
            new OverscaledTileID(0, 0, 0, 0, 0).key,
            new OverscaledTileID(1, 0, 1, 0, 0).key,
            new OverscaledTileID(2, 0, 2, 0, 0).key,
            new OverscaledTileID(3, 0, 3, 0, 0).key
        ]);
    });
});

describe('TileManager.reload', () => {
    test('before loaded', () => {
        const tileManager = createTileManager({noLoad: true});
        tileManager.onAdd(undefined);

        expect(() => {
            tileManager.reload();
        }).not.toThrow();

    });

});

describe('TileManager reloads expiring tiles', () => {
    test('calls reloadTile when tile expires', async () => {
        const coord = new OverscaledTileID(1, 0, 1, 0, 1);

        const expiryDate = new Date();
        expiryDate.setMilliseconds(expiryDate.getMilliseconds() + 50);
        const tileManager = createTileManager({expires: expiryDate});

        const spy = vi.fn();
        tileManager._reloadTile = spy;

        tileManager._addTile(coord);
        await sleep(100);
        expect(spy).toHaveBeenCalled();
        expect(spy.mock.calls[0][1]).toBe('expired');
    });

});

describe('TileManager sets max cache size correctly', () => {
    test('sets cache size based on 512 tiles', () => {
        const tileManager = createTileManager({
            tileSize: 256
        });

        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 512, 512);
        tileManager.updateCacheSize(projectCamera(view, context));

        // Expect max size to be ((512 / tileSize + 1) ^ 2) * 5 => 3 * 3 * 5
        expect(tileManager._outOfViewCache.max).toBe(45);
    });

    test('sets cache size based on 256 tiles', () => {
        const tileManager = createTileManager({
            tileSize: 512
        });

        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 512, 512);
        tileManager.updateCacheSize(projectCamera(view, context));

        // Expect max size to be ((512 / tileSize + 1) ^ 2) * 5 => 2 * 2 * 5
        expect(tileManager._outOfViewCache.max).toBe(20);
    });

});

describe('TileManager.onRemove', () => {
    test('clears tiles', () => {
        const tileManager = createTileManager();
        vi.spyOn(tileManager, 'clearTiles');

        tileManager.onRemove(undefined);

        expect(tileManager.clearTiles).toHaveBeenCalled();
    });

    test('calls onRemove on source', () => {
        const sourceOnRemove = vi.fn();
        const tileManager = createTileManager({
            onRemove: sourceOnRemove
        });

        tileManager.onRemove(undefined);

        expect(sourceOnRemove).toHaveBeenCalled();
    });

    test('does not leave a reload timer for a tile that finishes reloading after removal', async () => {
        vi.useFakeTimers();
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 511, 511);
        view = setZoom(view, context, 0);

        const tileManager = createTileManager();
        const loadTile = vi.spyOn(tileManager.getSource(), 'loadTile').mockImplementation(async (tile) => {
            tile.state = 'loaded';
            tile.setExpiryData({cacheControl: 'max-age=60'});
        });
        tileManager.onAdd(undefined);
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
        await vi.advanceTimersByTimeAsync(0);

        let finishReload: () => void;
        loadTile.mockImplementationOnce((tile) => new Promise<void>((resolve) => {
            finishReload = () => {
                tile.state = 'loaded';
                tile.setExpiryData({cacheControl: 'max-age=60'});
                resolve();
            };
        }));
        await vi.advanceTimersByTimeAsync(60 * 1000);
        expect(loadTile).toHaveBeenCalledTimes(2);

        tileManager.onRemove(undefined);
        finishReload();
        await vi.advanceTimersByTimeAsync(0);

        expect(vi.getTimerCount()).toBe(0);
    });

    test('does not leave a reload timer for a tile whose reload is aborted by removal', async () => {
        vi.useFakeTimers();
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 511, 511);
        view = setZoom(view, context, 0);

        const tileManager = createTileManager();
        const loadTile = vi.spyOn(tileManager.getSource(), 'loadTile').mockImplementation(async (tile) => {
            tile.state = 'loaded';
            tile.setExpiryData({cacheControl: 'max-age=60'});
        });
        tileManager.onAdd(undefined);
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
        await vi.advanceTimersByTimeAsync(0);

        let finishReload: () => void;
        loadTile.mockReturnValueOnce(new Promise<void>((resolve) => {
            finishReload = resolve;
        }));
        tileManager.reload();
        expect(loadTile).toHaveBeenCalledTimes(2);

        tileManager.onRemove(undefined);
        finishReload();
        await vi.advanceTimersByTimeAsync(0);

        expect(vi.getTimerCount()).toBe(0);
    });

    test('does not load more tiles when a reload fails with 404 after removal', async () => {
        vi.useFakeTimers();
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 511, 511);
        view = setZoom(view, context, 0);

        const tileManager = createTileManager();
        const loadTile = vi.spyOn(tileManager.getSource(), 'loadTile').mockImplementation(async (tile) => {
            tile.state = 'loaded';
            tile.setExpiryData({cacheControl: 'max-age=60'});
        });
        tileManager.onAdd(undefined);
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
        await vi.advanceTimersByTimeAsync(0);

        let failReload: () => void;
        loadTile.mockReturnValueOnce(new Promise<void>((_resolve, reject) => {
            failReload = () => reject({status: 404});
        }));
        await vi.advanceTimersByTimeAsync(60 * 1000);
        expect(loadTile).toHaveBeenCalledTimes(2);

        tileManager.onRemove(undefined);
        failReload();
        await vi.advanceTimersByTimeAsync(0);

        expect(loadTile).toHaveBeenCalledTimes(2);
        expect(vi.getTimerCount()).toBe(0);
    });
});

describe('TileManager.usedForTerrain', () => {
    test('loads covering tiles with usedForTerrain with source zoom 0-14', async () => {
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 511, 511);
        view = setZoom(view, context, 10);

        const tileManager = createTileManager({});
        tileManager.usedForTerrain = true;
        tileManager.tileSize = 1024;
        expect(tileManager.usedForTerrain).toBeTruthy();
        const dataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');
        tileManager.onAdd(undefined);
        await dataPromise;
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
        expect(tileManager._inViewTiles.getAllIds()).toEqual(
            ['2tc099', '2tbz99', '2sxs99', '2sxr99', 'pds88', 'eo55', 'pdr88', 'en55', 'p6o88', 'ds55', 'p6n88', 'dr55']
        );
    });

    test('loads covering tiles with usedForTerrain with source zoom 8-14', async () => {
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 511, 511);
        view = setZoom(view, context, 10);

        const tileManager = createTileManager({minzoom: 8, maxzoom: 14});
        tileManager.usedForTerrain = true;
        tileManager.tileSize = 1024;
        const dataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');
        tileManager.onAdd(undefined);
        await dataPromise;
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
        expect(tileManager._inViewTiles.getAllIds()).toEqual(
            ['2tc099', '2tbz99', '2sxs99', '2sxr99', 'pds88', 'pdr88', 'p6o88', 'p6n88']
        );
    });

    test('loads covering tiles with usedForTerrain with source zoom 0-4', async () => {
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 511, 511);
        view = setZoom(view, context, 10);

        const tileManager = createTileManager({minzoom: 0, maxzoom: 4});
        tileManager.usedForTerrain = true;
        tileManager.tileSize = 1024;
        const dataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');
        tileManager.onAdd(undefined);
        await dataPromise;
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
        expect(tileManager._inViewTiles.getAllIds()).toEqual(
            ['1033', '3s44', '3r44', '3c44', '3b44', 'z33', 's33', 'r33']
        );
    });

    test('loads covering tiles with usedForTerrain with source zoom 4-4', async () => {
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 511, 511);
        view = setZoom(view, context, 10);

        const tileManager = createTileManager({minzoom: 4, maxzoom: 4});
        tileManager.usedForTerrain = true;
        tileManager.tileSize = 1024;
        const dataPromise = waitForEvent(tileManager, 'data', e => e.sourceDataType === 'metadata');
        tileManager.onAdd(undefined);
        await dataPromise;
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
        expect(tileManager._inViewTiles.getAllIds()).toEqual(['3s44', '3r44', '3c44', '3b44']);
    });

});

describe('TileManager::refreshTiles', () => {
    test('calls reloadTile when tile exists', async () => {
        const coord = new OverscaledTileID(1, 0, 1, 0, 1);
        const tileManager = createTileManager();

        const spy = vi.fn();
        tileManager._reloadTile = spy;
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loaded';
        };

        tileManager._addTile(coord);
        tileManager.refreshTiles([new CanonicalTileID(1, 0, 1)]);
        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy.mock.calls[0][1]).toBe('expired');
    });

    test('does not call reloadTile when tile does not exist', async () => {
        const coord = new OverscaledTileID(1, 0, 1, 1, 1);
        const tileManager = createTileManager();

        const spy = vi.fn();
        tileManager._reloadTile = spy;
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loaded';
        };

        tileManager._addTile(coord);
        tileManager.refreshTiles([new CanonicalTileID(1, 0, 1)]);
        expect(spy).toHaveBeenCalledTimes(0);
    });

    test('calls reloadTile when wrapped tile exists', async () => {
        const coord = new OverscaledTileID(1, 1, 1, 0, 1);
        const tileManager = createTileManager();

        const spy = vi.fn();
        tileManager._reloadTile = spy;
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loaded';
        };

        tileManager._addTile(coord);
        tileManager.refreshTiles([new CanonicalTileID(1, 0, 1)]);
        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy.mock.calls[0][1]).toBe('expired');
    });

    test('calls reloadTile when overscaled tile exists', async () => {
        const coord = new OverscaledTileID(2, 0, 1, 0, 1);
        const tileManager = createTileManager();

        const spy = vi.fn();
        tileManager._reloadTile = spy;
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loaded';
        };

        tileManager._addTile(coord);
        tileManager.refreshTiles([new CanonicalTileID(1, 0, 1)]);
        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy.mock.calls[0][1]).toBe('expired');
    });

    test('calls reloadTile for standard, wrapped, and overscaled tiles', async () => {
        const tileManager = createTileManager();

        const spy = vi.fn();
        tileManager._reloadTile = spy;
        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loaded';
        };

        tileManager._addTile(new OverscaledTileID(1, 0, 1, 0, 1));
        tileManager._addTile(new OverscaledTileID(1, 1, 1, 0, 1));
        tileManager._addTile(new OverscaledTileID(2, 0, 1, 0, 1));
        tileManager._addTile(new OverscaledTileID(2, 1, 1, 0, 1));
        tileManager.refreshTiles([new CanonicalTileID(1, 0, 1)]);
        expect(spy).toHaveBeenCalledTimes(4);
        expect(spy.mock.calls[0][1]).toBe('expired');
        expect(spy.mock.calls[1][1]).toBe('expired');
        expect(spy.mock.calls[2][1]).toBe('expired');
        expect(spy.mock.calls[3][1]).toBe('expired');
    });
});

describe('TileManager / etag', () => {
    test('does not fire data event if an etag unmodified tile was reloaded', async () => {
        const tileManager = createTileManager();
        const tileID = new OverscaledTileID(1, 0, 1, 0, 1);
        const tileEtag = 'test';
        let loadCount = 0;

        tileManager._source.loadTile = async (tile) => {
            tile.state = 'loaded';
            tile.etag = tileEtag;
            loadCount++;
        };
        const tile = tileManager._addTile(tileID);

        const dataEventSpy = vi.fn();
        tileManager.on('data', dataEventSpy);
        tileManager.reload();

        expect(loadCount).toBe(2);
        expect(dataEventSpy).not.toHaveBeenCalled();
        expect(tile.etag).toBe(tileEtag);
    });
});

describe('TileManager content elevation', () => {
    let map: Map;
    let tileManager: TileManager;

    afterEach(() => {
        tileManager.onRemove(map);
        map.remove();
    });

    test('does not scan loaded tiles for a constant symbol-height-offset', async () => {
        map = globalCreateMap({
            style: {
                version: 8,
                sources: {id: {type: 'geojson', data: {type: 'FeatureCollection', features: []}}},
                layers: [
                    {id: 'constant', type: 'symbol', source: 'id', layout: {'symbol-height-offset': 100}},
                    {id: 'dataDriven', type: 'symbol', source: 'id', layout: {'symbol-height-offset': ['get', 'height']}}
                ]
            }
        });
        await map.once('load');

        tileManager = createTileManager({
            async loadTile(tile: Tile) {
                tile.state = 'loaded';
            }
        });
        tileManager.onAdd(map);
        const context = createCameraContext();
        let view = createCameraViewState();
        view = resize(view, context, 512, 512);
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
        await vi.waitFor(() => expect(tileManager.loaded()).toBe(true));

        const tile = tileManager.getLoadedTile(new OverscaledTileID(0, 0, 0, 0, 0));
        const getBucket = vi.spyOn(tile, 'getBucket');
        tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
        expect(getBucket).toHaveBeenCalledTimes(1);
        expect(getBucket).toHaveBeenCalledWith(map.getLayer('dataDriven'));
        expect(getBucket).not.toHaveBeenCalledWith(map.getLayer('constant'));
    });

    test.each(['resetMaxContentElevation', 'clearTiles'] as const)(
        'preserves expanded tile coverage after unloading until %s', async (reset) => {
            map = globalCreateMap({
                maxTileCacheSize: 0,
                fadeDuration: 0,
                style: {
                    version: 8,
                    sources: {id: {type: 'geojson', data: {type: 'FeatureCollection', features: []}}},
                    layers: [{
                        id: 'elevated', type: 'symbol', source: 'id',
                        layout: {'symbol-height-offset': ['get', 'height']}
                    }]
                }
            });
            await map.once('load');

            const elevatedTileID = new OverscaledTileID(4, 0, 4, 0, 10);
            const horizonTileID = new OverscaledTileID(4, 0, 4, 7, 3);
            tileManager = createTileManager({
                minzoom: 4,
                maxzoom: 4,
                async loadTile(tile: Tile) {
                    if (tile.tileID.key === elevatedTileID.key) {
                        tile.buckets.elevated = {maxHeightOffset: 500000, destroy() {}} as SymbolBucket;
                        tile.hasSymbolBuckets = true;
                    }
                    tile.state = 'loaded';
                },
                async unloadTile(tile: Tile) {
                    tile.unloadVectorData();
                }
            });
            tileManager.onAdd(map);

            const context = createCameraContext({projection: 'globe'});
            let view = createCameraViewState();
            view = resize(view, context, 1400, 800);
            view = setZoom(view, context, 4.3);
            view = setMaxPitch(view, 85);
            view = setCenter(view, context, new LngLat(-170, -45));
            await updateTiles();
            const elevatedTile = tileManager.getLoadedTile(elevatedTileID);
            expect(elevatedTile).toBeInstanceOf(Tile);

            view = setCenter(view, context, new LngLat(2.3522, 52.0566));
            view = setPitch(view, 75);
            view = setBearing(view, 180);
            await updateTiles();
            setNow(now() + 1);
            await updateTiles();
            expect(elevatedTile.state).toBe('unloaded');

            await updateTiles();
            expect(tileManager.getIds()).toContain(horizonTileID.key);

            tileManager[reset]();
            await updateTiles();
            expect(tileManager.getIds()).not.toContain(horizonTileID.key);

            async function updateTiles() {
                tileManager.update(projectCamera(view, context), context.worldCoordinateHelper);
                await vi.waitFor(() => expect(tileManager.loaded()).toBe(true));
            }
        });
});
