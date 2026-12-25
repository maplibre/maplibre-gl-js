import {describe, beforeEach, afterEach, test, expect} from 'vitest';
import {createMap, beforeMapTest, createStyle, createStyleSource, createDEM, waitForEvent} from '../../util/test/util.ts';
import {fakeServer, type FakeServer} from 'nise';
import {MessageType} from '../../util/actor_messages.ts';

import type {ColorReliefStyleLayer} from '../../style/style_layer/color_relief_style_layer.ts';
import type {FillExtrusionStyleLayer} from '../../style/style_layer/fill_extrusion_style_layer.ts';
import type {LayerSpecification} from '@maplibre/maplibre-gl-style-spec';
import type {EvaluationParameters} from '../../style/evaluation_parameters.ts';
import type {Map} from '../map.ts';

let server: FakeServer;

beforeEach(() => {
    beforeMapTest();
    global.fetch = null;
    server = fakeServer.create();
});

afterEach(() => {
    server.restore();
});

test('moveLayer', async () => {
    const map = createMap({
        style: {...createStyle(), sources: {
            maplibre: {
                type: 'vector',
                minzoom: 1,
                maxzoom: 10,
                tiles: ['http://example.com/{z}/{x}/{y}.png']
            }
        },
        layers: [{
            id: 'layerId1',
            type: 'circle',
            source: 'maplibre',
            'source-layer': 'sourceLayer'
        }, {
            id: 'layerId2',
            type: 'circle',
            source: 'maplibre',
            'source-layer': 'sourceLayer'
        }]}
    });

    await map.once('render');
    map.moveLayer('layerId1', 'layerId2');
    expect(map.getLayer('layerId1').id).toBe('layerId1');
    expect(map.getLayer('layerId2').id).toBe('layerId2');
});

test('getLayer', async () => {
    const layer: LayerSpecification = {
        id: 'layerId',
        type: 'circle',
        source: 'maplibre',
        'source-layer': 'sourceLayer'
    };
    const map = createMap({
        style: {...createStyle(), sources: {
            maplibre: {
                type: 'vector',
                minzoom: 1,
                maxzoom: 10,
                tiles: ['http://example.com/{z}/{x}/{y}.png']
            }
        },
        layers: [layer]}
    });

    await map.once('render');
    const mapLayer = map.getLayer('layerId');
    expect(mapLayer.id).toBe(layer.id);
    expect(mapLayer.type).toBe(layer.type);
    expect(mapLayer.source).toBe(layer.source);
});

test('removeLayer restores Map.loaded() to true', async () => {
    const map = createMap({
        style: {...createStyle(), sources: {
            maplibre: {
                type: 'vector',
                minzoom: 1,
                maxzoom: 10,
                tiles: ['http://example.com/{z}/{x}/{y}.png']
            }
        },
        layers: [{
            id: 'layerId',
            type: 'circle',
            source: 'maplibre',
            'source-layer': 'sourceLayer'
        }]}
    });

    await map.once('render');
    map.removeLayer('layerId');
    await expect(waitForEvent(map, 'render', () => map.loaded())).resolves.toBeDefined();

    map.remove();
});

