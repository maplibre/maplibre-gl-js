import {describe, beforeEach, test, expect, vi, afterEach} from 'vitest';
import {Painter} from './painter.ts';
import {FrameRenderContext} from './frame_render_context.ts';
import {GlobeProjection} from '../geo/projection/globe_projection.ts';
import {Style} from '../style/style.ts';
import {CustomStyleLayer} from '../style/style_layer/custom_style_layer.ts';
import {StubMap, createFrameRenderData, createTestCamera} from '../util/test/util.ts';
import {Texture} from '../webgl/texture.ts';
import {createNullGL} from '../util/test/null_gl.ts';
import {restoreNow, setNow} from '../util/time_control.ts';
import {createMapStore} from '../store/map_state.ts';

import type {ProjectedCamera} from '../camera/projected_camera.ts';
import type {WorldCoordinateHelper} from '../geo/world_types.ts';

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
        map.terrain = {anyTilesAfterTime: () => false};

        painter.render(style, projectedCamera, worldCoordinateHelper, renderOptions);

        expect(terrainDepth).toHaveBeenCalled();
    });

    test('redraws cached terrain depth once after deferred invalidations', ({onTestFinished}) => {
        const terrainDepth = vi.spyOn(painter.drawFunctions, 'terrainDepth').mockImplementation(() => {}).mockClear();
        onTestFinished(() => terrainDepth.mockRestore());
        map.terrain = {anyTilesAfterTime: () => false};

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
        const terrain = {anyTilesAfterTime: () => false};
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

    describe('terrain render time', () => {
        beforeEach(() => {
            vi.spyOn(painter.drawFunctions, 'terrainDepth').mockImplementation(() => {});
            map.terrain = {anyTilesAfterTime: () => false};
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
        const gl = painter.context.gl;
        const image = {width: size, height: size, data: new Uint8Array(size * size * 4)} as any;
        return new Texture(painter.context, image, gl.RGBA);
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

describe('terrain depth', () => {
    test('stops marking the terrain depth dirty after destroy', () => {
        const store = createMapStore();
        const painter = new Painter(createNullGL(), store);
        painter.terrainFacilitator.depthDirty = false;
        painter.destroy();

        store.setState((state) => ({terrain: {...state.terrain, demRevision: state.terrain.demRevision + 1}}));

        expect(painter.terrainFacilitator.depthDirty).toBe(false);
    });
});
