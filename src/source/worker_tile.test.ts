import {describe, test, expect, vi} from 'vitest';
import {WorkerTile} from '../source/worker_tile.ts';
import {type Feature, GeoJSONWrapper, type VectorTileLike, fromVectorTileJs} from '@maplibre/vt-pbf';
import {VectorTile} from '@mapbox/vector-tile';
import {PbfReader} from 'pbf';
import {OverscaledTileID} from '../tile/tile_id.ts';
import {StyleLayerIndex} from '../style/style_layer_index.ts';
import {MessageType} from '../util/actor_messages.ts';
import {SubdivisionGranularitySetting} from '../render/subdivision_granularity_settings.ts';
import {createFakeActor} from '../util/test/util.ts';
import {Color} from '@maplibre/maplibre-gl-style-spec';

import type {WorkerTileParameters} from './worker_source.ts';
import type {CircleBucket} from '../data/bucket/circle_bucket.ts';
import type {CircleStyleLayer} from '../style/style_layer/circle_style_layer.ts';
import type {EvaluationParameters} from '../style/evaluation_parameters.ts';
import type {PossiblyEvaluated} from '../style/properties.ts';
import type {CirclePaintProps, CirclePaintPropsPossiblyEvaluated} from '../style/style_layer/circle_style_layer_properties.g.ts';
import type {SymbolLayoutProps, SymbolLayoutPropsPossiblyEvaluated} from '../style/style_layer/symbol_style_layer_properties.g.ts';

function createWorkerTile(params?: {globalState?: Record<string, any>; promoteId?: WorkerTileParameters['promoteId']}): WorkerTile {
    return new WorkerTile({
        uid: '',
        zoom: 0,
        maxZoom: 20,
        tileSize: 512,
        source: 'source',
        tileID: new OverscaledTileID(1, 0, 1, 1, 1),
        overscaling: 1,
        globalState: params?.globalState,
        promoteId: params?.promoteId
    } as any as WorkerTileParameters);
}

function createWrapper() {
    return new GeoJSONWrapper([{
        type: 1,
        geometry: [[0, 0]],
        tags: {}
    }]);
}

function createLineWrapper() {
    return new GeoJSONWrapper([{
        type: 2,
        geometry: [[0, 0], [1, 1]],
        tags: {}
    } as any as Feature]);
}

