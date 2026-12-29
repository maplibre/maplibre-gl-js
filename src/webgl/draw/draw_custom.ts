import {DepthMode} from '../../gfx/depth_mode.ts';
import {StencilMode} from '../../gfx/stencil_mode.ts';
import {OverscaledTileID} from '../../tile/tile_id.ts';
import {drawTerrainHeightMap} from './draw_terrain.ts';
import {getCameraMath} from '../../camera/camera_math_factory.ts';

import type {Painter} from '../../render/painter.ts';
import type {WebGL2Context} from '../context.ts';
import type {FrameRenderContext} from '../../render/frame_render_context.ts';
import type {TileManager} from '../../tile/tile_manager.ts';
import type {CustomLayerProjectionDataParams, CustomRenderMethodInput, CustomStyleLayer} from '../../style/style_layer/custom_style_layer.ts';
import type {TerrainHeightMapTarget} from '../../render/terrain.ts';

export function drawCustom(painter: Painter, tileManager: TileManager, layer: CustomStyleLayer, coords: OverscaledTileID[], frameRenderContext: FrameRenderContext): void {
    if (frameRenderContext.isRenderingToTexture) {
        drawCustomTerrainTile(painter, layer, coords[0], frameRenderContext);
        return;
    }

    const {isRenderingGlobe, projectionShaderVariant} = frameRenderContext.data;
    const {terrain} = frameRenderContext;
    const context = frameRenderContext.context as WebGL2Context;
    const implementation = layer.implementation;
    const projectedCamera = frameRenderContext.projectedCamera;

    const projectionData = getCameraMath(projectedCamera).getProjectionDataForCustomLayer(projectedCamera, isRenderingGlobe);

    const customLayerArgs: CustomRenderMethodInput = {
        farZ: projectedCamera.farZ,
        nearZ: projectedCamera.nearZ,
        fov: projectedCamera.fov * Math.PI / 180, // fov converted to radians
        modelViewProjectionMatrix: projectedCamera.modelViewProjectionMatrix,
        projectionMatrix: projectedCamera.projectionMatrix,
        shaderData: {
            variantName: projectionShaderVariant.name,
            vertexShaderPrelude: `const float PI = 3.141592653589793;\nuniform mat4 u_projection_matrix;\n${projectionShaderVariant.prelude.vertexSource}`,
            define: projectionShaderVariant.define,
        },
        defaultProjectionData: projectionData,
        getProjectionData: (params: CustomLayerProjectionDataParams) => {
            return getCameraMath(projectedCamera).getProjectionData(projectedCamera, {
                overscaledTileID: new OverscaledTileID(
                    params.tileID.canonical.z,
                    params.tileID.wrap ?? 0,
                    params.tileID.canonical.z,
                    params.tileID.canonical.x,
                    params.tileID.canonical.y,
                ),
                aligned: params.aligned,
                applyGlobeMatrix: params.applyGlobeMatrix,
                applyTerrainMatrix: params.applyTerrainMatrix,
            });
        },
        renderTerrainHeightMap: terrain && frameRenderContext.currentPass === 'offscreen' ? (target: TerrainHeightMapTarget) => drawTerrainHeightMap(frameRenderContext, terrain, target) : undefined
    };

    const renderingMode = implementation.renderingMode ? implementation.renderingMode : '2d';

    if (frameRenderContext.currentPass === 'offscreen') {
        const prerender = implementation.prerender;
        if (prerender) {
            context.setCustomLayerDefaults();
            context.setColorMode(frameRenderContext.colorModeForRenderPass());

            prerender.call(implementation, context.gl, customLayerArgs);

            context.setDirty();
            painter.setBaseState();
        }
    } else if (frameRenderContext.currentPass === 'translucent') {

        context.setCustomLayerDefaults();

        context.setColorMode(frameRenderContext.colorModeForRenderPass());
        context.setStencilMode(StencilMode.disabled);

        const depthMode = renderingMode === '3d' ?
            frameRenderContext.getDepthModeFor3D() :
            frameRenderContext.getDepthModeForSublayer(0, DepthMode.ReadOnly);

        context.setDepthMode(depthMode);

        implementation.render(context.gl, customLayerArgs);

        context.setDirty();
        painter.setBaseState();
        context.bindFramebuffer.set(null);
        // The layer may have written the stencil buffer, so the next tile-clipped layer draws its clipping masks again.
        frameRenderContext.invalidateTileClippingMasks();
    }
}

/**
 * Draws a custom layer into the terrain tile texture that is bound, see {@link CustomLayerInterface.renderToTerrainTile},
 * and binds that texture again for the layers after it.
 */
function drawCustomTerrainTile(painter: Painter, layer: CustomStyleLayer, tileID: OverscaledTileID, frameRenderContext: FrameRenderContext): void {
    const context = frameRenderContext.context as WebGL2Context;
    const framebuffer = context.bindFramebuffer.get();
    const viewport = context.viewport.get();

    context.setCustomLayerDefaults();
    context.setColorMode(frameRenderContext.colorModeForRenderPass());
    context.setDepthMode(DepthMode.disabled);
    context.setStencilMode(StencilMode.disabled);

    layer.implementation.renderToTerrainTile(context.gl, {
        tileID: {canonical: tileID.canonical, wrap: tileID.wrap},
        width: viewport[2],
        height: viewport[3]
    });

    context.setDirty();
    painter.setBaseState();
    context.bindFramebuffer.set(framebuffer);
    context.viewport.set(viewport);
}