describe('removeLayer', () => {
    test('releases heatmap textures when the color ramp changes and the layer is removed', async () => {
        const map = createMap({style: {
            ...createStyle(),
            sources: {points: createStyleSource()},
            layers: [{id: 'heat', type: 'heatmap', source: 'points'}]
        }});
        await map.once('idle');

        const gl = map.painter.context.gl;
        map.setPaintProperty('heat', 'heatmap-color', ['interpolate', ['linear'], ['heatmap-density'], 0, 'blue', 1, 'red']);
        expect(gl.deleteTexture).toHaveBeenCalledTimes(1);
        await map.once('idle');

        map.removeLayer('heat');

        expect(gl.deleteFramebuffer).toHaveBeenCalledTimes(1);
        expect(gl.deleteTexture).toHaveBeenCalledTimes(3);
        map.remove();
    });

    test('reuses color relief textures until the ramp changes and releases them on removal', async () => {
        const map = createMap();
        await map.once('style.load');
        map.addSource('dem', {type: 'raster-dem', tiles: ['https://example.com/{z}/{x}/{y}.png']});
        map.addLayer({id: 'relief', type: 'color-relief', source: 'dem', paint: {
            'color-relief-color': ['interpolate', ['linear'], ['elevation'], 0, 'black', 100, 'white']
        }});
        const layer = map.getLayer('relief') as ColorReliefStyleLayer;
        const {context} = map.painter;
        const unpack = createDEM(() => 0).getUnpackVector();
        const first = layer.getColorRampTextures(context, context.maxTextureSize, unpack);
        expect(layer.getColorRampTextures(context, context.maxTextureSize, unpack)).toBe(first);

        map.setPaintProperty('relief', 'color-relief-color', ['interpolate', ['linear'], ['elevation'], 0, 'blue', 100, 'red']);
        expect(layer.getColorRampTextures(context, context.maxTextureSize, unpack)).not.toBe(first);
        expect(context.gl.deleteTexture).toHaveBeenCalledTimes(2);

        map.removeLayer('relief');
        expect(context.gl.deleteTexture).toHaveBeenCalledTimes(4);
        map.remove();
    });

    test('reuses the elevation color ramp of an extrusion until the color changes or a taller one needs it, and releases it on removal', async () => {
        const map = createMap();
        await map.once('style.load');
        map.addSource('buildings', createStyleSource());
        map.addLayer({id: 'buildings', type: 'fill-extrusion', source: 'buildings', paint: {
            'fill-extrusion-color': ['interpolate', ['linear'], ['elevation'], 0, 'black', 10, 'white']
        }});
        const layer = map.getLayer('buildings') as FillExtrusionStyleLayer;
        const {context} = map.painter;
        const first = layer.getElevationColorRamp(context, 20, 16);
        expect(layer.getElevationColorRamp(context, 15, 17)).toBe(first);

        const taller = layer.getElevationColorRamp(context, 200, 17);
        expect(taller).not.toBe(first);
        expect(context.gl.deleteTexture).toHaveBeenCalledTimes(1);

        map.setPaintProperty('buildings', 'fill-extrusion-color', ['step', ['elevation'], 'black', 10, 'white']);
        expect(layer.getElevationColorRamp(context, 200, 17)).not.toBe(taller);
        expect(context.gl.deleteTexture).toHaveBeenCalledTimes(2);

        map.removeLayer('buildings');
        expect(context.gl.deleteTexture).toHaveBeenCalledTimes(3);
        map.remove();
    });
});

describe('getLayersOrder', () => {
    test('returns ids of layers in the correct order', async () => {
        const map = createMap({
            style: {...createStyle(), 'sources': {
                'raster': {
                    type: 'raster',
                    tiles: ['http://tiles.server']
                }
            },
            'layers': [{
                'id': 'raster',
                'type': 'raster',
                'source': 'raster'
            }]}
        });

        await map.once('style.load');
        map.addLayer({
            id: 'custom',
            type: 'custom',
            render() {}
        }, 'raster');
        expect(map.getLayersOrder()).toEqual(['custom', 'raster']);
    });
});

describe('setFilter', () => {
    let map: Map;

    beforeEach(async () => {
        map = createMap({fadeDuration: 0});
        await map.once('load');
        map.addImage('dot', {width: 1, height: 1, data: new Uint8Array([255, 255, 255, 255])});
        map.addSource('point', {type: 'geojson', data: {type: 'Point', coordinates: [0, 0]}});
        const layout = {'icon-image': 'dot', 'icon-allow-overlap': true};
        map.addLayer({id: 'base', type: 'symbol', source: 'point', layout});
        map.addLayer({id: 'overlay', type: 'symbol', source: 'point', layout});
        await map.once('idle');
    });

    afterEach(() => {
        map.remove();
    });

    test('a pitch filter on the first of two symbol layers with the same layout leaves the second visible', async () => {
        expect(map.queryRenderedFeatures().map(f => f.layer.id)).toEqual(['overlay', 'base']);

        map.setFilter('base', ['>', ['pitch'], 45]);
        await map.once('idle');

        expect(map.queryRenderedFeatures().map(f => f.layer.id)).toEqual(['overlay']);
    });

    test('a pitch filter on the second of two symbol layers with the same layout leaves the first visible', async () => {
        expect(map.queryRenderedFeatures().map(f => f.layer.id)).toEqual(['overlay', 'base']);

        map.setFilter('overlay', ['>', ['pitch'], 45]);
        await map.once('idle');

        expect(map.queryRenderedFeatures().map(f => f.layer.id)).toEqual(['base']);
    });
});

