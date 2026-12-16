import {mat4, vec3} from 'gl-matrix';
import {StencilMode} from '../stencil_mode.ts';
import {DepthMode} from '../depth_mode.ts';
import {CullFaceMode} from '../cull_face_mode.ts';
import {ColorMode} from '../color_mode.ts';
import {createFogFrameData, fogUniformValues} from '../program/fog_program.ts';
import {isRenderedToTexture} from '../render_to_texture.ts';
import {calculateFogBlendOpacity} from '../../style/sky.ts';
import {getAtmosphereAltitudeBlend} from '../../geo/projection/globe_utils.ts';
import {getCameraMath} from '../../camera/camera_math_factory.ts';
import {renderedProjectedCamera} from '../../camera/projected_camera.ts';
import {coveringTiles} from '../../geo/projection/covering_tiles.ts';
import {createMat4f64, lerp} from '../../util/util.ts';

import type {FogFrameData} from '../program/fog_program.ts';
import type {SkyPropsPossiblyEvaluated} from '../../style/sky_properties.g.ts';
import type {FrameRenderContext} from '../../render/frame_render_context.ts';
import type {Mesh} from '../../render/mesh.ts';
import type {StyleLayer} from '../../style/style_layer.ts';
import type {TileManager} from '../../tile/tile_manager.ts';
import type {Terrain} from '../../render/terrain.ts';
import type {MercatorProjectedCamera, ProjectedCamera} from '../../camera/projected_camera.ts';
import type {WorldCoordinateHelper} from '../../geo/world_types.ts';
import type {Mat4f32} from '../../util/util.ts';
import type {ProjectionData} from '../../geo/projection/projection_data.ts';

/**
 * How much of the fog {@link drawFog} draws over the ground. It is 0 when the sky has no fog,
 * when the pitch keeps the horizon out of view, or when the globe camera is above the atmosphere.
 */
export function getGroundFogOpacity(
    sky: Readonly<SkyPropsPossiblyEvaluated> | undefined,
    projectedCamera: ProjectedCamera,
    projectionTransition: number
): number {
    if (!sky || sky['fog-ground-blend'] >= 1) return 0;
    const opacity = calculateFogBlendOpacity(projectedCamera.pitch);
    const camera = renderedProjectedCamera(projectedCamera);
    if (camera.projection !== 'vertical-perspective') return opacity;
    const altitudeBlend = getAtmosphereAltitudeBlend(vec3.length(camera.cameraPosition) - 1, 1);
    const limbOpacity = (1 - altitudeBlend) * (1 - sky['atmosphere-blend'] * altitudeBlend);
    return opacity * lerp(1, limbOpacity, projectionTransition);
}

/**
 * Returns the index in `layerIds` of the last visible draped layer at `zoom`, or -1 when none is draped.
 */
export function getLastDrapedLayerIndex(layerIds: readonly string[], layers: Record<string, StyleLayer>, tileManagers: Record<string, TileManager>, zoom: number): number {
    for (let i = layerIds.length - 1; i >= 0; i--) {
        const layer = layers[layerIds[i]];
        if (isRenderedToTexture(layer, tileManagers) && !layer.isHidden(zoom)) return i;
    }
    return -1;
}

/**
 * The matrices that put a quad from -1 to 1 on the ground at sea level, one to the screen and one to the fog's depth.
 * The quad is the box around what the camera sees, kept inside the world where the world has no copies.
 */
function getGroundQuadMatrices(projectedCamera: MercatorProjectedCamera, worldCoordinateHelper: WorldCoordinateHelper): {matrix: Mat4f32; fogMatrix: Mat4f32} | null {
    const {min, max} = getCameraMath(projectedCamera).getCameraFrustum(projectedCamera).aabb;
    const hasWorldCopies = projectedCamera.renderWorldCopies && worldCoordinateHelper.wraps;
    const worldSize = projectedCamera.worldSize;
    const minX = (hasWorldCopies ? min[0] : Math.max(min[0], 0)) * worldSize;
    const maxX = (hasWorldCopies ? max[0] : Math.min(max[0], 1)) * worldSize;
    const minY = Math.max(min[1], 0) * worldSize;
    const maxY = Math.min(max[1], 1) * worldSize;
    if (minX >= maxX || minY >= maxY) return null;

    const quadMatrix = mat4.fromTranslation(createMat4f64(), [(minX + maxX) / 2, (minY + maxY) / 2, 0]);
    mat4.scale(quadMatrix, quadMatrix, [(maxX - minX) / 2, (maxY - minY) / 2, 1]);
    return {
        matrix: new Float32Array(mat4.multiply(createMat4f64(), projectedCamera.modelViewProjectionMatrix, quadMatrix)),
        fogMatrix: new Float32Array(mat4.multiply(createMat4f64(), projectedCamera.fogMatrix, quadMatrix)),
    };
}

/**
 * Draws the fog over the renderable terrain tiles, using the 3D stencil pass so overlapping tile skirts are fogged once.
 */
