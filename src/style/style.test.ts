import {describe, beforeEach, afterEach, test, expect, vi, type MockInstance} from 'vitest';
import {Style} from './style.ts';
import {TileManager} from '../tile/tile_manager.ts';
import {StyleLayer} from './style_layer.ts';
import {ErrorEvent, Event} from '../util/evented.ts';
import {MapSourceDataEvent} from '../ui/events.ts';
import {RGBAImage} from '../util/image.ts';
import {rtlMainThreadPluginFactory} from '../source/rtl_text_plugin_main_thread.ts';
import {browser} from '../util/browser.ts';
import {OverscaledTileID} from '../tile/tile_id.ts';
import {fakeServer, type FakeServer} from 'nise';
import {ImageRequest} from '../util/image_request.ts';
import {EvaluationParameters} from './evaluation_parameters.ts';
import {Color, type Feature, type LayerSpecification, type GeoJSONSourceSpecification, type FilterSpecification, type SourceSpecification, type StyleSpecification, type SymbolLayerSpecification, type SkySpecification, type CameraFunctionSpecification} from '@maplibre/maplibre-gl-style-spec';
import {StubMap, createTestCamera, sleep, waitForEvent} from '../util/test/util.ts';
import {setNow, restoreNow} from '../util/time_control.ts';
import {RTLPluginLoadedEventName} from '../source/rtl_text_plugin_status.ts';
import {MessageType} from '../util/actor_messages.ts';
import {createMapStore} from '../store/map_state.ts';

import type {PossiblyEvaluated} from './properties.ts';
import type {ProjectedCamera} from '../camera/projected_camera.ts';
import type {SymbolLayoutProps, SymbolLayoutPropsPossiblyEvaluated} from './style_layer/symbol_style_layer_properties.g.ts';
import type {CirclePaintProps, CirclePaintPropsPossiblyEvaluated} from './style_layer/circle_style_layer_properties.g.ts';
import type {Tile} from '../tile/tile.ts';
import type {GeoJSONSource} from '../source/geojson_source.ts';
import type {CanvasSource} from '../source/canvas_source.ts';
import type {AJAXError} from '../util/ajax.ts';
import type Point from '@mapbox/point-geometry';
import type {BackgroundStyleLayer} from './style_layer/background_style_layer.ts';
import type {LineStyleLayer} from './style_layer/line_style_layer.ts';
import type {WorldCoordinateHelper} from '../geo/world_types.ts';

function createStyleJSON(properties?): StyleSpecification {
    return {
        'version': 8,
        'sources': {},
        'layers': [],
        ...properties,
    };
}

function createSource() {
    return {
        type: 'vector',
        minzoom: 1,
        maxzoom: 10,
        attribution: 'MapLibre',
        tiles: ['http://example.com/{z}/{x}/{y}.png']
    } as any as SourceSpecification;
}

function createGeoJSONSource(): GeoJSONSourceSpecification {
    return {
        'type': 'geojson',
        'data': {
            'type': 'FeatureCollection',
            'features': []
        }
    };
}

const mixedLegacyAndExpressionFilter = [
    'all',
    ['==', ['get', 'class'], 'rail'],
    ['in', 'name', '']
] as any as FilterSpecification;

const getStubMap = () => new StubMap() as any;

function createStyle(map = getStubMap()) {
    const style = new Style(map, createMapStore());
    map.style = style;
    return style;
}

let server: FakeServer;
let mockConsoleError: MockInstance;

beforeEach(() => {
    global.fetch = null;
    server = fakeServer.create();
    ImageRequest.resetRequestQueue();
    mockConsoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
    server.restore();
    mockConsoleError.mockRestore();
});

describe('Style', () => {
    test('RTL plugin load reloads vector source but not raster source', async() => {
        const map = getStubMap();
        const style = new Style(map, createMapStore());
        map.style = style;
        style.loadJSON({
            'version': 8,
            'sources': {
                'raster': {
                    type: 'raster',
                    tiles: ['http://tiles.server']
                },
                'vector': {
                    type: 'vector',
                    tiles: ['http://tiles.server']
                }
            },
            'layers': [{
                'id': 'raster',
                'type': 'raster',
                'source': 'raster'
            }]
        });

        await style.once('style.load');
        vi.spyOn(style.tileManagers['raster'], 'reload');
        vi.spyOn(style.tileManagers['vector'], 'reload');

        rtlMainThreadPluginFactory().fire(new Event(RTLPluginLoadedEventName));

        expect(style.tileManagers['raster'].reload).not.toHaveBeenCalled();
        expect(style.tileManagers['vector'].reload).toHaveBeenCalled();
    });
});

describe('Style.loadURL', () => {
    test('fires "dataloading"', () => {
        const style = new Style(getStubMap(), createMapStore());
        const spy = vi.fn();

        style.on('dataloading', spy);
        style.loadURL('style.json');

        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy.mock.calls[0][0].target).toBe(style);
        expect(spy.mock.calls[0][0].dataType).toBe('style');
    });

    test('transforms style URL before request', () => {
        const map = getStubMap();
        const spy = vi.spyOn(map._requestManager, 'transformRequest');

        const style = new Style(map, createMapStore());
        style.loadURL('style.json');

        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy.mock.calls[0][0]).toBe('style.json');
        expect(spy.mock.calls[0][1]).toBe('Style');
    });

    test('can asynchronously transform style request', async () => {
        server.respondWith('style.json', JSON.stringify(createStyleJSON()));

        const map = getStubMap();
        map._requestManager.transformRequest = async (url, type) => ({
            url,
            type,
            headers: {Authorization: 'Bearer token'}
        });

        const style = new Style(map, createMapStore());
        style.loadURL('style.json');
        await sleep(0);
        server.respond();
        await waitForEvent(style, 'data', (event) => event.dataType === 'style');

        expect(server.requests[0].url).toBe('style.json');
        expect(server.requests[0].requestHeaders.Authorization).toBe('Bearer token');
    });

    test('validates the style', async () => {
        const style = new Style(getStubMap(), createMapStore());

        const errorPromise = style.once('error');

        style.loadURL('style.json');
        server.respondWith(JSON.stringify(createStyleJSON({version: 'invalid'})));
        await sleep(0);
        server.respond();

        const {error} = await errorPromise;
        expect(error).toBeTruthy();
        expect(error.message).toMatch(/version/);
    });

    test('cancels pending requests if removed', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadURL('style.json');
        await sleep(0);
        style._remove();
        expect((server.lastRequest as any).aborted).toBe(true);
    });

    test('does not fire an error if removed', async () => {
        const style = new Style(getStubMap(), createMapStore());
        const spy = vi.fn();

        style.on('error', spy);
        style.loadURL('style.json');
        style._remove();
        await sleep(0);

        expect(spy).not.toHaveBeenCalled();
    });

    test('fires an error if the request fails', async () => {
        const style = new Style(getStubMap(), createMapStore());
        const errorStatus = 400;

        const promise = style.once('error');
        style.loadURL('style.json');
        server.respondWith(request => { request.respond(errorStatus); });
        await sleep(0);
        server.respond();
        const {error} = await promise;

        expect(error).toBeTruthy();
        expect((error as AJAXError).status).toBe(errorStatus);
    });

    test('does not throw if request is pending when removed', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());
        await style.once('style.load');

        const errorHandler = vi.fn();
        style.on('error', errorHandler);

        style.loadURL('style.json');
        style._remove();

        expect(errorHandler).not.toHaveBeenCalled();
    });
});

describe('Style.loadJSON', () => {
    test('serialize() returns undefined until style is loaded', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());
        expect(style.serialize()).toBeUndefined();
        await style.once('style.load');
        expect(style.serialize()).toEqual(createStyleJSON());
    });

    test('loads a style whose filter mixes legacy and expression syntax, warning instead of blanking the map', async () => {
        const style = new Style(getStubMap(), createMapStore());
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const errorSpy = vi.fn();
        style.on('error', errorSpy);

        style.loadJSON(createStyleJSON({
            sources: {geojson: createGeoJSONSource()},
            layers: [{id: 'symbol', type: 'symbol', source: 'geojson', filter: mixedLegacyAndExpressionFilter}]
        }));

        await style.once('style.load');

        expect(errorSpy).not.toHaveBeenCalled();
        expect(style.getLayer('symbol')).toBeTruthy();
        expect(style.getFilter('symbol')).toEqual(mixedLegacyAndExpressionFilter);
        expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Mixing deprecated filter syntax with expression syntax'));
    });

    test('fires "dataloading" (synchronously)', () => {
        const style = new Style(getStubMap(), createMapStore());
        const spy = vi.fn();

        style.on('dataloading', spy);
        style.loadJSON(createStyleJSON());

        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy.mock.calls[0][0].target).toBe(style);
        expect(spy.mock.calls[0][0].dataType).toBe('style');
    });

    test('fires "data" (asynchronously)', async () => {
        const style = new Style(getStubMap(), createMapStore());

        style.loadJSON(createStyleJSON());

        const e = await style.once('data');
        expect(e.target).toBe(style);
        expect(e.dataType).toBe('style');
    });

    test('fires "data" when the sprite finishes loading', async () => {
        // Stubbing to bypass Web APIs that supported by jsdom:
        // * `URL.createObjectURL` in ajax.getImage (https://github.com/tmpvar/jsdom/issues/1721)
        // * `canvas.getContext('2d')` in browser.getImageData
        vi.spyOn(browser, 'getImageData');
        // stub Image so we can invoke 'onload'
        // https://github.com/jsdom/jsdom/commit/58a7028d0d5b6aacc5b435daee9fd8f9eacbb14c

        server.respondWith('GET', 'http://example.com/sprite.png', new ArrayBuffer(8));
        server.respondWith('GET', 'http://example.com/sprite.json', '{}');

        const style = new Style(getStubMap(), createMapStore());

        style.loadJSON({
            'version': 8,
            'sources': {},
            'layers': [],
            'sprite': 'http://example.com/sprite'
        });

        style.once('error', (e) => expect(e).toBeFalsy());

        const e = await style.once('data');
        expect(e.target).toBe(style);
        expect(e.dataType).toBe('style');

        const promise = style.once('data');
        await sleep(0);
        server.respond();

        await promise;
        expect(e.target).toBe(style);
        expect(e.dataType).toBe('style');
    });

    test('Validate sprite image extraction', async () => {
        // Stubbing to bypass Web APIs that supported by jsdom:
        // * `URL.createObjectURL` in ajax.getImage (https://github.com/tmpvar/jsdom/issues/1721)
        // * `canvas.getContext('2d')` in browser.getImageData
        vi.spyOn(browser, 'getImageData');
        // stub Image so we can invoke 'onload'
        // https://github.com/jsdom/jsdom/commit/58a7028d0d5b6aacc5b435daee9fd8f9eacbb14c

        server.respondWith('GET', 'http://example.com/sprite.png', new ArrayBuffer(8));
        server.respondWith('GET', 'http://example.com/sprite.json', '{"image1": {"width": 1, "height": 1, "x": 0, "y": 0, "pixelRatio": 1.0}}');

        const style = new Style(getStubMap(), createMapStore());

        style.loadJSON({
            'version': 8,
            'sources': {},
            'layers': [],
            'sprite': 'http://example.com/sprite'
        });

        const firstDataEvent = await style.once('data');
        expect(firstDataEvent.target).toBe(style);
        expect(firstDataEvent.dataType).toBe('style');

        const secondDataPromise = style.once('data');

        await sleep(0);
        server.respond();

        const secondDateEvent = await secondDataPromise;
        expect(secondDateEvent.target).toBe(style);
        expect(secondDateEvent.dataType).toBe('style');
        const response = await style.imageManager.getImages(['image1']);
        const image = response['image1'];
        expect(image.data).toBeInstanceOf(RGBAImage);
        expect(image.data.width).toBe(1);
        expect(image.data.height).toBe(1);
        expect(image.pixelRatio).toBe(1);
    });

    test('validates the style', async () => {
        const style = new Style(getStubMap(), createMapStore());

        const promise = style.once('error');
        style.loadJSON(createStyleJSON({version: 'invalid'}));
        const {error} = await promise;

        expect(error).toBeTruthy();
        expect(error.message).toMatch(/version/);
    });

    test('creates sources', async () => {
        const style = createStyle();

        style.loadJSON({...createStyleJSON(), 'sources': {
            'mapLibre': {
                'type': 'vector',
                'tiles': []
            }
        }});

        await style.once('style.load');
        expect(style.tileManagers['mapLibre']).toBeInstanceOf(TileManager);
    });

    test('creates layers', async () => {
        const style = createStyle();

        style.loadJSON({
            'version': 8,
            'sources': {
                'foo': {
                    'type': 'vector'
                }
            },
            'layers': [{
                'id': 'fill',
                'source': 'foo',
                'source-layer': 'source-layer',
                'type': 'fill'
            }]
        });

        await style.once('style.load');
        expect(style.getLayer('fill')).toBeInstanceOf(StyleLayer);
    });

    test('transforms sprite json and image URLs before request', async () => {
        const map = getStubMap();
        const transformSpy = vi.spyOn(map._requestManager, 'transformRequest');
        const style = createStyle(map);

        style.loadJSON({...createStyleJSON(), 'sprite': 'http://example.com/sprites/bright-v8'});

        await style.once('style.load');

        expect(transformSpy).toHaveBeenCalledTimes(2);
        expect(transformSpy.mock.calls[0][0]).toBe('http://example.com/sprites/bright-v8.json');
        expect(transformSpy.mock.calls[0][1]).toBe('SpriteJSON');
        expect(transformSpy.mock.calls[1][0]).toBe('http://example.com/sprites/bright-v8.png');
        expect(transformSpy.mock.calls[1][1]).toBe('SpriteImage');
    });

    test('emits an error on non-existent vector source layer', async () => {
        const style = createStyle();
        style.loadJSON(createStyleJSON({
            sources: {
                '-source-id-': {type: 'vector', tiles: []}
            },
            layers: []
        }));

        await style.once('style.load');
        style.removeSource('-source-id-');

        const source = createSource();
        source['vector_layers'] = [{id: 'green'}];
        style.addSource('-source-id-', source);
        style.addLayer({
            'id': '-layer-id-',
            'type': 'circle',
            'source': '-source-id-',
            'source-layer': '-source-layer-'
        });
        style.update({} as EvaluationParameters);

        const event = await style.once('error');
        const err = event.error;
        expect(err).toBeTruthy();
        expect(err.toString()).toContain('-source-layer-');
        expect(err.toString()).toContain('-source-id-');
        expect(err.toString()).toContain('-layer-id-');
    });

    test('sets up layer event forwarding', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({
            layers: [{
                id: 'background',
                type: 'background'
            }]
        }));

        const errorPromise = style.once('error');

        await style.once('style.load');
        style._layers.background.fire(new ErrorEvent(new Error('test'), {mapLibre: true}));

        const e = await errorPromise;
        expect((e as any).layer).toEqual({id: 'background'});
        expect((e as any).mapLibre).toBeTruthy();
    });

    test('sets terrain if defined', async () => {
        const map = getStubMap();
        const style = new Style(map, createMapStore());
        map.setTerrain = vi.fn();
        style.loadJSON(createStyleJSON({
            sources: {'source-id': createGeoJSONSource()},
            terrain: {source: 'source-id', exaggeration: 0.33}
        }));

        await style.once('style.load');

        expect(style.map.setTerrain).toHaveBeenCalled();
    });

    test('sets state if defined', async () => {
        const map = getStubMap();
        const style = new Style(map, createMapStore());
        style.loadJSON(createStyleJSON({
            state: {
                foo: {
                    default: 'bar'
                }
            }
        }));

        await style.once('style.load');

        expect(style.getGlobalState()).toEqual({foo: 'bar'});
    });

    test('applies transformStyle function', async () => {
        const previousStyle = createStyleJSON({
            sources: {
                base: {
                    type: 'geojson',
                    data: {type: 'FeatureCollection', features: []}
                }
            },
            layers: [{
                id: 'layerId0',
                type: 'circle',
                source: 'base'
            }, {
                id: 'layerId1',
                type: 'circle',
                source: 'base'
            }]
        });

        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON(), {
            transformStyle: (prevStyle, nextStyle) => ({
                ...nextStyle,
                sources: {
                    ...nextStyle.sources,
                    base: prevStyle.sources.base
                },
                layers: [
                    ...nextStyle.layers,
                    prevStyle.layers[0]
                ]
            })
        }, previousStyle);

        await style.once('style.load');

        expect('base' in style.stylesheet.sources).toBeTruthy();
        expect(style.stylesheet.layers[0].id).toBe(previousStyle.layers[0].id);
        expect(style.stylesheet.layers).toHaveLength(1);
    });

    test('propagates global state object to layers', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(
            createStyleJSON({
                sources: {
                    'source-id': createGeoJSONSource()
                },
                layers: [
                    {
                        id: 'layer-id',
                        type: 'symbol',
                        source: 'source-id',
                        layout: {
                            'text-size': ['global-state', 'size']
                        }
                    }
                ]
            })
        );
        await style.once('style.load');
        // tests that reference to globalState is propagated to layers
        // by setting globalState property and checking if the new value
        // was used when evaluating the layer
        const globalState = {size: {default: 12}};
        style.setGlobalState(globalState);
        const layer = style.getLayer('layer-id');
        layer.recalculate({} as EvaluationParameters, []);
        const layout = layer.layout as PossiblyEvaluated<SymbolLayoutProps, SymbolLayoutPropsPossiblyEvaluated>;
        expect(layout.get('text-size').evaluate({} as Feature, {})).toBe(12);
    });

    test('propagates global state object to layers added after loading style', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(
            createStyleJSON({
                sources: {
                    'source-id': createGeoJSONSource()
                },
                layers: []
            })
        );
        await style.once('style.load');
        style.addLayer({
            id: 'layer-id',
            type: 'circle',
            source: 'source-id',
            paint: {
                'circle-color': ['global-state', 'color'],
                'circle-radius': ['global-state', 'radius']
            }
        });
        // tests that reference to globalState is propagated to layers
        // by setting globalState property and checking if the new value
        // was used when evaluating the layer
        const globalState = {color: {default: 'red'}, radius: {default: 12}};
        style.setGlobalState(globalState);
        style.update({} as EvaluationParameters);
        const paint = style.getLayer('layer-id').paint as PossiblyEvaluated<CirclePaintProps, CirclePaintPropsPossiblyEvaluated>;
        expect(paint.get('circle-color').evaluate({} as Feature, {})).toEqual(new Color(1, 0, 0, 1));
        expect(paint.get('circle-radius').evaluate({} as Feature, {})).toBe(12);
    });

    test('does not throw if request is pending when removed', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());
        await style.once('style.load');

        const errorHandler = vi.fn();
        style.on('error', errorHandler);

        style.loadJSON(
            createStyleJSON({
                sources: {
                    'source-id': createGeoJSONSource()
                },
            })
        );
        style._remove();

        expect(errorHandler).not.toHaveBeenCalled();
    });
});