describe('setLayoutProperty', () => {
    test('sets property', async () => {
        const map = createMap({
            style: {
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
                'layers': [{
                    'id': 'symbol',
                    'type': 'symbol',
                    'source': 'geojson',
                    'layout': {
                        'text-transform': 'uppercase'
                    }
                }]
            }
        });

        await map.once('style.load');
        map.style.dispatcher.broadcast = function (key, value: any) {
            expect(key).toBe(MessageType.updateLayers);
            expect(value.layers.map((layer) => layer.id)).toEqual(['symbol']);
            return Promise.resolve({} as any);
        };

        map.setLayoutProperty('symbol', 'text-transform', 'lowercase');
        map.style.update({} as EvaluationParameters);
        expect(map.getLayoutProperty('symbol', 'text-transform')).toBe('lowercase');
    });

    test('throw before loaded', () => {
        const map = createMap({
            style: {
                version: 8,
                sources: {},
                layers: []
            }
        });

        expect(() => {
            map.setLayoutProperty('symbol', 'text-transform', 'lowercase');
        }).toThrow(Error);

    });

    test('fires an error if layer not found', async () => {
        const map = createMap({
            style: {
                version: 8,
                sources: {},
                layers: []
            }
        });

        await map.once('style.load');
        const errorPromise = map.once('error');
        map.setLayoutProperty('non-existent', 'text-transform', 'lowercase');
        const error = await errorPromise;
        expect(error.error.message).toMatch(/Cannot style non-existing layer "non-existent"./);
    });

    test('fires a data event', async () => {
        // background layers do not have a source
        const map = createMap({
            style: {
                'version': 8,
                'sources': {},
                'layers': [{
                    'id': 'background',
                    'type': 'background',
                    'layout': {
                        'visibility': 'none'
                    }
                }]
            }
        });

        await map.once('style.load');
        const dataPromise = map.once('data');
        map.setLayoutProperty('background', 'visibility', 'visible');
        const e = await dataPromise;
        expect(e.dataType).toBe('style');
    });

    test('sets visibility on background layer', async () => {
        // background layers do not have a source
        const map = createMap({
            style: {
                'version': 8,
                'sources': {},
                'layers': [{
                    'id': 'background',
                    'type': 'background',
                    'layout': {
                        'visibility': 'none'
                    }
                }]
            }
        });

        await map.once('style.load');
        map.setLayoutProperty('background', 'visibility', 'visible');
        expect(map.getLayoutProperty('background', 'visibility')).toBe('visible');
    });

    test('sets visibility on raster layer', async () => {
        const map = createMap({
            style: {
                'version': 8,
                'sources': {
                    'maplibre-satellite': {
                        'type': 'raster',
                        'tiles': ['http://example.com/{z}/{x}/{y}.png']
                    }
                },
                'layers': [{
                    'id': 'satellite',
                    'type': 'raster',
                    'source': 'maplibre-satellite',
                    'layout': {
                        'visibility': 'none'
                    }
                }]
            }
        });

        // Suppress errors because we're not loading tiles from a real URL.
        map.on('error', () => {});

        await map.once('style.load');
        map.setLayoutProperty('satellite', 'visibility', 'visible');
        expect(map.getLayoutProperty('satellite', 'visibility')).toBe('visible');
    });

    test('sets visibility on video layer', async () => {
        const map = createMap({
            style: {
                'version': 8,
                'sources': {
                    'drone': {
                        'type': 'video',
                        'urls': [],
                        'coordinates': [
                            [-122.51596391201019, 37.56238816766053],
                            [-122.51467645168304, 37.56410183312965],
                            [-122.51309394836426, 37.563391708549425],
                            [-122.51423120498657, 37.56161849366671]
                        ]
                    }
                },
                'layers': [{
                    'id': 'shore',
                    'type': 'raster',
                    'source': 'drone',
                    'layout': {
                        'visibility': 'none'
                    }
                }]
            }
        });

        await map.once('style.load');
        map.setLayoutProperty('shore', 'visibility', 'visible');
        expect(map.getLayoutProperty('shore', 'visibility')).toBe('visible');
    });

    test('sets visibility on image layer', async () => {
        const map = createMap({
            style: {
                'version': 8,
                'sources': {
                    'image': {
                        'type': 'image',
                        'url': '',
                        'coordinates': [
                            [-122.51596391201019, 37.56238816766053],
                            [-122.51467645168304, 37.56410183312965],
                            [-122.51309394836426, 37.563391708549425],
                            [-122.51423120498657, 37.56161849366671]
                        ]
                    }
                },
                'layers': [{
                    'id': 'image',
                    'type': 'raster',
                    'source': 'image',
                    'layout': {
                        'visibility': 'none'
                    }
                }]
            }
        });

        await map.once('style.load');
        map.setLayoutProperty('image', 'visibility', 'visible');
        expect(map.getLayoutProperty('image', 'visibility')).toBe('visible');
    });
});

