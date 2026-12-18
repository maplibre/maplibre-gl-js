import {afterEach, describe, test, expect, vi, beforeEach} from 'vitest';
import {Tile} from '../tile/tile.ts';
import {OverscaledTileID} from '../tile/tile_id.ts';
import {GeoJSONWorkerSource} from './geojson_worker_source.ts';
import {StyleLayerIndex} from '../style/style_layer_index.ts';
import {fakeServer} from 'nise';
import {GeoJSONSource, type GeoJSONSourceShouldReloadTileOptions, type GeoJSONSourceOptions} from './geojson_source.ts';
import {EXTENT} from '../data/extent.ts';
import {beforeMapTest, createMap, createPolarStereographicCrs, getWrapDispatcher, sleep, waitForEvent, waitForMetadataEvent} from '../util/test/util.ts';
import {AbortError} from '../util/abort_error.ts';
import {type ActorMessage, type ClusterIDAndSource, type GeoJSONWorkerSourceLoadDataResult, MessageType} from '../util/actor_messages.ts';
import {identityCrs, type CRS} from '../geo/projection/crs.ts';
import {addProjection, removeProjection} from '../geo/projection/projection_crud.ts';
import {MercatorProjection} from '../geo/projection/mercator_projection.ts';
import {getGlobalWorkerPool} from '../util/global_worker_pool.ts';

import type {RequestManager} from '../util/request_manager.ts';
import type {MapSourceDataEvent} from '../ui/events.ts';
import type {GeoJSONSourceDiff, UpdateableGeoJSON} from './geojson_source_diff.ts';
import type {LoadGeoJSONParameters} from './geojson_worker_source.ts';
import type {Map} from '../ui/map.ts';

const wrapDispatcher = getWrapDispatcher();

const mockDispatcher = wrapDispatcher({
    sendAsync() { return Promise.resolve({}); }
});

function createSource(opts?: Partial<GeoJSONSourceOptions>) {
    return new GeoJSONSource('id', {...opts, data: {}} as GeoJSONSourceOptions, wrapDispatcher({
        sendAsync(_message) {
            return new Promise((resolve) => {
                setTimeout(() => resolve({}), 0);
            });
        }
    }), undefined);
}

const hawkHill = {
    'type': 'FeatureCollection',
    'features': [{
        'type': 'Feature',
        'properties': {},
        'geometry': {
            'type': 'LineString',
            'coordinates': [
                [-122.48369693756104, 37.83381888486939],
                [-122.48348236083984, 37.83317489144141],
                [-122.48339653015138, 37.83270036637107],
                [-122.48356819152832, 37.832056363179625],
                [-122.48404026031496, 37.83114119107971],
                [-122.48404026031496, 37.83049717427869],
                [-122.48348236083984, 37.829920943955045],
                [-122.48356819152832, 37.82954808664175],
                [-122.48507022857666, 37.82944639795659],
                [-122.48610019683838, 37.82880236636284],
                [-122.48695850372314, 37.82931081282506],
                [-122.48700141906738, 37.83080223556934],
                [-122.48751640319824, 37.83168351665737],
                [-122.48803138732912, 37.832158048267786],
                [-122.48888969421387, 37.83297152392784],
                [-122.48987674713133, 37.83263257682617],
                [-122.49043464660643, 37.832937629287755],
                [-122.49125003814696, 37.832429207817725],
                [-122.49163627624512, 37.832564787218985],
                [-122.49223709106445, 37.83337825839438],
                [-122.49378204345702, 37.83368330777276]
            ]
        }
    }]
} as GeoJSON.GeoJSON;

describe('GeoJSONSource.constructor', () => {
    const mapStub = {
        _requestManager: {
            transformRequest: (url: string) => ({url})
        }
    } as any;
    test('warn if maxzoom <= clusterMaxZoom', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

        const source = new GeoJSONSource('id', {data: hawkHill, maxzoom: 4, clusterMaxZoom: 4} as GeoJSONSourceOptions, mockDispatcher, undefined);
        source.map = mapStub;
        source.load();

        expect(warn).toHaveBeenCalledWith('The maxzoom value "4" is expected to be greater than the clusterMaxZoom value "4".');

        warn.mockRestore();
    });
    test('warn if clusterMaxZoom non-integer', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

        const source = new GeoJSONSource('id', {data: hawkHill, maxzoom: 4, clusterMaxZoom: 3.5} as GeoJSONSourceOptions, mockDispatcher, undefined);
        source.map = mapStub;
        source.load();

        expect(warn).toHaveBeenCalledWith('Integer expected for option \'clusterMaxZoom\': provided value "3.5" rounded to "4"');

        warn.mockRestore();
    });
});

describe('GeoJSONSource.setData', () => {
    test('fires "data" event', async () => {
        const source = createSource();
        const loadPromise = source.once('data');
        source.load();
        await expect(loadPromise).resolves.toBeDefined();

        const setDataPromise = source.once('data');
        source.setData({} as GeoJSON.GeoJSON);
        await expect(setDataPromise).resolves.toBeDefined();
    });

    test('fires "dataloading" event', async () => {
        const source = createSource();
        const promise = source.once('dataloading');
        source.load();
        await expect(promise).resolves.toBeDefined();
    });

    test('fires "dataabort" event', async () => {
        const source = new GeoJSONSource('id', {data: {}} as any, wrapDispatcher({
            sendAsync(_message) {
                return new Promise((resolve) => {
                    setTimeout(() => resolve({abandoned: true} as GeoJSONWorkerSourceLoadDataResult), 0);
                });
            }
        }), undefined);
        const promise = source.once('dataabort');
        source.load();
        await expect(promise).resolves.toBeDefined();
    });

    test('respects collectResourceTiming parameter on source', async () => {
        const spy = vi.fn();
        const source = new GeoJSONSource('id', {collectResourceTiming: true} as any, wrapDispatcher({
            sendAsync(message: ActorMessage<MessageType>) {
                return new Promise((resolve, reject) => {
                    if (message.type === MessageType.loadData) {
                        setTimeout(() => resolve({} as any), 0);
                        spy(message);
                    } else {
                        reject(new Error(`MessageType.loadData is expected but got ${message.type}`));
                    }
                });
            }
        }), undefined);
        source.map = {
            _requestManager: {
                transformRequest: (url:string) => ({url})
            } as any as RequestManager
        } as any;
        source.setData('http://localhost/nonexistent');
        await sleep(0);
        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy.mock.calls[0][0].data.request.collectResourceTiming).toBeTruthy();
    });

    test('respects collectResourceTiming parameter on source (async transformRequest)', async () => {
        const spy = vi.fn();
        const timing = {name: 'http://localhost/nonexistent'} as PerformanceResourceTiming;
        const source = new GeoJSONSource('id', {collectResourceTiming: true} as any, wrapDispatcher({
            sendAsync(message: ActorMessage<MessageType>) {
                return new Promise((resolve) => {
                    if (message.type === MessageType.loadData) {
                        spy(message);
                        resolve({resourceTiming: {id: [timing]}} as any);
                    }
                });
            }
        }), undefined);
        source.map = {
            _requestManager: {
                transformRequest: async (url: string) => ({url})
            } as any as RequestManager
        } as any;
        const content = waitForEvent(source, 'data', (e: MapSourceDataEvent) => e.sourceDataType === 'content');
        await source.setData('http://localhost/nonexistent');
        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy.mock.calls[0][0].data.request.collectResourceTiming).toBeTruthy();
        expect((await content).resourceTiming).toEqual([timing]);
    });

    test('only marks source as loaded when there are no pending loads', async () => {
        const source = createSource();
        const setDataPromise = source.once('data');
        source.setData({} as GeoJSON.GeoJSON);
        source.setData({} as GeoJSON.GeoJSON);
        await setDataPromise;
        expect(source.loaded()).toBeFalsy();
        const setDataPromise2 = source.once('data');
        await setDataPromise2;
        expect(source.loaded()).toBeTruthy();
    });

    test('resolves the returned promise only after the queued update completes', async () => {
        const spy = vi.fn();
        const source = new GeoJSONSource('id', {data: {}} as any, wrapDispatcher({
            sendAsync(message) {
                return new Promise((resolve) => {
                    setTimeout(() => { spy(message); resolve({}); }, 0);
                });
            }
        }), undefined);

        const firstPromise = source.setData({} as GeoJSON.GeoJSON);
        const secondPromise = source.setData({} as GeoJSON.GeoJSON);

        await secondPromise;
        expect(spy).toHaveBeenCalledTimes(2);
        expect(source.loaded()).toBeTruthy();
        await firstPromise;
    });

    test('marks source as not loaded before firing "dataloading" event', async () => {
        const source = createSource();
        const setDataPromise = source.once('dataloading');
        source.setData({} as GeoJSON.GeoJSON);
        await setDataPromise;
        expect(source.loaded()).toBeFalsy();
    });

    test('marks source as loaded before firing "data" event', async () => {
        const source = createSource();
        const dataPromise = source.once('data');
        source.setData({} as GeoJSON.GeoJSON);
        await dataPromise;
        expect(source.loaded()).toBeTruthy();
    });

    test('marks source as loaded before firing "dataabort" event', async () => {
        const source = new GeoJSONSource('id', {} as any, wrapDispatcher({
            sendAsync(_message: ActorMessage<MessageType>) {
                return new Promise((resolve) => {
                    setTimeout(() => resolve({abandoned: true} as GeoJSONWorkerSourceLoadDataResult), 0);
                });
            }
        }), undefined);
        const promise = waitForEvent(source, 'dataabort', () => true);
        source.setData({} as GeoJSON.GeoJSON);
        await promise;
        expect(source.loaded()).toBeTruthy();
    });

    test('does not apply a diff sent before a setData call to the data that call set', async () => {
        const answers: Array<() => void> = [];
        const source = new GeoJSONSource('id', {data: {type: 'FeatureCollection', features: []}} as GeoJSONSourceOptions, wrapDispatcher({
            sendAsync() {
                return new Promise((resolve) => answers.push(() => resolve({})));
            }
        }), undefined);
        const errorSpy = vi.fn();
        source.on('error', errorSpy);

        source.load();
        await sleep(0);
        answers.shift()();
        await sleep(0);
        source.updateData({add: [{type: 'Feature', id: 1, properties: {}, geometry: {type: 'Point', coordinates: [0, 0]}}]});
        const done = source.setData(hawkHill);
        await sleep(0);
        answers.shift()();
        await sleep(0);
        answers.shift()();
        await done;

        expect(errorSpy).not.toHaveBeenCalled();
        await expect(source.getData()).resolves.toBe(hawkHill);
    });
});