describe('Style._load', () => {
    test('initiates sprite loading when it\'s present', () => {
        const style = new Style(getStubMap(), createMapStore());

        const prevStyleSpec = createStyleJSON({
            sprite: 'https://example.com/test1'
        });

        const nextStyleSpec = createStyleJSON({
            sprite: 'https://example.com/test2'
        });

        const _loadSpriteSpyOn = vi.spyOn(style, '_loadSprite');
        style._load(nextStyleSpec, {}, prevStyleSpec);

        expect(_loadSpriteSpyOn).toHaveBeenCalledTimes(1);
    });

    test('does not initiate sprite loading when it\'s absent (undefined)', () => {
        const style = new Style(getStubMap(), createMapStore());

        const prevStyleSpec = createStyleJSON({
            sprite: 'https://example.com/test1'
        });

        const nextStyleSpec = createStyleJSON({sprite: undefined});

        const _loadSpriteSpyOn = vi.spyOn(style, '_loadSprite');
        style._load(nextStyleSpec, {}, prevStyleSpec);

        expect(_loadSpriteSpyOn).not.toHaveBeenCalled();
    });

    test('layers are broadcasted to worker', () => {
        const style = new Style(getStubMap(), createMapStore());
        let dispatchType: string;
        let dispatchData;
        const styleSpec = createStyleJSON({
            layers: [{
                id: 'background',
                type: 'background'
            }]
        });

        const _broadcastSpyOn = vi.spyOn(style.dispatcher, 'broadcast')
            .mockImplementation((type, data) => {
                dispatchType = type;
                dispatchData = data;
                return Promise.resolve({} as any);
            });

        style._load(styleSpec, {});

        expect(_broadcastSpyOn).toHaveBeenCalled();
        expect(dispatchType).toBe(MessageType.setLayers);

        expect(dispatchData).toHaveLength(1);
        expect(dispatchData[0].id).toBe('background');

        // cleanup
        _broadcastSpyOn.mockRestore();
    });

    test('validate style when validate option is true', () => {
        const style = new Style(getStubMap(), createMapStore());
        const styleSpec = createStyleJSON({
            layers: [{
                id: 'background',
                type: 'background'
            }, {
                id: 'custom',
                type: 'custom'
            }]
        });
        const stub = vi.spyOn(console, 'error').mockImplementation(() => {});

        style._load(styleSpec, {validate: true});

        // 1. layers[1]: missing required property "source"
        // 2. layers[1].type: expected one of [fill, line, symbol, circle, heatmap, fill-extrusion, raster, hillshade, background], "custom" found
        expect(stub).toHaveBeenCalledTimes(2);

        // cleanup
        stub.mockReset();
    });

    test('layers are NOT serialized immediately after creation', () => {
        const style = new Style(getStubMap(), createMapStore());
        const styleSpec = createStyleJSON({
            layers: [{
                id: 'background',
                type: 'background'
            }, {
                id: 'custom',
                type: 'custom'
            }]
        });

        style._load(styleSpec, {validate: false});
        expect(style._serializedLayers).toBeNull();
    });

    test('projection is mercator if not specified', () => {
        const style = new Style(getStubMap(), createMapStore());
        const styleSpec = createStyleJSON({
            layers: [{
                id: 'background',
                type: 'background'
            }]
        });

        style._load(styleSpec, {validate: false});
        expect(style.projection.name).toBe('mercator');
        expect(style.serialize().projection).toBeUndefined();
    });

    test('evaluates a projection from the global state without a warning', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const style = new Style(getStubMap(), createMapStore());
        const styleSpec = createStyleJSON({
            state: {projectionType: {default: 'vertical-perspective'}},
            projection: {type: ['global-state', 'projectionType']}
        });

        style._load(styleSpec, {validate: false});
        expect(warn).not.toHaveBeenCalled();
    });
});

describe('Style._remove', () => {
    test('removes cache sources and clears their tiles', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({
            sources: {'source-id': createGeoJSONSource()}
        }));

        await style.once('style.load');
        const tileManager = style.tileManagers['source-id'];
        vi.spyOn(tileManager, 'setEventedParent');
        vi.spyOn(tileManager, 'onRemove');
        vi.spyOn(tileManager, 'clearTiles');

        style._remove();

        expect(tileManager.setEventedParent).toHaveBeenCalledWith(null);
        expect(tileManager.onRemove).toHaveBeenCalledWith(style.map);
        expect(tileManager.clearTiles).toHaveBeenCalled();
    });

    test('deregisters plugin listener', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());
        vi.spyOn(rtlMainThreadPluginFactory(), 'off');

        await style.once('style.load');
        style._remove();

        expect(rtlMainThreadPluginFactory().off).toHaveBeenCalled();
    });
});

describe('Style.destroy', () => {
    test('deregisters plugin listener', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());
        vi.spyOn(rtlMainThreadPluginFactory(), 'off');

        await style.once('style.load');
        style.destroy();

        expect(rtlMainThreadPluginFactory().off).toHaveBeenCalledWith(RTLPluginLoadedEventName, style._rtlPluginLoaded);
    });
});

describe('Style.update', () => {
    test('debounces setImages broadcast to once per update', async () => {
        const style = createStyle();
        style.loadJSON(createStyleJSON());

        await style.once('style.load');

        const spy = vi.fn().mockResolvedValue({});
        style.dispatcher.broadcast = spy;

        // Add multiple images — should NOT broadcast setImages immediately
        style.addImage('img1', {data: new RGBAImage({width: 1, height: 1}, new Uint8Array(4)), pixelRatio: 1, sdf: false});
        style.addImage('img2', {data: new RGBAImage({width: 1, height: 1}, new Uint8Array(4)), pixelRatio: 1, sdf: false});
        style.addImage('img3', {data: new RGBAImage({width: 1, height: 1}, new Uint8Array(4)), pixelRatio: 1, sdf: false});

        expect(spy.mock.calls.filter(c => c[0] === MessageType.setImages)).toHaveLength(0);

        // After update(), should broadcast exactly once with all images
        style.update({} as EvaluationParameters);

        const setImagesCalls = spy.mock.calls.filter(c => c[0] === MessageType.setImages);
        expect(setImagesCalls).toHaveLength(1);
        expect(setImagesCalls[0][1]).toContain('img1');
        expect(setImagesCalls[0][1]).toContain('img2');
        expect(setImagesCalls[0][1]).toContain('img3');
    });

    test('does not broadcast setImages when no images changed', async () => {
        const style = createStyle();
        style.loadJSON(createStyleJSON({
            layers: [{id: 'bg', type: 'background'}]
        }));

        await style.once('style.load');

        const spy = vi.fn().mockResolvedValue({});
        style.dispatcher.broadcast = spy;

        // Trigger an update that changes layers but not images
        style.removeLayer('bg');
        style.update({} as EvaluationParameters);

        const setImagesCalls = spy.mock.calls.filter(c => c[0] === MessageType.setImages);
        expect(setImagesCalls).toHaveLength(0);
    });

    test('broadcasts setImages before updateLayers', async () => {
        const style = createStyle();
        style.loadJSON(createStyleJSON({
            sources: {source: {type: 'vector'}},
            layers: [{id: 'fill', source: 'source', 'source-layer': 'layer', type: 'fill'}]
        }));

        await style.once('style.load');

        const spy = vi.fn().mockResolvedValue({});
        style.dispatcher.broadcast = spy;

        // Trigger both image and layer changes in the same frame
        style.addImage('img1', {data: new RGBAImage({width: 1, height: 1}, new Uint8Array(4)), pixelRatio: 1, sdf: false});
        style.addLayer({id: 'fill2', source: 'source', type: 'fill', 'source-layer': 'layer'});
        style.update({} as EvaluationParameters);

        const broadcastTypes = spy.mock.calls.map(c => c[0]);
        const setImagesIndex = broadcastTypes.indexOf(MessageType.setImages);
        const updateLayersIndex = broadcastTypes.indexOf(MessageType.updateLayers);

        expect(setImagesIndex).toBeGreaterThanOrEqual(0);
        expect(updateLayersIndex).toBeGreaterThanOrEqual(0);
        expect(setImagesIndex).toBeLessThan(updateLayersIndex);
    });

    test('debounces setImages broadcast for removeImage', async () => {
        const style = createStyle();
        style.loadJSON(createStyleJSON());

        await style.once('style.load');

        style.addImage('img1', {data: new RGBAImage({width: 1, height: 1}, new Uint8Array(4)), pixelRatio: 1, sdf: false});
        style.addImage('img2', {data: new RGBAImage({width: 1, height: 1}, new Uint8Array(4)), pixelRatio: 1, sdf: false});
        style.update({} as EvaluationParameters);

        const spy = vi.fn().mockResolvedValue({});
        style.dispatcher.broadcast = spy;

        style.removeImage('img1');

        expect(spy.mock.calls.filter(c => c[0] === MessageType.setImages)).toHaveLength(0);

        style.update({} as EvaluationParameters);

        const setImagesCalls = spy.mock.calls.filter(c => c[0] === MessageType.setImages);
        expect(setImagesCalls).toHaveLength(1);
        expect(setImagesCalls[0][1]).not.toContain('img1');
        expect(setImagesCalls[0][1]).toContain('img2');
    });

    test('updateImage does not trigger setImages broadcast', async () => {
        const style = createStyle();
        style.loadJSON(createStyleJSON());

        await style.once('style.load');

        style.addImage('img1', {data: new RGBAImage({width: 1, height: 1}, new Uint8Array(4)), pixelRatio: 1, sdf: false});
        style.update({} as EvaluationParameters);

        const spy = vi.fn().mockResolvedValue({});
        style.dispatcher.broadcast = spy;

        style.updateImage('img1', {data: new RGBAImage({width: 1, height: 1}, new Uint8Array(4)), pixelRatio: 1, sdf: false});
        style.update({} as EvaluationParameters);

        const setImagesCalls = spy.mock.calls.filter(c => c[0] === MessageType.setImages);
        expect(setImagesCalls).toHaveLength(0);
    });

    test('on error', async () => {
        const style = createStyle();
        style.loadJSON({
            'version': 8,
            'sources': {
                'source': {
                    'type': 'vector'
                }
            },
            'layers': [{
                'id': 'second',
                'source': 'source',
                'source-layer': 'source-layer',
                'type': 'fill'
            }]
        });

        style.on('error', (error) => expect(error).toBeFalsy());

        await style.once('style.load');
        style.addLayer({id: 'first', source: 'source', type: 'fill', 'source-layer': 'source-layer'}, 'second');
        style.addLayer({id: 'third', source: 'source', type: 'fill', 'source-layer': 'source-layer'});
        style.removeLayer('second');

        const spy = vi.fn().mockResolvedValue(Promise.resolve({} as any));
        style.dispatcher.broadcast = spy;

        style.update({} as EvaluationParameters);

        expect(spy).toHaveBeenCalled();
        expect(spy.mock.calls[0][0]).toBe(MessageType.updateLayers);
        expect(spy.mock.calls[0][1]['layers'].map((layer) => layer.id)).toEqual(['first', 'third']);
        expect(spy.mock.calls[0][1]['removedIds']).toEqual(['second']);
    });
});

