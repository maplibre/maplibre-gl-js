import {StencilMode} from '../stencil_mode.ts';
import {DepthMode} from '../depth_mode.ts';
import {terrainUniformValues, terrainDepthUniformValues, terrainHeightUniformValues} from '../program/terrain_program.ts';
import {CullFaceMode} from '../cull_face_mode.ts';
import {Color} from '@maplibre/maplibre-gl-style-spec';
import {ColorMode} from '../color_mode.ts';
import {getCameraMath} from '../../camera/camera_math_factory.ts';
import {getTerrainSkirtLength} from '../terrain_gpu_resources.ts';
import {TERRAIN_MINIFICATION} from '../../render/texture_settings.ts';

import type {FrameRenderContext} from '../../render/frame_render_context.ts';
import type {TerrainHeightMapTarget} from '../terrain_gpu_resources.ts';
import type {OverscaledTileID} from '../../tile/tile_id.ts';
import type {Painter} from '../../render/painter.ts';
import type {Texture} from '../texture.ts';

/**
 * Redraw the Depth Framebuffer
 * @param painter - the painter
 * @param frameRenderContext - shared state for the current render
 */
function drawDepth(painter: Painter, frameRenderContext: FrameRenderContext): void {
    const terrainGPUResources = frameRenderContext.terrainGPUResources;
    const context = frameRenderContext.context;
    const gl = context.gl;
    const projectedCamera = frameRenderContext.projectedCamera;
    const colorMode = ColorMode.unblended;
    const depthMode = new DepthMode(gl.LEQUAL, DepthMode.ReadWrite, [0, 1]);
    const tileIDs = frameRenderContext.data.terrainTileIDs;
    const program = frameRenderContext.useProgram('terrainDepth');
    context.bindFramebuffer.set(terrainGPUResources.getDepthFramebuffer().framebuffer);
    context.viewport.set([0, 0, painter.width  / devicePixelRatio, painter.height / devicePixelRatio]);
    context.clear({color: Color.white, depth: 1});
    for (const tileID of tileIDs) {
        const mesh = terrainGPUResources.getMesh(tileID, frameRenderContext.data.isRenderingGlobe);
        const terrainData = terrainGPUResources.getTerrainData(tileID);
        const projectionData = getCameraMath(projectedCamera).getProjectionData(projectedCamera, {overscaledTileID: tileID, applyTerrainMatrix: false, applyGlobeMatrix: true});
        const uniformValues = terrainDepthUniformValues(getTerrainSkirtLength(projectedCamera.zoom, frameRenderContext.worldCoordinateHelper));
        program.draw(context, gl.TRIANGLES, depthMode, StencilMode.disabled, colorMode, CullFaceMode.backCCW, uniformValues, terrainData, projectionData, 'terrain', mesh.vertexBuffer, mesh.indexBuffer, mesh.segments);
    }
    context.bindFramebuffer.set(null);
    context.viewport.set([0, 0, painter.width, painter.height]);
}

/** A terrain tile and the texture that is draped over it. */
export type TerrainDrape = {
    tileID: OverscaledTileID;
    texture: Texture;
};

function drawTerrain(painter: Painter, drapes: TerrainDrape[], frameRenderContext: FrameRenderContext): void {
    const {isRenderingGlobe} = frameRenderContext.data;
    const terrainGPUResources = frameRenderContext.terrainGPUResources;
    const context = frameRenderContext.context;
    const gl = context.gl;
    const projectedCamera = frameRenderContext.projectedCamera;
    const colorMode = frameRenderContext.colorModeForRenderPass();
    const depthMode = frameRenderContext.getDepthModeFor3D();
    const program = frameRenderContext.useProgram('terrain');

    context.bindFramebuffer.set(null);
    context.viewport.set([0, 0, painter.width, painter.height]);

    for (const {tileID, texture} of drapes) {
        const mesh = terrainGPUResources.getMesh(tileID, isRenderingGlobe);
        const terrainData = terrainGPUResources.getTerrainData(tileID);
        context.activeTexture.set(gl.TEXTURE0);
        texture.bind('linear', 'clamp-to-edge', TERRAIN_MINIFICATION);
        const eleDelta = getTerrainSkirtLength(projectedCamera.zoom, frameRenderContext.worldCoordinateHelper);
        const uniformValues = terrainUniformValues(eleDelta);
        const projectionData = frameRenderContext.getProjectionDataForTile(tileID, {applyTerrainMatrix: false});
        program.draw(context, gl.TRIANGLES, depthMode, StencilMode.disabled, colorMode, CullFaceMode.backCCW, uniformValues, terrainData, projectionData, 'terrain', mesh.vertexBuffer, mesh.indexBuffer, mesh.segments);
    }
}

/**
 * Draws the elevation of the terrain tiles in view that have loaded into a texture, see {@link CustomRenderMethodInput.renderTerrainHeightMap}.
 */
function drawTerrainHeightMap(frameRenderContext: FrameRenderContext, target: TerrainHeightMapTarget): void {
    const terrainGPUResources = frameRenderContext.terrainGPUResources;
    const context = frameRenderContext.context;
    const gl = context.gl;
    const [minX, minY, maxX, maxY] = target.bounds;
    context.setDirty();
    const framebuffer = terrainGPUResources.getHeightMapFramebuffer(target.texture);
    context.viewport.set([0, 0, target.width, target.height]);
    context.clear({color: Color.transparent});

    const program = frameRenderContext.useProgram('terrainHeight', null, true);
    for (const tileID of frameRenderContext.data.terrainTileIDs) {
        const terrainData = terrainGPUResources.getTerrainData(tileID);
        if (!terrainData.tile?.dem) continue;
        const {canonical, wrap} = tileID;
        const tileSize = 1 / (1 << canonical.z);
        const uniformValues = terrainHeightUniformValues([
            (canonical.x * tileSize + wrap - minX) / (maxX - minX),
            (canonical.y * tileSize - minY) / (maxY - minY),
            tileSize / (maxX - minX),
            tileSize / (maxY - minY)
        ]);
        const mesh = terrainGPUResources.getMesh(tileID, frameRenderContext.data.isRenderingGlobe);
        program.draw(context, gl.TRIANGLES, DepthMode.disabled, StencilMode.disabled, ColorMode.unblended, CullFaceMode.disabled, uniformValues, terrainData, null, 'terrain', mesh.vertexBuffer, mesh.indexBuffer, mesh.segments);
    }
    framebuffer.colorAttachment.set(null);
}

export {
    drawTerrain,
    drawDepth,
    drawTerrainHeightMap
};