describe('GeoJSONSource.loadTile', () => {
    const mapStub = {
        getPixelRatio() { return 1; },
        showCollisionBoxes: false,
        style: {projection: new MercatorProjection()}
    } as any;

    afterEach(() => {
        vi.restoreAllMocks();
    });

    test('swallows an AbortError from the worker request', async () => {
        const source = new GeoJSONSource('id', {data: {}} as GeoJSONSourceOptions, wrapDispatcher({
            sendAsync() {
                return Promise.reject(new AbortError());
            }
        }), undefined);
        source.map = mapStub;

        const tile = new Tile(new OverscaledTileID(0, 0, 0, 0, 0), source.tileSize);
        const loadVectorDataSpy = vi.spyOn(tile, 'loadVectorData');

        await expect(source.loadTile(tile)).resolves.toBeUndefined();
        expect(loadVectorDataSpy).not.toHaveBeenCalled();
        expect(tile.abortController).toBeUndefined();
    });

    test('swallows a worker error when the tile was aborted', async () => {
        const tile = new Tile(new OverscaledTileID(0, 0, 0, 0, 0), 512);
        const source = new GeoJSONSource('id', {data: {}} as GeoJSONSourceOptions, wrapDispatcher({
            sendAsync() {
                tile.aborted = true;
                return Promise.reject(new Error('worker error'));
            }
        }), undefined);
        source.map = mapStub;

        const loadVectorDataSpy = vi.spyOn(tile, 'loadVectorData');

        await expect(source.loadTile(tile)).resolves.toBeUndefined();
        expect(loadVectorDataSpy).not.toHaveBeenCalled();
        expect(tile.abortController).toBeUndefined();
    });

    test('rethrows a non-abort error from the worker request', async () => {
        const source = new GeoJSONSource('id', {data: {}} as GeoJSONSourceOptions, wrapDispatcher({
            sendAsync() {
                return Promise.reject(new Error('worker error'));
            }
        }), undefined);
        source.map = mapStub;

        const tile = new Tile(new OverscaledTileID(0, 0, 0, 0, 0), source.tileSize);
        const loadVectorDataSpy = vi.spyOn(tile, 'loadVectorData');

        await expect(source.loadTile(tile)).rejects.toThrow('worker error');
        expect(loadVectorDataSpy).not.toHaveBeenCalled();
        expect(tile.abortController).toBeUndefined();
    });

    test('reloads a tile that was loaded before', async () => {
        const spy = vi.fn();
        const source = new GeoJSONSource('id', {data: {}} as GeoJSONSourceOptions, wrapDispatcher({
            sendAsync(message: ActorMessage<MessageType>) {
                spy(message.type);
                return Promise.resolve({});
            }
        }), undefined);
        source.map = mapStub;

        const tile = new Tile(new OverscaledTileID(0, 0, 0, 0, 0), source.tileSize);
        vi.spyOn(tile, 'loadVectorData').mockImplementation(() => {});

        await source.loadTile(tile);
        await source.loadTile(tile);

        expect(spy.mock.calls).toEqual([[MessageType.loadTile], [MessageType.reloadTile]]);
    });

    test('is cancelled by abortTile while the worker is loading it', async () => {
        let signal: AbortSignal;
        const answers: Array<() => void> = [];
        const source = new GeoJSONSource('id', {data: {}} as GeoJSONSourceOptions, wrapDispatcher({
            sendAsync(_message, abortController: AbortController) {
                signal = abortController.signal;
                return new Promise((resolve) => answers.push(() => resolve({})));
            }
        }), undefined);
        source.map = mapStub;

        const tile = new Tile(new OverscaledTileID(0, 0, 0, 0, 0), source.tileSize);
        const loadVectorDataSpy = vi.spyOn(tile, 'loadVectorData');

        const loading = source.loadTile(tile);
        await sleep(0);
        await source.abortTile(tile);
        answers.shift()();

        expect(signal.aborted).toBe(true);
        expect(tile.aborted).toBe(true);
        await expect(loading).resolves.toBeUndefined();
        expect(loadVectorDataSpy).not.toHaveBeenCalled();
    });
});

describe('GeoJSONSource in a registered projection', () => {
    const planarCrs: CRS = {
        name: 'EPSG:test',
        projection: {forward: position => position, inverse: position => position},
        tileMatrixSet: {origin: [-1000, 1000], extentAtZoom0: 2000}
    };
    const polarCrs: CRS = {...createPolarStereographicCrs(), definition: 'PROJCS["test:polar"]'};

    afterEach(() => {
        removeProjection(planarCrs.name);
        removeProjection(polarCrs.name);
        vi.restoreAllMocks();
    });

    async function loadSourceInProjection(projectionName: string) {
        beforeMapTest();
        const map = createMap({style: {version: 8, sources: {}, layers: [], projection: {type: projectionName}}});
        await map.once('style.load');
        const sent: LoadGeoJSONParameters[] = [];
        const source = new GeoJSONSource('id', {data: {type: 'FeatureCollection', features: []}} as GeoJSONSourceOptions, wrapDispatcher({
            sendAsync(message: ActorMessage<any>) {
                sent.push(message.data);
                return Promise.resolve({});
            }
        }), undefined);
        source.map = map;
        source.load();
        return {source, sent};
    }

    test('sends the built-in identity projection to the worker without a definition', async () => {
        const {source, sent} = await loadSourceInProjection('identity');
        await waitForMetadataEvent(source);

        expect(sent[0].crs).toEqual({name: 'identity', definition: undefined, tileMatrixSet: identityCrs.tileMatrixSet});
    });

    test('sends a registered projection to the worker with its definition', async () => {
        const definition = {...planarCrs, definition: 'PROJCS["test"]'};
        addProjection(definition);
        const {source, sent} = await loadSourceInProjection(definition.name);
        await waitForMetadataEvent(source);

        expect(sent[0].crs).toEqual({name: 'EPSG:test', definition: 'PROJCS["test"]', tileMatrixSet: planarCrs.tileMatrixSet});
    });

    test('warns and sends no projection when a registered projection has no definition', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        addProjection(planarCrs);
        const {source, sent} = await loadSourceInProjection(planarCrs.name);
        await waitForMetadataEvent(source);

        expect(sent[0].crs).toBeUndefined();
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('the projection "EPSG:test" has no `definition`'));
    });

    test('asks to reload every tile after a diff, since the lng/lat box of tile 0/0/0 in a polar CRS leaves out the pole', async () => {
        addProjection(polarCrs);
        const {source} = await loadSourceInProjection(polarCrs.name);
        await waitForMetadataEvent(source);

        const content = waitForEvent(source, 'data', (e: MapSourceDataEvent) => e.sourceDataType === 'content');
        source.updateData({add: [{type: 'Feature', id: 0, properties: {}, geometry: {type: 'Point', coordinates: [0, 89]}}]});

        expect((await content).shouldReloadTileOptions).toBeUndefined();
    });
});

describe('GeoJSONSource.unloadTile', () => {
    test('unloads the tile and tells the worker to remove it', async () => {
        const spy = vi.fn();
        const source = new GeoJSONSource('id', {data: {}} as GeoJSONSourceOptions, wrapDispatcher({
            sendAsync(message: ActorMessage<MessageType>) {
                spy(message);
                return Promise.resolve({});
            }
        }), undefined);
        const tile = new Tile(new OverscaledTileID(0, 0, 0, 0, 0), source.tileSize);
        const unloadVectorDataSpy = vi.spyOn(tile, 'unloadVectorData');

        await source.unloadTile(tile);

        expect(unloadVectorDataSpy).toHaveBeenCalledTimes(1);
        expect(spy).toHaveBeenCalledWith({type: MessageType.removeTile, data: {uid: tile.uid, type: 'geojson', source: 'id'}});
    });
});