describe('getLayoutProperty', () => {
    test('fires an error if layer not found', async () => {
        const map = createMap({
            style: {
                version: 8,
                sources: {},
                layers: []
            }
        });

        await map.once('style.load');
        const errorPromise = map.once('error');
        map.getLayoutProperty('non-existent', 'text-transform');
        const error = await errorPromise;
        expect(error.error.message).toMatch(/Cannot get style of non-existing layer "non-existent"./);
    });
});

describe('setPaintProperty', () => {
    test('sets property', async () => {
        const map = createMap({
            style: {
                'version': 8,
                'sources': {},
                'layers': [{
                    'id': 'background',
                    'type': 'background'
                }]
            }
        });

        await map.once('style.load');
        map.setPaintProperty('background', 'background-color', 'red');
        expect(map.getPaintProperty('background', 'background-color')).toBe('red');
    });

    test('#3373 paint property should be synchronized with an update', async () => {
        const colors = ['red', 'blue'];
        const map = createMap({
            style: {
                'version': 8,
                'sources': {},
                'layers': [{
                    'id': 'background',
                    'type': 'background',
                    'paint': {
                        'background-color': colors[0]
                    }
                }]
            }
        });

        await map.once('style.load');
        expect(map.getPaintProperty('background', 'background-color')).toBe(colors[0]);
        expect(map.getStyle().layers.filter(l => l.id === 'background')[0].paint['background-color']).toBe(colors[0]);
        // update property
        map.setPaintProperty('background', 'background-color', colors[1]);
        expect(map.getPaintProperty('background', 'background-color')).toBe(colors[1]);
        expect(map.getStyle().layers.filter(l => l.id === 'background')[0].paint['background-color']).toBe(colors[1]);
    });

    test('throw before loaded', () => {
        const map = createMap({
            style: {
                version: 8,
                sources: {},
                layers: []
            }
        });

        expect(() => {
            map.setPaintProperty('background', 'background-color', 'red');
        }).toThrow(Error);

    });

    test('fires an error if layer not found', async () => {
        const map = createMap({
            style: {
                version: 8,
                sources: {},
                layers: []
            }
        });

        await map.once('style.load');
        const errorPromise = map.once('error');
        map.setPaintProperty('non-existent', 'background-color', 'red');
        const error = await errorPromise;
        expect(error.error.message).toMatch(/Cannot style non-existing layer "non-existent"./);
    });
});