function drawFogOnTerrain(terrain: Terrain, fogFrameData: FogFrameData, depthMode: DepthMode, frameRenderContext: FrameRenderContext): void {
    const context = frameRenderContext.context;
    const gl = context.gl;
    const projectedCamera = frameRenderContext.projectedCamera;
    const program = frameRenderContext.useProgram('fog');
    const stencilMode = frameRenderContext.stencilModeFor3D();
    const eleDelta = terrain.getSkirtLength(projectedCamera.zoom);
    const cameraMath = getCameraMath(projectedCamera);

    for (const tile of terrain.tileManager.getRenderableTiles()) {
        const mesh = terrain.getTerrainMesh(tile.tileID, frameRenderContext.data.isRenderingGlobe);
        const terrainData = terrain.getTerrainData(tile.tileID);
        const fogMatrix = cameraMath.calculateFogMatrix(projectedCamera, tile.tileID.toUnwrapped());
        const projectionData = frameRenderContext.getProjectionDataForTile(tile.tileID, {applyTerrainMatrix: false});
        const uniformValues = fogUniformValues(eleDelta, fogMatrix, projectionData.tileOrigin, fogFrameData);
        program.draw(context, gl.TRIANGLES, depthMode, stencilMode, ColorMode.alphaBlended, CullFaceMode.backCCW,
            uniformValues, terrainData, projectionData, 'fog', mesh.vertexBuffer, mesh.indexBuffer, mesh.segments);
    }
}

/**
 * Draws the fog over the same covering tiles and raster meshes as the globe depth pass so `LEQUAL` with `invariant`
 * matches on the open ground, using the 3D stencil pass so overlapping tiles are fogged once.
 */
function drawFogOnGlobe(fogFrameData: FogFrameData, depthMode: DepthMode, frameRenderContext: FrameRenderContext): void {
    const context = frameRenderContext.context;
    const gl = context.gl;
    const projectedCamera = frameRenderContext.projectedCamera;
    const program = frameRenderContext.useProgram('fog');
    const stencilMode = frameRenderContext.stencilModeFor3D();
    const cameraMath = getCameraMath(projectedCamera);
    const tileIDs = coveringTiles(projectedCamera, frameRenderContext.worldCoordinateHelper, {tileSize: projectedCamera.tileSize});

    for (const tileID of tileIDs) {
        const mesh = frameRenderContext.getMeshFromTileID(tileID.canonical, true, true, 'raster');
        const fogMatrix = cameraMath.calculateFogMatrix(projectedCamera, tileID.toUnwrapped());
        const projectionData = frameRenderContext.getProjectionDataForTile(tileID);
        const uniformValues = fogUniformValues(0, fogMatrix, projectionData.tileOrigin, fogFrameData);
        program.draw(context, gl.TRIANGLES, depthMode, stencilMode, ColorMode.alphaBlended, CullFaceMode.backCCW,
            uniformValues, null, projectionData, 'fog', mesh.vertexBuffer, mesh.indexBuffer, mesh.segments);
    }
}

/**
 * Draws the fog over a single quad at sea level covering the camera frustum in mercator projection.
 */
function drawFogOnGroundQuad(quad: Mesh, renderedCamera: MercatorProjectedCamera, fogFrameData: FogFrameData, depthMode: DepthMode, frameRenderContext: FrameRenderContext): void {
    const quadMatrices = getGroundQuadMatrices(renderedCamera, frameRenderContext.worldCoordinateHelper);
    if (!quadMatrices) return;

    const context = frameRenderContext.context;
    const gl = context.gl;
    const program = frameRenderContext.useProgram('fog', null, true);
    const projectionData: ProjectionData = {
        ...getCameraMath(renderedCamera).getProjectionData(renderedCamera, {overscaledTileID: null}),
        mainMatrix: quadMatrices.matrix,
        fallbackMatrix: quadMatrices.matrix,
    };

    program.draw(context, gl.TRIANGLES, depthMode, StencilMode.disabled, ColorMode.alphaBlended, CullFaceMode.disabled,
        fogUniformValues(0, quadMatrices.fogMatrix, projectionData.tileOrigin, fogFrameData), null, projectionData, 'fog',
        quad.vertexBuffer, quad.indexBuffer, quad.segments);
}

/**
 * Draws the fog over the ground once, over the terrain meshes when terrain is enabled, over covering tiles on
 * the globe without terrain, or over a quad at sea level on mercator, reading the depth buffer so 3D layers in
 * front of the ground hide it.
 * @param quad - a quad from -1 to 1, used on mercator when terrain is disabled
 */
export function drawFog(quad: Mesh, opacity: number, frameRenderContext: FrameRenderContext): void {
    const {sky, pixelRatio} = frameRenderContext.data;
    const gl = frameRenderContext.context.gl;
    const depthMode = new DepthMode(gl.LEQUAL, DepthMode.ReadOnly, frameRenderContext.depthRangeFor3D);
    const renderedCamera = renderedProjectedCamera(frameRenderContext.projectedCamera);
    const fogFrameData = createFogFrameData(sky, opacity, frameRenderContext.projectedCamera, renderedCamera, pixelRatio);

    if (frameRenderContext.terrain) {
        drawFogOnTerrain(frameRenderContext.terrain, fogFrameData, depthMode, frameRenderContext);
    } else if (renderedCamera.projection === 'vertical-perspective') {
        drawFogOnGlobe(fogFrameData, depthMode, frameRenderContext);
    } else {
        drawFogOnGroundQuad(quad, renderedCamera, fogFrameData, depthMode, frameRenderContext);
    }
}