describe('GeoJSONSource.onRemove', () => {
    test('broadcasts "removeSource" event and drops the updates waiting to be sent', async () => {
        const spy = vi.fn();
        const source = new GeoJSONSource('id', {data: {}} as GeoJSONSourceOptions, wrapDispatcher({
            sendAsync(message: ActorMessage<MessageType>) {
                spy(message);
                return Promise.resolve({});
            }
        }), undefined);
        const loading = source.load();
        source.setData(hawkHill);
        source.onRemove();
        await loading;
        await sleep(0);
        expect(spy).toHaveBeenCalledTimes(2);
        expect(spy).toHaveBeenCalledWith({type: MessageType.removeSource, data: {type: 'geojson', source: 'id'}});
        expect(spy).not.toHaveBeenCalledWith(expect.objectContaining({data: expect.objectContaining({data: hawkHill})}));
    });
});

describe('GeoJSONSource.update', () => {
    test('sends initial loadData request to dispatcher', async () => {
        const spy = vi.fn();
        const mockDispatcher = wrapDispatcher({
            sendAsync(message: ActorMessage<MessageType>) {
                spy(message);
                return Promise.resolve({});
            }
        });

        new GeoJSONSource('id', {data: {}} as GeoJSONSourceOptions, mockDispatcher, undefined).load();
        await sleep(0);
        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy.mock.calls[0][0].type).toBe(MessageType.loadData);
    });

    test('forwards geojson-vt options with worker request', async () => {
        const spy = vi.fn();
        const mockDispatcher = wrapDispatcher({
            sendAsync(message: ActorMessage<any>) {
                spy(message);
                return Promise.resolve({});
            }
        });

        new GeoJSONSource('id', {
            data: {},
            maxzoom: 10,
            tolerance: 0.25,
            buffer: 16,
            generateId: true
        } as GeoJSONSourceOptions, mockDispatcher, undefined).load();
        await sleep(0);
        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy.mock.calls[0][0].type).toBe(MessageType.loadData);
        expect(spy.mock.calls[0][0].data.geojsonVtOptions).toEqual({
            extent: EXTENT,
            maxZoom: 10,
            tolerance: 4,
            buffer: 256,
            lineMetrics: false,
            generateId: true,
            promoteId: undefined,
            cluster: false,
            clusterOptions: {
                extent: 8192,
                generateId: true,
                log: false,
                maxZoom: 9,
                minPoints: 2,
                radius: 800,
            },
        });
    });

    test('forwards Supercluster options with worker request', async () => {
        const spy = vi.fn();
        const mockDispatcher = wrapDispatcher({
            sendAsync(message) {
                spy(message);
                return Promise.resolve({});
            }
        });

        const source = new GeoJSONSource('id', {
            data: {},
            cluster: true,
            clusterMaxZoom: 12,
            clusterRadius: 100,
            clusterMinPoints: 3,
            generateId: true
        } as GeoJSONSourceOptions, mockDispatcher, undefined);
        source.load();
        await sleep(0);
        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy.mock.calls[0][0].type).toBe(MessageType.loadData);
        expect(spy.mock.calls[0][0].data.geojsonVtOptions.clusterOptions).toEqual({
            maxZoom: 12,
            minPoints: 3,
            extent: EXTENT,
            radius: 100 * EXTENT / source.tileSize,
            log: false,
            generateId: true
        });
    });

    test('modifying cluster properties after adding a source', async () => {
        // test setCluster function on GeoJSONSource
        const spy = vi.fn();
        const mockDispatcher = wrapDispatcher({
            sendAsync(message) {
                spy(message);
                return Promise.resolve({});
            }
        });
        const source = new GeoJSONSource('id', {
            type: 'geojson',
            data: {} as GeoJSON.GeoJSON,
            cluster: false,
            clusterMaxZoom: 8,
            clusterRadius: 100,
            clusterMinPoints: 3,
            generateId: true
        }, mockDispatcher, undefined);

        // Wait for initial data to be loaded
        source.load();
        await waitForEvent(source, 'data', (e: MapSourceDataEvent) => e.sourceDataType === 'metadata');

        spy.mockClear();

        source.setClusterOptions({cluster: true, clusterRadius: 80, clusterMaxZoom: 16});
        await sleep(0);

        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy.mock.calls[0][0].type).toBe(MessageType.loadData);
        expect(spy.mock.calls[0][0].data.geojsonVtOptions.cluster).toBe(true);
        expect(spy.mock.calls[0][0].data.geojsonVtOptions.clusterOptions.radius).toBe(80 * EXTENT / source.tileSize);
        expect(spy.mock.calls[0][0].data.geojsonVtOptions.clusterOptions.maxZoom).toBe(16);
    });

    test('modifying cluster properties with pending data', async () => {
        const spy = vi.fn();
        const mockDispatcher = wrapDispatcher({
            sendAsync(message) {
                spy(structuredClone(message));
                return Promise.resolve({});
            }
        });
        const source = new GeoJSONSource('id', {
            type: 'geojson',
            data: {} as GeoJSON.GeoJSON,
            cluster: false,
            clusterMaxZoom: 8,
            clusterRadius: 100,
            clusterMinPoints: 3,
            generateId: true
        }, mockDispatcher, undefined);

        // Wait for initial data to be loaded
        source.load();
        await waitForEvent(source, 'data', (e: MapSourceDataEvent) => e.sourceDataType === 'metadata');

        spy.mockClear();

        // Initiate first data update
        const sourceData1 = {id: 'test-1', type: 'FeatureCollection', features: []} as GeoJSON.GeoJSON;
        source.setData(sourceData1);

        // Immediately modify data again, and update cluster options
        const sourceData2 = {id: 'test-2', type: 'FeatureCollection', features: []} as GeoJSON.GeoJSON;
        source.setData(sourceData2);
        const diff = {add: [{type: 'Feature', id: 1, properties: {}, geometry: {type: 'Point', coordinates: [0, 0]}}]} as GeoJSONSourceDiff;
        source.updateData(diff);
        await source.setClusterOptions({cluster: true, clusterRadius: 80, clusterMaxZoom: 16});

        expect(spy).toHaveBeenCalledTimes(3);
        expect(spy.mock.calls[0][0].type).toBe(MessageType.loadData);
        expect(spy.mock.calls[0][0].data.geojsonVtOptions.cluster).toBe(true);
        expect(spy.mock.calls[0][0].data.data).toEqual(sourceData1);
        expect(spy.mock.calls[0][0].data.dataDiff).toBeUndefined();
        expect(spy.mock.calls[1][0].data.geojsonVtOptions.cluster).toBe(true);
        expect(spy.mock.calls[1][0].data.geojsonVtOptions.clusterOptions.radius).toBe(80 * EXTENT / source.tileSize);
        expect(spy.mock.calls[1][0].data.geojsonVtOptions.clusterOptions.maxZoom).toBe(16);
        expect(spy.mock.calls[1][0].data.data).toEqual(sourceData2);
        expect(spy.mock.calls[1][0].data.dataDiff).toBeUndefined();
        expect(spy.mock.calls[2][0].data.dataDiff).toEqual(diff);
        expect(spy.mock.calls[2][0].data.updateCluster).toBeUndefined();
    });

    test('modifying cluster properties after sending a diff', async () => {
        const spy = vi.fn();
        const mockDispatcher = wrapDispatcher({
            sendAsync(message) {
                spy(structuredClone(message));
                return Promise.resolve({});
            }
        });
        const geoJsonData = {
            'type': 'FeatureCollection',
            'features': [
                {
                    'type': 'Feature',
                    'id': 1,
                    'properties': {},
                    'geometry': {
                        'type': 'Point',
                        'coordinates': [-122.48369693756104, 37.83381888486939]
                    }
                }
            ]
        } as GeoJSON.GeoJSON;

        const source = new GeoJSONSource('id', {
            type: 'geojson',
            data: geoJsonData,
            cluster: false,
            clusterMaxZoom: 8,
            clusterRadius: 100,
            clusterMinPoints: 3,
            generateId: true
        }, mockDispatcher, undefined);

        // Wait for initial data to be loaded
        source.load();
        await waitForEvent(source, 'data', (e: MapSourceDataEvent) => e.sourceDataType === 'metadata');

        spy.mockReset();

        const diff = {remove: [1]};
        source.updateData(diff);
        await sleep(0);
        source.setClusterOptions({cluster: true, clusterRadius: 80, clusterMaxZoom: 16});

        await sleep(0);

        expect(spy).toHaveBeenCalledTimes(2);
        expect(spy.mock.calls[0][0].data.geojsonVtOptions.cluster).toBe(false);
        expect(spy.mock.calls[0][0].data.dataDiff).toEqual(diff);
        expect(spy.mock.calls[1][0].data.geojsonVtOptions.cluster).toBe(true);
        expect(spy.mock.calls[1][0].data.data).toBeUndefined();
        expect(spy.mock.calls[1][0].data.dataDiff).toBeUndefined();
    });

    test('modifying cluster properties and sending diffs alternately with pending data', async () => {
        const spy = vi.fn();
        const answers: Array<() => void> = [];
        const mockDispatcher = wrapDispatcher({
            sendAsync(message) {
                spy(structuredClone(message));
                return new Promise((resolve) => answers.push(() => resolve({})));
            }
        });
        const source = new GeoJSONSource('id', {
            type: 'geojson',
            data: {type: 'FeatureCollection', features: []},
            cluster: true
        }, mockDispatcher, undefined);

        source.load();
        await sleep(0);
        for (let id = 0; id < 3; id++) {
            source.updateData({add: [{type: 'Feature', id, properties: {}, geometry: {type: 'Point', coordinates: [0, 0]}}]});
            source.setClusterOptions({cluster: false, clusterRadius: 10 + id});
        }
        answers.shift()();
        await sleep(0);
        const content = waitForEvent(source, 'data', (e: MapSourceDataEvent) => e.sourceDataType === 'content');
        answers.shift()();

        expect((await content).shouldReloadTileOptions).toBeUndefined();
        expect(source.loaded()).toBe(true);
        expect(spy).toHaveBeenCalledTimes(2);
        expect(spy.mock.calls[1][0].data.dataDiff.add).toHaveLength(3);
        expect(spy.mock.calls[1][0].data.updateCluster).toBe(true);
        expect(spy.mock.calls[1][0].data.geojsonVtOptions.cluster).toBe(false);
        expect(spy.mock.calls[1][0].data.geojsonVtOptions.clusterOptions.radius).toBe(12 * EXTENT / source.tileSize);
        expect(((await source.getData()) as GeoJSON.FeatureCollection).features).toHaveLength(3);
    });

    test('forwards Supercluster options with worker request, ignore max zoom of source', async () => {
        const spy = vi.fn();
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const mockDispatcher = wrapDispatcher({
            sendAsync(message) {
                spy(message);
                return Promise.resolve({});
            }
        });

        const source = new GeoJSONSource('id', {
            data: {},
            maxzoom: 10,
            cluster: true,
            clusterMaxZoom: 12,
            clusterRadius: 100,
            clusterMinPoints: 3,
            generateId: true
        } as GeoJSONSourceOptions, mockDispatcher, undefined);
        source.load();
        await sleep(0);
        expect(spy).toHaveBeenCalled();
        expect(spy.mock.calls[0][0].type).toBe(MessageType.loadData);
        expect(spy.mock.calls[0][0].data.geojsonVtOptions.clusterOptions).toEqual({
            maxZoom: 12,
            minPoints: 3,
            extent: EXTENT,
            radius: 100 * EXTENT / source.tileSize,
            log: false,
            generateId: true
        });
    });

    test('transforms url before making request', () => {
        const mapStub = {
            _requestManager: {
                transformRequest: (url: string) => ({url})
            }
        } as any;
        const transformSpy = vi.spyOn(mapStub._requestManager, 'transformRequest');
        const source = new GeoJSONSource('id', {data: 'https://example.com/data.geojson'} as GeoJSONSourceOptions, mockDispatcher, undefined);
        source.onAdd(mapStub);
        expect(transformSpy).toHaveBeenCalledTimes(1);
        expect(transformSpy.mock.calls[0][0]).toBe('https://example.com/data.geojson');
    });

    test('updates _data.geojson when worker returns data from URL load', async () => {
        const source = new GeoJSONSource('id', {data: 'https://example.com/data.geojson'} as GeoJSONSourceOptions, wrapDispatcher({
            sendAsync() { return Promise.resolve({data: hawkHill}); }
        }), undefined);
        source.map = {_requestManager: {transformRequest: (url: string) => ({url})}} as any;

        const promise = waitForEvent(source, 'data', (e: MapSourceDataEvent) => e.sourceDataType === 'metadata');
        source.load();
        await promise;

        expect(source.serialize()).toStrictEqual({type: 'geojson', data: hawkHill});
    });

    test('can asynchronously transform request', async () => {
        const spy = vi.fn();
        const source = new GeoJSONSource('id', {data: 'https://example.com/data.geojson'} as GeoJSONSourceOptions, wrapDispatcher({
            sendAsync(message) {
                spy(message);
                return Promise.resolve({});
            }
        }), undefined);
        source.map = {
            _requestManager: {
                transformRequest: async (url) => ({
                    url,
                    headers: {Authorization: 'Bearer token'}
                })
            }
        } as any;
        await source.load();
        expect(spy).toHaveBeenCalled();
        expect(spy.mock.calls[0][0].data.request).toEqual({
            url: 'https://example.com/data.geojson',
            headers: {Authorization: 'Bearer token'}
        });
    });

    test('fires event when metadata loads', async () =>  {
        const mockDispatcher = wrapDispatcher({
            sendAsync(_message: ActorMessage<MessageType>) {
                return new Promise((resolve) => {
                    setTimeout(() => resolve({}), 0);
                });
            }
        });

        const source = new GeoJSONSource('id', {data: {}} as GeoJSONSourceOptions, mockDispatcher, undefined);

        const promise = waitForEvent(source, 'data', (e: MapSourceDataEvent) => e.sourceDataType === 'metadata');

        source.load();

        await expect(promise).resolves.toBeDefined();
    });

    test('fires metadata data event even when initial request is aborted', async () => {
        let requestCount = 0;
        const mockDispatcher = wrapDispatcher({
            sendAsync(_message) {
                return new Promise((resolve) => {
                    setTimeout(() => resolve({abandoned: requestCount++ === 0} as GeoJSONWorkerSourceLoadDataResult));
                });
            }
        });

        const source = new GeoJSONSource('id', {data: {}} as GeoJSONSourceOptions, mockDispatcher, undefined);

        const promise = waitForEvent(source, 'data', (e: MapSourceDataEvent) => e.sourceDataType === 'metadata');

        source.load();
        source.setData({} as GeoJSON.GeoJSON);

        await expect(promise).resolves.toBeDefined();
    });

    test('fires "error", or "dataabort" once the source is removed', async () => {
        const mockDispatcher = wrapDispatcher({
            sendAsync(message: ActorMessage<MessageType>) {
                return message.type === MessageType.loadData ? Promise.reject('error') : Promise.resolve({});
            }
        });

        const source = new GeoJSONSource('id', {data: {}} as GeoJSONSourceOptions, mockDispatcher, undefined);
        const errorSpy = vi.fn();
        source.on('error', errorSpy);

        const promise = waitForEvent(source, 'error', () => true);

        source.load();

        const err = await promise;
        expect(err.error).toBeInstanceOf(Error);
        expect(err.error.message).toBe('error');

        const abort = source.once('dataabort');
        source.setData({} as GeoJSON.GeoJSON);
        source.onRemove();
        await expect(abort).resolves.toBeDefined();
        expect(errorSpy).toHaveBeenCalledTimes(1);
    });

    test('sends loadData request to dispatcher after data update', async () => {
        const spy = vi.fn();
        const mockDispatcher = wrapDispatcher({
            sendAsync(message) {
                if (message.type === MessageType.loadData) {
                    spy();
                }
                return new Promise((resolve) => setTimeout(() => resolve(message.type === MessageType.loadData ? {} : null), 0));
            }
        });

        const source = new GeoJSONSource('id', {data: {}} as GeoJSONSourceOptions, mockDispatcher, undefined);
        source.map = {
            getPixelRatio() { return 1; },
            getGlobalState: () => ({}),
            style: {projection: new MercatorProjection()}
        } as any;

        source.on('data', (e) => {
            if (e.sourceDataType === 'metadata') {
                source.setData({} as GeoJSON.GeoJSON);
                source.loadTile(new Tile(new OverscaledTileID(0, 0, 0, 0, 0), source.tileSize));
            }
        });

        source.load();

        await sleep(100);
        expect(spy.mock.calls.length).toBeGreaterThan(2);
    });
});

