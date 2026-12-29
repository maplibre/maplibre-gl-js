import {StencilMode} from '../../gfx/stencil_mode.ts';
import {DepthMode} from '../../gfx/depth_mode.ts';
import {ColorMode} from '../../gfx/color_mode.ts';
import {CullFaceMode} from '../../gfx/cull_face_mode.ts';
import {
    hillshadeUniformValues,
    hillshadeUniformPrepareValues
} from '../program/hillshade_program.ts';

import type {FrameRenderContext} from '../../render/frame_render_context.ts';
import type {Painter} from '../../render/painter.ts';
import type {TileManager} from '../../tile/tile_manager.ts';
import type {HillshadeStyleLayer} from '../../style/style_layer/hillshade_style_layer.ts';
import type {OverscaledTileID} from '../../tile/tile_id.ts';

export function drawHillshade(painter: Painter, tileManager: TileManager, layer: HillshadeStyleLayer, tileIDs: OverscaledTileID[], frameRenderContext: FrameRenderContext): void {
    if (frameRenderContext.currentPass !== 'offscreen' && frameRenderContext.currentPass !== 'translucent') return;

    const context = frameRenderContext.context;
    const {useSubdivision} = frameRenderContext.data;

    const depthMode = frameRenderContext.getDepthModeForSublayer(0, DepthMode.ReadOnly);

    if (frameRenderContext.currentPass === 'offscreen') {
        // Prepare tiles
        prepareHillshade(painter, tileManager, tileIDs, layer, depthMode, StencilMode.disabled, frameRenderContext);
        context.viewport.set([0, 0, painter.width, painter.height]);
    } else if (frameRenderContext.currentPass === 'translucent') {
        const colorMode = frameRenderContext.colorModeForRenderPass();
        // Globe (or any projection with subdivision) needs two-pass rendering to avoid artifacts when rendering texture tiles.
        // See comments in draw_raster.ts for more details.
        if (useSubdivision) {
            // Two-pass rendering
            const [stencilBorderless, stencilBorders, coords] = frameRenderContext.stencilConfigForOverlapTwoPass(tileIDs);
            renderHillshade(tileManager, layer, coords, stencilBorderless, depthMode, colorMode, false, frameRenderContext); // draw without borders
            renderHillshade(tileManager, layer, coords, stencilBorders, depthMode, colorMode, true, frameRenderContext); // draw with borders
        } else {
            // Simple rendering
            const [stencil, coords] = frameRenderContext.getStencilConfigForOverlapAndUpdateStencilID(tileIDs);
            renderHillshade(tileManager, layer, coords, stencil, depthMode, colorMode, false, frameRenderContext);
        }
    }
}

function renderHillshade(
    tileManager: TileManager,
    layer: HillshadeStyleLayer,
    coords: OverscaledTileID[],
    stencilModes: {[_: number]: Readonly<StencilMode>},
    depthMode: Readonly<DepthMode>,
    colorMode: Readonly<ColorMode>,
    useBorder: boolean,
    frameRenderContext: FrameRenderContext
) {
    const context = frameRenderContext.context;
    const gl = context.gl;

    const defines = [`#define NUM_ILLUMINATION_SOURCES ${layer.paint.get('hillshade-highlight-color').values.length}`];
    const program = frameRenderContext.useProgram('hillshade', null, false, defines);
    const align = !frameRenderContext.data.moving;

    for (const coord of coords) {
        const tile = tileManager.getTile(coord);
        const fbo = tile.fbo;
        if (!fbo) {
            continue;
        }
        const mesh = frameRenderContext.getMeshFromTileID(coord.canonical, useBorder, true, 'raster');

        const terrainData = frameRenderContext.getTerrainDataForTile(coord);

        context.activeTexture.set(gl.TEXTURE0);
        fbo.bindColorTexture();

        const projectionData = frameRenderContext.getProjectionDataForTile(coord, {aligned: align});

        program.draw(context, gl.TRIANGLES, depthMode, stencilModes[coord.overscaledZ], colorMode, CullFaceMode.backCCW,
            hillshadeUniformValues(frameRenderContext.projectedCamera, frameRenderContext.worldCoordinateHelper, tile, layer), terrainData, projectionData, layer.id, mesh.vertexBuffer, mesh.indexBuffer, mesh.segments);
    }
}

/**
 * Calculates the slope of the terrain in the x and y directions for each pixel, and saves those values to a
 * framebuffer texture in the r and g channels, from which {@link renderHillshade} shades the tile.
 *
 * Later frames reuse the texture until the tile's DEM data changes, so its content must not depend on
 * per-frame state such as the overdraw inspector.
 */
function prepareHillshade(
    painter: Painter,
    tileManager: TileManager,
    tileIDs: OverscaledTileID[],
    layer: HillshadeStyleLayer,
    depthMode: Readonly<DepthMode>,
    stencilMode: Readonly<StencilMode>,
    frameRenderContext: FrameRenderContext) {

    const context = frameRenderContext.context;
    const gl = context.gl;

    const textureFilter = layer.paint.get('resampling') === 'nearest' ? 'nearest' : 'linear';

    for (const coord of tileIDs) {
        const tile = tileManager.getTile(coord);
        const dem = tile.dem;

        if (!dem?.data) {
            continue;
        }

        if (!tile.needsHillshadePrepare) {
            continue;
        }

        const hillshadeTextureSize = dem.dim + 2;
        const textureStride = dem.stride;

        const pixelData = dem.getPixels();
        context.activeTexture.set(gl.TEXTURE1);

        context.pixelStoreUnpackPremultiplyAlpha.set(false);
        let demTexture = painter.getTileTexture(textureStride);
        if (demTexture) {
            demTexture.update(pixelData, {premultiply: false});
        } else {
            demTexture = context.createTexture(pixelData, 'rgba', {premultiply: false});
        }
        demTexture.bind('nearest', 'clamp-to-edge');

        context.activeTexture.set(gl.TEXTURE0);

        let fbo = tile.fbo;

        if (!fbo) {
            fbo = tile.fbo = context.createFramebuffer(hillshadeTextureSize, hillshadeTextureSize, true, false);
            fbo.createColorAttachment('rg8unorm', textureFilter);
        }

        context.bindFramebuffer.set(fbo.framebuffer);
        context.viewport.set([0, 0, hillshadeTextureSize, hillshadeTextureSize]);

        frameRenderContext.useProgram('hillshadePrepare').draw(context, gl.TRIANGLES,
            depthMode, stencilMode, ColorMode.unblended, CullFaceMode.disabled,
            hillshadeUniformPrepareValues(frameRenderContext.worldCoordinateHelper, tile.tileID, dem),
            null, null, layer.id, painter.rasterBoundsBuffer,
            painter.quadTriangleIndexBuffer, painter.rasterBoundsSegments);

        painter.saveTileTexture(demTexture);
        tile.needsHillshadePrepare = false;
    }
}
