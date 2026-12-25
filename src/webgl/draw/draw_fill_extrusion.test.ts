import {describe, test, expect, vi} from 'vitest';
import {drawFillExtrusion} from './draw_fill_extrusion.ts';
import {Context} from '../context.ts';
import {FrameRenderContext} from '../../render/frame_render_context.ts';
import {FillExtrusionStyleLayer} from '../../style/style_layer/fill_extrusion_style_layer.ts';
import {Light} from '../../style/light.ts';
import {EvaluationParameters} from '../../style/evaluation_parameters.ts';
import {OverscaledTileID} from '../../tile/tile_id.ts';
import {createNullGL} from '../../util/test/null_gl.ts';
import {createFrameRenderData, createTestCamera} from '../../util/test/util.ts';

import type {TileManager} from '../../tile/tile_manager.ts';
import type {FillExtrusionLayerSpecification} from '@maplibre/maplibre-gl-style-spec';

function createFillExtrusionLayer(paint: FillExtrusionLayerSpecification['paint']): FillExtrusionStyleLayer {
    const layer = new FillExtrusionStyleLayer({id: 'buildings', type: 'fill-extrusion', source: 'source', paint}, {});
    layer.recalculate(new EvaluationParameters(16), []);
    return layer;
}

function createFrameRenderContext(context: Context): FrameRenderContext {
    const {projectedCamera, context: {worldCoordinateHelper}} = createTestCamera({width: 512, height: 512});
    const frameRenderContext = new FrameRenderContext({projectedCamera, worldCoordinateHelper, terrain: null, data: {...createFrameRenderData(), light: new Light({}, {}).getEvaluated()}, context, programCache: null, currentPass: 'translucent', projection: null});
    vi.spyOn(frameRenderContext, 'getProjectionDataForTile').mockReturnValue(null);
    return frameRenderContext;
}

function createTileManager(): TileManager {
    const bucket = {programConfigurations: {get: () => ({updatePaintBuffers: () => {}, setConstantPatternPositions: () => {}})}};
    const tile = {getBucket: () => bucket, imageAtlasTexture: {bind: () => {}, size: [1, 1]}, imageAtlas: {patternPositions: {}}, tileSize: 512, tileID: new OverscaledTileID(16, 0, 16, 0, 0)};
    return {getTile: () => tile} as unknown as TileManager;
}

describe('drawFillExtrusion', () => {
    test('draws every tile with the elevation color ramp when its terrain uploads a texture', () => {
        const context = new Context(createNullGL());
        const layer = createFillExtrusionLayer({'fill-extrusion-color': ['step', ['elevation'], 'black', 10, 'white'], 'fill-extrusion-height': 20});
        const frameRenderContext = createFrameRenderContext(context);
        const demTexture = context.createTexture({width: 1, height: 1, data: null}, 'rgba');
        vi.spyOn(frameRenderContext, 'getTerrainDataForTile').mockImplementation(() => {
            demTexture.bind('nearest', 'clamp-to-edge');
            return null;
        });
        const draw = vi.fn(() => {
            const drawnWith = {unit: context.activeTexture.get(), texture: vi.mocked(context.gl.bindTexture).mock.lastCall[1]};
            context.activeTexture.set(context.gl.TEXTURE3);
            return drawnWith;
        });
        vi.spyOn(frameRenderContext, 'useProgram').mockReturnValue({draw} as any);

        drawFillExtrusion(createTileManager(), layer, [new OverscaledTileID(16, 0, 16, 0, 0), new OverscaledTileID(16, 0, 16, 1, 0)], frameRenderContext);

        const {texture} = layer.getElevationColorRamp(context, 20, 16).texture;
        expect(draw).toHaveNthReturnedWith(1, {unit: context.gl.TEXTURE0, texture});
        expect(draw).toHaveNthReturnedWith(2, {unit: context.gl.TEXTURE0, texture});
        expect(texture).not.toBe(demTexture.texture);
    });

    test('draws a pattern in place of an elevation color', () => {
        const context = new Context(createNullGL());
        const layer = createFillExtrusionLayer({'fill-extrusion-color': ['step', ['elevation'], 'black', 10, 'white'], 'fill-extrusion-pattern': 'bricks'});
        const frameRenderContext = createFrameRenderContext(context);
        const useProgram = vi.spyOn(frameRenderContext, 'useProgram').mockReturnValue({draw: () => {}} as any);

        drawFillExtrusion(createTileManager(), layer, [new OverscaledTileID(16, 0, 16, 0, 0)], frameRenderContext);

        expect(useProgram).toHaveBeenLastCalledWith('fillExtrusionPattern', expect.anything(), false, []);
        expect(context.gl.createTexture).not.toHaveBeenCalled();
    });
});