describe('GeoJSONSource.getData', () => {
    const mapStub = {
        _requestManager: {
            transformRequest: (url: string) => ({url})
        }
    } as any;
    test('reads and updates URL data retained in the worker', async () => {
        const server = fakeServer.create();
        const previousFetch = global.fetch;
        global.fetch = null;
        try {
            server.respondWith(request => request.respond(200, {'Content-Type': 'application/json'}, JSON.stringify({
                type: 'FeatureCollection', features: [{type: 'Feature', id: 1, properties: {}, geometry: {type: 'Point', coordinates: [0, 0]}}]
            })));
            const worker = new GeoJSONWorkerSource({sendAsync: vi.fn()}, new StyleLayerIndex(), []);
            const source = new GeoJSONSource('id', {data: 'http://localhost/data', keepGeoJSONUrlDataInWorker: true} as GeoJSONSourceOptions, wrapDispatcher({
                sendAsync(message) {
                    if (message.type === MessageType.loadData) return worker.loadData(message.data as LoadGeoJSONParameters);
                    return Promise.resolve(worker.getData());
                }
            }), undefined);
            source.map = mapStub;
            const loading = source.load();
            const initialData = source.getData();
            await sleep(0);
            server.respond();
            await loading;
            await expect(initialData).resolves.toEqual({type: 'FeatureCollection', features: [{type: 'Feature', id: 1, properties: {}, geometry: {type: 'Point', coordinates: [0, 0]}}]});
            expect(source.serialize()).toEqual({type: 'geojson', data: 'http://localhost/data'});
            const contentEvents: MapSourceDataEvent[] = [];
            source.on('data', event => { if (event.sourceDataType === 'content') contentEvents.push(event); });
            await source.updateData({update: [{id: 1, newGeometry: {type: 'Point', coordinates: [2, 3]}}]});
            await expect(source.getData()).resolves.toEqual({type: 'FeatureCollection', features: [{type: 'Feature', id: 1, properties: {}, geometry: {type: 'Point', coordinates: [2, 3]}}]});
            expect((await source.getBounds()).toArray()).toEqual([[2, 3], [2, 3]]);
            expect(contentEvents.at(-1).shouldReloadTileOptions).toBeUndefined();
            await source.setData({type: 'Point', coordinates: [4, 5]});
            await expect(source.getData()).resolves.toEqual({type: 'Point', coordinates: [4, 5]});
        } finally {
            global.fetch = previousFetch;
            server.restore();
        }
    });

    test('a map retains URL data in the worker when the map option is enabled', async () => {
        beforeMapTest();
        const previousFetch = global.fetch;
        global.fetch = null;
        const server = fakeServer.create({autoRespond: true});
        server.respondWith(request => request.respond(200, {'Content-Type': 'application/json'}, JSON.stringify({type: 'Point', coordinates: [2, 3]})));
        const map = createMap({keepGeoJSONUrlDataInWorker: true});
        try {
            await map.once('style.load');
            const specification = Object.freeze({type: 'geojson' as const, data: 'http://localhost/data'});
            map.addSource('points', specification);
            const source = map.getSource<GeoJSONSource>('points');
            await expect(source.getData()).resolves.toEqual({type: 'Point', coordinates: [2, 3]});
            expect((map.getStyle().sources.points as GeoJSONSourceOptions).data).toBe('http://localhost/data');
        } finally {
            map.remove();
            server.restore();
            global.fetch = previousFetch;
        }
    });

    test('preserves updates to URL data when workers restart', async () => {
        beforeMapTest();
        const previousFetch = global.fetch;
        global.fetch = null;
        const server = fakeServer.create({autoRespond: true});
        const respond = vi.fn(request => request.respond(200, {'Content-Type': 'application/json'}, JSON.stringify({type: 'FeatureCollection', features: [{type: 'Feature', id: 0, properties: {name: 'original'}, geometry: {type: 'Point', coordinates: [0, 0]}}]})));
        server.respondWith(respond);
        const map = createMap({keepGeoJSONUrlDataInWorker: true});
        try {
            await map.once('style.load');
            map.addSource('points', {type: 'geojson', data: 'http://localhost/data'});
            const source = map.getSource<GeoJSONSource>('points');
            await source.getData();
            const added: GeoJSON.Feature<GeoJSON.Point> = {type: 'Feature', id: 1, properties: {}, geometry: {type: 'Point', coordinates: [2, 3]}};
            vi.stubGlobal('structuredClone', undefined);
            await source.updateData({add: [added]});
            vi.unstubAllGlobals();
            added.geometry.coordinates = [90, 90];
            const styleLoaded = map.once('style.load');
            await getGlobalWorkerPool().restart();
            await styleLoaded;
            const recovered = map.getSource<GeoJSONSource>('points');
            await recovered.updateData({add: [{type: 'Feature', id: 2, properties: {}, geometry: {type: 'Point', coordinates: [4, 5]}}]});
            await expect(recovered.getData()).resolves.toEqual({type: 'FeatureCollection', features: [
                {type: 'Feature', id: 0, properties: {name: 'original'}, geometry: {type: 'Point', coordinates: [0, 0]}},
                {type: 'Feature', id: 1, properties: {}, geometry: {type: 'Point', coordinates: [2, 3]}},
                {type: 'Feature', id: 2, properties: {}, geometry: {type: 'Point', coordinates: [4, 5]}}
            ]});
            expect(respond).toHaveBeenCalledTimes(1);
            const secondStyleLoad = map.once('style.load');
            await getGlobalWorkerPool().restart();
            await secondStyleLoad;
            await expect(map.getSource<GeoJSONSource>('points').getData()).resolves.toEqual({type: 'FeatureCollection', features: [
                {type: 'Feature', id: 0, properties: {name: 'original'}, geometry: {type: 'Point', coordinates: [0, 0]}},
                {type: 'Feature', id: 1, properties: {}, geometry: {type: 'Point', coordinates: [2, 3]}},
                {type: 'Feature', id: 2, properties: {}, geometry: {type: 'Point', coordinates: [4, 5]}}
            ]});
            expect(respond).toHaveBeenCalledTimes(1);
            await map.getSource<GeoJSONSource>('points').setData({type: 'Point', coordinates: [9, 10]});
            const thirdStyleLoad = map.once('style.load');
            await getGlobalWorkerPool().restart();
            await thirdStyleLoad;
            await expect(map.getSource<GeoJSONSource>('points').getData()).resolves.toEqual({type: 'Point', coordinates: [9, 10]});
            expect(respond).toHaveBeenCalledTimes(1);
        } finally {
            vi.unstubAllGlobals();
            map.remove();
            server.restore();
            global.fetch = previousFetch;
        }
    });

    test('preserves updates to URL data after graphics context recovery', async () => {
        beforeMapTest();
        const previousFetch = global.fetch;
        global.fetch = null;
        const server = fakeServer.create({autoRespond: true});
        const respond = vi.fn(request => request.respond(200, {'Content-Type': 'application/json'}, JSON.stringify({type: 'FeatureCollection', features: []})));
        server.respondWith(respond);
        const map = createMap({keepGeoJSONUrlDataInWorker: true});
        try {
            await map.once('style.load');
            map.addSource('points', {type: 'geojson', data: 'http://localhost/data'});
            const source = map.getSource<GeoJSONSource>('points');
            await source.getData();
            await source.updateData({add: [{type: 'Feature', id: 1, properties: {}, geometry: {type: 'Point', coordinates: [2, 3]}}]});
            const canvas = map.getCanvas();
            canvas.dispatchEvent(new Event('webglcontextlost'));
            const styleLoaded = map.once('style.load');
            canvas.dispatchEvent(new Event('webglcontextrestored'));
            canvas.dispatchEvent(new Event('webglcontextlost'));
            canvas.dispatchEvent(new Event('webglcontextrestored'));
            await styleLoaded;
            await expect(map.getSource<GeoJSONSource>('points').getData()).resolves.toEqual({type: 'FeatureCollection', features: [{type: 'Feature', id: 1, properties: {}, geometry: {type: 'Point', coordinates: [2, 3]}}]});
            expect(respond).toHaveBeenCalledTimes(1);
            expect((map.getStyle().sources.points as GeoJSONSourceOptions).data).toBe('http://localhost/data');
        } finally {
            map.remove();
            server.restore();
            global.fetch = previousFetch;
        }
    });

    test('does not restore old URL data after a new style is set during context loss', async () => {
        beforeMapTest();
        const previousFetch = global.fetch;
        global.fetch = null;
        const server = fakeServer.create({autoRespond: true});
        server.respondWith(request => request.respond(200, {'Content-Type': 'application/json'}, JSON.stringify({type: 'FeatureCollection', features: []})));
        const map = createMap({keepGeoJSONUrlDataInWorker: true});
        try {
            await map.once('style.load');
            map.addSource('points', {type: 'geojson', data: 'http://localhost/data'});
            const source = map.getSource<GeoJSONSource>('points');
            await source.getData();
            await source.updateData({add: [{type: 'Feature', id: 1, properties: {}, geometry: {type: 'Point', coordinates: [2, 3]}}]});
            const canvas = map.getCanvas();
            canvas.dispatchEvent(new Event('webglcontextlost'));
            map.setStyle({version: 8, sources: {points: {type: 'geojson', data: 'http://localhost/data'}}, layers: []});
            await map.once('style.load');
            const loaded = map.once('style.load');
            canvas.dispatchEvent(new Event('webglcontextrestored'));
            await loaded;
            await expect(map.getSource<GeoJSONSource>('points').getData()).resolves.toEqual({type: 'FeatureCollection', features: []});
        } finally {
            map.remove();
            server.restore();
            global.fetch = previousFetch;
        }
    });

    test('gets the data when passed as a geojson object', async () => {
        const source = new GeoJSONSource('id', {data: hawkHill} as GeoJSONSourceOptions, mockDispatcher, undefined);
        source.map = mapStub;
        await expect(source.getData()).resolves.toStrictEqual(hawkHill);
    });

    test('waits for the data of the latest URL to load when source has a URL', async () => {
        const answers: Array<(result: GeoJSONWorkerSourceLoadDataResult) => void> = [];
        const source = new GeoJSONSource('id', {data: 'https://example.com/first.geojson'} as GeoJSONSourceOptions, wrapDispatcher({
            sendAsync() {
                return new Promise((resolve) => answers.push(resolve));
            }
        }), undefined);
        source.map = mapStub;

        source.load();
        await sleep(0);
        source.setData('https://example.com/second.geojson');
        const data = source.getData();
        answers.shift()({data: {type: 'FeatureCollection', features: []}});
        await sleep(0);
        answers.shift()({data: hawkHill});

        await expect(data).resolves.toBe(hawkHill);
    });

    test('returns added features from getData when updateData is called immediately after initialization', async () => {
        const source = new GeoJSONSource('id', {data: {type: 'FeatureCollection', features: []}} as GeoJSONSourceOptions, mockDispatcher, undefined);
        source.load();

        const diff: GeoJSONSourceDiff = {
            add: [
                {type: 'Feature', id: 0, properties: {}, geometry: {type: 'Point', coordinates: [0, 0]}},
                {type: 'Feature', id: 1, properties: {}, geometry: {type: 'Point', coordinates: [1, 1]}},
            ]
        };
        await source.updateData(diff);
        const data = await source.getData();
        expect(data).toStrictEqual({
            type: 'FeatureCollection',
            features: [
                {type: 'Feature', id: 0, properties: {}, geometry: {type: 'Point', coordinates: [0, 0]}},
                {type: 'Feature', id: 1, properties: {}, geometry: {type: 'Point', coordinates: [1, 1]}},
            ]
        });
    });

    test('waits for data to load when source is updateable after update data', async () => {
        const initialData: GeoJSON.FeatureCollection = {
            type: 'FeatureCollection',
            features: [
                {type: 'Feature', id: 0, properties: {}, geometry: {type: 'Point', coordinates: [0, 0]}},
            ]
        };

        const source = new GeoJSONSource('id', {data: initialData} as GeoJSONSourceOptions, mockDispatcher, undefined);
        source.load();
        await waitForEvent(source, 'data', (e: MapSourceDataEvent) => e.sourceDataType === 'metadata');

        const diff: GeoJSONSourceDiff = {
            update: [{id: 0, newGeometry: {type: 'Point', coordinates: [0, 1]}}]
        };
        await source.updateData(diff);
        const data = await source.getData();
        expect(data).toStrictEqual({
            type: 'FeatureCollection',
            features: [
                {type: 'Feature', id: 0, properties: {}, geometry: {type: 'Point', coordinates: [0, 1]}},
            ]
        });
    });
});