describe('Style.setState', () => {
    test('throw before loaded', () => {
        const style = new Style(getStubMap(), createMapStore());
        expect(() => style.setState(createStyleJSON())).toThrow(/load/i);
    });

    test('do nothing if there are no changes', async () => {
        const style = createStyle();
        style.loadJSON(createStyleJSON());
        await style.once('style.load');
        const spys = [];
        spys.push(vi.spyOn(style, 'addLayer').mockImplementation((() => {}) as any));
        spys.push(vi.spyOn(style, 'removeLayer').mockImplementation((() => {})));
        spys.push(vi.spyOn(style, 'setPaintProperty').mockImplementation((() => {})));
        spys.push(vi.spyOn(style, 'setLayoutProperty').mockImplementation((() => {})));
        spys.push(vi.spyOn(style, 'setFilter').mockImplementation((() => {})));
        spys.push(vi.spyOn(style, 'addSource').mockImplementation((() => {})));
        spys.push(vi.spyOn(style, 'removeSource').mockImplementation((() => {}) as any));
        spys.push(vi.spyOn(style, 'setGeoJSONSourceData').mockImplementation((() => {})));
        spys.push(vi.spyOn(style, 'setLayerZoomRange').mockImplementation((() => {})));
        spys.push(vi.spyOn(style, 'setLight').mockImplementation((() => {})));
        spys.push(vi.spyOn(style, 'setSky').mockImplementation((() => {})));
        spys.push(vi.spyOn(style, 'setGlobalState').mockImplementation((() => {})));
        const didChange = style.setState(createStyleJSON());
        expect(didChange).toBeFalsy();
        for (const spy of spys) {
            expect(spy).not.toHaveBeenCalled();
        }
    });

    test('do operations if there are changes', async () => {
        const style = createStyle();
        const styleJson = createStyleJSON({
            state: {
                accentColor: {
                    default: 'blue'
                }
            },
            layers: [{
                id: 'layerId0',
                type: 'symbol',
                source: 'sourceId0',
                'source-layer': '123'
            }, {
                id: 'layerId1',
                type: 'circle',
                source: 'sourceId1',
                'source-layer': ''
            }],
            sources: {
                sourceId0: createGeoJSONSource(),
                sourceId1: createGeoJSONSource(),
            },
            light: {
                anchor: 'viewport'
            },
            sky: {
                'atmosphere-blend': 0
            }
        });
        style.loadJSON(styleJson);

        await style.once('style.load');
        const spys = [];
        spys.push(vi.spyOn(style, 'addLayer').mockImplementation((() => {}) as any));
        spys.push(vi.spyOn(style, 'removeLayer').mockImplementation((() => {})));
        spys.push(vi.spyOn(style, 'setPaintProperty').mockImplementation((() => {})));
        spys.push(vi.spyOn(style, 'setLayoutProperty').mockImplementation((() => {})));
        spys.push(vi.spyOn(style, 'setFilter').mockImplementation((() => {})));
        spys.push(vi.spyOn(style, 'addSource').mockImplementation((() => {})));
        spys.push(vi.spyOn(style, 'removeSource').mockImplementation((() => {}) as any));
        spys.push(vi.spyOn(style, 'setLayerZoomRange').mockImplementation((() => {})));
        spys.push(vi.spyOn(style, 'setLight').mockImplementation((() => {})));
        spys.push(vi.spyOn(style, 'setGeoJSONSourceData').mockImplementation((() => {})));
        spys.push(vi.spyOn(style, 'setGlyphs').mockImplementation((() => {})));
        spys.push(vi.spyOn(style, 'setSprite').mockImplementation((() => {})));
        spys.push(vi.spyOn(style, 'setProjection').mockImplementation((() => {})));
        spys.push(vi.spyOn(style.map, 'setTerrain').mockImplementation((() => {}) as any));
        spys.push(vi.spyOn(style, 'setSky').mockImplementation((() => {})));
        spys.push(vi.spyOn(style, 'setGlobalState').mockImplementation((() => {})));

        const newStyle = JSON.parse(JSON.stringify(styleJson)) as StyleSpecification;
        newStyle.state.accentColor.default = 'red';
        newStyle.layers[0].paint = {'text-color': '#7F7F7F',};
        newStyle.layers[0].layout = {'text-size': 16,};
        newStyle.layers[0].minzoom = 2;
        (newStyle.layers[0] as SymbolLayerSpecification).filter = ['==', 'id', 1];
        newStyle.layers.splice(1, 1);
        newStyle.sources['foo'] = createSource();
        delete newStyle.sources['sourceId1'];
        newStyle.light = {
            anchor: 'map'
        };
        newStyle.layers.push({
            id: 'layerId2',
            type: 'circle',
            source: 'sourceId0'
        });
        ((newStyle.sources.sourceId0 as GeoJSONSourceSpecification).data as GeoJSON.FeatureCollection).features.push({} as any);

        newStyle.glyphs = 'https://example.com/{fontstack}/{range}.pbf';
        newStyle.sprite = 'https://example.com';

        newStyle.terrain = {
            source: 'foo',
            exaggeration: 0.5
        };
        newStyle.zoom = 2;
        newStyle.projection = {type: 'globe'};

        newStyle.sky = {
            'fog-color': '#000001',
            'sky-color': '#000002',
            'horizon-fog-blend': 0.5,
            'atmosphere-blend': 1
        };
        const didChange = style.setState(newStyle);
        expect(didChange).toBeTruthy();
        for (const spy of spys) {
            expect(spy).toHaveBeenCalled();
        }
    });

    test('fire style.load event when JSON style is diffed', async () => {
        const style = createStyle();
        const styleJson = createStyleJSON();
        style.loadJSON(styleJson);

        await style.once('style.load');

        const newStyleJSON: StyleSpecification = {
            ...styleJson,
            layers: [
                {
                    id: 'layerId2',
                    type: 'background',
                },
                ...styleJson.layers,
            ]
        };

        const spy = vi.fn();

        await style.once('style.load', spy);

        style.setState(newStyleJSON);
        expect(spy).toHaveBeenCalledWith(expect.objectContaining({style, type: 'style.load'}));
    });

    test('change transition doesn\'t change the style, but is considered a change', async () => {
        const style = createStyle();
        const styleJson = createStyleJSON();
        style.loadJSON(styleJson);

        await style.once('style.load');
        const spys = [];
        spys.push(vi.spyOn(style, 'addLayer').mockImplementation((() => {}) as any));
        spys.push(vi.spyOn(style, 'removeLayer').mockImplementation((() => {})));
        spys.push(vi.spyOn(style, 'setPaintProperty').mockImplementation((() => {})));
        spys.push(vi.spyOn(style, 'setLayoutProperty').mockImplementation((() => {})));
        spys.push(vi.spyOn(style, 'setFilter').mockImplementation((() => {})));
        spys.push(vi.spyOn(style, 'addSource').mockImplementation((() => {})));
        spys.push(vi.spyOn(style, 'removeSource').mockImplementation((() => {}) as any));
        spys.push(vi.spyOn(style, 'setLayerZoomRange').mockImplementation((() => {})));
        spys.push(vi.spyOn(style, 'setLight').mockImplementation((() => {})));
        spys.push(vi.spyOn(style, 'setGeoJSONSourceData').mockImplementation((() => {})));
        spys.push(vi.spyOn(style, 'setGlyphs').mockImplementation((() => {})));
        spys.push(vi.spyOn(style, 'setSprite').mockImplementation((() => {})));
        spys.push(vi.spyOn(style.map, 'setTerrain').mockImplementation((() => {}) as any));
        spys.push(vi.spyOn(style, 'setSky').mockImplementation((() => {})));

        const newStyleJson = createStyleJSON();
        newStyleJson.transition = {duration: 5};
        const didChange = style.setState(newStyleJson);
        expect(didChange).toBeTruthy();
        for (const spy of spys) {
            expect(spy).not.toHaveBeenCalled();
        }
    });

    test('Issue #3893: compare new source options against originally provided options rather than normalized properties', async () => {
        server.respondWith('/tilejson.json', JSON.stringify({
            tiles: ['http://tiles.server']
        }));
        const initial = createStyleJSON();
        initial.sources.mySource = {
            type: 'raster',
            url: '/tilejson.json'
        };
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(initial);
        const promise = style.once('style.load');
        server.respond();
        await promise;
        const spyRemove = vi.spyOn(style, 'removeSource').mockImplementation((() => {}) as any);
        const spyAdd = vi.spyOn(style, 'addSource').mockImplementation((() => {}));
        style.setState(initial);
        expect(spyRemove).not.toHaveBeenCalled();
        expect(spyAdd).not.toHaveBeenCalled();
    });

    test('return true if there is a change', async () => {
        const initialState = createStyleJSON();
        const nextState = createStyleJSON({
            sources: {
                foo: {
                    type: 'geojson',
                    data: {type: 'FeatureCollection', features: []}
                }
            }
        });

        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(initialState);
        await style.once('style.load');
        const didChange = style.setState(nextState);
        expect(didChange).toBeTruthy();
        expect(style.stylesheet).toEqual(nextState);
    });

    test('sets GeoJSON source data if different', async () => {
        const initialState = createStyleJSON({
            'sources': {'source-id': createGeoJSONSource()}
        });

        const geoJSONSourceData = {
            'type': 'FeatureCollection',
            'features': [
                {
                    'type': 'Feature',
                    'geometry': {
                        'type': 'Point',
                        'coordinates': [125.6, 10.1]
                    }
                }
            ]
        };

        const nextState = createStyleJSON({
            'sources': {
                'source-id': {
                    'type': 'geojson',
                    'data': geoJSONSourceData
                }
            }
        });

        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(initialState);

        await style.once('style.load');
        const geoJSONSource = style.tileManagers['source-id'].getSource() as GeoJSONSource;
        const mockStyleSetGeoJSONSourceDate = vi.spyOn(style, 'setGeoJSONSourceData');
        const mockGeoJSONSourceSetData = vi.spyOn(geoJSONSource, 'setData');
        const didChange = style.setState(nextState);

        expect(mockStyleSetGeoJSONSourceDate).toHaveBeenCalledWith('source-id', geoJSONSourceData);
        expect(mockGeoJSONSourceSetData).toHaveBeenCalledWith(geoJSONSourceData);
        expect(didChange).toBeTruthy();
        expect(style.stylesheet).toEqual(nextState);
    });

    test('updates stylesheet according to applied transformStyle function', async () => {
        const initialState = createStyleJSON({
            sources: {
                base: {
                    type: 'geojson',
                    data: {type: 'FeatureCollection', features: []}
                }
            },
            layers: [{
                id: 'layerId0',
                type: 'circle',
                source: 'base'
            }, {
                id: 'layerId1',
                type: 'circle',
                source: 'base'
            }]
        });

        const nextState = createStyleJSON();
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(initialState);

        await style.once('style.load');
        const didChange = style.setState(nextState, {
            transformStyle: (prevStyle, nextStyle) => ({
                ...nextStyle,
                sources: {
                    ...nextStyle.sources,
                    base: prevStyle.sources.base
                },
                layers: [
                    ...nextStyle.layers,
                    prevStyle.layers[0]
                ]
            })
        });

        expect(didChange).toBeTruthy();
        expect('base' in style.stylesheet.sources).toBeTruthy();
        expect(style.stylesheet.layers[0].id).toBe(initialState.layers[0].id);
        expect(style.stylesheet.layers).toHaveLength(1);
    });

    test('Style.setState skips validateStyle when validate false', async () => {
        const style = new Style(getStubMap(), createMapStore());
        const styleSpec = createStyleJSON();
        style.loadJSON(styleSpec);

        await style.once('style.load');

        style.addSource('abc', createSource());
        const nextState = {...styleSpec};
        nextState.sources['def'] = {type: 'geojson'} as GeoJSONSourceSpecification;

        const didChange = style.setState(nextState, {validate: false});

        expect(didChange).toBeTruthy();
    });

    test('setState does not crash when target style has no projection', async () => {
        const style = createStyle();
        const initialStyle = createStyleJSON({
            projection: {type: 'globe'}
        });
        style.loadJSON(initialStyle);
        await style.once('style.load');

        const targetStyle = createStyleJSON();
        expect(() => style.setState(targetStyle)).not.toThrow();
    });

    test('setState preserves serialized style when target has no projection', async () => {
        const style = createStyle();
        const initialStyle = createStyleJSON({
            projection: {type: 'globe'}
        });
        style.loadJSON(initialStyle);
        await style.once('style.load');

        const targetStyle = createStyleJSON();
        style.setState(targetStyle);

        const serialized = style.serialize();
        expect(serialized).not.toHaveProperty('projection');
    });
});

describe('Style.addSource', () => {
    test('throw before loaded', () => {
        const style = new Style(getStubMap(), createMapStore());
        expect(() => style.addSource('source-id', createSource())).toThrow(/load/i);
    });

    test('throw if missing source type', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());

        const source = createSource();
        delete source.type;

        await style.once('style.load');

        expect(() => style.addSource('source-id', source)).toThrow(/type/i);
    });

    test('fires "data" event', async () => {
        const style = createStyle();
        style.loadJSON(createStyleJSON());
        const source = createSource();
        const dataPromise = style.once('data');
        style.on('style.load', () => {
            style.addSource('source-id', source);
            style.update({} as EvaluationParameters);
        });
        await expect(dataPromise).resolves.toBeDefined();
    });

    test('throws on duplicates', async () => {
        const style = createStyle();
        style.loadJSON(createStyleJSON());
        const source = createSource();
        await style.once('style.load');
        style.addSource('source-id', source);
        expect(() => {
            style.addSource('source-id', source);
        }).toThrow(/Source "source-id" already exists./);
    });

    test('sets up source event forwarding', async () => {
        const promisesResolve = {} as any;
        const promises = [
            new Promise((resolve) => promisesResolve.error = resolve),
            new Promise((resolve) => promisesResolve.metadata = resolve),
            new Promise((resolve) => promisesResolve.content = resolve),
            new Promise((resolve) => promisesResolve.other = resolve),
        ];

        const style = createStyle();
        style.loadJSON(createStyleJSON({
            layers: [{
                id: 'background',
                type: 'background'
            }]
        }));
        const source = createSource();

        await style.once('style.load');
        style.on('error', () => {
            promisesResolve.error();
        });
        style.on('data', (e) => {
            if (e.dataType === 'source' && e.sourceDataType === 'metadata') {
                promisesResolve.metadata();
            } else if (e.dataType === 'source' && e.sourceDataType === 'content') {
                promisesResolve.content();
            } else {
                promisesResolve.other();
            }
        });

        style.addSource('source-id', source); // fires data twice
        style.tileManagers['source-id'].fire(new ErrorEvent(new Error('test')));
        style.tileManagers['source-id'].fire(new MapSourceDataEvent('data'));

        await expect(Promise.all(promises)).resolves.toBeDefined();
    });
});

describe('Style.removeSource', () => {
    test('throw before loaded', () => {
        const style = new Style(getStubMap(), createMapStore());
        expect(() => style.removeSource('source-id')).toThrow(/load/i);
    });

    test('fires "data" event', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());
        const source = createSource();
        const dataPromise = style.once('data');
        style.on('style.load', () => {
            style.addSource('source-id', source);
            style.removeSource('source-id');
            style.update({} as EvaluationParameters);
        });
        await expect(dataPromise).resolves.toBeDefined();
    });

    test('clears tiles', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({
            sources: {'source-id': createGeoJSONSource()}
        }));

        await style.once('style.load');
        const tileManager = style.tileManagers['source-id'];
        vi.spyOn(tileManager, 'clearTiles');
        style.removeSource('source-id');
        expect(tileManager.clearTiles).toHaveBeenCalledTimes(1);
    });

    test('throws on non-existence', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());
        await style.once('style.load');
        expect(() => {
            style.removeSource('source-id');
        }).toThrow(/There is no source with this ID/);
    });

    async function createStyleAndLoad(): Promise<Style> {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({
            'sources': {
                'mapLibre-source': createGeoJSONSource()
            },
            'layers': [{
                'id': 'mapLibre-layer',
                'type': 'circle',
                'source': 'mapLibre-source',
                'source-layer': 'whatever'
            }]
        }));
        await style.once('style.load');
        style.update({zoom: 1} as EvaluationParameters);
        return style;
    }

    test('throws if source is in use', async () => {
        const style = await createStyleAndLoad();
        const promise =  style.once('error');
        style.removeSource('mapLibre-source');
        const event = await promise;
        expect(event.error.message).toContain('"mapLibre-source"');
        expect(event.error.message).toContain('"mapLibre-layer"');
    });

    test('does not throw if source is not in use', async () => {
        const style = await createStyleAndLoad();
        const promise = style.once('error');
        style.removeLayer('mapLibre-layer');
        style.removeSource('mapLibre-source');
        await expect(Promise.any([promise, sleep(100)])).resolves.toBeUndefined();
    });

    test('tears down source event forwarding', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());
        const source = createSource();

        await style.once('style.load');
        style.addSource('source-id', source);
        const tileManager = style.tileManagers['source-id'];

        style.removeSource('source-id');

        // Suppress error reporting
        tileManager.on('error', () => {});

        style.on('data', () => expect(false).toBeTruthy());
        style.on('error', () => expect(false).toBeTruthy());
        tileManager.fire(new MapSourceDataEvent('data'));
        tileManager.fire(new ErrorEvent(new Error('test')));
    });
});

describe('Style.setProjection', () => {
    test('does not mutate original input style JSON', async () => {
        const style = new Style(getStubMap(), createMapStore());
        const inputJson = createStyleJSON({projection: {type: 'mercator'}});
        const inputJsonString = JSON.stringify(inputJson);
        const inputProjection = inputJson.projection;
        style.loadJSON(inputJson);
        await style.once('style.load');

        style.setProjection({type: 'globe'});

        expect(inputJson.projection).toBe(inputProjection);
        expect(inputJsonString).toEqual(JSON.stringify(inputJson));
    });
});

describe('Style.setSky', () => {
    test('does not mutate original input style JSON', async () => {
        const style = new Style(getStubMap(), createMapStore());
        const inputJson = createStyleJSON({sky: {'sky-color': 'fuchsia'}});
        const inputJsonString = JSON.stringify(inputJson);
        const inputSky = inputJson.sky;
        style.loadJSON(inputJson);
        await style.once('style.load');

        style.setSky({'sky-color': 'magenta'});

        expect(inputJson.sky).toBe(inputSky);
        expect(inputJsonString).toEqual(JSON.stringify(inputJson));
    });

    test('fires an error on the style when given an invalid property', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({sky: {'sky-color': 'red'}}));
        await style.once('style.load');

        const promise = style.once('error');
        style.setSky({'sky-color': 'blue', 'not-a-sky-property': 1} as any);
        const event = await promise;
        expect(event.error.message).toContain('not-a-sky-property');
    });

    test('keeps the previous value from getSky() after a rejected setSky', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({sky: {'sky-color': 'red'}}));
        await style.once('style.load');

        style.on('error', () => {});
        style.setSky({'sky-color': 'blue', 'not-a-sky-property': 1} as any);

        expect(style.getSky()).toEqual({'sky-color': 'red'});
    });
});

describe('Style.setLight', () => {
    test('writes the light it applied to the stylesheet, so getStyle() reports it', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({light: {color: '#00ff00'}}));
        await style.once('style.load');

        style.setLight({color: '#ff0000'});

        expect(style.getLight()).toEqual({color: '#ff0000'});
        expect(style.serialize().light).toEqual({color: '#ff0000'});
    });

    test('leaves the stylesheet without a light when setLight is rejected', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());
        await style.once('style.load');

        style.light.on('error', () => {});
        style.setLight({color: 'notacolor'});

        expect(style.getLight()).toEqual({});
        expect(style.serialize().light).toBeUndefined();
    });
});

describe('Style.setGlyphs', () => {
    test('does not mutate original input style JSON', async () => {
        const style = new Style(getStubMap(), createMapStore());
        const inputJson = createStyleJSON({glyphs: 'https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf'});
        const inputJsonString = JSON.stringify(inputJson);
        const inputGlyphs = inputJson.glyphs;
        style.loadJSON(inputJson);
        await style.once('style.load');

        style.setGlyphs('https://foo.maplibre.org/font/{fontstack}/{range}.pbf');

        expect(inputJson.glyphs).toBe(inputGlyphs);
        expect(inputJsonString).toEqual(JSON.stringify(inputJson));
    });

    test('allows glyphs to be unset via null and undefined', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());
        await style.once('style.load');
        style.update({zoom: 1} as EvaluationParameters);

        const glyphsUrl = 'https://foo.maplibre.org/font/{fontstack}/{range}.pbf';

        // Set glyphs
        style.setGlyphs(glyphsUrl);
        expect(style.getGlyphsUrl()).toBe(glyphsUrl);

        // Unset via null
        style.setGlyphs(null);
        expect(style.getGlyphsUrl()).toBeNull();

        // Set again
        style.setGlyphs(glyphsUrl);
        expect(style.getGlyphsUrl()).toBe(glyphsUrl);

        // Unset via undefined
        style.setGlyphs(undefined);
        expect(style.getGlyphsUrl()).toBeNull();
    });
});

