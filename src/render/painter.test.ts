import {describe, beforeEach, test, expect, vi, afterEach} from 'vitest';
import {Painter} from './painter.ts';
import {FrameRenderContext} from './frame_render_context.ts';
import {GlobeProjection} from '../geo/projection/globe_projection.ts';
import {Style} from '../style/style.ts';
import {CustomStyleLayer} from '../style/style_layer/custom_style_layer.ts';
import {StubMap, createFrameRenderData, createTestCamera} from '../util/test/util.ts';
import {LineStyleLayer} from '../style/style_layer/line_style_layer.ts';
import {EvaluationParameters} from '../style/evaluation_parameters.ts';
import {OverscaledTileID} from '../tile/tile_id.ts';
import {RasterStyleLayer} from '../style/style_layer/raster_style_layer.ts';
import {drawLayerComposite, prepareDrawLayerComposite} from '../webgl/draw/draw_layer_composite.ts';
import {Texture} from '../webgl/texture.ts';
import {createNullGL} from '../util/test/null_gl.ts';
import {restoreNow, setNow} from '../util/time_control.ts';
import {createMapStore} from '../store/map_state.ts';

import type {ProjectedCamera} from '../camera/projected_camera.ts';
import type {WorldCoordinateHelper} from '../geo/world_types.ts';
import type {TileManager} from '../tile/tile_manager.ts';

function createLineLayer(): LineStyleLayer {
    const layer = new LineStyleLayer({id: 'line', type: 'line', source: 'tiles'}, {});
    layer.recalculate(new EvaluationParameters(0), []);
    return layer;
}