describe('GeoJSONSource.updateData', () => {
    test('queues a second call to updateData', async () => {
        const spy = vi.fn();
        const mockDispatcher = wrapDispatcher({
            sendAsync(message) {
                spy(message);
                return new Promise((resolve) => {
                    setTimeout(() => resolve({}), 0);
                });
            }
        });

        const source = new GeoJSONSource('id', {data: {}} as GeoJSONSourceOptions, mockDispatcher, undefined);

        // Wait for initial data to be loaded
        source.load();
        await waitForEvent(source, 'data', (e: MapSourceDataEvent) => e.sourceDataType === 'metadata');

        spy.mockClear();

        // Call updateData multiple times while the worker is still processing the initial data
        const update1 = {
            remove: ['1'],
            add: [{id: '2', type: 'Feature', properties: {}, geometry: {type: 'LineString', coordinates: []}}],
            update: [{id: '3', addOrUpdateProperties: [], newGeometry: {type: 'LineString', coordinates: []}}]
        } satisfies GeoJSONSourceDiff;
        const update2 = {
            remove: ['4'],
            add: [{id: '5', type: 'Feature', properties: {}, geometry: {type: 'LineString', coordinates: []}}],
            update: [{id: '6', addOrUpdateProperties: [], newGeometry: {type: 'LineString', coordinates: []}}]
        } satisfies GeoJSONSourceDiff;
        await source.updateData(update1);
        await source.updateData(update2);

        expect(spy).toHaveBeenCalledTimes(2);
        expect(spy.mock.calls[0][0].data.dataDiff).toEqual(update1);
        expect(spy.mock.calls[1][0].data.dataDiff).toEqual(update2);
    });

    test('combines multiple diffs when data is loading', async () => {
        const spy = vi.fn();
        const mockDispatcher = wrapDispatcher({
            sendAsync(message) {
                spy(message);
                return new Promise((resolve) => {
                    setTimeout(() => resolve({}), 0);
                });
            }
        });

        const source = new GeoJSONSource('id', {data: {}} as GeoJSONSourceOptions, mockDispatcher, undefined);

        // Perform an initial setData
        const data1 = {type: 'FeatureCollection', features: []} satisfies GeoJSON.GeoJSON;
        source.setData(data1);

        // Call updateData multiple times while the worker is still processing the initial data
        const update1 = {
            remove: ['1'],
            add: [{id: '2', type: 'Feature', properties: {}, geometry: {type: 'LineString', coordinates: []}}],
            update: [{id: '3', addOrUpdateProperties: [], newGeometry: {type: 'LineString', coordinates: []}}]
        } satisfies GeoJSONSourceDiff;
        const update2 = {
            remove: ['4'],
            add: [{id: '5', type: 'Feature', properties: {}, geometry: {type: 'LineString', coordinates: []}}],
            update: [{id: '3', addOrUpdateProperties: [], newGeometry: {type: 'Point', coordinates: []}}, {id: '6', addOrUpdateProperties: [], newGeometry: {type: 'LineString', coordinates: []}}]
        } satisfies GeoJSONSourceDiff;
        source.updateData(update1);
        source.updateData(update2);

        // Wait for the setData and updateData calls to be performed
        await waitForEvent(source, 'data', (e: MapSourceDataEvent) => e.sourceDataType === 'metadata');
        await waitForEvent(source, 'data', (e: MapSourceDataEvent) => e.sourceDataType === 'metadata');

        expect(spy).toHaveBeenCalledTimes(2);
        expect(spy.mock.calls[0][0].data.data).toEqual(data1);
        expect(spy.mock.calls[1][0].data.dataDiff).toEqual({
            remove: ['1', '4'],
            add: [{id: '2', type: 'Feature', properties: {}, geometry: {type: 'LineString', coordinates: []}}, {id: '5', type: 'Feature', properties: {}, geometry: {type: 'LineString', coordinates: []}}],
            update: [{id: '3', addOrUpdateProperties: [], newGeometry: {type: 'Point', coordinates: []}}, {id: '6', addOrUpdateProperties: [], newGeometry: {type: 'LineString', coordinates: []}}]
        });
    });

    test('merges diffs of a promoteId source by the promoted id when data is loading', async () => {
        const source = createSource({promoteId: 'id'});
        const spy = vi.spyOn(await source.actorPromise, 'sendAsync');

        source.setData({type: 'FeatureCollection', features: []});
        source.updateData({add: [
            {type: 'Feature', properties: {id: 'a'}, geometry: {type: 'LineString', coordinates: []}},
            {type: 'Feature', properties: {id: 'b'}, geometry: {type: 'LineString', coordinates: []}}
        ]});
        source.updateData({remove: ['b']});
        await waitForMetadataEvent(source);
        await waitForMetadataEvent(source);

        expect((spy.mock.calls[1][0].data as LoadGeoJSONParameters).dataDiff).toEqual({
            remove: ['b'],
            add: [{type: 'Feature', properties: {id: 'a'}, geometry: {type: 'LineString', coordinates: []}}],
            update: []
        });
    });

    test('is overwritten by a subsequent call to setData when data is loading', async () => {
        const spy = vi.fn();
        const mockDispatcher = wrapDispatcher({
            sendAsync(message) {
                spy(message);
                return new Promise((resolve) => {
                    setTimeout(() => resolve({}), 0);
                });
            }
        });

        const source = new GeoJSONSource('id', {data: {}} as GeoJSONSourceOptions, mockDispatcher, undefined);

        // Perform an initial setData
        const data1 = {type: 'FeatureCollection', features: []} satisfies GeoJSON.GeoJSON;
        source.setData(data1);

        // Queue an updateData
        const update1 = {
            remove: ['1'],
            add: [{id: '2', type: 'Feature', properties: {}, geometry: {type: 'LineString', coordinates: []}}],
            update: [{id: '3', addOrUpdateProperties: [], newGeometry: {type: 'LineString', coordinates: []}}]
        } satisfies GeoJSONSourceDiff;
        source.updateData(update1);

        // Call setData while the worker is still processing the initial data
        const data2 = {type: 'FeatureCollection', features: [{id: '1', type: 'Feature', properties: {}, geometry: {type: 'LineString', coordinates: []}}]} satisfies GeoJSON.GeoJSON;
        source.setData(data2);

        // Wait for both setData calls to be performed
        await waitForEvent(source, 'data', (e: MapSourceDataEvent) => e.sourceDataType === 'metadata');
        await waitForEvent(source, 'data', (e: MapSourceDataEvent) => e.sourceDataType === 'metadata');

        expect(spy).toHaveBeenCalledTimes(2);
        expect(spy.mock.calls[0][0].data.data).toEqual(data1);
        expect(spy.mock.calls[1][0].data.data).toEqual(data2);
    });

    test('is queued after setData when data is loading', async () => {
        const spy = vi.fn();
        const mockDispatcher = wrapDispatcher({
            sendAsync(message) {
                spy(message);
                return new Promise((resolve) => {
                    setTimeout(() => resolve({}), 0);
                });
            }
        });

        const source = new GeoJSONSource('id', {data: {}} as GeoJSONSourceOptions, mockDispatcher, undefined);

        // Perform an initial setData
        const data1 = {type: 'FeatureCollection', features: []} satisfies GeoJSON.GeoJSON;
        source.setData(data1);

        // Queue a setData
        const data2: UpdateableGeoJSON = {type: 'FeatureCollection', features: [{id: '1', type: 'Feature', properties: {}, geometry: {type: 'LineString', coordinates: []}}]};
        source.setData(data2);

        // Queue an updateData
        const update1 = {
            remove: ['1'],
            add: [{id: '2', type: 'Feature', properties: {}, geometry: {type: 'LineString', coordinates: []}}],
            update: [{id: '3', addOrUpdateProperties: [], newGeometry: {type: 'LineString', coordinates: []}}]
        } satisfies GeoJSONSourceDiff;
        source.updateData(update1);

        // Wait for the calls to be performed
        await waitForEvent(source, 'data', (e: MapSourceDataEvent) => e.sourceDataType === 'metadata');
        await waitForEvent(source, 'data', (e: MapSourceDataEvent) => e.sourceDataType === 'metadata');
        await waitForEvent(source, 'data', (e: MapSourceDataEvent) => e.sourceDataType === 'metadata');

        expect(spy).toHaveBeenCalledTimes(3);
        expect(spy.mock.calls[0][0].data.data).toEqual(data1);
        expect(spy.mock.calls[1][0].data.data).toEqual(data2);
        expect(spy.mock.calls[2][0].data.dataDiff).toEqual(update1);
    });

    test('throws error when updating data that is not compatible with updateData', async () => {
        const initialData: GeoJSON.FeatureCollection = {
            type: 'FeatureCollection',
            features: [
                {type: 'Feature', properties: {}, geometry: {type: 'Point', coordinates: [0, 0]}},
            ]
        };

        const source = new GeoJSONSource('id', {data: initialData} as GeoJSONSourceOptions, mockDispatcher, undefined);
        source.load();
        await waitForEvent(source, 'data', (e: MapSourceDataEvent) => e.sourceDataType === 'metadata');

        const errorPromise = waitForEvent(source, 'error', () => true);
        source.updateData({add: [{type: 'Feature', id: 1, properties: {}, geometry: {type: 'Point', coordinates: [1, 1]}}]});
        const error = await errorPromise;
        expect(error.error.message).toBe('GeoJSONSource "id": GeoJSON data is not compatible with updateData');
    });

    test('asks to reload every tile after a diff to a URL source it has no copy of', async () => {
        const source = new GeoJSONSource('id', {data: 'http://localhost/data.geojson'} as GeoJSONSourceOptions, wrapDispatcher({
            sendAsync() { return Promise.resolve({}); }
        }), undefined);
        source.map = {_requestManager: {transformRequest: (url: string) => ({url})}} as any;
        await source.load();

        const promise = waitForEvent(source, 'data', (e: MapSourceDataEvent) => e.sourceDataType === 'content');
        source.updateData({add: [{type: 'Feature', id: 1, properties: {}, geometry: {type: 'Point', coordinates: [1, 1]}}]});

        expect((await promise).shouldReloadTileOptions).toBeUndefined();
    });
});