describe('Style.setFontFaces', () => {
    const fontFaces = {
        'Noto Sans Regular': [{url: 'https://example.com/khmer.ttf', 'unicode-range': ['U+1780-17FF']}]
    };

    test('applies the font faces a loading style declares', async () => {
        const style = new Style(getStubMap(), createMapStore());
        const setFontFaces = vi.spyOn(style.glyphManager, 'setFontFaces');
        style.loadJSON(createStyleJSON({'font-faces': fontFaces} as any));
        await style.once('style.load');

        expect(setFontFaces).toHaveBeenCalledWith(fontFaces);
        expect(style.getFontFaces()).toEqual(fontFaces);
    });

    test('reports no font faces when the style declares none', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());
        await style.once('style.load');

        expect(style.getFontFaces()).toBeNull();
    });

    test('hands the new font faces to the glyph manager', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());
        await style.once('style.load');
        const setFontFaces = vi.spyOn(style.glyphManager, 'setFontFaces');

        style.setFontFaces(fontFaces);

        expect(setFontFaces).toHaveBeenCalledWith(fontFaces);
        expect(style.getFontFaces()).toEqual(fontFaces);
    });

    test('allows font faces to be unset via null and undefined', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({'font-faces': fontFaces} as any));
        await style.once('style.load');

        style.setFontFaces(null);
        expect(style.getFontFaces()).toBeNull();

        style.setFontFaces(fontFaces);
        expect(style.getFontFaces()).toEqual(fontFaces);

        style.setFontFaces(undefined);
        expect(style.getFontFaces()).toBeNull();
    });

    test('round-trips through serialize, so setState can diff them', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({'font-faces': fontFaces} as any));
        await style.once('style.load');

        expect(style.serialize()['font-faces']).toEqual(fontFaces);

        const nextFontFaces = {'Noto Sans Regular': 'https://example.com/noto.ttf'};
        expect(style.setState(createStyleJSON({'font-faces': nextFontFaces} as any))).toBe(true);
        expect(style.getFontFaces()).toEqual(nextFontFaces);

        expect(style.setState(createStyleJSON())).toBe(true);
        expect(style.getFontFaces()).toBeNull();
    });
});

describe('Style.addSprite', () => {
    test('throw before loaded', () => {
        const style = new Style(getStubMap(), createMapStore());
        expect(() => style.addSprite('test', 'https://example.com/sprite')).toThrow(/load/i);
    });

    test('validates input and fires an error if there\'s already an existing sprite with the same id', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());
        await style.once('style.load');
        const promise = style.once('error');
        style.addSprite('test', 'https://example.com/sprite');
        style.addSprite('test', 'https://example.com/sprite2');
        const error = await promise;
        expect(error.error.message).toMatch(/sprite: all the sprites' ids must be unique, but test is duplicated/);
    });

    test('adds a new sprite to the stylesheet when there\'s no sprite at all', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());
        await style.once('style.load');
        style.addSprite('test', 'https://example.com/sprite');
        expect(style.stylesheet.sprite).toStrictEqual([{id: 'test', url: 'https://example.com/sprite'}]);
    });

    test('adds a new sprite to the stylesheet when there\'s a stringy sprite existing', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({sprite: 'https://example.com/default'}));
        await style.once('style.load');
        style.addSprite('test', 'https://example.com/sprite');
        expect(style.stylesheet.sprite).toStrictEqual([
            {id: 'default', url: 'https://example.com/default'},
            {id: 'test', url: 'https://example.com/sprite'}
        ]);
    });

    test('adds a new sprite to the stylesheet when there\'s an array-sprite existing', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({sprite: [{id: 'default', url: 'https://example.com/default'}]}));
        await style.once('style.load');
        style.addSprite('test', 'https://example.com/sprite');
        expect(style.stylesheet.sprite).toStrictEqual([
            {id: 'default', url: 'https://example.com/default'},
            {id: 'test', url: 'https://example.com/sprite'}
        ]);
    });

    test('does not mutate original input style JSON', async () => {
        const style = new Style(getStubMap(), createMapStore());
        const inputJson = createStyleJSON({sprite: [{id: '0', url: 'https://example.com/sprite-0'}]});
        const inputJsonString = JSON.stringify(inputJson);
        const inputSprite = inputJson.sprite;
        style.loadJSON(inputJson);
        await style.once('style.load');

        style.addSprite('1', 'https://example.com/sprite-1');

        expect(inputJson.sprite).toBe(inputSprite);
        expect(JSON.stringify(inputJson)).toEqual(inputJsonString);
    });

    test('does not throw if request is pending when removed', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());
        await style.once('style.load');

        const errorHandler = vi.fn();
        style.on('error', errorHandler);

        style.addSprite('test', 'https://example.com/sprite');
        await sleep(0);
        style._remove();

        await waitForEvent(style, 'data', (event) => event.dataType === 'style');

        expect(errorHandler).not.toHaveBeenCalled();
    });
});

describe('Style.removeSprite', () => {
    test('throw before loaded', () => {
        const style = new Style(getStubMap(), createMapStore());
        expect(() => style.removeSprite('test')).toThrow(/load/i);
    });

    test('fires an error when trying to delete an non-existing sprite (sprite: undefined)', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());
        await style.once('style.load');
        const errorPromise = style.once('error');
        style.removeSprite('test');
        const {error} = await errorPromise;
        expect(error.message).toMatch(/Sprite \"test\" doesn't exists on this map./);
    });

    test('fires an error when trying to delete an non-existing sprite (sprite: single url)', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({sprite: 'https://example.com/sprite'}));
        await style.once('style.load');
        const errorPromise = style.once('error');

        style.removeSprite('test');
        const {error} = await errorPromise;
        expect(error.message).toMatch(/Sprite \"test\" doesn't exists on this map./);
    });

    test('fires an error when trying to delete an non-existing sprite (sprite: array)', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({sprite: [{id: 'default', url: 'https://example.com/sprite'}]}));
        await style.once('style.load');
        const errorPromise = style.once('error');

        style.removeSprite('test');

        const {error} = await errorPromise;
        expect(error.message).toMatch(/Sprite \"test\" doesn't exists on this map./);
    });

    test('removes the sprite when it\'s a single URL', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({sprite: 'https://example.com/test'}));
        await style.once('style.load');
        style.removeSprite('default');
        expect(style.stylesheet.sprite).toBeUndefined();
    });

    test('removes the sprite when it\'s an array', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON([{id: 'default', url: 'https://example.com/sprite'}]));
        await style.once('style.load');
        style.removeSprite('default');
        expect(style.stylesheet.sprite).toBeUndefined();
    });

    test('does not mutate original input style JSON', async () => {
        const style = new Style(getStubMap(), createMapStore());
        const inputJson = createStyleJSON({sprite: 'https://example.com/sprite'});
        const inputJsonString = JSON.stringify(inputJson);
        const inputSprite = inputJson.sprite;
        style.loadJSON(inputJson);
        await style.once('style.load');

        style.removeSprite('default');

        expect(inputJson.sprite).toBe(inputSprite);
        expect(inputJsonString).toEqual(JSON.stringify(inputJson));
    });
});

describe('Style.setSprite', () => {
    test('does not mutate original input style JSON', async () => {
        const style = new Style(getStubMap(), createMapStore());
        const inputJson = createStyleJSON({sprite: [{id: '0', url: 'https://example.com/sprite-0'}]});
        const inputJsonString = JSON.stringify(inputJson);
        const inputSprite = inputJson.sprite;
        style.loadJSON(inputJson);
        await style.once('style.load');

        style.setSprite([{id: '1', url: 'https://example.com/sprite-1'}]);

        expect(inputJson.sprite).toBe(inputSprite);
        expect(inputJsonString).toEqual(JSON.stringify(inputJson));
    });

    test('throws when error loading sprite', async () => {
        server.respondWith('https://example.com/sprite', [404, {}, '']);
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());
        await style.once('style.load');

        const errorPromise = style.once('error');
        style.setSprite('https://example.com/sprite');
        await sleep(0);
        server.respond();

        const {error} = await errorPromise;
        expect(error.message).toBe('AJAXError: Not Found (404): https://example.com/sprite.json');
    });
});

describe('Style._loadSprite', () => {
    const FIRST_SPRITE_URL = 'http://example.com/sprite1';
    const SECOND_SPRITE_URL = 'http://example.com/sprite2';

    const spriteJSON = (...imageIds: string[]) => JSON.stringify(
        Object.fromEntries(imageIds.map(id => [id, {width: 1, height: 1, x: 0, y: 0, pixelRatio: 1}]))
    );

    /** Loads a sprite through `setSprite` and resolves once it has been applied to the image manager */
    function loadSprite(style: Style, url: string): Promise<void> {
        return new Promise((resolve, reject) => {
            style.setSprite(url, {}, (err) => err ? reject(err) : resolve());
            sleep(0).then(() => server.respond());
        });
    }

    async function createLoadedStyle(): Promise<Style> {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());
        await style.once('style.load');
        return style;
    }

    beforeEach(() => {
        vi.spyOn(browser, 'getImageData');
        server.respondWith('GET', /sprite\d\.png$/, new ArrayBuffer(8) as any);
        server.respondWith('GET', `${FIRST_SPRITE_URL}.json`, spriteJSON('sharedImage', 'firstSpriteOnlyImage'));
        server.respondWith('GET', `${SECOND_SPRITE_URL}.json`, spriteJSON('sharedImage', 'secondSpriteOnlyImage'));
    });

    test('removes the images of the previous sprite that are absent from the new one', async () => {
        const style = await createLoadedStyle();

        await loadSprite(style, FIRST_SPRITE_URL);
        expect(style.imageManager.listImages().sort()).toEqual(['firstSpriteOnlyImage', 'sharedImage']);

        await loadSprite(style, SECOND_SPRITE_URL);
        expect(style.imageManager.listImages().sort()).toEqual(['secondSpriteOnlyImage', 'sharedImage']);
    });

    test('leaves no image behind when the sprite is unset after having been replaced', async () => {
        const style = await createLoadedStyle();
        await loadSprite(style, FIRST_SPRITE_URL);
        await loadSprite(style, SECOND_SPRITE_URL);

        style.setSprite(undefined);

        expect(style.imageManager.listImages()).toEqual([]);
    });

    test('only marks the images shared with the previous sprite as updated, so that returning to a sprite does not accumulate per-frame patching work', async () => {
        const style = await createLoadedStyle();
        await loadSprite(style, FIRST_SPRITE_URL);
        const updateVersionAfterFirstLoad = style.imageManager.updateVersion;

        await loadSprite(style, SECOND_SPRITE_URL);
        await loadSprite(style, FIRST_SPRITE_URL);

        expect(style.imageManager.updateVersion - updateVersionAfterFirstLoad).toBe(2);
    });
});

describe('Style.setGeoJSONSourceData', () => {
    const geoJSON = {type: 'FeatureCollection', features: []} as GeoJSON.GeoJSON;

    test('throws before loaded', () => {
        const style = new Style(getStubMap(), createMapStore());
        expect(() => style.setGeoJSONSourceData('source-id', geoJSON)).toThrow(/load/i);
    });

    test('throws on non-existence', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());
        await style.once('style.load');
        expect(() => style.setGeoJSONSourceData('source-id', geoJSON)).toThrow(/There is no source with this ID/);
    });
});

describe('Style.setGlobalState', () => {
    test('throws before loaded', () => {
        const style = new Style(getStubMap(), createMapStore());
        expect(() => style.setGlobalState({})).toThrow(/load/i);
    });

    test('sets global state', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());
        await style.once('style.load');
        style.setGlobalState({accentColor: {default: 'yellow'}});
        expect(style.getGlobalState()).toEqual({accentColor: 'yellow'});
    });

    test('reloads sources when state property is used in filter property', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({
            sources: {
                'circle-source-id': createGeoJSONSource(),
                'fill-source-id': createGeoJSONSource()
            },
            layers: [{
                id: 'first-layer-id',
                type: 'circle',
                source: 'circle-source-id',
                filter: ['global-state', 'showCircles']
            },
            {
                id: 'fourth-layer-id',
                type: 'fill',
                source: 'fill-source-id',
                filter: ['global-state', 'showFill'],
            }]
        }));

        await style.once('style.load');

        style.tileManagers['circle-source-id'].resume = vi.fn();
        style.tileManagers['circle-source-id'].reload = vi.fn();
        style.tileManagers['fill-source-id'].resume = vi.fn();
        style.tileManagers['fill-source-id'].reload = vi.fn();

        style.setGlobalState({showCircles: {default: true}, showFill: {default: false}});

        expect(style.tileManagers['circle-source-id'].resume).toHaveBeenCalled();
        expect(style.tileManagers['circle-source-id'].reload).toHaveBeenCalled();
        expect(style.tileManagers['fill-source-id'].resume).toHaveBeenCalled();
        expect(style.tileManagers['fill-source-id'].reload).toHaveBeenCalled();
    });

    test('reloads sources when state property is used in layout property', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({
            sources: {
                'line-source-id': createGeoJSONSource()
            },
            layers: [{
                id: 'first-layer-id',
                type: 'line',
                source: 'line-source-id',
                layout: {
                    'line-join': ['global-state', 'lineJoin']
                }
            }]
        }));

        await style.once('style.load');
        style.tileManagers['line-source-id'].resume = vi.fn();
        style.tileManagers['line-source-id'].reload = vi.fn();

        style.setGlobalState({lineJoin: {default: 'bevel'}});

        expect(style.tileManagers['line-source-id'].resume).toHaveBeenCalled();
        expect(style.tileManagers['line-source-id'].reload).toHaveBeenCalled();
    });

    test('reloads sources when a new state property is used in a paint property that affects layout', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({
            sources: {
                'circle-source-id': createGeoJSONSource(),
                'fill-source-id': createGeoJSONSource()
            },
            layers: [{
                id: 'first-layer-id',
                type: 'circle',
                source: 'circle-source-id',
                paint: {
                    'circle-color': ['coalesce', ['get', 'color'], ['global-state', 'circleColor']]
                }
            }]
        }));

        await style.once('style.load');

        style.tileManagers['circle-source-id'].resume = vi.fn();
        style.tileManagers['circle-source-id'].reload = vi.fn();

        style.setGlobalState({circleColor: {default: 'red'}});
        style.update({} as EvaluationParameters);

        expect(style.tileManagers['circle-source-id'].resume).toHaveBeenCalled();
        expect(style.tileManagers['circle-source-id'].reload).toHaveBeenCalled();
    });

    test('does not reload sources when state property is set to the same value as current one', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({
            state: {
                'showCircles': {
                    default: true
                }
            },
            sources: {
                'circle-source-id': createGeoJSONSource(),
                'fill-source-id': createGeoJSONSource()
            },
            layers: [{
                id: 'first-layer-id',
                type: 'circle',
                source: 'circle-source-id',
                filter: ['global-state', 'showCircles']
            }]
        }));

        await style.once('style.load');

        style.tileManagers['circle-source-id'].resume = vi.fn();
        style.tileManagers['circle-source-id'].reload = vi.fn();

        style.setGlobalState({showCircles: {default: true}});

        expect(style.tileManagers['circle-source-id'].resume).not.toHaveBeenCalled();
        expect(style.tileManagers['circle-source-id'].reload).not.toHaveBeenCalled();
    });

    test('does not reload sources when new state property is used in paint property', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({
            sources: {
                'circle-source-id': createGeoJSONSource(),
                'fill-source-id': createGeoJSONSource()
            },
            layers: [{
                id: 'first-layer-id',
                type: 'circle',
                source: 'circle-source-id',
                paint: {
                    'circle-color': ['global-state', 'circleColor']
                }
            }]
        }));

        await style.once('style.load');

        style.tileManagers['circle-source-id'].resume = vi.fn();
        style.tileManagers['circle-source-id'].reload = vi.fn();

        style.setGlobalState({circleColor: {default: 'red'}});
        style.update({} as EvaluationParameters);

        expect(style.tileManagers['circle-source-id'].resume).not.toHaveBeenCalled();
        expect(style.tileManagers['circle-source-id'].reload).not.toHaveBeenCalled();
    });

    test('does not reload sources when a new state property is used in a paint property while state property used in filter is unchanged', async() => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({
            sources: {
                'circle-source-id': createGeoJSONSource()
            },
            layers: [{
                id: 'first-layer-id',
                type: 'circle',
                source: 'circle-source-id',
                filter: ['global-state', 'showFill'],
                paint: {
                    'circle-color': ['global-state', 'circleColor']
                }
            }]
        }));

        await style.once('style.load');

        style.tileManagers['circle-source-id'].resume = vi.fn();
        style.tileManagers['circle-source-id'].reload = vi.fn();

        style.setGlobalState({circleColor: {default: 'red'}});
        style.update({} as EvaluationParameters);

        expect(style.tileManagers['circle-source-id'].resume).not.toHaveBeenCalled();
        expect(style.tileManagers['circle-source-id'].reload).not.toHaveBeenCalled();
    });

    test('does not reload sources when new state property is used in paint property while state property used in layout is unchanged', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({
            sources: {
                'line-source-id': createGeoJSONSource()
            },
            layers: [{
                id: 'first-layer-id',
                type: 'line',
                source: 'line-source-id',
                layout: {
                    'line-join': ['global-state', 'lineJoin']
                },
                paint: {
                    'line-color': ['global-state', 'lineColor']
                }
            }]
        }));

        await style.once('style.load');

        style.tileManagers['line-source-id'].resume = vi.fn();
        style.tileManagers['line-source-id'].reload = vi.fn();

        style.setGlobalState({lineColor: {default: 'red'}});

        expect(style.tileManagers['line-source-id'].resume).not.toHaveBeenCalled();
        expect(style.tileManagers['line-source-id'].reload).not.toHaveBeenCalled();
    });
});