describe('render', () => {
    let painter: Painter;
    let map: any;
    let style: Style;
    let projectedCamera: ProjectedCamera;
    let worldCoordinateHelper: WorldCoordinateHelper;
    const renderOptions = createFrameRenderData();

    beforeEach(() => {
        const gl = createNullGL();
        const camera = createTestCamera({minZoom: 0, maxZoom: 22, minPitch: 0, maxPitch: 60, renderWorldCopies: true, width: 512, height: 512});
        projectedCamera = camera.projectedCamera;
        worldCoordinateHelper = camera.context.worldCoordinateHelper;
        painter = new Painter(gl, createMapStore());
        map = new StubMap() as any;
        style = new Style(map, createMapStore());
        style._setProjectionInternal('mercator');
        style._updatePlacement(projectedCamera, worldCoordinateHelper, false, 0, false);
    });

    test('must not fail with incompletely loaded style', () => {
        expect(() => painter.render(style, projectedCamera, worldCoordinateHelper, renderOptions)).not.toThrow();
    });

    test('calls terrainDepth', () => {
        const terrainDepth = vi.spyOn(painter.drawFunctions, 'terrainDepth').mockImplementation(() => {});
        map.terrain = {tileManager: {anyTilesAfterTime: () => false}};

        painter.render(style, projectedCamera, worldCoordinateHelper, renderOptions);

        expect(terrainDepth).toHaveBeenCalled();
    });

    test('redraws cached terrain depth once after deferred invalidations', ({onTestFinished}) => {
        const terrainDepth = vi.spyOn(painter.drawFunctions, 'terrainDepth').mockImplementation(() => {}).mockClear();
        onTestFinished(() => terrainDepth.mockRestore());
        map.terrain = {tileManager: {anyTilesAfterTime: () => false}};

        painter.render(style, projectedCamera, worldCoordinateHelper, renderOptions);
        expect(terrainDepth).toHaveBeenCalledTimes(1);
        painter.render(style, projectedCamera, worldCoordinateHelper, renderOptions);
        expect(terrainDepth).toHaveBeenCalledTimes(1);

        painter.markTerrainDepthDirty();
        painter.markTerrainDepthDirty();
        expect(terrainDepth).toHaveBeenCalledTimes(1);

        painter.render(style, projectedCamera, worldCoordinateHelper, renderOptions);
        expect(terrainDepth).toHaveBeenCalledTimes(2);
        painter.render(style, projectedCamera, worldCoordinateHelper, renderOptions);
        expect(terrainDepth).toHaveBeenCalledTimes(2);
    });

    test('builds frame render context from the projected camera, terrain and frame data', () => {
        const terrain = {tileManager: {anyTilesAfterTime: () => false}};
        map.terrain = terrain;
        style.projection = new GlobeProjection({type: 'vertical-perspective'}, {});
        const terrainDepth = vi.spyOn(painter.drawFunctions, 'terrainDepth').mockImplementation(() => {});
        vi.spyOn(painter.drawFunctions, 'atmosphere').mockImplementation(() => {});

        const data = {...renderOptions, projectionTransition: 1, isRenderingGlobe: true};

        painter.render(style, projectedCamera, worldCoordinateHelper, data);

        const frameRenderContext = terrainDepth.mock.calls[0][2];
        expect(frameRenderContext.projectedCamera).toBe(projectedCamera);
        expect(frameRenderContext.worldCoordinateHelper).toBe(worldCoordinateHelper);
        expect(frameRenderContext.terrain).toBe(terrain);
        expect(frameRenderContext.data).toBe(data);
    });

    test('flushes before clearing a composite texture sampled in the same frame', () => {
        const {gl} = painter.context;
        painter.resize(512, 512, 1);
        const frame = new FrameRenderContext({projectedCamera, worldCoordinateHelper, terrain: null, data: renderOptions, context: painter.context, programCache: painter.programCache, currentPass: 'translucent', projection: style.projection});
        const layer = new RasterStyleLayer({id: 'raster', type: 'raster', source: 'tiles'}, {});
        const target = prepareDrawLayerComposite(painter, null, layer, [], frame);
        expect(gl.flush).not.toHaveBeenCalled();

        drawLayerComposite(painter, 1, 'screen', target, layer, frame);
        const clear = vi.mocked(gl.clear).mockClear();
        prepareDrawLayerComposite(painter, null, layer, [], frame);

        expect(gl.flush).toHaveBeenCalledTimes(1);
        expect(clear).toHaveBeenCalled();
        expect(gl.flush).toHaveBeenCalledBefore(clear);
    });

    test('uses frame render context for depth and blending when drawing a custom layer', () => {
        const frameRenderContext = new FrameRenderContext({projectedCamera, worldCoordinateHelper, terrain: null, data: renderOptions, context: painter.context, programCache: painter.programCache, currentPass: 'translucent', projection: style.projection});
        frameRenderContext.depthRangeFor3D = [0.1, 0.8];
        const render = vi.fn((gl: WebGL2RenderingContext) => {
            expect(painter.context.depthRange.get()).toEqual([0.1, 0.8]);
            expect(painter.context.blend.get()).toBe(true);
            expect(painter.context.blendFunc.get()).toEqual([gl.ONE, gl.ONE_MINUS_SRC_ALPHA]);
        });
        const layer = new CustomStyleLayer({id: 'custom', type: 'custom', renderingMode: '3d', render}, {});

        painter.renderLayer(painter, null, layer, [], frameRenderContext);

        expect(render).toHaveBeenCalledTimes(1);
    });

    test('renders a style whose line layer has no source', () => {
        const layer = createLineLayer();
        style._order = [layer.id];
        style._layers = {[layer.id]: layer};

        expect(() => painter.render(style, projectedCamera, worldCoordinateHelper, renderOptions)).not.toThrow();
    });

    test('draws a line in 3D from the first visible tile with heights on', () => {
        vi.spyOn(painter.drawFunctions, 'line').mockImplementation(() => {});
        const layer = createLineLayer();
        const getBucket = vi.fn().mockReturnValue({});
        style._order = [layer.id];
        style._layers = {[layer.id]: layer};
        style.tileManagers = {tiles: {
            getVisibleCoordinates: () => [new OverscaledTileID(0, 0, 0, 0, 0)],
            getTile: () => ({getBucket})
        } as any as TileManager};

        painter.render(style, projectedCamera, worldCoordinateHelper, renderOptions);
        expect(layer.is3D()).toBe(false);

        getBucket.mockReturnValue({heightArray: {}});
        painter.render(style, projectedCamera, worldCoordinateHelper, renderOptions);
        expect(layer.is3D()).toBe(true);

        getBucket.mockReturnValue(undefined);
        painter.render(style, projectedCamera, worldCoordinateHelper, renderOptions);
        expect(layer.is3D()).toBe(true);
    });

    describe('terrain render time', () => {
        beforeEach(() => {
            vi.spyOn(painter.drawFunctions, 'terrainDepth').mockImplementation(() => {});
            map.terrain = {tileManager: {anyTilesAfterTime: () => false}};
        });

        afterEach(() => {
            restoreNow();
        });

        test('stores terrain render time using the controlled clock', () => {
            setNow(1234);
            painter.render(style, projectedCamera, worldCoordinateHelper, renderOptions);

            expect(painter.terrainFacilitator.renderTime).toBe(1234);
        });
    });
});

describe('tile texture pool', () => {
    function createPainterWithPool() {
        const gl = createNullGL();
        return new Painter(gl, createMapStore());
    }

    function createTexture(painter: Painter, size: number): Texture {
        const image = {width: size, height: size, data: new Uint8Array(size * size * 4)};
        return new Texture(painter.context, image, 'rgba');
    }

    test('saveTileTexture caps pool size and destroys excess', () => {
        const painter = createPainterWithPool();
        const cap = Painter.MAX_TEXTURE_POOL_SIZE_PER_BUCKET;

        const textures: Texture[] = [];
        for (let i = 0; i < cap + 100; i++) {
            const tex = createTexture(painter, 256);
            textures.push(tex);
            painter.saveTileTexture(tex);
        }

        let reused = 0;
        while (painter.getTileTexture(256)) reused++;
        expect(reused).toBe(cap);

        const destroyed = textures.filter(t => t.texture === null).length;
        expect(destroyed).toBe(100);

        painter.destroy();
    });
});

