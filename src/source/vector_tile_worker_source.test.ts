import {describe, beforeEach, afterEach, test, expect, vi} from 'vitest';
import fs from 'fs';
import path from 'path';
import {PbfReader} from 'pbf';
import {VectorTileWorkerSource} from '../source/vector_tile_worker_source.ts';
import {StyleLayerIndex} from '../style/style_layer_index.ts';
import {fakeServer, type FakeServer} from 'nise';
import {WorkerTile} from './worker_tile.ts';
import {createFakeActor, setPerformance, sleep} from '../util/test/util.ts';
import {ABORT_ERROR} from '../util/abort_error.ts';
import {SubdivisionGranularitySetting} from '../render/subdivision_granularity_settings.ts';
import {OverscaledTileID, CanonicalTileID} from '../tile/tile_id.ts';
import {VectorTile} from '@mapbox/vector-tile';
import {fromVectorTileJs, GeoJSONWrapper} from '@maplibre/vt-pbf';
import {EXTENT} from '../data/extent.ts';
import {type ActorMessage, type GetTileRequestParameters, MessageType} from '../util/actor_messages.ts';

import type {FillExtrusionLayerSpecification} from '@maplibre/maplibre-gl-style-spec';
import type {TileParameters, WorkerTileParameters, WorkerTileWithData} from './worker_source.ts';
import type {IActor} from '../util/actor.ts';
import type {FillExtrusionBucket} from '../data/bucket/fill_extrusion_bucket.ts';

/** Reads a tile fixture into an `ArrayBuffer` of the test's realm, which the fake server accepts as a response body. */
function readTileFixture(file: string): ArrayBuffer {
    const data = fs.readFileSync(path.join(__dirname, '../../test/unit/assets', file));
    const body = new ArrayBuffer(data.byteLength);
    new Uint8Array(body).set(data);
    return body;
}

/** A symbol layer on the fixture's `place_label` features, whose icons and glyphs make parsing wait on the actor. */
function createPlaceLabelLayerIndex(): StyleLayerIndex {
    return new StyleLayerIndex([{
        id: 'place_label',
        source: 'source',
        'source-layer': 'place_label',
        type: 'symbol',
        layout: {
            'icon-image': 'hello',
            'text-font': ['StandardFont-Bold'],
            'text-field': '{name}'
        }
    }]);
}

function serveBuildingTile(server: FakeServer, [x0, y0, x1, y1]: [number, number, number, number], x = 0, id = 1) {
    const building = new GeoJSONWrapper([{
        type: 3,
        geometry: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]],
        tags: {building_id: 22},
        id,
    }], {version: 2, extent: 4096});
    building.name = 'building';
    const maxZoomTile = fromVectorTileJs({layers: {building}});
    server.respondWith(`http://localhost:2900/14/${x}/0.pbf`, (request) => {
        request.respond(200, {'Content-Type': 'application/pbf'}, maxZoomTile.slice().buffer as any);
    });
}

function tileRequestActor(): IActor {
    return {
        sendAsync: vi.fn((message: ActorMessage<MessageType>) => {
            if (message.type !== MessageType.getTileRequest) return Promise.resolve({});
            const {z, x, y} = (message.data as GetTileRequestParameters).tileID;
            return Promise.resolve({url: `http://localhost:2900/${z}/${x}/${y}.pbf`});
        }),
    } as IActor;
}

function buildingLayerIndex(shape: FillExtrusionLayerSpecification['layout']['fill-extrusion-roof-shape'], height = 5): StyleLayerIndex {
    return new StyleLayerIndex([{
        id: 'buildings',
        source: 'source',
        'source-layer': 'building',
        type: 'fill-extrusion',
        layout: {
            'fill-extrusion-roof-shape': shape,
            'fill-extrusion-roof-direction': 0,
        },
        paint: {'fill-extrusion-height': 20, 'fill-extrusion-roof-height': height},
    }]);
}

function buildingParams(x: number): WorkerTileParameters {
    return {
        source: 'source',
        zoom: 14,
        uid: `14/${x}`,
        tileID: new OverscaledTileID(14, 0, 14, x, 0),
        request: {url: `http://localhost:2900/14/${x}/0.pbf`},
        subdivisionGranularity: SubdivisionGranularitySetting.noSubdivision,
    } as WorkerTileParameters;
}

async function loadBucket(source: VectorTileWorkerSource, x: number): Promise<FillExtrusionBucket> {
    const {buckets} = await source.loadTile(buildingParams(x)) as WorkerTileWithData;
    return buckets[0] as FillExtrusionBucket;
}