describe('a global state change transitions what reads it, issue #8395', () => {
    test('a paint property runs from the value the state had to the new one', async () => {
        const style = createStyle();
        style.loadJSON(createStyleJSON({
            state: {opacity: {default: 0.2}},
            layers: [{id: 'background', type: 'background', paint: {'background-opacity': ['global-state', 'opacity']}}]
        }));
        await style.once('style.load');
        const transition = {duration: 300, delay: 0};
        style.update(new EvaluationParameters(0, {now: 0, transition}));

        style.setGlobalStateProperty('opacity', 1);
        style.update(new EvaluationParameters(0, {now: 0, transition}));
        expect((style.getLayer('background') as BackgroundStyleLayer).paint.get('background-opacity')).toBe(0.2);

        style.update(new EvaluationParameters(0, {now: 150, transition}));
        expect((style.getLayer('background') as BackgroundStyleLayer).paint.get('background-opacity')).toBeCloseTo(0.6);
        expect(style.hasTransitions()).toBe(true);

        style.update(new EvaluationParameters(0, {now: 301, transition}));
        expect((style.getLayer('background') as BackgroundStyleLayer).paint.get('background-opacity')).toBe(1);
        expect(style.hasTransitions()).toBe(false);
    });

    test('a state change mid-transition continues exactly as setting the value would', async () => {
        const style = createStyle();
        style.loadJSON(createStyleJSON({
            state: {opacity: {default: 0.2}},
            layers: [
                {id: 'state', type: 'background', paint: {'background-opacity': ['global-state', 'opacity']}},
                {id: 'plain', type: 'background', paint: {'background-opacity': 0.2}}
            ]
        }));
        await style.once('style.load');
        const transition = {duration: 300, delay: 0};
        style.update(new EvaluationParameters(0, {now: 0, transition}));

        style.setGlobalStateProperty('opacity', 1);
        style.setPaintProperty('plain', 'background-opacity', 1);
        style.update(new EvaluationParameters(0, {now: 0, transition}));
        style.update(new EvaluationParameters(0, {now: 150, transition}));
        style.setGlobalStateProperty('opacity', 0.4);
        style.setPaintProperty('plain', 'background-opacity', 0.4);

        style.update(new EvaluationParameters(0, {now: 150, transition}));
        expect((style.getLayer('state') as BackgroundStyleLayer).paint.get('background-opacity'))
            .toBe((style.getLayer('plain') as BackgroundStyleLayer).paint.get('background-opacity'));
        style.update(new EvaluationParameters(0, {now: 300, transition}));
        expect((style.getLayer('state') as BackgroundStyleLayer).paint.get('background-opacity'))
            .toBe((style.getLayer('plain') as BackgroundStyleLayer).paint.get('background-opacity'));

        style.update(new EvaluationParameters(0, {now: 451, transition}));
        expect((style.getLayer('state') as BackgroundStyleLayer).paint.get('background-opacity')).toBe(0.4);
        expect(style.hasTransitions()).toBe(false);
    });

    test('changes made before a frame run from the value on screen', async () => {
        const style = createStyle();
        style.loadJSON(createStyleJSON({
            state: {opacity: {default: 0.2}},
            layers: [{id: 'background', type: 'background', paint: {'background-opacity': ['global-state', 'opacity']}}]
        }));
        await style.once('style.load');
        const transition = {duration: 300, delay: 0};
        style.update(new EvaluationParameters(0, {now: 0, transition}));

        style.setGlobalStateProperty('opacity', 0.5);
        style.setGlobalStateProperty('opacity', 1);
        style.update(new EvaluationParameters(0, {now: 0, transition}));
        style.update(new EvaluationParameters(0, {now: 150, transition}));

        expect((style.getLayer('background') as BackgroundStyleLayer).paint.get('background-opacity')).toBeCloseTo(0.6);
    });

    test('a running transition keeps its start when the state its prior value reads changes', async () => {
        const style = createStyle();
        style.loadJSON(createStyleJSON({
            state: {opacity: {default: 0.2}},
            layers: [{id: 'background', type: 'background', paint: {'background-opacity': ['global-state', 'opacity']}}]
        }));
        await style.once('style.load');
        const transition = {duration: 300, delay: 0};
        style.update(new EvaluationParameters(0, {now: 0, transition}));

        style.setPaintProperty('background', 'background-opacity', 1);
        style.update(new EvaluationParameters(0, {now: 0, transition}));
        style.setGlobalStateProperty('opacity', 0);

        style.update(new EvaluationParameters(0, {now: 150, transition}));
        expect((style.getLayer('background') as BackgroundStyleLayer).paint.get('background-opacity')).toBeCloseTo(0.6);
    });
});

describe('Style.setGlobalStateProperty', () => {
    test('throws before loaded', () => {
        const style = new Style(getStubMap(), createMapStore());
        expect(() => style.setGlobalStateProperty('accentColor', 'yellow')).toThrow(/load/i);
    });

    test('sets property', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());

        await style.once('style.load');

        style.setGlobalStateProperty('accentColor', 'yellow');

        expect(style.getGlobalState()).toEqual({accentColor: 'yellow'});
    });

    test('sets property to default value when called with null', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({
            state: {
                'accentColor': {
                    default: 'blue'
                }
            }
        }));

        await style.once('style.load');

        style.setGlobalStateProperty('accentColor', 'yellow');
        expect(style.getGlobalState()).toEqual({accentColor: 'yellow'});
        style.setGlobalStateProperty('accentColor', null);
        expect(style.getGlobalState()).toEqual({accentColor: 'blue'});
    });

    test('reloads sources when state property is used in filter property', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({
            sources: {
                'circle-1-source-id': createGeoJSONSource(),
                'circle-2-source-id': createGeoJSONSource(),
                'fill-source-id': createGeoJSONSource()
            },
            layers: [{
                id: 'first-layer-id',
                type: 'circle',
                source: 'circle-1-source-id',
                filter: ['global-state', 'showCircles']
            }, {
                id: 'second-layer-id',
                type: 'fill',
                source: 'fill-source-id',
            }, {
                id: 'third-layer-id',
                type: 'circle',
                source: 'circle-2-source-id',
                filter: ['global-state', 'showCircles']
            },
            {
                id: 'fourth-layer-id',
                type: 'fill',
                source: 'fill-source-id',
                filter: ['global-state', 'showFill'],
            }]
        }));

        await style.once('style.load');

        style.tileManagers['circle-1-source-id'].resume = vi.fn();
        style.tileManagers['circle-1-source-id'].reload = vi.fn();
        style.tileManagers['circle-2-source-id'].resume = vi.fn();
        style.tileManagers['circle-2-source-id'].reload = vi.fn();
        style.tileManagers['fill-source-id'].resume = vi.fn();
        style.tileManagers['fill-source-id'].reload = vi.fn();

        style.setGlobalStateProperty('showCircles', true);

        // The circle sources should be reloaded
        expect(style.tileManagers['circle-1-source-id'].resume).toHaveBeenCalled();
        expect(style.tileManagers['circle-1-source-id'].reload).toHaveBeenCalled();
        expect(style.tileManagers['circle-2-source-id'].resume).toHaveBeenCalled();
        expect(style.tileManagers['circle-2-source-id'].reload).toHaveBeenCalled();

        // The fill source should not be reloaded
        expect(style.tileManagers['fill-source-id'].resume).not.toHaveBeenCalled();
        expect(style.tileManagers['fill-source-id'].reload).not.toHaveBeenCalled();
    });

    test('reloads sources when state property is used in layout property', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({
            sources: {
                'line-1-source-id': createGeoJSONSource(),
                'line-2-source-id': createGeoJSONSource(),
                'line-3-source-id': createGeoJSONSource()
            },
            layers: [{
                id: 'first-layer-id',
                type: 'line',
                source: 'line-1-source-id',
                layout: {
                    'line-join': ['global-state', 'lineJoin']
                }
            }, {
                id: 'second-layer-id',
                type: 'line',
                source: 'line-3-source-id'
            }, {
                id: 'third-layer-id',
                type: 'line',
                source: 'line-2-source-id',
                layout: {
                    'line-join': ['global-state', 'lineJoin']
                }
            }, {
                id: 'fourth-layer-id',
                type: 'line',
                source: 'line-3-source-id',
                layout: {
                    'line-cap': ['global-state', 'lineCap']
                }
            }]
        }));

        await style.once('style.load');

        style.tileManagers['line-1-source-id'].resume = vi.fn();
        style.tileManagers['line-1-source-id'].reload = vi.fn();
        style.tileManagers['line-2-source-id'].resume = vi.fn();
        style.tileManagers['line-2-source-id'].reload = vi.fn();
        style.tileManagers['line-3-source-id'].resume = vi.fn();
        style.tileManagers['line-3-source-id'].reload = vi.fn();

        style.setGlobalStateProperty('lineJoin', 'bevel');

        // sources line-1 and line-2 should be reloaded
        expect(style.tileManagers['line-1-source-id'].resume).toHaveBeenCalled();
        expect(style.tileManagers['line-1-source-id'].reload).toHaveBeenCalled();
        expect(style.tileManagers['line-2-source-id'].resume).toHaveBeenCalled();
        expect(style.tileManagers['line-2-source-id'].reload).toHaveBeenCalled();
        // source line-3 should not be reloaded
        expect(style.tileManagers['line-3-source-id'].resume).not.toHaveBeenCalled();
        expect(style.tileManagers['line-3-source-id'].reload).not.toHaveBeenCalled();
    });

    test('reloads sources when state property is used in a paint property that affects layout', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({
            sources: {
                'circle-source-id': createGeoJSONSource()
            },
            layers: [{
                id: 'layer-id',
                type: 'circle',
                source: 'circle-source-id',
                paint: {
                    'circle-color': ['coalesce', ['get', 'color'], ['global-state', 'circleColor']]
                }
            }]
        }));

        await style.once('style.load');

        style.tileManagers['circle-source-id'].resume = vi.fn();
        style.tileManagers['circle-source-id'].reload = vi.fn();

        style.setGlobalStateProperty('circleColor', 'red');
        style.update({} as EvaluationParameters);

        expect(style.tileManagers['circle-source-id'].resume).toHaveBeenCalled();
        expect(style.tileManagers['circle-source-id'].reload).toHaveBeenCalled();
    });

    test('reloads sources when state property is used in visibility', async() => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({
            sources: {
                'circle-source-id': createGeoJSONSource()
            },
            layers: [{
                id: 'layer-id',
                type: 'circle',
                source: 'circle-source-id',
                layout: {
                    'visibility': ['case', ['global-state', 'visibility'], 'visible', 'none']
                }
            }]
        }));

        await style.once('style.load');

        style.tileManagers['circle-source-id'].resume = vi.fn();
        style.tileManagers['circle-source-id'].reload = vi.fn();

        style.setGlobalStateProperty('visibility', true);
        style.update({} as EvaluationParameters);

        expect(style.tileManagers['circle-source-id'].resume).toHaveBeenCalled();
        expect(style.tileManagers['circle-source-id'].reload).toHaveBeenCalled();
    });

    test('does not reload sources when state property is set to the same value as current one', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({
            state: {
                'showCircle': {
                    default: true
                }
            },
            sources: {
                'circle': createGeoJSONSource(),

            },
            layers: [{
                id: 'first-layer-id',
                type: 'circle',
                source: 'circle',
                filter: ['global-state', 'showCircle']
            }
            ]
        }));

        await style.once('style.load');

        style.tileManagers['circle'].resume = vi.fn();
        style.tileManagers['circle'].reload = vi.fn();

        style.setGlobalStateProperty('showCircle', true);

        expect(style.tileManagers['circle'].resume).not.toHaveBeenCalled();
        expect(style.tileManagers['circle'].reload).not.toHaveBeenCalled();
    });

    test('does not reload sources when state property is only used in paint properties', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({
            sources: {
                'circle-source-id': createGeoJSONSource()
            },
            layers: [{
                id: 'layer-id',
                type: 'circle',
                source: 'circle-source-id',
                paint: {
                    'circle-color': ['global-state', 'circleColor']
                }
            }]
        }));

        await style.once('style.load');

        style.tileManagers['circle-source-id'].resume = vi.fn();
        style.tileManagers['circle-source-id'].reload = vi.fn();

        style.setGlobalStateProperty('circleColor', 'red');
        style.update({} as EvaluationParameters);

        expect(style.tileManagers['circle-source-id'].resume).not.toHaveBeenCalled();
        expect(style.tileManagers['circle-source-id'].reload).not.toHaveBeenCalled();
    });

    test('does not reload sources when state property is used in paint property while a different state property used in filter is unchanged', async() => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({
            sources: {
                'circle-source-id': createGeoJSONSource()
            },
            layers: [{
                id: 'first-layer-id',
                type: 'circle',
                source: 'circle-source-id',
                filter: ['global-state', 'showFill'],
                paint: {
                    'circle-color': ['global-state', 'circleColor']
                }
            }]
        }));

        await style.once('style.load');

        style.tileManagers['circle-source-id'].resume = vi.fn();
        style.tileManagers['circle-source-id'].reload = vi.fn();

        style.setGlobalStateProperty('circleColor', 'red');
        style.update({} as EvaluationParameters);

        expect(style.tileManagers['circle-source-id'].resume).not.toHaveBeenCalled();
        expect(style.tileManagers['circle-source-id'].reload).not.toHaveBeenCalled();
    });

    test('does not reload sources when state property is used in paint property while a different state property used in layout is unchanged', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({
            sources: {
                'line-source-id': createGeoJSONSource()
            },
            layers: [{
                id: 'first-layer-id',
                type: 'line',
                source: 'line-source-id',
                layout: {
                    'line-join': ['global-state', 'lineJoin']
                },
                paint: {
                    'line-color': ['global-state', 'lineColor']
                }
            }]
        }));

        await style.once('style.load');

        style.tileManagers['line-source-id'].resume = vi.fn();
        style.tileManagers['line-source-id'].reload = vi.fn();

        style.setGlobalStateProperty('lineColor', 'red');

        expect(style.tileManagers['line-source-id'].resume).not.toHaveBeenCalled();
        expect(style.tileManagers['line-source-id'].reload).not.toHaveBeenCalled();
    });
});