describe('RTT pool', () => {
    let painter: Painter;

    beforeEach(() => {
        const gl = createNullGL();
        painter = new Painter(gl, createMapStore());
    });

    afterEach(() => {
        painter.destroy();
    });

    test('acquireRTT creates on miss, recycles on hit', () => {
        const a = painter.acquireRTT(256);
        expect(a.size).toBe(256);
        expect(a.texture).toBeTruthy();

        painter.releaseRTT(a);
        expect(painter.acquireRTT(256)).toBe(a);
    });

    test('acquireRTT resizes pooled textures when sizes differ', () => {
        const a = painter.acquireRTT(256);
        const texture = a.texture;
        painter.releaseRTT(a);

        const b = painter.acquireRTT(512);
        expect(b).toBe(a);
        expect(b.size).toBe(512);
        expect(b.texture).toBe(texture);
        expect(b.texture.size).toEqual([512, 512]);
    });

    test('bindRTT lazily creates shared FBO and binds texture', () => {
        const gl = painter.context.gl;
        expect(gl.createFramebuffer).not.toHaveBeenCalled();
        const obj = painter.acquireRTT(256);
        painter.bindRTT(obj);
        expect(gl.createFramebuffer).toHaveBeenCalledTimes(1);
        expect(gl.framebufferTexture2D).toHaveBeenCalledWith(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, obj.texture.texture, 0);
    });

    test('bindRTT resizes shared depth-stencil when size changes', () => {
        const gl = painter.context.gl;
        const a = painter.acquireRTT(256);
        painter.bindRTT(a);
        expect(gl.renderbufferStorage).toHaveBeenLastCalledWith(gl.RENDERBUFFER, gl.DEPTH_STENCIL, 256, 256);

        const b = painter.acquireRTT(512);
        painter.bindRTT(b);
        expect(gl.createRenderbuffer).toHaveBeenCalledTimes(1);
        expect(gl.renderbufferStorage).toHaveBeenLastCalledWith(gl.RENDERBUFFER, gl.DEPTH_STENCIL, 512, 512);
    });

    test('clearRTTPool destroys the pooled textures and leaves the ones tiles hold', () => {
        const pooled = painter.acquireRTT(256);
        const held = painter.acquireRTT(256);
        vi.spyOn(pooled.texture, 'destroy');
        vi.spyOn(held.texture, 'destroy');
        painter.releaseRTT(pooled);

        painter.clearRTTPool();

        expect(pooled.texture.destroy).toHaveBeenCalledTimes(1);
        expect(held.texture.destroy).not.toHaveBeenCalled();
        expect(painter.acquireRTT(256)).not.toBe(pooled);
    });

    test('destroyRTTResources frees the pool and the shared FBO, and both come back on the next acquire', () => {
        const gl = painter.context.gl;
        const obj = painter.acquireRTT(256);
        vi.spyOn(obj.texture, 'destroy');
        painter.bindRTT(obj);
        painter.releaseRTT(obj);

        painter.destroyRTTResources();

        expect(obj.texture.destroy).toHaveBeenCalledTimes(1);
        expect(gl.deleteTexture).toHaveBeenCalledTimes(1);
        expect(gl.deleteFramebuffer).toHaveBeenCalledTimes(1);
        expect(gl.deleteRenderbuffer).toHaveBeenCalledTimes(1);

        painter.bindRTT(painter.acquireRTT(256));
        expect(gl.createFramebuffer).toHaveBeenCalledTimes(2);
    });

    test('painter.destroy cleans up pooled RTT textures and shared FBO', () => {
        const objs = [];
        for (let i = 0; i < 10; i++) {
            const obj = painter.acquireRTT(128);
            vi.spyOn(obj.texture, 'destroy');
            objs.push(obj);
        }
        // Bind one to force shared FBO creation
        painter.bindRTT(objs[0]);
        for (const obj of objs) painter.releaseRTT(obj);

        painter.destroy();
        const destroyed = objs.filter(o => o.texture.destroy.mock.calls.length > 0).length;
        expect(destroyed).toBe(10);
        expect(painter.context.gl.deleteFramebuffer).toHaveBeenCalledTimes(1);
    });
});

describe('terrain depth', () => {
    test('stops marking the terrain depth dirty after destroy', () => {
        const store = createMapStore();
        const painter = new Painter(createNullGL(), store);
        painter.terrainFacilitator.depthDirty = false;
        painter.destroy();

        store.setState((state) => ({terrain: {demRevision: state.terrain.demRevision + 1}}));

        expect(painter.terrainFacilitator.depthDirty).toBe(false);
    });
});
