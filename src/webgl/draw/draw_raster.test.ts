import {describe, test, expect, vi} from 'vitest';
import {OverscaledTileID} from '../../tile/tile_id.ts';
import {Tile} from '../../tile/tile.ts';
import {FrameRenderContext} from '../../render/frame_render_context.ts';
import {RasterStyleLayer} from '../../style/style_layer/raster_style_layer.ts';
import {Context} from '../context.ts';
import {Texture} from '../texture.ts';
import {drawRaster} from './draw_raster.ts';
import {createNullGL} from '../../util/test/null_gl.ts';
import {createFrameRenderData, createTestCamera} from '../../util/test/util.ts';

import type {EvaluationParameters} from '../../style/evaluation_parameters.ts';
import type {ZoomHistory} from '../../style/zoom_history.ts';
import type {TileManager} from '../../tile/tile_manager.ts';
import type {Mesh} from '../../render/mesh.ts';
import type {Program} from '../program.ts';

function createFrameRenderContext(context: Context, pitch: number): FrameRenderContext {
    const {projectedCamera, context: cameraContext} = createTestCamera({width: 512, height: 512, pitch});
    const frameRenderContext = new FrameRenderContext({projectedCamera, worldCoordinateHelper: cameraContext.worldCoordinateHelper, terrain: null, data: createFrameRenderData(), context, programCache: null, currentPass: 'translucent', projection: null});
    vi.spyOn(frameRenderContext, 'useProgram').mockReturnValue({draw: vi.fn()} as any as Program<any>);
    vi.spyOn(frameRenderContext, 'getProjectionDataForTile').mockReturnValue(null);
    vi.spyOn(frameRenderContext, 'getMeshFromTileID').mockReturnValue({} as Mesh);
    return frameRenderContext;
}

describe('drawRaster', () => {
    test('filters a tile anisotropically above the anisotropic filter pitch only', () => {
        const context = new Context(createNullGL());
        const {gl} = context;
        const tile = new Tile(new OverscaledTileID(1, 0, 1, 0, 0), 512);
        tile.texture = new Texture(context, {width: 2, height: 2, data: null}, gl.RGBA, {useMipmap: true});
        const tileManager = {getSource: () => ({}), getTile: () => tile, getLoadedTile: () => null} as any as TileManager;
        const layer = new RasterStyleLayer({id: 'raster', type: 'raster', source: 'raster', paint: {'raster-fade-duration': 0}}, {});
        layer.recalculate({zoom: 0, zoomHistory: {} as ZoomHistory} as EvaluationParameters, []);
        const anisotropy = context.extTextureFilterAnisotropic.TEXTURE_MAX_ANISOTROPY_EXT;

        drawRaster(null, tileManager, layer, [tile.tileID], createFrameRenderContext(context, 10));
        expect(gl.texParameterf).not.toHaveBeenCalled();

        drawRaster(null, tileManager, layer, [tile.tileID], createFrameRenderContext(context, 60));
        expect(gl.texParameterf).toHaveBeenLastCalledWith(gl.TEXTURE_2D, anisotropy, context.extTextureFilterAnisotropicMax);

        drawRaster(null, tileManager, layer, [tile.tileID], createFrameRenderContext(context, 10));
        expect(gl.texParameterf).toHaveBeenLastCalledWith(gl.TEXTURE_2D, anisotropy, 1);
    });
});