describe('Style.addLayer', () => {
    test('throw before loaded', () => {
        const style = new Style(getStubMap(), createMapStore());
        expect(() => style.addLayer({id: 'background', type: 'background'})).toThrow(/load/i);
    });

    test('gives line layers the height mode of their source', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({
            sources: {raised: {...createGeoJSONSource(), heightMode: 'absolute'}, flat: createGeoJSONSource()},
            layers: [{id: 'loaded', type: 'line', source: 'raised'}]
        }), {validate: false});
        await style.once('style.load');

        style.addLayer({id: 'added', type: 'line', source: 'raised'});
        style.addLayer({id: 'flat', type: 'line', source: 'flat'});

        expect((style.getLayer('loaded') as LineStyleLayer).heightMode).toBe('absolute');
        expect((style.getLayer('added') as LineStyleLayer).heightMode).toBe('absolute');
        expect((style.getLayer('flat') as LineStyleLayer).heightMode).toBe('none');
    });

    test('fires an error and does not add a custom layer without a render method', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());
        await style.once('style.load');
        const errorSpy = vi.fn();
        style.on('error', errorSpy);

        style.addLayer({id: 'custom', type: 'custom'} as any);

        expect(errorSpy).toHaveBeenCalledTimes(1);
        expect(errorSpy.mock.calls[0][0].error.message).toBe('layers.custom: missing required method "render"');
        expect(style.getLayer('custom')).toBeUndefined();
    });

    test('sets up layer event forwarding', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());

        const errorPromise = style.once('error');

        await style.once('style.load');
        style.addLayer({
            id: 'background',
            type: 'background'
        });

        style._layers.background.fire(new ErrorEvent(new Error('test'), {mapLibre: true}));

        const e = await errorPromise;
        expect((e as any).layer).toEqual({id: 'background'});
        expect((e as any).mapLibre).toBeTruthy();
    });

    test('throws on non-existent vector source layer', async () => {
        const style = createStyle();
        style.loadJSON(createStyleJSON({
            sources: {
                // At least one source must be added to trigger the load event
                dummy: {type: 'vector', tiles: []}
            }
        }));

        await style.once('style.load');
        const source = createSource();
        source['vector_layers'] = [{id: 'green'}];
        style.addSource('-source-id-', source);
        style.addLayer({
            'id': '-layer-id-',
            'type': 'circle',
            'source': '-source-id-',
            'source-layer': '-source-layer-'
        });

        const event = await style.once('error');
        const err = event.error;

        expect(err).toBeTruthy();
        expect(err.toString()).toContain('-source-layer-');
        expect(err.toString()).toContain('-source-id-');
        expect(err.toString()).toContain('-layer-id-');
    });

    test('emits error on invalid layer', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());
        await style.once('style.load');
        const errorPromise = style.once('error');

        style.addLayer({
            id: 'background',
            type: 'background',
            paint: {
                'background-opacity': 5
            }
        });

        await errorPromise;
        expect(style.getLayer('background')).toBeFalsy();
    });

    test('#4040 does not mutate source property when provided inline', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());
        await style.once('style.load');
        const source = {
            'type': 'geojson',
            'data': {
                'type': 'Point',
                'coordinates': [0, 0]
            }
        };
        const layer = {id: 'inline-source-layer', type: 'circle', source} as any as LayerSpecification;
        style.addLayer(layer);
        expect((layer as any).source).toEqual(source);
    });

    test('adds a layer whose inline source holds a canvas element', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());
        await style.once('style.load');
        const canvas = window.document.createElement('canvas');

        style.addLayer({
            id: 'canvas',
            type: 'raster',
            source: {type: 'canvas', canvas, animate: false, coordinates: [[-10, 10], [10, 10], [10, -10], [-10, -10]]} as any
        });

        expect(style.getLayer('canvas').source).toBe('canvas');
        expect((style.getSource('canvas') as CanvasSource).getCanvas()).toBe(canvas);
    });

    test('hands the evaluated fade duration of a raster layer to its source', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());
        await style.once('style.load');
        style.addSource('s', {type: 'raster', tiles: []});
        style.addLayer({id: 'l', type: 'raster', source: 's', paint: {'raster-fade-duration': ['interpolate', ['linear'], ['zoom'], 0, 100, 10, 1100]}});
        const setRasterFadeDuration = vi.spyOn(style.tileManagers['s'], 'setRasterFadeDuration');

        style.update({zoom: 5} as EvaluationParameters);

        expect(setRasterFadeDuration).toHaveBeenLastCalledWith(600);
    });

    test('fades a source by the longest fade duration of its visible raster layers', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());
        await style.once('style.load');
        style.addSource('s', {type: 'raster', tiles: []});
        style.addLayer({id: 'long', type: 'raster', source: 's', paint: {'raster-fade-duration': 800}});
        style.addLayer({id: 'short', type: 'raster', source: 's', paint: {'raster-fade-duration': 100}});
        style.addLayer({id: 'hidden', type: 'raster', source: 's', layout: {visibility: 'none'}, paint: {'raster-fade-duration': 2000}});
        const setRasterFadeDuration = vi.spyOn(style.tileManagers['s'], 'setRasterFadeDuration');

        style.update({zoom: 0} as EvaluationParameters);

        expect(setRasterFadeDuration).toHaveBeenLastCalledWith(800);
    });

    test('does not fade a source if one of its raster layers does not fade', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());
        await style.once('style.load');
        style.addSource('s', {type: 'raster', tiles: []});
        style.addLayer({id: 'none', type: 'raster', source: 's', paint: {'raster-fade-duration': 0}});
        style.addLayer({id: 'long', type: 'raster', source: 's', paint: {'raster-fade-duration': 800}});
        const setRasterFadeDuration = vi.spyOn(style.tileManagers['s'], 'setRasterFadeDuration');

        style.update({zoom: 0} as EvaluationParameters);

        expect(setRasterFadeDuration).toHaveBeenLastCalledWith(0);
    });

    test('reloads source', async () => {
        const style = createStyle();
        style.loadJSON({...createStyleJSON(), 'sources': {
            'mapLibre': {
                'type': 'vector',
                'tiles': []
            }
        }});
        const layer = {
            'id': 'symbol',
            'type': 'symbol',
            'source': 'mapLibre',
            'source-layer': 'libremap',
            'filter': ['==', 'id', 0]
        } as LayerSpecification;

        await waitForEvent(style, 'data', (e) => e.dataType === 'source' && e.sourceDataType === 'content');

        const spy = vi.fn();
        style.tileManagers['mapLibre'].reload = spy;
        style.addLayer(layer);
        style.update({} as EvaluationParameters);
        expect(spy).toHaveBeenCalled();
    });

    test('#3895 reloads source (instead of clearing) if adding this layer with the same type, immediately after removing it', async () => {
        const style = createStyle();
        style.loadJSON({...createStyleJSON(), 'sources': {
            'mapLibre': {
                'type': 'vector',
                'tiles': []
            }
        },
        layers: [{
            'id': 'my-layer',
            'type': 'symbol',
            'source': 'mapLibre',
            'source-layer': 'libremap',
            'filter': ['==', 'id', 0]
        }]});

        const layer = {
            'id': 'my-layer',
            'type': 'symbol',
            'source': 'mapLibre',
            'source-layer': 'libremap'
        }as LayerSpecification;

        await waitForEvent(style, 'data', (e) => e.dataType === 'source' && e.sourceDataType === 'content');
        const spy = vi.fn();
        style.tileManagers['mapLibre'].reload = spy;
        style.tileManagers['mapLibre'].clearTiles = () => { throw new Error('test failed'); };
        style.removeLayer('my-layer');
        style.addLayer(layer);
        style.update({} as EvaluationParameters);
        expect(spy).toHaveBeenCalled();
    });

    test('clears source (instead of reloading) if adding this layer with a different type, immediately after removing it', async () => {
        const style = createStyle();
        style.loadJSON({...createStyleJSON(), 'sources': {
            'mapLibre': {
                'type': 'vector',
                'tiles': []
            }
        },
        layers: [{
            'id': 'my-layer',
            'type': 'symbol',
            'source': 'mapLibre',
            'source-layer': 'libremap',
            'filter': ['==', 'id', 0]
        }]});

        const layer = {
            'id': 'my-layer',
            'type': 'circle',
            'source': 'mapLibre',
            'source-layer': 'libremap'
        }as LayerSpecification;
        await waitForEvent(style, 'data', (e) => e.dataType === 'source' && e.sourceDataType === 'content');
        const spy = vi.fn();
        style.tileManagers['mapLibre'].reload =  () => { throw new Error('test failed'); };
        style.tileManagers['mapLibre'].clearTiles = spy;
        style.removeLayer('my-layer');
        style.addLayer(layer);
        style.update({} as EvaluationParameters);
        expect(spy).toHaveBeenCalled();
    });

    test('fires "data" event', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());
        const layer = {id: 'background', type: 'background'} as LayerSpecification;

        const dataPromise = style.once('data');

        style.on('style.load', () => {
            style.addLayer(layer);
            style.update({} as EvaluationParameters);
        });
        await expect(dataPromise).resolves.toBeDefined();
    });

    test('emits error on duplicates', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());
        const layer = {id: 'background', type: 'background'} as LayerSpecification;

        await style.once('style.load');
        style.addLayer(layer);
        const errorPromise = style.once('error');
        style.addLayer(layer);
        const e = await errorPromise;
        expect(e.error.message).toMatch(/already exists/);
    });

    test('adds to the end by default', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({
            layers: [{
                id: 'a',
                type: 'background'
            }, {
                id: 'b',
                type: 'background'
            }]
        }));
        const layer = {id: 'c', type: 'background'} as LayerSpecification;

        await style.once('style.load');
        style.addLayer(layer);
        expect(style._order).toEqual(['a', 'b', 'c']);
    });

    test('adds before the given layer', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({
            layers: [{
                id: 'a',
                type: 'background'
            }, {
                id: 'b',
                type: 'background'
            }]
        }));
        const layer = {id: 'c', type: 'background'} as LayerSpecification;

        await style.once('style.load');
        style.addLayer(layer, 'a');
        expect(style._order).toEqual(['c', 'a', 'b']);
    });

    test('fire error if before layer does not exist', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({
            layers: [{
                id: 'a',
                type: 'background'
            }, {
                id: 'b',
                type: 'background'
            }]
        }));
        const layer = {id: 'c', type: 'background'} as LayerSpecification;

        await style.once('style.load');
        const errorPromise = style.once('error');
        style.addLayer(layer, 'z');
        const {error} = await errorPromise;
        expect(error.message).toMatch(/Cannot add layer "c" before non-existing layer "z"./);
    });

    test('fires an error on non-existent source layer', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON({...createStyleJSON(), sources: {
            dummy: {
                type: 'geojson',
                data: {type: 'FeatureCollection', features: []}
            }
        }});

        const layer = {
            id: 'dummy',
            type: 'fill',
            source: 'dummy',
            'source-layer': 'dummy'
        }as LayerSpecification;

        await style.once('style.load');
        const errorPromise = style.once('error');
        style.addLayer(layer);

        const {error} = await errorPromise;
        expect(error.message).toMatch(/does not exist on source/);
    });
});

describe('Style.removeLayer', () => {
    test('throw before loaded', () => {
        const style = new Style(getStubMap(), createMapStore());
        expect(() => style.removeLayer('background')).toThrow(/load/i);
    });

    test('fires "data" event', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());
        const layer = {id: 'background', type: 'background'} as LayerSpecification;

        const dataPromise = style.once('data');

        style.on('style.load', () => {
            style.addLayer(layer);
            style.removeLayer('background');
            style.update({} as EvaluationParameters);
        });

        await expect(dataPromise).resolves.toBeDefined();
    });

    test('tears down layer event forwarding', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({
            layers: [{
                id: 'background',
                type: 'background'
            }]
        }));

        const styleErrorListener = vi.fn();
        style.on('error', styleErrorListener);

        await style.once('style.load');
        const layer = style._layers.background;
        style.removeLayer('background');

        // Bind a listener to prevent fallback Evented error reporting.
        layer.on('error', () => {});

        layer.fire(new ErrorEvent(new Error('test'), {mapLibre: true}));

        expect(styleErrorListener).not.toHaveBeenCalled();
    });

    test('fires an error on non-existence', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());

        await style.once('style.load');
        const promise = style.once('error');
        style.removeLayer('background');
        const {error} = await promise;
        expect(error.message).toMatch(/Cannot remove non-existing layer "background"./);
    });

    test('removes from the order', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({
            layers: [{
                id: 'a',
                type: 'background'
            }, {
                id: 'b',
                type: 'background'
            }]
        }));

        await style.once('style.load');
        style.removeLayer('a');
        expect(style._order).toEqual(['b']);
    });

    test('does not remove dereffed layers', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({
            layers: [{
                id: 'a',
                type: 'background'
            }, {
                id: 'b',
                ref: 'a'
            }]
        }));

        await style.once('style.load');
        style.removeLayer('a');
        expect(style.getLayer('a')).toBeUndefined();
        expect(style.getLayer('b')).toBeDefined();
    });
});

describe('Style.moveLayer', () => {
    test('throw before loaded', () => {
        const style = new Style(getStubMap(), createMapStore());
        expect(() => style.moveLayer('background')).toThrow(/load/i);
    });

    test('fires "data" event', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());
        const layer = {id: 'background', type: 'background'} as LayerSpecification;

        const dataPromise = style.once('data');
        style.on('style.load', () => {
            style.addLayer(layer);
            style.moveLayer('background');
            style.update({} as EvaluationParameters);
        });
        await expect(dataPromise).resolves.toBeDefined();
    });

    test('fires an error on non-existence', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());

        await style.once('style.load');
        const promise = style.once('error');
        style.moveLayer('background');
        const {error} = await promise;
        expect(error.message).toMatch(/does not exist in the map\'s style and cannot be moved/);
    });

    test('changes the order', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({
            layers: [
                {id: 'a', type: 'background'},
                {id: 'b', type: 'background'},
                {id: 'c', type: 'background'}
            ]
        }));

        await style.once('style.load');
        style.moveLayer('a', 'c');
        expect(style._order).toEqual(['b', 'a', 'c']);
    });

    test('moves to existing location', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({
            layers: [
                {id: 'a', type: 'background'},
                {id: 'b', type: 'background'},
                {id: 'c', type: 'background'}
            ]
        }));

        await style.once('style.load');
        style.moveLayer('b', 'b');
        expect(style._order).toEqual(['a', 'b', 'c']);
    });

    test('keeps the order when the before layer does not exist', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({
            layers: [
                {id: 'a', type: 'background'},
                {id: 'b', type: 'background'}
            ]
        }));

        await style.once('style.load');
        const promise = style.once('error');
        style.moveLayer('a', 'c');
        const {error} = await promise;
        expect(error.message).toMatch(/Cannot move layer "a" before non-existing layer "c"/);
        expect(style.getLayersOrder()).toEqual(['a', 'b']);

        style.removeLayer('a');
        expect(style.getLayersOrder()).toEqual(['b']);
    });
});

describe('Style.setPaintProperty', () => {
    test('#4738 postpones source reload until layers have been broadcast to workers', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON({...createStyleJSON(), 'sources': {
            'geojson': {
                'type': 'geojson',
                'data': {'type': 'FeatureCollection', 'features': []}
            }
        },
        'layers': [
            {
                'id': 'circle',
                'type': 'circle',
                'source': 'geojson'
            }
        ]});

        const {projectedCamera} = createTestCamera({width: 512, height: 512});

        await style.once('style.load');
        style.update({zoom: projectedCamera.zoom} as EvaluationParameters);
        const tileManager = style.tileManagers['geojson'];
        const source = style.getSource('geojson') as GeoJSONSource;

        await source.once('data');
        vi.spyOn(tileManager, 'reload');

        source.setData({'type': 'FeatureCollection', 'features': []});
        style.setPaintProperty('circle', 'circle-color', {type: 'identity', property: 'foo'});
        await waitForEvent(source, 'data', (e) => e.sourceDataType === 'content');

        await sleep(50);
        style.update({} as EvaluationParameters);

        expect(tileManager.reload).toHaveBeenCalled();
    });

    test('#5802 clones the input', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON({
            'version': 8,
            'sources': {},
            'layers': [
                {
                    'id': 'background',
                    'type': 'background'
                }
            ]
        });

        await style.once('style.load');
        const value: CameraFunctionSpecification<string> = {type: 'exponential', stops: [[0, 'red'], [10, 'blue']]};
        style.setPaintProperty('background', 'background-color', value);
        expect(style.getPaintProperty('background', 'background-color')).not.toBe(value);
        expect(style._changed).toBeTruthy();

        style.update({} as EvaluationParameters);
        expect(style._changed).toBeFalsy();

        value.stops[0][0] = 1;
        style.setPaintProperty('background', 'background-color', value);
        expect(style._changed).toBeTruthy();
    });

    test('respects validate option', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON({
            'version': 8,
            'sources': {},
            'layers': [
                {
                    'id': 'background',
                    'type': 'background'
                }
            ]
        });

        await style.once('style.load');

        style.setPaintProperty('background', 'background-color', 'notacolor', {validate: false});
        expect(mockConsoleError).not.toHaveBeenCalled();
        expect(style.getPaintProperty('background', 'background-color')).toBe('notacolor');

        expect(style._changed).toBeTruthy();
        style.update({} as EvaluationParameters);

        style.setPaintProperty('background', 'background-color', 'alsonotacolor');
        expect(mockConsoleError).toHaveBeenCalledTimes(1);
        expect(style.getPaintProperty('background', 'background-color')).toBe('notacolor');
    });

    test('emits on an invalid transition property value', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON({
            'version': 8,
            'sources': {},
            'layers': [
                {
                    'id': 'background',
                    'type': 'background'
                }
            ]
        });

        await style.once('style.load');

        style.setPaintProperty('background', 'background-opacity-transition', {duration: -10});
        expect(mockConsoleError).toHaveBeenCalledTimes(1);
        expect(style.getPaintProperty('background', 'background-opacity-transition')).toBeUndefined();
    });
});