describe('GeoJSONSource.getBounds', () => {
    const mapStub = {
        _requestManager: {
            transformRequest: (url: string) => ({url})
        }
    } as any;

    test('get bounds returns result from getGeoJSONBounds util', async () => {
        const source = new GeoJSONSource('id', {
            data: {
                type: 'LineString',
                coordinates: [
                    [1.1, 1.2],
                    [1.3, 1.4]
                ]
            }
        } as GeoJSONSourceOptions, mockDispatcher, undefined);
        source.map = mapStub;
        const bounds = await source.getBounds();
        expect(bounds.getNorthEast().lat).toBe(1.4);
        expect(bounds.getNorthEast().lng).toBe(1.3);
        expect(bounds.getSouthWest().lat).toBe(1.2);
        expect(bounds.getSouthWest().lng).toBe(1.1);
    });

    test('get bounds returns result with elevation', async () => {
        const source = new GeoJSONSource('id', {
            data: {
                type: 'LineString',
                coordinates: [
                    [1.1, 1.2, 3250],
                    [1.3, 1.4, 3251]
                ]
            }
        } as GeoJSONSourceOptions, mockDispatcher, undefined);
        source.map = mapStub;
        const bounds = await source.getBounds();
        expect(bounds.getNorthEast().lat).toBe(1.4);
        expect(bounds.getNorthEast().lng).toBe(1.3);
        expect(bounds.getSouthWest().lat).toBe(1.2);
        expect(bounds.getSouthWest().lng).toBe(1.1);
    });
});