async function loadOverzoomedBucket(server: FakeServer, source: VectorTileWorkerSource, z: number, x: number): Promise<FillExtrusionBucket> {
    const maxZoomX = x >> (z - 14);
    const promise = source.loadTile({
        source: 'source',
        uid: `${z}/${x}`,
        tileID: new OverscaledTileID(z, 0, z, x, 0),
        subdivisionGranularity: SubdivisionGranularitySetting.noSubdivision,
        overzoomParameters: {
            maxZoomTileID: new CanonicalTileID(14, maxZoomX, 0),
            overzoomRequest: {url: `http://localhost:2900/14/${maxZoomX}/0.pbf`},
        },
    } as any as WorkerTileParameters);
    server.respond();
    const {buckets} = await promise as WorkerTileWithData;
    return buckets[0] as FillExtrusionBucket;
}

function roofCapVertices(bucket: FillExtrusionBucket): Array<{x: number; y: number; fraction: number}> {
    const layout = bucket.layoutVertexArray.int16;
    const roof = bucket.roofVertexArray.int16;
    const caps: Array<{x: number; y: number; fraction: number}> = [];
    for (let i = 0; i < bucket.layoutVertexArray.length; i++) {
        if (layout[i * 6 + 4] <= 0) continue;
        caps.push({x: layout[i * 6], y: layout[i * 6 + 1], fraction: roof[i * 2] / 32767});
    }
    return caps;
}