describe('Style.getPaintProperty', () => {
    test('#5802 clones the output', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON({
            'version': 8,
            'sources': {},
            'layers': [
                {
                    'id': 'background',
                    'type': 'background'
                }
            ]
        });

        await style.once('style.load');
        style.setPaintProperty('background', 'background-color', {type: 'exponential', stops: [[0, 'red'], [10, 'blue']]});
        style.update({} as EvaluationParameters);
        expect(style._changed).toBeFalsy();

        const value = style.getPaintProperty('background', 'background-color') as CameraFunctionSpecification<string>;
        value.stops[0][0] = 1;
        style.setPaintProperty('background', 'background-color', value);
        expect(style._changed).toBeTruthy();
    });
});

describe('Style.setLayoutProperty', () => {
    test('#5802 clones the input', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON({
            'version': 8,
            'sources': {
                'geojson': {
                    'type': 'geojson',
                    'data': {
                        'type': 'FeatureCollection',
                        'features': []
                    }
                }
            },
            'layers': [
                {
                    'id': 'line',
                    'type': 'line',
                    'source': 'geojson'
                }
            ]
        });

        await style.once('style.load');
        const value: CameraFunctionSpecification<'butt' | 'round' | 'square'> = {type: 'interval', stops: [[0, 'butt'], [10, 'round']]};
        style.setLayoutProperty('line', 'line-cap', value);
        expect(style.getLayoutProperty('line', 'line-cap')).not.toBe(value);
        expect(style._changed).toBeTruthy();

        style.update({} as EvaluationParameters);
        expect(style._changed).toBeFalsy();

        value.stops[0][0] = 1;
        style.setLayoutProperty('line', 'line-cap', value);
        expect(style._changed).toBeTruthy();
    });

    test('respects validate option', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON({
            'version': 8,
            'sources': {
                'geojson': {
                    'type': 'geojson',
                    'data': {
                        'type': 'FeatureCollection',
                        'features': []
                    }
                }
            },
            'layers': [
                {
                    'id': 'line',
                    'type': 'line',
                    'source': 'geojson'
                }
            ]
        });

        await style.once('style.load');

        style.setLayoutProperty('line', 'line-cap', 'invalidcap' as any, {validate: false});
        expect(mockConsoleError).not.toHaveBeenCalled();
        expect(style.getLayoutProperty('line', 'line-cap')).toBe('invalidcap');
        expect(style._changed).toBeTruthy();
        style.update({} as EvaluationParameters);

        style.setLayoutProperty('line', 'line-cap', 'differentinvalidcap' as any);
        expect(mockConsoleError).toHaveBeenCalledTimes(1);
        expect(style.getLayoutProperty('line', 'line-cap')).toBe('invalidcap');
    });
});

describe('Style.getLayoutProperty', () => {
    test('#5802 clones the output', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON({
            'version': 8,
            'sources': {
                'geojson': {
                    'type': 'geojson',
                    'data': {
                        'type': 'FeatureCollection',
                        'features': []
                    }
                }
            },
            'layers': [
                {
                    'id': 'line',
                    'type': 'line',
                    'source': 'geojson'
                }
            ]
        });

        await style.once('style.load');
        style.setLayoutProperty('line', 'line-cap', {type: 'interval', stops: [[0, 'butt'], [10, 'round']]});
        style.update({} as EvaluationParameters);
        expect(style._changed).toBeFalsy();

        const value = style.getLayoutProperty('line', 'line-cap') as CameraFunctionSpecification<'butt' | 'round' | 'square'>;
        value.stops[0][0] = 1;
        style.setLayoutProperty('line', 'line-cap', value);
        expect(style._changed).toBeTruthy();
    });
});

describe('Style.setFilter', () => {
    test('throws if style is not loaded', () => {
        const style = new Style(getStubMap(), createMapStore());
        expect(() => style.setFilter('symbol', ['==', 'id', 1])).toThrow(/load/i);
    });

    function createStyle() {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON({
            version: 8,
            sources: {
                geojson: createGeoJSONSource()
            },
            layers: [
                {id: 'symbol', type: 'symbol', source: 'geojson', filter: ['==', 'id', 0]}
            ]
        });
        return style;
    }

    test('sets filter', async () => {
        const style = createStyle();

        await style.once('style.load');
        const spy = vi.fn().mockResolvedValue({});
        style.dispatcher.broadcast = spy;

        style.setFilter('symbol', ['==', 'id', 1]);
        expect(style.getFilter('symbol')).toEqual(['==', 'id', 1]);
        style.update({} as EvaluationParameters); // trigger dispatcher broadcast

        expect(spy.mock.calls[0][0]).toBe(MessageType.updateLayers);
        expect(spy.mock.calls[0][1]['layers'][0].id).toBe('symbol');
        expect(spy.mock.calls[0][1]['layers'][0].filter).toEqual(['==', 'id', 1]);
    });

    test('gets a clone of the filter', async () => {
        const style = createStyle();

        await style.once('style.load');
        const filter1 = ['==', 'id', 1] as FilterSpecification;
        style.setFilter('symbol', filter1);
        const filter2 = style.getFilter('symbol');
        const filter3 = style.getLayer('symbol').filter;

        expect(filter1).not.toBe(filter2);
        expect(filter1).not.toBe(filter3);
        expect(filter2).not.toBe(filter3);
    });

    test('sets again mutated filter', async () => {
        const style = createStyle();

        await style.once('style.load');
        const filter = ['==', 'id', 1] as FilterSpecification;
        style.setFilter('symbol', filter);
        style.update({} as EvaluationParameters); // flush pending operations

        const spy = vi.fn().mockResolvedValue({});
        style.dispatcher.broadcast = spy;
        filter[2] = 2;
        style.setFilter('symbol', filter);
        style.update({} as EvaluationParameters); // trigger dispatcher broadcast
        expect(spy.mock.calls[0][0]).toBe(MessageType.updateLayers);
        expect(spy.mock.calls[0][1]['layers'][0].id).toBe('symbol');
        expect(spy.mock.calls[0][1]['layers'][0].filter).toEqual(['==', 'id', 2]);
    });

    test('unsets filter', async () => {
        const style = createStyle();
        await style.once('style.load');
        style.setFilter('symbol', null);
        expect(style.getLayer('symbol').serialize()['filter']).toBeUndefined();
    });

    test('emits if invalid', async () => {
        const style = createStyle();
        await style.once('style.load');
        const promise = style.once('error');
        style.setFilter('symbol', ['==', '$type', 1]);
        await promise;
        expect(style.getLayer('symbol').serialize()['filter']).toEqual(['==', 'id', 0]);
    });

    test('accepts a filter that reads the camera on a symbol layer', async () => {
        const style = createStyle();
        await style.once('style.load');

        style.setFilter('symbol', ['>', ['pitch'], 45]);

        expect(style.getFilter('symbol')).toEqual(['>', ['pitch'], 45]);
    });

    test('fires an error if layer not found', async () => {
        const style = createStyle();

        await style.once('style.load');
        const promise = style.once('error');
        style.setFilter('non-existent', ['==', 'id', 1]);
        const {error} = await promise;
        expect(error.message).toMatch(/Cannot filter non-existing layer "non-existent"./);
    });

    test('validates filter by default', async () => {
        const style = createStyle();
        await style.once('style.load');
        style.setFilter('symbol', 'notafilter' as any as FilterSpecification);
        expect(style.getFilter('symbol')).toEqual(['==', 'id', 0]);
        expect(mockConsoleError).toHaveBeenCalledTimes(1);
        style.update({} as EvaluationParameters); // trigger dispatcher broadcast
    });

    test('respects validate option', async () => {
        const style = createStyle();

        await style.once('style.load');
        const spy = vi.fn().mockResolvedValue({});
        style.dispatcher.broadcast = spy;

        style.setFilter('symbol', 'notafilter' as any as FilterSpecification, {validate: false});
        expect(style.getFilter('symbol')).toBe('notafilter');
        style.update({} as EvaluationParameters); // trigger dispatcher broadcast
        expect(spy.mock.calls[0][0]).toBe(MessageType.updateLayers);
        expect(spy.mock.calls[0][1]['layers'][0].id).toBe('symbol');
        expect(spy.mock.calls[0][1]['layers'][0].filter).toBe('notafilter');
    });

    test('warns instead of emitting for a filter that mixes legacy and expression syntax', async () => {
        const style = createStyle();
        await style.once('style.load');
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const errorSpy = vi.fn();
        style.on('error', errorSpy);

        style.setFilter('symbol', mixedLegacyAndExpressionFilter);

        expect(style.getFilter('symbol')).toEqual(mixedLegacyAndExpressionFilter);
        expect(errorSpy).not.toHaveBeenCalled();
        expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Mixing deprecated filter syntax with expression syntax'));
    });
});

describe('Style.setLayerZoomRange', () => {
    test('throw before loaded', () => {
        const style = new Style(getStubMap(), createMapStore());
        expect(() => style.setLayerZoomRange('symbol', 5, 12)).toThrow(/load/i);
    });

    function createStyle() {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON({
            'version': 8,
            'sources': {
                'geojson': createGeoJSONSource()
            },
            'layers': [{
                'id': 'symbol',
                'type': 'symbol',
                'source': 'geojson'
            }]
        });
        return style;
    }

    test('sets zoom range', async () => {
        const style = createStyle();

        await style.once('style.load');
        const spy = vi.fn().mockResolvedValue({});
        style.dispatcher.broadcast = spy;
        style.setLayerZoomRange('symbol', 5, 12);
        expect(style.getLayer('symbol').minzoom).toBe(5);
        expect(style.getLayer('symbol').maxzoom).toBe(12);
        style.update({} as EvaluationParameters); // trigger dispatcher broadcast
        expect(spy.mock.calls[0][0]).toBe(MessageType.updateLayers);
        expect(spy.mock.calls[0][1]['layers'].map((layer) => layer.id)).toEqual(['symbol']);
    });

    test('fires an error if layer not found', async () => {
        const style = createStyle();
        await style.once('style.load');
        const promise = style.once('error');
        style.setLayerZoomRange('non-existent', 5, 12);
        const {error} = await promise;
        expect(error.message).toMatch(/Cannot set the zoom range of non-existing layer "non-existent"./);
    });

    test('does not reload raster source', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON({
            'version': 8,
            'sources': {
                'raster': {
                    type: 'raster',
                    tiles: ['http://tiles.server']
                }
            },
            'layers': [{
                'id': 'raster',
                'type': 'raster',
                'source': 'raster'
            }]
        });

        await style.once('style.load');
        vi.spyOn(style, '_reloadSource');

        style.setLayerZoomRange('raster', 5, 12);
        style.update({zoom: 0} as EvaluationParameters);
        expect(style._reloadSource).not.toHaveBeenCalled();
    });
});

describe('Style.getLayersOrder', () => {
    test('returns ids of layers in the correct order', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON({
            'version': 8,
            'sources': {
                'raster': {
                    type: 'raster',
                    tiles: ['http://tiles.server']
                }
            },
            'layers': [{
                'id': 'raster',
                'type': 'raster',
                'source': 'raster'
            }]
        });

        await style.once('style.load');
        style.addLayer({
            id: 'custom',
            type: 'custom',
            render() {}
        }, 'raster');
        expect(style.getLayersOrder()).toEqual(['custom', 'raster']);
    });
});

describe('Style.getSymbolLayersOfSource', () => {
    test('follows the symbol layers added and removed', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({
            sources: {
                own: {type: 'geojson', data: {type: 'FeatureCollection', features: []}},
                other: {type: 'geojson', data: {type: 'FeatureCollection', features: []}}
            },
            layers: [
                {id: 'symbol', type: 'symbol', source: 'own'},
                {id: 'circle', type: 'circle', source: 'own'},
                {id: 'foreign', type: 'symbol', source: 'other'}
            ]
        }));
        await style.once('style.load');
        expect(style.getSymbolLayersOfSource('own')).toEqual([style.getLayer('symbol')]);

        style.addLayer({id: 'added', type: 'symbol', source: 'own'});
        expect(style.getSymbolLayersOfSource('own')).toEqual([style.getLayer('symbol'), style.getLayer('added')]);

        style.removeLayer('symbol');
        expect(style.getSymbolLayersOfSource('own')).toEqual([style.getLayer('added')]);
    });
});

describe('Style.queryRenderedFeatures', () => {

    let style: Style;
    let projectedCamera: ProjectedCamera;
    let worldCoordinateHelper: WorldCoordinateHelper;

    beforeEach(() => new Promise<void>(callback => {
        style = new Style(getStubMap(), createMapStore());
        const camera = createTestCamera({width: 512, height: 512});
        projectedCamera = camera.projectedCamera;
        worldCoordinateHelper = camera.context.worldCoordinateHelper;
        function queryMapLibreFeatures(layers, serializedLayers, getFeatureState, queryGeom, cameraQueryGeom, scale, params) {
            const features = {
                'land': [{
                    type: 'Feature',
                    layer: style._layers.land.serialize(),
                    geometry: {
                        type: 'Polygon'
                    }
                }, {
                    type: 'Feature',
                    layer: style._layers.land.serialize(),
                    geometry: {
                        type: 'Point'
                    }
                }],
                'landref': [{
                    type: 'Feature',
                    layer: style._layers.landref.serialize(),
                    geometry: {
                        type: 'Line'
                    }
                }]
            };

            // format result to shape of tile.queryRenderedFeatures result
            for (const layer in features) {
                features[layer] = features[layer].map((feature, featureIndex) =>
                    ({feature, featureIndex}));
            }

            if (params.layers) {
                for (const l in features) {
                    if (!params.layers.has(l)) {
                        delete features[l];
                    }
                }
            }

            return features;
        }

        style.loadJSON({
            'version': 8,
            'sources': {
                'mapLibre': {
                    'type': 'geojson',
                    'data': {type: 'FeatureCollection', features: []}
                },
                'other': {
                    'type': 'geojson',
                    'data': {type: 'FeatureCollection', features: []}
                }
            },
            'layers': [{
                'id': 'land',
                'type': 'line',
                'source': 'mapLibre',
                'source-layer': 'water',
                'layout': {
                    'line-cap': 'round'
                },
                'paint': {
                    'line-color': 'red'
                },
                'metadata': {
                    'something': 'else'
                }
            }, {
                'id': 'landref',
                'ref': 'land',
                'paint': {
                    'line-color': 'blue'
                }
            } as any as LayerSpecification, {
                'id': 'land--other',
                'type': 'line',
                'source': 'other',
                'source-layer': 'water',
                'layout': {
                    'line-cap': 'round'
                },
                'paint': {
                    'line-color': 'red'
                },
                'metadata': {
                    'something': 'else'
                }
            }]
        });

        style.on('style.load', () => {
            style.tileManagers.mapLibre.tilesIn = () => {
                return [{
                    tile: {queryRenderedFeatures: queryMapLibreFeatures} as unknown as Tile,
                    tileID: new OverscaledTileID(0, 0, 0, 0, 0),
                    queryGeometry: [],
                    scale: 1,
                    cameraQueryGeometry: []
                }];
            };
            style.tileManagers.other.tilesIn = () => {
                return [];
            };

            style.tileManagers.mapLibre.projectedCamera = projectedCamera;
            style.tileManagers.mapLibre.worldCoordinateHelper = worldCoordinateHelper;
            style.tileManagers.other.projectedCamera = projectedCamera;
            style.tileManagers.other.worldCoordinateHelper = worldCoordinateHelper;

            style.update({zoom: 0} as EvaluationParameters);
            style._updateSources(projectedCamera, worldCoordinateHelper);
            callback();
        });
    }));

    afterEach(() => {
        style = undefined;
        projectedCamera = undefined;
        worldCoordinateHelper = undefined;
    });

    test('returns feature type', () => {
        const results = style.queryRenderedFeatures([{x: 0, y: 0} as Point], {}, projectedCamera, worldCoordinateHelper);
        expect(results[0].geometry.type).toBe('Line');
    });

    test('filters by `layers` option', () => {
        const results = style.queryRenderedFeatures([{x: 0, y: 0} as Point], {layers: ['land']}, projectedCamera, worldCoordinateHelper);
        expect(results).toHaveLength(2);
    });

    test('filters by `layers` option as a Set', () => {
        const results = style.queryRenderedFeatures([{x: 0, y: 0} as Point], {layers: new Set(['land'])}, projectedCamera, worldCoordinateHelper);
        expect(results).toHaveLength(2);
    });

    test('checks type of `layers` option', () => {
        let errors = 0;
        vi.spyOn(style, 'fire').mockImplementation((event) => {
            if (event['error']?.message.includes('parameters.layers must be an Array')) {
                errors++;
            }
            return style;
        });
        style.queryRenderedFeatures([{x: 0, y: 0} as Point], {layers: 'string' as any}, projectedCamera, worldCoordinateHelper);
        expect(errors).toBe(1);
    });

    test('includes layout properties', () => {
        const results = style.queryRenderedFeatures([{x: 0, y: 0} as Point], {}, projectedCamera, worldCoordinateHelper);
        const layout = results[0].layer.layout;
        expect(layout['line-cap']).toBe('round');
    });

    test('includes paint properties', () => {
        const results = style.queryRenderedFeatures([{x: 0, y: 0} as Point], {}, projectedCamera, worldCoordinateHelper);
        expect(results[2].layer.paint['line-color']).toBe('red');
    });

    test('includes metadata', () => {
        const results = style.queryRenderedFeatures([{x: 0, y: 0} as Point], {}, projectedCamera, worldCoordinateHelper);

        const layer = results[1].layer;
        expect((layer.metadata as any).something).toBe('else');

    });

    test('include multiple layers', () => {
        const results = style.queryRenderedFeatures([{x: 0, y: 0} as Point], {layers: new Set(['land', 'landref'])}, projectedCamera, worldCoordinateHelper);
        expect(results).toHaveLength(3);
    });

    test('does not query sources not implicated by `layers` parameter', () => {
        style.tileManagers.mapLibre.map.queryRenderedFeatures = vi.fn();
        style.queryRenderedFeatures([{x: 0, y: 0} as Point], {layers: ['land--other']}, projectedCamera, worldCoordinateHelper);
        expect(style.tileManagers.mapLibre.map.queryRenderedFeatures).not.toHaveBeenCalled();
    });

    test('fires an error if layer included in params does not exist on the style', () => {
        let errors = 0;
        vi.spyOn(style, 'fire').mockImplementation((event) => {
            if (event['error']?.message.includes('does not exist in the map\'s style and cannot be queried for features.')) errors++;
            return style;
        });
        const results = style.queryRenderedFeatures([{x: 0, y: 0} as Point], {layers: ['merp']}, projectedCamera, worldCoordinateHelper);
        expect(errors).toBe(1);
        expect(results).toHaveLength(0);
    });
});