describe('GeoJSONSource.serialize', () => {
    const mapStub = {
        _requestManager: {
            transformRequest: (url: string) => ({url})
        }
    } as any;
    test('serialize source with inline data', () => {
        const source = new GeoJSONSource('id', {data: hawkHill} as GeoJSONSourceOptions, mockDispatcher, undefined);
        source.map = mapStub;
        source.load();
        expect(source.serialize()).toEqual({
            type: 'geojson',
            data: hawkHill
        });
    });

    test('serialize source with url', () => {
        const source = new GeoJSONSource('id', {data: 'local://data.json'} as GeoJSONSourceOptions, mockDispatcher, undefined);
        source.map = mapStub;
        source.load();
        expect(source.serialize()).toEqual({
            type: 'geojson',
            data: 'local://data.json'
        });
    });

    test('serialize source with updated data', () => {
        const source = new GeoJSONSource('id', {data: {}} as GeoJSONSourceOptions, mockDispatcher, undefined);
        source.map = mapStub;
        source.load();
        source.setData(hawkHill);
        expect(source.serialize()).toEqual({
            type: 'geojson',
            data: hawkHill
        });
    });

    test('serialize source with additional options', () => {
        const source = new GeoJSONSource('id', {data: {}, cluster: true} as GeoJSONSourceOptions, mockDispatcher, undefined);
        expect(source.serialize()).toEqual({
            type: 'geojson',
            data: {},
            cluster: true
        });
    });
});

describe('GeoJSONSource.load', () => {
    test('is noop when all data is already loaded', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const spy = vi.fn();
        const mockDispatcher = wrapDispatcher({
            sendAsync(message) {
                spy(message);
                return new Promise((resolve) => {
                    setTimeout(() => resolve({}), 0);
                });
            }
        });

        const source = new GeoJSONSource('id', {data: {}} as GeoJSONSourceOptions, mockDispatcher, undefined);

        // Wait for initial data to be loaded
        source.load();
        await waitForEvent(source, 'data', (e: MapSourceDataEvent) => e.sourceDataType === 'metadata');

        // Run again, with no additional data loaded
        source.load();

        expect(spy).toHaveBeenCalledTimes(1);
        expect(warnSpy).toHaveBeenCalledWith('No pending worker updates for GeoJSONSource id.');
    });
});

describe('GeoJSONSource.applyDiff', () => {
    test('applies diff', async () => {
        const initialData: GeoJSON.FeatureCollection = {
            type: 'FeatureCollection',
            features: [
                {type: 'Feature', id: 0, properties: {}, geometry: {type: 'Point', coordinates: [0, 0]}},
            ]
        };

        const source = new GeoJSONSource('id', {data: initialData} as GeoJSONSourceOptions, mockDispatcher, undefined);
        source.load();
        await waitForEvent(source, 'data', (e: MapSourceDataEvent) => e.sourceDataType === 'metadata');

        const diff: GeoJSONSourceDiff = {
            update: [{id: 0, newGeometry: {type: 'Point', coordinates: [0, 1]}}]
        };
        await source.updateData(diff);

        expect(source.serialize().data).toEqual({
            type: 'FeatureCollection',
            features: [
                {type: 'Feature', id: 0, properties: {}, geometry: {type: 'Point', coordinates: [0, 1]}},
            ]
        });
    });
});