describe('vector tile worker source', () => {
    const actor = {sendAsync: () => Promise.resolve({})} as IActor;
    let server: FakeServer;

    beforeEach(() => {
        global.fetch = null;
        server = fakeServer.create();
        setPerformance();
    });

    afterEach(() => {
        server.restore();
        vi.clearAllMocks();
        vi.restoreAllMocks();
    });
    test('VectorTileWorkerSource.abortTile aborts pending request', async () => {
        const source = new VectorTileWorkerSource(actor, new StyleLayerIndex(), []);

        const loadPromise = source.loadTile({
            source: 'source',
            uid: 0,
            tileID: new OverscaledTileID(0, 0, 0, 0, 0),
            request: {url: 'http://localhost:2900/abort'}
        } as WorkerTileParameters);

        const abortPromise = source.abortTile({
            source: 'source',
            uid: 0
        } as TileParameters);

        await expect(abortPromise).resolves.toBeFalsy();
        await expect(loadPromise).rejects.toThrow(expect.objectContaining({name: ABORT_ERROR}));
    });

    test('VectorTileWorkerSource.removeTile removes loaded tile', async () => {
        server.respondWith(request => {
            request.respond(200, {'Content-Type': 'application/pbf'}, new ArrayBuffer(0) as any);
        });
        server.autoRespond = true;
        const source = new VectorTileWorkerSource(actor, new StyleLayerIndex([]), []);
        const params = {
            source: 'source',
            uid: 0,
            tileID: new OverscaledTileID(0, 0, 0, 0, 0),
            request: {url: 'http://localhost:2900/faketile.pbf'},
            subdivisionGranularity: SubdivisionGranularitySetting.noSubdivision,
        } as WorkerTileParameters;
        await source.loadTile(params);

        await source.removeTile({source: 'source', uid: 0} as TileParameters);

        await expect(source.reloadTile(params)).rejects.toThrow(/never loaded or has been removed/);
    });

    test('VectorTileWorkerSource.reloadTile parses the tile for the world copy it is reloaded in', async () => {
        server.respondWith(request => {
            request.respond(200, {'Content-Type': 'application/pbf'}, '');
        });
        const source = new VectorTileWorkerSource(actor, new StyleLayerIndex([]), []);
        const params = {
            source: 'source',
            uid: 0,
            tileID: new OverscaledTileID(0, 0, 0, 0, 0),
            request: {url: 'http://localhost:2900/faketile.pbf'},
            subdivisionGranularity: SubdivisionGranularitySetting.noSubdivision,
        } as WorkerTileParameters;
        const loadPromise = source.loadTile(params);
        server.respond();
        await loadPromise;
        const tileID = new OverscaledTileID(0, 1, 0, 0, 0);

        const result = await source.reloadTile({...params, tileID}) as WorkerTileWithData;

        expect(result.featureIndex.tileID).toEqual(tileID);
    });

    test('VectorTileWorkerSource keeps the etag across reloadTile so the next expiry refresh can return unmodified', async () => {
        const layerIndex = new StyleLayerIndex([{
            id: 'water',
            source: 'source',
            'source-layer': 'water',
            type: 'fill'
        }]);
        const source = new VectorTileWorkerSource(actor, layerIndex, []);

        server.respondWith(request => {
            request.respond(200, {
                'Content-Type': 'application/pbf',
                'ETag': '"v1"',
                'Cache-Control': 'max-age=300'
            }, readTileFixture('mbsv5-6-18-23.vector.pbf') as any);
        });

        const params = {
            source: 'source',
            uid: 0,
            tileID: new OverscaledTileID(6, 0, 6, 18, 23),
            request: {url: 'http://localhost:2900/faketile.pbf'},
            subdivisionGranularity: SubdivisionGranularitySetting.noSubdivision,
        } as WorkerTileParameters;

        const loadPromise = source.loadTile(params);
        server.respond();
        const loadResult = await loadPromise;
        const reloadResult = await source.reloadTile(params);
        const paramsWithEtagKeptFromReload = {...params, etag: reloadResult.etag};
        const expiryRefreshPromise = source.loadTile(paramsWithEtagKeptFromReload);
        server.respond();
        const expiryRefreshResult = await expiryRefreshPromise;

        expect(loadResult.etag).toBe('"v1"');
        expect(loadResult.cacheControl).toBe('max-age=300');
        expect(reloadResult.etag).toBe('"v1"');
        expect(reloadResult.cacheControl).toBeUndefined();
        expect(expiryRefreshResult.etagUnmodified).toBe(true);
    });

    test('VectorTileWorkerSource.reloadTile during parsing waits for the reparse and returns the raw tile data', async () => {
        const rawTileData = readTileFixture('mbsv5-6-18-23.vector.pbf');
        const source = new VectorTileWorkerSource(createFakeActor(), createPlaceLabelLayerIndex(), ['hello']);
        server.respondWith(request => {
            request.respond(200, {'Content-Type': 'application/pbf'}, rawTileData as any);
        });
        const params = {
            source: 'source',
            uid: 0,
            tileID: new OverscaledTileID(6, 0, 6, 18, 23),
            request: {url: 'http://localhost:2900/faketile.pbf'},
            subdivisionGranularity: SubdivisionGranularitySetting.noSubdivision,
        } as WorkerTileParameters;

        const onSettled = vi.fn();
        source.loadTile(params).then(onSettled, onSettled);
        server.respond();
        await sleep(0);

        const res = await source.reloadTile(params) as WorkerTileWithData;

        expect(onSettled).not.toHaveBeenCalled();
        expect(res.rawTileData).toStrictEqual(rawTileData);
    });

    test('VectorTileWorkerSource.reloadTile includes rawTileData in response if loadTile was aborted', async () => {
        const rawTileData = readTileFixture('mbsv5-6-18-23.vector.pbf');
        let sendAsyncShouldAbort = false;
        const source = new VectorTileWorkerSource(createFakeActor(() => sendAsyncShouldAbort), createPlaceLabelLayerIndex(), ['hello']);
        server.respondWith(request => {
            request.respond(200, {'Content-Type': 'application/pbf'}, rawTileData as any);
        });
        const params = {
            source: 'source',
            uid: 0,
            tileID: new OverscaledTileID(6, 0, 6, 18, 23),
            request: {url: 'http://localhost:2900/faketile.pbf'},
            subdivisionGranularity: SubdivisionGranularitySetting.noSubdivision,
        } as WorkerTileParameters;

        sendAsyncShouldAbort = true;
        const loadTilePromise = source.loadTile(params);
        server.respond();
        await expect(loadTilePromise).rejects.toThrow(/aborted/);

        sendAsyncShouldAbort = false;
        const res = await source.reloadTile(params) as WorkerTileWithData;

        expect(res.rawTileData).toStrictEqual(rawTileData);
    });

    test('VectorTileWorkerSource.loadTile reparses tile if reloadTile is called during reparsing', async () => {
        const source = new VectorTileWorkerSource(actor, new StyleLayerIndex([]), []);
        const parseWorkerTileMock = vi
            .spyOn(WorkerTile.prototype, 'parse')
            .mockImplementation(async () => {
                await sleep(20);
                return {} as WorkerTileWithData;
            });
        server.respondWith(request => {
            request.respond(200, {'Content-Type': 'application/pbf'}, new ArrayBuffer(0) as any);
        });
        const params = {
            source: 'source',
            uid: 0,
            tileID: new OverscaledTileID(0, 0, 0, 0, 0),
            request: {url: 'http://localhost:2900/faketile.pbf'}
        } as WorkerTileParameters;

        const loadPromise = source.loadTile(params);
        server.respond();
        await sleep(0);

        const res = await source.reloadTile(params);

        expect(res).toBeDefined();
        expect(parseWorkerTileMock).toHaveBeenCalledTimes(2);
        await expect(loadPromise).resolves.toBeTruthy();
    });

    test('VectorTileWorkerSource.reloadTile during loadTile returns data even if interrupted by another reloadTile', async () => {
        const source = new VectorTileWorkerSource(actor, new StyleLayerIndex([]), []);
        const parseWorkerTileMock = vi
            .spyOn(WorkerTile.prototype, 'parse')
            .mockImplementation(async () => {
                await sleep(20);
                return {} as WorkerTileWithData;
            });
        server.respondWith(request => {
            request.respond(200, {'Content-Type': 'application/pbf'}, new ArrayBuffer(0) as any);
        });
        const params = {
            source: 'source',
            uid: 0,
            tileID: new OverscaledTileID(0, 0, 0, 0, 0),
            request: {url: 'http://localhost:2900/faketile.pbf'}
        } as WorkerTileParameters;

        const loadPromise = source.loadTile(params);
        server.respond();
        await sleep(0);

        source.reloadTile(params);
        const res = await source.reloadTile(params) as WorkerTileWithData;

        expect(res.rawTileData).toBeDefined();
        expect(parseWorkerTileMock).toHaveBeenCalledTimes(3);
        await expect(loadPromise).resolves.toBeTruthy();
    });

    test('VectorTileWorkerSource slices an overzoomed tile from the source maxzoom tile and encodes it as MVT', async () => {
        const rawTileData = readTileFixture('../../integration/assets/tiles/mlt/5/17/10.mlt');
        server.respondWith('http://localhost:2900/5/17/10.mlt', request => {
            request.respond(200, {'Content-Type': 'application/vnd.maplibre-tile'}, rawTileData as any);
        });
        server.autoRespond = true;
        const layerIndex = new StyleLayerIndex([{
            id: 'boundary',
            source: 'source',
            'source-layer': 'boundary',
            type: 'line'
        }]);
        const source = new VectorTileWorkerSource(actor, layerIndex, []);

        const result = await source.loadTile({
            source: 'source',
            uid: 0,
            tileID: new OverscaledTileID(7, 0, 7, 69, 41),
            request: {url: 'http://localhost:2900/7/69/41.mlt'},
            subdivisionGranularity: SubdivisionGranularitySetting.noSubdivision,
            encoding: 'mlt',
            overzoomParameters: {
                maxZoomTileID: new CanonicalTileID(5, 17, 10),
                overzoomRequest: {url: 'http://localhost:2900/5/17/10.mlt'}
            }
        } as WorkerTileParameters) as WorkerTileWithData;

        expect(server.requests.map(request => request.url)).toEqual(['http://localhost:2900/5/17/10.mlt']);
        expect(result.encoding).toBe('mvt');
        expect(new VectorTile(new PbfReader(result.rawTileData)).layers.boundary.length).toBeGreaterThan(0);
    });

    test('VectorTileWorkerSource.reloadTile of an overzoomed tile draws a source layer added after it loaded, without a new request', async () => {
        const rawTileData = new Uint8Array(fs.readFileSync(path.join(__dirname, '/../../test/unit/assets/mbsv5-6-18-23.vector.pbf'))).buffer;
        const layerIndex = new StyleLayerIndex([{id: 'borders', type: 'line', source: 'source', 'source-layer': 'admin'}]);
        const source = new VectorTileWorkerSource(actor, layerIndex, []);
        server.respondWith(request => {
            request.respond(200, {'Content-Type': 'application/pbf'}, rawTileData as any);
        });
        const params = {
            source: 'source',
            uid: '1',
            tileID: new OverscaledTileID(7, 0, 7, 36, 46),
            request: {url: 'http://localhost:2900/7/36/46.pbf'},
            subdivisionGranularity: SubdivisionGranularitySetting.noSubdivision,
            overzoomParameters: {
                maxZoomTileID: new CanonicalTileID(6, 18, 23),
                overzoomRequest: {url: 'http://localhost:2900/6/18/23.pbf'}
            }
        } as any as WorkerTileParameters;

        const loadPromise = source.loadTile(params);
        server.respond();
        const loaded = await loadPromise as WorkerTileWithData;
        layerIndex.update([{id: 'water', type: 'fill', source: 'source', 'source-layer': 'water'}], []);
        const reloaded = await source.reloadTile(params) as WorkerTileWithData;

        expect(server.requests).toHaveLength(1);
        expect(reloaded.buckets.some(bucket => bucket.layerIds.includes('water'))).toBe(true);
        expect(new VectorTile(new PbfReader(loaded.rawTileData)).layers.water).toBeDefined();
    });

    test('VectorTileWorkerSource.reloadTile does not parse a tile whose load failed', async () => {
        server.respondWith([404, {}, '']);
        server.autoRespond = true;
        const source = new VectorTileWorkerSource(actor, new StyleLayerIndex([]), []);
        const params = {
            source: 'source',
            uid: 0,
            tileID: new OverscaledTileID(0, 0, 0, 0, 0),
            request: {url: 'http://localhost:2900/faketile.pbf'}
        } as WorkerTileParameters;
        await expect(source.loadTile(params)).rejects.toThrow(expect.objectContaining({status: 404}));

        await expect(source.reloadTile(params)).resolves.toBeUndefined();
    });

    test('VectorTileWorkerSource.returns a good error message when failing to parse a tile', async () => {
        const source = new VectorTileWorkerSource(actor, new StyleLayerIndex(), []);

        server.respondWith(request => {
            request.respond(200, {'Content-Type': 'application/pbf'}, 'something...');
        });

        const loadTilePromise = source.loadTile({
            source: 'source',
            uid: 0,
            tileID: {overscaledZ: 0, wrap: 0, canonical: {x: 0, y: 0, z: 0, w: 0}},
            request: {url: 'http://localhost:2900/faketile.pbf'}
        } as any as WorkerTileParameters);

        server.respond();

        await expect(loadTilePromise).rejects.toThrow(/Unable to parse the tile at/);
    });

    test('VectorTileWorkerSource.returns a good error message when failing to parse a gzipped tile', async () => {
        const source = new VectorTileWorkerSource(actor, new StyleLayerIndex(), []);

        server.respondWith(new Uint8Array([0x1f, 0x8b]).buffer);

        const loadTilePromise = source.loadTile({
            source: 'source',
            uid: 0,
            tileID: {overscaledZ: 0, wrap: 0, canonical: {x: 0, y: 0, z: 0, w: 0}},
            request: {url: 'http://localhost:2900/faketile.pbf'}
        } as any as WorkerTileParameters);

        server.respond();

        await expect(loadTilePromise).rejects.toThrow(/gzipped/);
    });

    test('VectorTileWorkerSource provides resource timing information', async () => {
        const exampleResourceTiming = {
            connectEnd: 473,
            connectStart: 473,
            decodedBodySize: 86494,
            domainLookupEnd: 473,
            domainLookupStart: 473,
            duration: 341,
            encodedBodySize: 52528,
            entryType: 'resource',
            fetchStart: 473.5,
            initiatorType: 'xmlhttprequest',
            name: 'http://localhost:2900/faketile.pbf',
            nextHopProtocol: 'http/1.1',
            redirectEnd: 0,
            redirectStart: 0,
            requestStart: 477,
            responseEnd: 815,
            responseStart: 672,
            secureConnectionStart: 0
        };

        const source = new VectorTileWorkerSource(actor, new StyleLayerIndex([]), []);

        window.performance.getEntriesByName = vi.fn().mockReturnValue([exampleResourceTiming]);

        server.respondWith(request => {
            request.respond(200, {'Content-Type': 'application/pbf'}, new ArrayBuffer(0) as any);
        });

        const promise = source.loadTile({
            source: 'source',
            uid: 0,
            tileID: {overscaledZ: 0, wrap: 0, canonical: {x: 0, y: 0, z: 0, w: 0}},
            request: {url: 'http://localhost:2900/faketile.pbf', collectResourceTiming: true}
        } as any as WorkerTileParameters);

        await sleep(0);
        server.respond();
        const res = await promise;

        expect(res.resourceTiming[0]).toEqual(exampleResourceTiming);
    });

    test('VectorTileWorkerSource provides resource timing information (fallback method)', async () => {
        const source = new VectorTileWorkerSource(actor, new StyleLayerIndex([]), []);

        const sampleMarks = [100, 350];
        const marks = {};
        const measures = {};
        window.performance.getEntriesByName = vi.fn().mockImplementation(name => (measures[name] || []));
        window.performance.mark = vi.fn().mockImplementation(name => {
            marks[name] = sampleMarks.shift();
            return null;
        });
        window.performance.measure = vi.fn().mockImplementation((name, start, end) => {
            measures[name] ||= [];
            measures[name].push({
                duration: marks[end] - marks[start],
                entryType: 'measure',
                name,
                startTime: marks[start]
            });
            return null;
        });

        server.respondWith(request => {
            request.respond(200, {'Content-Type': 'application/pbf'}, new ArrayBuffer(0) as any);
        });

        const promise = source.loadTile({
            source: 'source',
            uid: 0,
            tileID: {overscaledZ: 0, wrap: 0, canonical: {x: 0, y: 0, z: 0, w: 0}},
            request: {url: 'http://localhost:2900/faketile.pbf', collectResourceTiming: true}
        } as any as WorkerTileParameters);

        await sleep(0);
        server.respond();
        const res = await promise;

        expect(res.resourceTiming[0]).toEqual(
            {'duration': 250, 'entryType': 'measure', 'name': 'http://localhost:2900/faketile.pbf', 'startTime': 100}
        );
    });

    test('VectorTileWorkerSource.loadTile parses a tile with an unchanged e-tag that this worker has not loaded', async () => {
        const source = new VectorTileWorkerSource(actor, new StyleLayerIndex([]), []);

        const rawTileData = new ArrayBuffer(0);
        server.respondWith(request => {
            request.respond(200, {
                'Content-Type': 'application/pbf',
                'ETag': '"v1"'
            }, rawTileData as any);
        });

        const promise = source.loadTile({
            source: 'source',
            uid: 0,
            tileID: {overscaledZ: 0, wrap: 0, canonical: {x: 0, y: 0, z: 0, w: 0}},
            request: {url: 'http://localhost:2900/faketile.pbf'},
            etag: '"v1"',
            subdivisionGranularity: SubdivisionGranularitySetting.noSubdivision,
        } as any as WorkerTileParameters);

        server.respond();
        const res = await promise;

        expect(res).toBeDefined();
        expect(res.etagUnmodified).toBeUndefined();
    });

    test('VectorTileWorkerSource gives a building the same pitched roof in the overzoomed tiles on both sides of a border', async () => {
        serveBuildingTile(server, [992, 400, 1200, 500]);
        const source = new VectorTileWorkerSource(actor, buildingLayerIndex('gabled'), []);

        for (const x of [0, 1]) {
            const caps = roofCapVertices(await loadOverzoomedBucket(server, source, 16, x));

            expect(caps.some(({fraction}) => fraction === 1)).toBe(true);
            for (const {y, fraction} of caps) {
                expect(fraction).toBeCloseTo(1 - Math.abs(y - 3600) / 400, 2);
            }
        }
    });

    test('enabling a roof on a loaded slice uses the cached parent and matches a fresh load', async () => {
        server.respondImmediately = true;
        serveBuildingTile(server, [992, 400, 1200, 500]);
        const index = new StyleLayerIndex([{id: 'buildings', type: 'fill-extrusion', source: 'source', 'source-layer': 'building'}]);
        const source = new VectorTileWorkerSource(actor, index, []);
        const initial = await loadOverzoomedBucket(server, source, 16, 0);
        expect(initial.usesRoofAttributes).toBe(false);
        index.replace([{
            id: 'buildings', type: 'fill-extrusion', source: 'source', 'source-layer': 'building',
            layout: {'fill-extrusion-roof-shape': 'gabled', 'fill-extrusion-roof-direction': 0},
            paint: {'fill-extrusion-height': 20, 'fill-extrusion-roof-height': 5},
        }]);
        const result = await source.reloadTile({
            ...buildingParams(0), uid: '16/0', tileID: new OverscaledTileID(16, 0, 16, 0, 0), zoom: 16,
        }) as WorkerTileWithData;
        expect(server.requests).toHaveLength(1);
        const caps = roofCapVertices(result.buckets[0] as FillExtrusionBucket);
        expect(caps.some(cap => cap.fraction === 1)).toBe(true);
        expect(caps).toEqual(roofCapVertices(await loadOverzoomedBucket(server, new VectorTileWorkerSource(actor, index, []), 16, 0)));
    });

    test('refetches an evicted parent once when a loaded slice starts drawing roofs', async () => {
        server.respondImmediately = true;
        const layer = {id: 'buildings', type: 'fill-extrusion', source: 'source', 'source-layer': 'building'} as const;
        const index = new StyleLayerIndex([layer]);
        const source = new VectorTileWorkerSource(actor, index, []);
        for (let x = 0; x <= 32; x++) {
            serveBuildingTile(server, [992, 400, 1200, 500], x);
            await loadOverzoomedBucket(server, source, 16, x * 4);
        }
        index.replace([{...layer, layout: {'fill-extrusion-roof-shape': 'gabled', 'fill-extrusion-roof-direction': 0}}]);
        const params = {...buildingParams(0), uid: '16/0', tileID: new OverscaledTileID(16, 0, 16, 0, 0), zoom: 16};
        const {buckets} = await source.reloadTile(params) as WorkerTileWithData;
        expect(roofCapVertices(buckets[0] as FillExtrusionBucket).some(cap => cap.fraction === 1)).toBe(true);
        await source.reloadTile(params);
        expect(server.requests).toHaveLength(34);
        expect(server.requests[33].url).toBe(buildingParams(0).request.url);
    });

    test('uses the promoted ID for shape selection and the native ID for filtering across a seam', async () => {
        server.respondImmediately = true;
        serveBuildingTile(server, [3796, 1000, 4160, 1400], 0);
        serveBuildingTile(server, [-64, 1000, 300, 1400], 1);
        const index = new StyleLayerIndex([{
            id: 'buildings', type: 'fill-extrusion', source: 'source', 'source-layer': 'building',
            filter: ['==', ['id'], 1],
            layout: {'fill-extrusion-roof-shape': ['match', ['id'], 22, 'hipped', 'flat']},
            paint: {'fill-extrusion-height': 20, 'fill-extrusion-roof-height': ['case', ['boolean', ['feature-state', 'active'], false], 5, 0]},
        }]);
        const source = new VectorTileWorkerSource(tileRequestActor(), index, []);
        const native = await loadBucket(source, 0);
        expect(native.usesRoofAttributes).toBe(false);
        expect(server.requests).toHaveLength(1);
        const result = await source.loadTile({...buildingParams(0), promoteId: 'building_id'}) as WorkerTileWithData;
        expect(server.requests).toHaveLength(3);
        expect(roofCapVertices(result.buckets[0] as FillExtrusionBucket).some(cap => cap.fraction === 1)).toBe(true);
    });

    test('skips neighbours for clipped domes and fixed zero, but not for a positive sibling', async () => {
        server.respondImmediately = true;
        serveBuildingTile(server, [3796, 1000, 4160, 1400]);
        serveBuildingTile(server, [-64, 1000, 300, 1400], 1);
        const actor = tileRequestActor();
        const dome = await loadBucket(new VectorTileWorkerSource(actor, buildingLayerIndex('dome'), []), 0);
        expect(roofCapVertices(dome)[0].fraction).toBeCloseTo(0.5);
        const index = buildingLayerIndex('hipped', 0);
        const source = new VectorTileWorkerSource(actor, index, []);
        expect((await loadBucket(source, 0)).usesRoofAttributes).toBe(false);
        expect(server.requests).toHaveLength(2);
        index.update([{
            id: 'positive', type: 'fill-extrusion', source: 'source', 'source-layer': 'building',
            layout: {'fill-extrusion-roof-shape': 'hipped', 'fill-extrusion-roof-direction': 0},
            paint: {'fill-extrusion-roof-height': 5},
        }], []);
        const {buckets} = await source.reloadTile(buildingParams(0)) as WorkerTileWithData;
        expect(buckets).toHaveLength(1);
        expect(roofCapVertices(buckets[0] as FillExtrusionBucket).some(cap => cap.fraction === 1)).toBe(true);
        expect(server.requests).toHaveLength(3);
    });

    test('retries a failed neighbour on reload and preserves successful outlines', async () => {
        server.respondImmediately = true;
        const building = new GeoJSONWrapper([
            {type: 3, id: 1, tags: {}, geometry: [[[3796, 1000], [4160, 1000], [4160, 1400], [3796, 1400], [3796, 1000]]]},
            {type: 3, id: 2, tags: {}, geometry: [[[-64, 2000], [300, 2000], [300, 2400], [-64, 2400], [-64, 2000]]]},
        ], {version: 2, extent: 4096});
        building.name = 'building';
        server.respondWith(buildingParams(0).request.url, request => request.respond(200, {}, fromVectorTileJs({layers: {building}}).slice().buffer as any));
        serveBuildingTile(server, [-64, 1000, 300, 1400], 1);
        server.respondWith(buildingParams(16383).request.url, [503, {}, '']);
        const actor = tileRequestActor();
        const source = new VectorTileWorkerSource(actor, buildingLayerIndex('hipped'), []);
        const first = roofCapVertices(await loadBucket(source, 0));
        expect(first.some(cap => cap.y < 4000 && cap.fraction === 1)).toBe(true);
        expect(first.filter(cap => cap.y >= 4000).map(cap => cap.fraction)).toContainEqual(expect.closeTo(0.5));
        serveBuildingTile(server, [3796, 2000, 4160, 2400], 16383, 2);
        vi.mocked(actor.sendAsync).mockClear();
        const {buckets} = await source.reloadTile(buildingParams(0)) as WorkerTileWithData;
        const caps = roofCapVertices(buckets[0] as FillExtrusionBucket);
        expect(caps.filter(cap => cap.y < 4000)).toEqual(first.filter(cap => cap.y < 4000));
        expect(caps.some(cap => cap.y >= 4000 && cap.fraction === 1)).toBe(true);
        expect(actor.sendAsync).toHaveBeenCalledTimes(1);
        expect(server.requests).toHaveLength(4);
    });

    test('reports malformed neighbour data instead of treating a decoder failure as a missing outline', async () => {
        server.respondImmediately = true;
        serveBuildingTile(server, [3796, 1000, 4160, 1400]);
        server.respondWith(buildingParams(1).request.url, request => request.respond(200, {}, new Uint8Array([0x1f, 0x8b]).buffer as any));
        const source = new VectorTileWorkerSource(tileRequestActor(), buildingLayerIndex('hipped'), []);
        await expect(source.loadTile(buildingParams(0))).rejects.toThrow(`Unable to parse the tile at ${buildingParams(1).request.url}`);
    });

    test('aborting one consumer releases it immediately without cancelling a shared neighbour', async () => {
        serveBuildingTile(server, [3796, 1000, 4160, 1400], 0);
        serveBuildingTile(server, [-64, 1000, 300, 1400], 1);
        const source = new VectorTileWorkerSource(tileRequestActor(), buildingLayerIndex('hipped'), []);
        const params = buildingParams(0);
        const first = source.loadTile(params);
        const second = source.loadTile({...params, uid: 'other'});
        server.respond();
        await vi.waitFor(() => expect(server.requests).toHaveLength(3));
        await source.abortTile(params);
        await expect(first).rejects.toThrow(expect.objectContaining({name: ABORT_ERROR}));
        expect(server.requests[2].aborted).not.toBe(true);
        server.respond();
        const result = await second as WorkerTileWithData;
        expect(roofCapVertices(result.buckets[0] as FillExtrusionBucket).some(cap => cap.fraction === 1)).toBe(true);
    });

    test('aborting the last consumer cancels its pending neighbour', async () => {
        serveBuildingTile(server, [3796, 1000, 4160, 1400]);
        const source = new VectorTileWorkerSource(tileRequestActor(), buildingLayerIndex('hipped'), []);
        const params = buildingParams(0);
        const loading = source.loadTile(params);
        server.respond();
        await vi.waitFor(() => expect(server.requests).toHaveLength(2));
        await source.abortTile(params);
        await expect(loading).rejects.toThrow(expect.objectContaining({name: ABORT_ERROR}));
        expect(server.requests[1].aborted).toBe(true);
        server.respondImmediately = true;
        serveBuildingTile(server, [-64, 1000, 300, 1400], 1);
        expect(roofCapVertices(await loadBucket(source, 0)).some(cap => cap.fraction === 1)).toBe(true);
    });

    test('VectorTileWorkerSource gives a building split between two tiles the roof of its whole outline in both', async () => {
        server.respondImmediately = true;
        serveBuildingTile(server, [3796, 1000, 4160, 1400], 0);
        serveBuildingTile(server, [-64, 1000, 300, 1400], 1);
        const source = new VectorTileWorkerSource(tileRequestActor(), buildingLayerIndex('hipped'), []);

        for (const [x, border] of [[0, EXTENT], [1, 0]]) {
            const caps = roofCapVertices(await loadBucket(source, x));

            expect(caps.some(({fraction}) => fraction === 1)).toBe(true);
            for (const cap of caps) {
                expect(cap.fraction).toBeCloseTo(Math.min(400 - Math.abs(cap.y - 2400), 600 - Math.abs(cap.x - border)) / 400, 2);
            }
        }
    });

    test('VectorTileWorkerSource gives a building split between two max-zoom tiles the roof of its whole outline in the tiles sliced from both', async () => {
        server.respondImmediately = true;
        serveBuildingTile(server, [3796, 1000, 4160, 1400], 0);
        serveBuildingTile(server, [-64, 1000, 300, 1400], 1);
        const source = new VectorTileWorkerSource(tileRequestActor(), buildingLayerIndex('hipped'), []);

        for (const [x, border] of [[1, EXTENT], [2, 0]]) {
            const caps = roofCapVertices(await loadOverzoomedBucket(server, source, 15, x));

            expect(caps.some(({fraction}) => fraction === 1)).toBe(true);
            for (const cap of caps) {
                expect(cap.fraction).toBeCloseTo(Math.min(800 - Math.abs(cap.y - 4800), 1200 - Math.abs(cap.x - border)) / 800, 2);
            }
        }
    });

    test('VectorTileWorkerSource gives a building a flat cap at every overzoomed level where the tile holding the rest of it fails to load', async () => {
        server.respondImmediately = true;
        serveBuildingTile(server, [-64, 400, 100, 500]);
        server.respondWith('http://localhost:2900/14/16383/0.pbf', [500, {}, '']);
        const source = new VectorTileWorkerSource(tileRequestActor(), buildingLayerIndex('gabled'), []);

        for (const z of [15, 16]) {
            const caps = roofCapVertices(await loadOverzoomedBucket(server, source, z, 0));

            expect(caps.length).toBeGreaterThan(0);
            for (const {fraction} of caps) {
                expect(fraction).toBeCloseTo(0.5, 3);
            }
        }
    });

    test('VectorTileWorkerSource keeps the outlines of a reloaded tile without asking for its neighbours again', async () => {
        server.respondImmediately = true;
        serveBuildingTile(server, [3796, 1000, 4160, 1400], 0);
        serveBuildingTile(server, [-64, 1000, 300, 1400], 1);
        const actor = tileRequestActor();
        const source = new VectorTileWorkerSource(actor, buildingLayerIndex('hipped'), []);
        const loaded = roofCapVertices(await loadBucket(source, 0));
        vi.mocked(actor.sendAsync).mockClear();

        const {buckets} = await source.reloadTile({
            source: 'source',
            uid: '14/0',
            tileID: new OverscaledTileID(14, 0, 14, 0, 0),
            subdivisionGranularity: SubdivisionGranularitySetting.noSubdivision,
        } as any as WorkerTileParameters) as WorkerTileWithData;

        expect(actor.sendAsync).not.toHaveBeenCalledWith(expect.objectContaining({type: MessageType.getTileRequest}));
        expect(roofCapVertices(buckets[0] as FillExtrusionBucket)).toEqual(loaded);
    });
});