describe('Style defers  ...', () => {
    test('... expensive methods', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({
            'sources': {
                'streets': createGeoJSONSource(),
                'terrain': createGeoJSONSource()
            }
        }));

        await style.once('style.load');
        style.update({} as EvaluationParameters);

        // spies to track deferred methods
        const mockStyleFire = vi.spyOn(style, 'fire');
        vi.spyOn(style, '_reloadSource');
        vi.spyOn(style, '_updateWorkerLayers');

        style.addLayer({id: 'first', type: 'symbol', source: 'streets'});
        style.addLayer({id: 'second', type: 'symbol', source: 'streets'});
        style.addLayer({id: 'third', type: 'symbol', source: 'terrain'});

        style.setPaintProperty('first', 'text-color', 'black');
        style.setPaintProperty('first', 'text-halo-color', 'white');

        expect(style.fire).not.toHaveBeenCalled();
        expect(style._reloadSource).not.toHaveBeenCalled();
        expect(style._updateWorkerLayers).not.toHaveBeenCalled();

        style.update({} as EvaluationParameters);

        expect(mockStyleFire.mock.calls[0][0]['type']).toBe('data');

        // called per source
        expect(style._reloadSource).toHaveBeenCalledTimes(2);
        expect(style._reloadSource).toHaveBeenCalledWith('streets');
        expect(style._reloadSource).toHaveBeenCalledWith('terrain');

        // called once
        expect(style._updateWorkerLayers).toHaveBeenCalledTimes(1);
    });
});

describe('Style.query*Features', () => {

    // These tests only cover filter validation. Most tests for these methods
    // live in the integration tests.

    let style: Style;
    let onError;
    let projectedCamera: ProjectedCamera;
    let worldCoordinateHelper: WorldCoordinateHelper;

    beforeEach(() => new Promise<void>(callback => {
        const camera = createTestCamera({width: 100, height: 100});
        projectedCamera = camera.projectedCamera;
        worldCoordinateHelper = camera.context.worldCoordinateHelper;
        style = new Style(getStubMap(), createMapStore());
        style.loadJSON({
            'version': 8,
            'sources': {
                'geojson': createGeoJSONSource()
            },
            'layers': [{
                'id': 'symbol',
                'type': 'symbol',
                'source': 'geojson'
            }]
        });

        onError = vi.fn();

        style.on('error', onError);
        style.on('style.load', () => {
            callback();
        });
    }));

    test('querySourceFeatures emits an error on incorrect filter', () => {
        expect(style.querySourceFeatures([10, 100] as any, {filter: 7} as any)).toEqual([]);
        expect(onError.mock.calls[0][0].error.message).toMatch(/querySourceFeatures\.filter/);
    });

    test('queryRenderedFeatures emits an error on incorrect filter', () => {
        expect(style.queryRenderedFeatures([{x: 0, y: 0} as Point], {filter: 7 as any}, projectedCamera, worldCoordinateHelper)).toEqual([]);
        expect(onError.mock.calls[0][0].error.message).toMatch(/queryRenderedFeatures\.filter/);
    });

    test('queryRenderedFeatures not raise validation errors if validation was disabled', () => {
        let errors = 0;
        vi.spyOn(style, 'fire').mockImplementation((event) => {
            if (event['error']) {
                errors++;
            }
            return style;
        });
        style.queryRenderedFeatures([{x: 0, y: 0} as Point], {filter: 'invalidFilter' as any, validate: false}, projectedCamera, worldCoordinateHelper);
        expect(errors).toBe(0);
    });

    test('querySourceFeatures not raise validation errors if validation was disabled', () => {
        let errors = 0;
        vi.spyOn(style, 'fire').mockImplementation((event) => {
            if (event['error']) errors++;
            return style;
        });
        style.querySourceFeatures([{x: 0, y: 0}] as any, {filter: 'invalidFilter' as any, validate: false});
        expect(errors).toBe(0);
    });

    test('style adds global-state to querySourceFeatures', async () => {
        const tileManager = style.tileManagers['geojson'];
        const querySourceFeatures = vi.fn().mockReturnValue([]);
        vi.spyOn(tileManager, 'getRenderableIds').mockReturnValue(['symbol']);
        vi.spyOn(tileManager, 'getTileByID').mockReturnValue({
            tileID: new OverscaledTileID(0, 0, 0, 0, 0),
            querySourceFeatures
        } as unknown as Tile);
        style.querySourceFeatures('geojson', {filter: '[]' as any, validate: false});
        expect(querySourceFeatures).toHaveBeenCalled();
        const params = querySourceFeatures.mock.lastCall[1];
        expect(params).toHaveProperty('globalState');
    });

    test('style adds global-state to queryRenderedFeatures', async () => {
        const tileManager = style.tileManagers['geojson'];
        tileManager.projectedCamera = projectedCamera;
        tileManager.worldCoordinateHelper = worldCoordinateHelper;
        const queryRenderedFeatures = vi.fn().mockReturnValue([]);
        vi.spyOn(tileManager, 'tilesIn').mockReturnValue([{
            tile: {
                queryRenderedFeatures
            } as unknown as Tile,
            tileID: new OverscaledTileID(0, 0, 0, 0, 0),
            queryGeometry: [{x: 0, y: 0} as Point],
            cameraQueryGeometry: [{x: 0, y: 0} as Point],
            scale: 1,
        }]);
        style.queryRenderedFeatures([{x: 0, y: 0} as Point], {filter: '[]' as any, validate: false}, projectedCamera, worldCoordinateHelper);
        expect(queryRenderedFeatures).toHaveBeenCalled();
        const params = queryRenderedFeatures.mock.lastCall[6];
        expect(params).toHaveProperty('globalState');
    });

    test('serialized layers should be correctly updated after adding/removing layers', () => {

        let serializedStyle = style.serialize();
        expect(serializedStyle.layers).toHaveLength(1);
        expect(serializedStyle.layers[0].id).toBe('symbol');

        const layer = {
            id: 'background',
            type: 'background'
        } as LayerSpecification;
        style.addLayer(layer);

        // serialize again
        serializedStyle = style.serialize();
        expect(serializedStyle.layers).toHaveLength(2);
        expect(serializedStyle.layers[1].id).toBe('background');

        // remove and serialize
        style.removeLayer('background');
        serializedStyle = style.serialize();
        expect(serializedStyle.layers).toHaveLength(1);

    });
});

describe('Style.hasTransitions', () => {
    test('returns false when the style is loading', () => {
        const style = new Style(getStubMap(), createMapStore());
        expect(style.hasTransitions()).toBe(false);
    });

    test('returns true when a property is transitioning', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON({
            'version': 8,
            'sources': {},
            'layers': [{
                'id': 'background',
                'type': 'background'
            }]
        });

        await style.once('style.load');
        style.setPaintProperty('background', 'background-color', 'blue');
        style.update({transition: {duration: 300, delay: 0}} as EvaluationParameters);
        expect(style.hasTransitions()).toBe(true);
    });

    test('returns false when a property is not transitioning', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON({
            'version': 8,
            'sources': {},
            'layers': [{
                'id': 'background',
                'type': 'background'
            }]
        });

        await style.once('style.load');
        style.setPaintProperty('background', 'background-color', 'blue');
        style.update({transition: {duration: 0, delay: 0}} as EvaluationParameters);
        expect(style.hasTransitions()).toBe(false);
    });

    test('does not transition a sky or a light that has not changed', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({
            sky: {'sky-color': 'red'},
            light: {color: '#ff0000'},
            layers: [{id: 'background', type: 'background'}]
        }));

        await style.once('style.load');
        style.setPaintProperty('background', 'background-color', 'blue');
        style.update({transition: {duration: 300, delay: 0}} as EvaluationParameters);

        expect(style.sky.hasTransition()).toBe(false);
        expect(style.light.hasTransition()).toBe(false);
    });

    test('transitions the sky and the light when they are set', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());

        await style.once('style.load');
        style.setSky({'sky-color': 'magenta'});
        style.setLight({color: '#ff0000'});
        style.update({transition: {duration: 300, delay: 0}} as EvaluationParameters);

        expect(style.sky.hasTransition()).toBe(true);
        expect(style.light.hasTransition()).toBe(true);
    });

    test('transitions the sky and the light from the value they had when the global state they read changes', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({
            state: {c: {default: '#ff0000'}},
            sky: {'sky-color': ['global-state', 'c']},
            light: {color: ['global-state', 'c']}
        }));

        await style.once('style.load');
        setNow(0);
        style.setGlobalStateProperty('c', '#0000ff');
        restoreNow();
        style.sky.recalculate(new EvaluationParameters(0, {now: 150}));
        style.light.recalculate(new EvaluationParameters(0, {now: 150}));

        expect(style.sky.hasTransition()).toBe(true);
        expect(style.light.hasTransition()).toBe(true);
        expect(style.sky.properties.get('sky-color')).toEqual(new Color(0.5, 0, 0.5, 1));
        expect(style.light.properties.get('color')).toEqual(new Color(0.5, 0, 0.5, 1));
    });
});

describe('Style.serialize', () => {
    test('include terrain property when map has 3D terrain', async () => {
        const terrain = {
            source: 'terrainSource',
            exaggeration: 1
        };
        const styleJson = createStyleJSON({terrain});
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(styleJson);

        await style.once('style.load');
        expect(style.serialize().terrain).toBe(terrain);
    });

    test('do not include terrain property when map does not have 3D terrain', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());

        await style.once('style.load');
        expect(style.serialize().terrain).toBeUndefined();
    });

    test('include projection property when projection is defined in the style', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({
            projection: {
                type: 'globe'
            }
        }));

        await style.once('style.load');
        expect(style.serialize().projection).toBeDefined();
        expect(style.serialize().projection.type).toBe('globe');
    });

    test('include projection property when projection is set', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());

        await style.once('style.load');
        style.setProjection({type: 'globe'});

        expect(style.serialize().projection).toBeDefined();
        expect(style.serialize().projection.type).toBe('globe');
    });

    test('include projection property when projection is set to mercator', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());

        await style.once('style.load');
        expect(style.getProjection()).toBeUndefined();

        style.setProjection({type: 'mercator'});

        expect(style.getProjection()).toBeDefined();
        expect(style.getProjection().type).toBe('mercator');
        expect(style.serialize().projection).toBeDefined();
        expect(style.serialize().projection.type).toBe('mercator');
    });

    test('include sky property when map has sky', async () => {
        const sky: SkySpecification = {
            'horizon-fog-blend': 0.5,
            'fog-color': '#fff'
        };
        const styleJson = createStyleJSON({sky});
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(styleJson);

        await style.once('style.load');
        expect(style.serialize().sky).toBe(sky);
    });

    test('include sky property when sky is set', async () => {
        const sky = {
            'atmosphere-blend': 0.5,
        };
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());

        await style.once('style.load');
        style.setSky(sky);

        expect(style.serialize().sky).toBeDefined();
        expect(style.serialize().sky).toBe(sky);
        expect(style.serialize().sky).toStrictEqual(sky);
    });

    test('do not include sky property when map does not have sky', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());

        await style.once('style.load');
        expect(style.serialize().sky).toBeUndefined();
    });

    test('sky should be undefined when map does not have sky', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());

        await style.once('style.load');
        expect(style.getSky()).toBeUndefined();
    });

    test('sky should be defined even after setting it to undefined and back', async () => {
        const sky: SkySpecification = {
            'horizon-fog-blend': 0.5,
            'fog-color': '#fff'
        };
        const styleJson = createStyleJSON({sky});
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(styleJson);

        await style.once('style.load');
        style.setSky(undefined);
        expect(style.serialize().sky).toBeUndefined();
        style.setSky(sky);
        expect(style.serialize().sky).toBeDefined();
        style.setSky(undefined);
        expect(style.serialize().sky).toBeUndefined();
    });

    test('do not include sky property after removing sky from the map', async () => {
        const sky: SkySpecification = {
            'horizon-fog-blend': 0.5,
            'fog-color': '#fff'
        };
        const styleJson = createStyleJSON({sky});
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(styleJson);

        await style.once('style.load');
        style.setSky(undefined);
        expect(style.serialize().sky).toBeUndefined();
    });

    test('include sky property when setting it after map loads', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());

        await style.once('style.load');
        style.setSky({
            'horizon-fog-blend': 0.5,
            'fog-color': '#fff'
        });
        expect(style.serialize().sky).toBeDefined();
    });

    test('does not include state property when style has no state defaults', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON());

        await style.once('style.load');
        expect(style.serialize().state).toBeUndefined();
    });

    test('include state property for style with state defaults', async () => {
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({
            state: {
                showCircles: {
                    default: true,
                }
            }
        }));

        await style.once('style.load');
        expect(style.serialize().state).toEqual({
            showCircles: {
                default: true,
            },
        });
    });

    test('update sky properties after setting the sky on initial load', async () => {
        const sky: SkySpecification = {
            'fog-color': '#FF0000'
        };
        const style = new Style(getStubMap(), createMapStore());
        style.loadJSON(createStyleJSON({sky, transition: {duration: 0, delay: 0}}));

        await style.once('style.load');
        style.setSky({
            'fog-color': '#00FF00'
        });
        style.update({transition: {duration: 0, delay: 0}} as EvaluationParameters);
        expect(style.sky.properties.get('fog-color').g).toBe(1);
        expect(style.sky.properties.get('fog-color').r).toBe(0);
    });

    test('Style.getDashes returns line atlas entries for dash patterns', async () => {
        const style = createStyle();

        const params = {
            dashes: {
                '2,1,false': {dasharray: [2, 1], round: false},
                '4,2,true': {dasharray: [4, 2], round: true}
            },
            source: 'test-source',
            tileID: {z: 1, x: 0, y: 0} as any,
            type: 'dasharray' as const
        };

        const result = await style.getDashes('mapId', params);

        expect(result).toBeDefined();
        expect(Object.keys(result)).toHaveLength(2);
        expect(result['2,1,false']).toBeDefined();
        expect(result['4,2,true']).toBeDefined();

        // Verify the entries have the expected atlas properties
        expect(result['2,1,false'].width).toBeTypeOf('number');
        expect(result['2,1,false'].height).toBeTypeOf('number');
        expect(result['2,1,false'].y).toBeTypeOf('number');
        expect(result['4,2,true'].width).toBeTypeOf('number');
        expect(result['4,2,true'].height).toBeTypeOf('number');
        expect(result['4,2,true'].y).toBeTypeOf('number');
    });
});

describe('Style#setFeatureState', () => {
    test('fires an error if state contains a forbidden key', async () => {
        const style = createStyle();
        style.loadJSON({
            'version': 8,
            'sources': {
                'vector': {
                    type: 'vector',
                    tiles: ['http://example.com/{z}/{x}/{y}.png']
                }
            },
            'layers': []
        });

        await style.once('style.load');

        const spy = vi.fn();
        style.on('error', spy);

        style.setFeatureState({source: 'vector', sourceLayer: 'layer', id: 1}, {'constructor': true});

        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy.mock.calls[0][0].error.message).toMatch(/The feature state should not include one of the following keys/);
    });
});