describe('GeoJSONSource.shoudReloadTile', () => {
    let source: GeoJSONSource;
    let tile: Tile;

    beforeEach(() => {
        source = new GeoJSONSource('id', {data: {}} as GeoJSONSourceOptions, mockDispatcher, undefined);
        source.map = {style: {projection: new MercatorProjection()}} as any as Map;
        tile = new Tile(new OverscaledTileID(0, 0, 0, 0, 0), source.tileSize);
        tile.state = 'loaded';
    });

    test('returns true when tile is still loading', () => {
        tile.state = 'loading';
        const result = source.shouldReloadTile(tile, {} as GeoJSONSourceShouldReloadTileOptions);

        expect(result).toBe(true);
    });

    test('returns false when tile has been unloaded', () => {
        tile.state = 'unloaded';

        const result = source.shouldReloadTile(tile, {} as GeoJSONSourceShouldReloadTileOptions);

        expect(result).toBe(false);
    });

    test('fires undefined when diff.removeAll is true', async () => {
        const diff: GeoJSONSourceDiff = {removeAll: true};

        let shouldReloadTileOptions: GeoJSONSourceShouldReloadTileOptions = undefined;
        source.on('data', (e) => {
            if (e.shouldReloadTileOptions) {
                shouldReloadTileOptions = e.shouldReloadTileOptions;
            }
        });
        await source.updateData(diff);

        expect(shouldReloadTileOptions).toBeUndefined();
    });

    test('returns true when tile contains a feature that is being updated', async () => {
        const diff: GeoJSONSourceDiff = {
            update: [{
                id: 0,
                newGeometry: {type: 'Point', coordinates: [1, 1]}
            }]
        };

        let shouldReloadTileOptions: GeoJSONSourceShouldReloadTileOptions = undefined;
        source.on('data', (e) => {
            if (e.shouldReloadTileOptions) {
                shouldReloadTileOptions = e.shouldReloadTileOptions;
            }
        });
        await source.setData({type: 'FeatureCollection', features: [{type: 'Feature', id: 0, properties: {}, geometry: {type: 'Point', coordinates: [0, 0]}}]});
        await source.updateData(diff);
        const result = source.shouldReloadTile(tile, shouldReloadTileOptions);

        expect(result).toBeTruthy();
    });

    test('returns false when tile contains a feature that is being removed but was never added', async () => {
        const diff: GeoJSONSourceDiff = {remove: [0]};
        let shouldReloadTileOptions: GeoJSONSourceShouldReloadTileOptions = undefined;
        source.on('data', (e) => {
            if (e.shouldReloadTileOptions) {
                shouldReloadTileOptions = e.shouldReloadTileOptions;
            }
        });
        await source.updateData(diff);
        const result = source.shouldReloadTile(tile, shouldReloadTileOptions);

        expect(result).toBe(false);
    });

    test('returns false when diff has no changes affecting the tile', async () => {
        // Feature far away from tile bounds
        const tile = new Tile(new OverscaledTileID(10, 0, 10, 500, 500), source.tileSize);
        tile.state = 'loaded';
        const diff: GeoJSONSourceDiff = {
            add: [{
                id: 1,
                type: 'Feature',
                properties: {},
                geometry: {type: 'Point', coordinates: [-170, -80]}
            }]
        };
        let shouldReloadTileOptions: GeoJSONSourceShouldReloadTileOptions = undefined;
        source.on('data', (e) => {
            if (e.shouldReloadTileOptions) {
                shouldReloadTileOptions = e.shouldReloadTileOptions;
            }
        });
        await source.updateData(diff);
        const result = source.shouldReloadTile(tile, shouldReloadTileOptions);

        expect(result).toBe(false);
    });

    test('returns false when diff is empty', async () => {
        const diff: GeoJSONSourceDiff = {};

        let shouldReloadTileOptions: GeoJSONSourceShouldReloadTileOptions = undefined;
        source.on('data', (e) => {
            if (e.shouldReloadTileOptions) {
                shouldReloadTileOptions = e.shouldReloadTileOptions;
            }
        });
        await source.updateData(diff);
        const result = source.shouldReloadTile(tile, shouldReloadTileOptions);

        expect(result).toBe(false);
    });

    test('returns false when the diff adds a feature without coordinates', async () => {
        const diff: GeoJSONSourceDiff = {
            add: [{id: 1, type: 'Feature', properties: {}, geometry: {type: 'LineString', coordinates: []}}]
        };

        let shouldReloadTileOptions: GeoJSONSourceShouldReloadTileOptions = undefined;
        source.on('data', (e) => {
            if (e.shouldReloadTileOptions) {
                shouldReloadTileOptions = e.shouldReloadTileOptions;
            }
        });
        await source.updateData(diff);
        const result = source.shouldReloadTile(tile, shouldReloadTileOptions);

        expect(result).toBe(false);
    });

    test('returns true for a tile at the northern edge of the world when the updated feature is past the mercator latitude limit', async () => {
        const tile = new Tile(new OverscaledTileID(2, 0, 2, 2, 0), source.tileSize);
        tile.state = 'loaded';
        const diff: GeoJSONSourceDiff = {
            update: [{id: 0, addOrUpdateProperties: [{key: 'visited', value: true}]}]
        };

        let shouldReloadTileOptions: GeoJSONSourceShouldReloadTileOptions = undefined;
        source.on('data', (e) => {
            if (e.shouldReloadTileOptions) {
                shouldReloadTileOptions = e.shouldReloadTileOptions;
            }
        });
        await source.setData({type: 'FeatureCollection', features: [{type: 'Feature', id: 0, properties: {}, geometry: {type: 'Point', coordinates: [10, 89]}}]});
        await source.updateData(diff);
        const result = source.shouldReloadTile(tile, shouldReloadTileOptions);

        expect(result).toBe(true);
    });

    test('handles string feature ids and returns no bounds since feature does not exist', async () => {
        const diff: GeoJSONSourceDiff = {remove: ['abc']};

        let shouldReloadTileOptions: GeoJSONSourceShouldReloadTileOptions = undefined;
        source.on('data', (e) => {
            if (e.shouldReloadTileOptions) {
                shouldReloadTileOptions = e.shouldReloadTileOptions;
            }
        });
        await source.updateData(diff);

        expect(shouldReloadTileOptions.affectedBounds).toHaveLength(0);
    });

    test('handles cluster', async () => {
        const diff: GeoJSONSourceDiff = {remove: [1]};
        source = new GeoJSONSource('id', {data: {}, cluster: false} as GeoJSONSourceOptions, mockDispatcher, undefined);
        await source.setClusterOptions({cluster: true});

        let shouldReloadTileOptions: GeoJSONSourceShouldReloadTileOptions = undefined;
        source.on('data', (e) => {
            if (e.shouldReloadTileOptions) {
                shouldReloadTileOptions = e.shouldReloadTileOptions;
            }
        });
        await source.updateData(diff);

        expect(shouldReloadTileOptions).toBeUndefined();
    });
});

describe('GeoJSONSource.getClusterExpansionZoom', () => {
    test('should send data to worker and get response', async () => {
        const spy = vi.fn();
        const mockDispatcher = wrapDispatcher({
            sendAsync: spy.mockResolvedValue({})
        });
        const source = new GeoJSONSource('id', {data: {}, cluster: true} as GeoJSONSourceOptions, mockDispatcher, undefined);
        await source.getClusterExpansionZoom(1);

        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy.mock.calls[0][0].type).toBe(MessageType.getClusterExpansionZoom);
        expect((spy.mock.calls[0][0].data as ClusterIDAndSource).clusterId).toBe(1);
        vi.resetAllMocks();
    });
});

describe('GeoJSONSource.getClusterChildren', () => {
    test('should send data to worker and get response', async () => {
        const spy = vi.fn();
        const mockDispatcher = wrapDispatcher({
            sendAsync: spy.mockResolvedValue({})
        });
        const source = new GeoJSONSource('id', {data: {}, cluster: true} as GeoJSONSourceOptions, mockDispatcher, undefined);
        await source.getClusterChildren(1);

        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy.mock.calls[0][0].type).toBe(MessageType.getClusterChildren);
        expect((spy.mock.calls[0][0].data as ClusterIDAndSource).clusterId).toBe(1);
        vi.resetAllMocks();
    });
});

describe('GeoJSONSource.getClusterLeaves', () => {
    test('should send data to worker and get response', async () => {
        const spy = vi.fn();
        const mockDispatcher = wrapDispatcher({
            sendAsync: spy.mockResolvedValue({})
        });
        const source = new GeoJSONSource('id', {data: {}, cluster: true} as GeoJSONSourceOptions, mockDispatcher, undefined);
        await source.getClusterLeaves(1, 0, 1);

        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy.mock.calls[0][0].type).toBe(MessageType.getClusterLeaves);
        expect((spy.mock.calls[0][0].data as ClusterIDAndSource).clusterId).toBe(1);
        vi.resetAllMocks();
    });
});

describe('GeoJSONSource.getClusterOptions', () => {
    test('returns the cluster options configured on the source', () => {
        const source = new GeoJSONSource('id', {
            type: 'geojson',
            data: {} as GeoJSON.GeoJSON,
            cluster: true,
            clusterMaxZoom: 12,
            clusterRadius: 80
        }, mockDispatcher, undefined);

        expect(source.getClusterOptions()).toEqual({cluster: true, clusterMaxZoom: 12, clusterRadius: 80});
    });

    test('reflects options updated via setClusterOptions', async () => {
        const source = new GeoJSONSource('id', {
            type: 'geojson',
            data: {} as GeoJSON.GeoJSON,
            cluster: false
        }, mockDispatcher, undefined);

        await source.setClusterOptions({cluster: true, clusterMaxZoom: 9, clusterRadius: 40});
        expect(source.getClusterOptions()).toEqual({cluster: true, clusterMaxZoom: 9, clusterRadius: 40});

        await source.setClusterOptions({cluster: false});
        expect(source.getClusterOptions()).toEqual({cluster: false, clusterMaxZoom: 9, clusterRadius: 40});
    });
});