describe('worker tile', () => {
    test('keeps feature index entries aligned with layer families when an empty bucket is skipped', async () => {
        const layerIndex = new StyleLayerIndex([
            {id: 'filtered', source: 'source', type: 'circle', filter: ['has', 'missing']},
            {id: 'points', source: 'source', type: 'circle'},
            {id: 'outline', source: 'source', type: 'circle', paint: {'circle-stroke-width': 1}},
            {id: 'density', source: 'source', type: 'heatmap'}
        ]);

        const result = await createWorkerTile().parse(createWrapper(), layerIndex, [], createFakeActor(), {
            ...SubdivisionGranularitySetting.noSubdivision, circle: 7
        });

        expect(result.featureIndex.bucketLayerIDs).toEqual([['filtered'], ['points', 'outline'], ['density']]);
        expect(result.buckets).toMatchObject([
            {index: 1, layerIds: ['points', 'outline'], layoutVertexArray: {length: 4}},
            {index: 2, layerIds: ['density'], points: {layoutVertexArray: {length: 64}}}
        ]);
    });

    test('WorkerTile.parse layer with layout property', async () => {
        const layerIndex = new StyleLayerIndex([{
            id: 'test',
            source: 'source',
            type: 'line',
            layout: {
                'line-join': 'bevel'
            }
        }]);

        const tile = createWorkerTile();
        const result = await tile.parse(createLineWrapper(), layerIndex, [], {} as any, SubdivisionGranularitySetting.noSubdivision);
        expect(result.buckets[0]).toBeTruthy();
        expect(result.buckets[0].layers[0].layout._values['line-join'].value.value).toBe('bevel');
    });

    test('WorkerTile.parse layer with layout property using global-state', async () => {
        const layerIndex = new StyleLayerIndex([{
            id: 'test',
            source: 'source',
            type: 'line',
            layout: {
                'line-join': ['global-state', 'test']
            }
        }], {test: 'bevel'});

        const tile = createWorkerTile({
            globalState: {test: 'bevel'}
        });
        const result = await tile.parse(createLineWrapper(), layerIndex, [], {} as any, SubdivisionGranularitySetting.noSubdivision);
        expect(result.buckets[0]).toBeTruthy();
        expect(result.buckets[0].layers[0].layout._values['line-join'].value.value).toBe('bevel');
    });

    test('WorkerTile.parse layer with paint property using global-state', async () => {
        const layerIndex = new StyleLayerIndex([{
            id: 'test',
            source: 'source',
            type: 'fill-extrusion',
            paint: {
                'fill-extrusion-height': ['global-state', 'test']
            }
        }], {test: 1});

        const tile = createWorkerTile({
            globalState: {test: 1}
        });
        const result = await tile.parse(createLineWrapper(), layerIndex, [], {} as any, SubdivisionGranularitySetting.noSubdivision);
        expect(result.buckets[0]).toBeTruthy();
        expect(result.buckets[0].layers[0].paint._values['fill-extrusion-height'].value.value).toBe(1);
    });

    test('WorkerTile.parse skips hidden layers', async () => {
        const layerIndex = new StyleLayerIndex([{
            id: 'test-hidden',
            source: 'source',
            type: 'fill',
            layout: {visibility: 'none'}
        }]);

        const tile = createWorkerTile();
        const result = await tile.parse(createWrapper(), layerIndex, [], {} as any, SubdivisionGranularitySetting.noSubdivision);
        expect(result.buckets).toHaveLength(0);
    });

    test('WorkerTile.parse skips layers without a corresponding source layer', async () => {
        const layerIndex = new StyleLayerIndex([{
            id: 'test',
            source: 'source',
            'source-layer': 'nonesuch',
            type: 'fill'
        }]);

        const tile = createWorkerTile();
        const result = await tile.parse({layers: {}}, layerIndex, [], {} as any, SubdivisionGranularitySetting.noSubdivision);
        expect(result.buckets).toHaveLength(0);
    });

    test('WorkerTile.parse warns once when encountering a v1 vector tile layer', async () => {
        const layerIndex = new StyleLayerIndex([{
            id: 'test',
            source: 'source',
            'source-layer': 'test',
            type: 'fill'
        }]);

        const data = {
            layers: {
                test: {
                    version: 1
                }
            }
        } as any as VectorTileLike;

        const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});

        const tile = createWorkerTile();
        await tile.parse(data, layerIndex, [], {} as any, SubdivisionGranularitySetting.noSubdivision);
        expect(spy.mock.calls[0][0]).toMatch(/does not use vector tile spec v2/);
    });

    test('WorkerTile.parse would request all types of dependencies', async () => {
        const tile = createWorkerTile();
        const layerIndex = new StyleLayerIndex([{
            id: '1',
            type: 'fill',
            source: 'source',
            'source-layer': 'test',
            paint: {
                'fill-pattern': 'hello'
            }
        }, {
            id: 'test',
            source: 'source',
            'source-layer': 'test',
            type: 'symbol',
            layout: {
                'icon-image': 'hello',
                'text-font': ['StandardFont-Bold'],
                'text-field': '{name}'
            }
        }, {
            id: 'line-layer',
            type: 'line',
            source: 'source',
            'source-layer': 'test',
            paint: {
                'line-dasharray': ['case', ['has', 'road_type'], ['literal', [2, 1]], ['literal', [1, 2]]]
            }
        }, {
            id: 'constant-dashes',
            type: 'line',
            source: 'source',
            'source-layer': 'test',
            paint: {'line-dasharray': [4, 4]}
        }, {
            id: 'point',
            type: 'circle',
            source: 'source',
            'source-layer': 'test'
        }]);

        const data = {
            layers: {
                test: {
                    version: 2,
                    name: 'test',
                    extent: 8192,
                    length: 1,
                    feature: (featureIndex: number) => ({
                        extent: 8192,
                        type: 1,
                        id: featureIndex,
                        properties: {
                            name: 'test'
                        },
                        loadGeometry () {
                            return [[{x: 0, y: 0}]];
                        }
                    })
                }
            }
        } as any as VectorTileLike;

        const sendAsync = vi.fn().mockImplementation((message: {type: string; data: any}) => {
            if (message.type === MessageType.getImages) {
                return Promise.resolve({'hello': {width: 1, height: 1, data: new Uint8Array([0])}});
            } else if (message.type === MessageType.getGlyphs) {
                return Promise.resolve({'StandardFont-Bold': {default: {'e': {id: 101, bitmap: {width: 1, height: 1, data: new Uint8Array([0])}, metrics: {width: 1, height: 1, left: 0, top: 0, advance: 1}}}}});
            } else if (message.type === MessageType.getDashes) {
                return Promise.resolve({
                    '2,1,false': {y: 0, height: 16, width: 256},
                    '1,2,false': {y: 16, height: 16, width: 256}
                });
            }
        });

        const actorMock = {
            sendAsync
        };
        const result = await tile.parse(data, layerIndex, ['hello'], actorMock, SubdivisionGranularitySetting.noSubdivision);
        expect(result.buckets).toMatchObject([
            {index: 0, layerIds: ['1']},
            {index: 1, layerIds: ['test']},
            {index: 3, layerIds: ['point']}
        ]);
        expect(sendAsync).toHaveBeenCalledTimes(4); // icons, patterns, glyphs, dashes
        expect(sendAsync).toHaveBeenCalledWith(expect.objectContaining({type: 'GI', data: expect.objectContaining({'icons': ['hello'], 'type': 'icons'})}), expect.any(Object));
        expect(sendAsync).toHaveBeenCalledWith(expect.objectContaining({type: 'GI', data: expect.objectContaining({'icons': ['hello'], 'type': 'patterns'})}), expect.any(Object));
        expect(sendAsync).toHaveBeenCalledWith(expect.objectContaining({type: 'GG', data: expect.objectContaining({'source': 'source', 'type': 'glyphs', 'stacks': {'StandardFont-Bold': {default: ['t', 'e', 's'], vertical: []}}})}), expect.any(Object));
        expect(sendAsync).toHaveBeenCalledWith(expect.objectContaining({
            type: MessageType.getDashes,
            data: expect.objectContaining({dashes: {'1,2,false': {dasharray: [1, 2], round: false}}})
        }), expect.any(Object));
    });

    test('WorkerTile.parse would cancel and only event once on repeated reparsing', async () => {
        const tile = createWorkerTile();
        const layerIndex = new StyleLayerIndex([{
            id: '1',
            type: 'fill',
            source: 'source',
            'source-layer': 'test',
            paint: {
                'fill-pattern': 'hello'
            }
        }, {
            id: 'test',
            source: 'source',
            'source-layer': 'test',
            type: 'symbol',
            layout: {
                'icon-image': 'hello',
                'text-font': ['StandardFont-Bold'],
                'text-field': '{name}'
            }
        }]);

        const data = {
            layers: {
                test: {
                    version: 2,
                    name: 'test',
                    extent: 8192,
                    length: 1,
                    feature: (featureIndex: number) => ({
                        extent: 8192,
                        type: 1,
                        id: featureIndex,
                        properties: {
                            name: 'test'
                        },
                        loadGeometry () {
                            return [[{x: 0, y: 0}]];
                        }
                    })
                }
            }
        } as any as VectorTileLike;

        let cancelCount = 0;
        const actorMock = createFakeActor(undefined, () => { cancelCount += 1; });
        const sendAsync = actorMock.sendAsync;
        const onSettled = vi.fn();
        tile.parse(data, layerIndex, ['hello'], actorMock, SubdivisionGranularitySetting.noSubdivision).then(onSettled, onSettled);
        tile.parse(data, layerIndex, ['hello'], actorMock, SubdivisionGranularitySetting.noSubdivision).then(onSettled, onSettled);
        const result = await tile.parse(data, layerIndex, ['hello'], actorMock, SubdivisionGranularitySetting.noSubdivision);
        expect(onSettled).not.toHaveBeenCalled();
        expect(result).toBeDefined();
        expect(cancelCount).toBe(6);
        expect(sendAsync).toHaveBeenCalledTimes(9);
        expect(sendAsync).toHaveBeenCalledWith(expect.objectContaining({data: expect.objectContaining({'icons': ['hello'], 'type': 'icons'})}), expect.any(Object));
        expect(sendAsync).toHaveBeenCalledWith(expect.objectContaining({data: expect.objectContaining({'icons': ['hello'], 'type': 'patterns'})}), expect.any(Object));
        expect(sendAsync).toHaveBeenCalledWith(expect.objectContaining({data: expect.objectContaining({'source': 'source', 'type': 'glyphs', 'stacks': {'StandardFont-Bold': {default: ['t', 'e', 's'], vertical: []}}})}), expect.any(Object));
    });

    test('WorkerTile.parse passes global-state to layout properties', async () => {
        const globalState = {} as any;
        const layerIndex = new StyleLayerIndex([
            {
                id: 'layer-id',
                type: 'symbol',
                source: 'source',
                layout: {
                    'text-size': ['global-state', 'size']
                }
            }
        ], globalState);

        const tile = createWorkerTile({globalState});
        globalState.size = 12;
        await tile.parse(createLineWrapper(), layerIndex, [], {} as any, SubdivisionGranularitySetting.noSubdivision);
        const layer = layerIndex._layers['layer-id'];
        layer.recalculate({} as EvaluationParameters, []);
        const layout = layer.layout as PossiblyEvaluated<SymbolLayoutProps, SymbolLayoutPropsPossiblyEvaluated>;
        expect(layout.get('text-size').evaluate({} as any, {})).toBe(12);
    });

    test('WorkerTile.parse passes global-state to paint properties', async () => {
        const layerIndex = new StyleLayerIndex([
            {
                id: 'circle',
                type: 'circle',
                source: 'source',
                paint: {
                    'circle-color': ['global-state', 'color'],
                    'circle-radius': ['global-state', 'radius']
                }
            }
        ], {radius: 15, color: '#FF0000'});

        const tile = createWorkerTile({});
        await tile.parse(createLineWrapper(), layerIndex, [], {} as any, SubdivisionGranularitySetting.noSubdivision);
        const layer = layerIndex._layers['circle'];
        layer.recalculate({zoom: 0} as EvaluationParameters, []);
        const paint = layer.paint as PossiblyEvaluated<CirclePaintProps, CirclePaintPropsPossiblyEvaluated>;
        expect(paint.get('circle-color').evaluate({} as any, {})).toEqual(new Color(1, 0, 0, 1));
        expect(paint.get('circle-radius').evaluate({} as any, {})).toBe(15);
    });

    test('WorkerTile.parse matches string ids promoted with promoteId in GeoJSON filters', async () => {
        const ids = ['ak1', '101', '12-a', 7, 'ak2'];
        const wrapper = new GeoJSONWrapper(ids.map((id, i) => ({type: 1, id, geometry: [[i, 0]], tags: {id}} as any as Feature)));
        const layerIndex = new StyleLayerIndex([{
            id: 'circle',
            type: 'circle',
            source: 'source',
            filter: ['in', ['id'], ['literal', ['ak1', '101', '12-a', 7]]]
        }]);

        const tile = createWorkerTile({promoteId: 'id'});
        const result = await tile.parse(wrapper, layerIndex, [], {} as any, SubdivisionGranularitySetting.noSubdivision);
        expect((result.buckets[0] as CircleBucket<CircleStyleLayer>).layoutVertexArray).toHaveLength(4 * 4);
    });

    test('WorkerTile.parse keeps the GeoJSON id when promoteId has no key for the GeoJSON layer', async () => {
        const wrapper = new GeoJSONWrapper([1, 2].map(id => ({type: 1, id, geometry: [[id, 0]], tags: {name: `n${id}`}} as any as Feature)));
        const layerIndex = new StyleLayerIndex([{
            id: 'circle',
            type: 'circle',
            source: 'source',
            filter: ['==', ['id'], 1]
        }]);

        const tile = createWorkerTile({promoteId: {roads: 'name'}});
        const result = await tile.parse(wrapper, layerIndex, [], {} as any, SubdivisionGranularitySetting.noSubdivision);
        expect((result.buckets[0] as CircleBucket<CircleStyleLayer>).layoutVertexArray).toHaveLength(4);
    });

    test('WorkerTile.parse keeps the tile id for vector tile filters with promoteId', async () => {
        const layer = new GeoJSONWrapper([{type: 1, id: 5, geometry: [[0, 0]], tags: {id: 'x'}} as any as Feature]);
        layer.name = 'layer';
        const vectorTile = new VectorTile(new PbfReader(fromVectorTileJs({layers: {layer}})));
        const layerIndex = new StyleLayerIndex([
            {id: 'tile-id', type: 'circle', source: 'source', 'source-layer': 'layer', filter: ['==', ['id'], 5]},
            {id: 'promoted-id', type: 'circle', source: 'source', 'source-layer': 'layer', filter: ['==', ['id'], 'x']}
        ]);

        const tile = createWorkerTile({promoteId: 'id'});
        const result = await tile.parse(vectorTile, layerIndex, [], {} as any, SubdivisionGranularitySetting.noSubdivision);
        expect((result.buckets.find(b => b.layerIds[0] === 'tile-id') as CircleBucket<CircleStyleLayer>).layoutVertexArray).toHaveLength(4);
        expect(result.buckets.find(b => b.layerIds[0] === 'promoted-id')).toBeUndefined();
    });
});
