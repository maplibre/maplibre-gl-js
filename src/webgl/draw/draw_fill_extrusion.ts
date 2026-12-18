import {mat4} from 'gl-matrix';
import {DepthMode} from '../depth_mode.ts';
import {StencilMode} from '../stencil_mode.ts';
import {ColorMode} from '../color_mode.ts';
import {CullFaceMode} from '../cull_face_mode.ts';
import {Color} from '@maplibre/maplibre-gl-style-spec';
import {
    fillExtrusionUniformValues,
    fillExtrusionPatternUniformValues,
    fillExtrusionGroundOcclusionUniformValues,
    fillExtrusionGroundOcclusionCompositeUniformValues,
} from '../program/fill_extrusion_program.ts';
import {updatePatternPositionsInProgram} from '../../render/update_pattern_positions_in_program.ts';
import {createMat4f64, translatePosition} from '../../util/util.ts';
import {isFillExtrusionStyleLayer, type FillExtrusionStyleLayer} from '../../style/style_layer/fill_extrusion_style_layer.ts';
import {getCameraMath} from '../../camera/camera_math_factory.ts';
import {EXTENT} from '../../data/extent.ts';

import type {FrameRenderContext} from '../../render/frame_render_context.ts';
import type {Painter, RTTObject} from '../../render/painter.ts';
import type {Style} from '../../style/style.ts';
import type {TileManager} from '../../tile/tile_manager.ts';
import type {FillExtrusionBucket} from '../../data/bucket/fill_extrusion_bucket.ts';
import type {OverscaledTileID} from '../../tile/tile_id.ts';
import type {RendererProjectionData} from '../../geo/projection/projection_data.ts';

const GROUND_OCCLUSION_COMPOSITE_DEFINES = ['#define COMPOSITE'];
/** Multiplies the ground framebuffer per channel by `1 - ao · A / (A + D)` (WebGL `ZERO`, `SRC_COLOR`). */
const GROUND_OCCLUSION_COLOR_MODE = new ColorMode([0x0000, 0x0300], Color.transparent, [true, true, true, true]);
/** Screen-space pixels to tuck the occlusion strip under the wall so bilinear upsampling does not bleed interior zeroes. */
const GROUND_OCCLUSION_TUCK_PX = 2.5;
/** Fullscreen NDC transform applied to the [0, 1] viewport quad when compositing ground occlusion into an RTT tile. */
const RTT_COMPOSITE_MATRIX = new Float32Array([2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1, 0, -1, -1, 0, 1]);
/** Shader defines that switch on wall ambient occlusion. */
const WALL_AMBIENT_OCCLUSION_DEFINES = ['#define WALL_AMBIENT_OCCLUSION'];

/**
 * Draws a fill-extrusion layer.
 * Extrusions at a constant opacity of 1 without a pattern are drawn in one pass. Otherwise they are drawn in two passes, so that only the closest surface is drawn.
 * The first pass writes only the depth buffer. The second colors the fragments with the same depth as the closest one,
 * and uses the stencil buffer to skip coincident polygons.
 */
export function drawFillExtrusion(tileManager: TileManager, layer: FillExtrusionStyleLayer, coords: OverscaledTileID[], frameRenderContext: FrameRenderContext): void {
    const opacity = layer.paint.get('fill-extrusion-opacity');
    if (opacity.constantOr(1) === 0) {
        return;
    }

    if (frameRenderContext.currentPass === 'translucent') {
        const depthMode = new DepthMode(frameRenderContext.context.gl.LEQUAL, DepthMode.ReadWrite, frameRenderContext.depthRangeFor3D);

        if (opacity.constantOr(0) === 1 && !layer.paint.get('fill-extrusion-pattern').constantOr(1 as any)) {
            const colorMode = frameRenderContext.colorModeForRenderPass();
            drawExtrusionTiles(tileManager, layer, coords, depthMode, StencilMode.disabled, colorMode, frameRenderContext);

        } else {
            drawExtrusionTiles(tileManager, layer, coords, depthMode,
                StencilMode.disabled,
                ColorMode.disabled, frameRenderContext);

            drawExtrusionTiles(tileManager, layer, coords, depthMode,
                frameRenderContext.stencilModeFor3D(),
                frameRenderContext.colorModeForRenderPass(), frameRenderContext);
        }
    }
}

/** Sizes, binds, and clears the shared single-channel ground occlusion FBO. */
function bindGroundOcclusionFbo(painter: Painter, width: number, height: number): void {
    const context = painter.context;
    const gl = context.gl;
    let fbo = painter.groundOcclusionFbo;

    if (fbo?.width !== width || fbo?.height !== height) {
        fbo?.destroy();
        const texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R8, width, height);
        fbo = painter.groundOcclusionFbo = context.createFramebuffer(width, height, false, false);
        fbo.colorAttachment.set(texture);
    }
    context.bindFramebuffer.set(fbo.framebuffer);
    context.viewport.set([0, 0, width, height]);
    context.clear({color: Color.transparent});
}

/** Draws ground occlusion strips for `layer` and expands `worldBounds` (`[minX, minY, maxX, maxY]`) when provided. */
function drawGroundOcclusionTiles(
    tileManager: TileManager,
    layer: FillExtrusionStyleLayer,
    coords: OverscaledTileID[],
    tuckWorldPixels: number,
    frameRenderContext: FrameRenderContext,
    worldBounds?: [number, number, number, number]): boolean {
    const {context, projectedCamera} = frameRenderContext;
    const gl = context.gl;
    const intensity = layer.paint.get('fill-extrusion-ambient-occlusion-ground-intensity');
    const radius = layer.paint.get('fill-extrusion-ambient-occlusion-ground-radius');
    const translate = layer.paint.get('fill-extrusion-translate');
    const translateAnchor = layer.paint.get('fill-extrusion-translate-anchor');
    const vertexArrayKey = `${layer.id}$ground-occlusion`;
    const radiusMargin = worldBounds ? radius * projectedCamera.pixelsPerMeter : 0;
    let drewAny = false;

    for (const coord of coords) {
        const tile = tileManager.getTile(coord);
        const bucket: FillExtrusionBucket = (tile.getBucket(layer) as any);
        if (!bucket) continue;

        const programConfiguration = bucket.programConfigurations.get(layer.id);
        const program = frameRenderContext.useProgram('fillExtrusionGroundOcclusion', programConfiguration);
        const tileTranslate = translatePosition(projectedCamera, tile, translate, translateAnchor);
        const scale = Math.pow(2, coord.canonical.z);
        const tuckTileUnits = tuckWorldPixels > 0 ? tuckWorldPixels * EXTENT * scale / projectedCamera.worldSize : 0;
        const uniformValues = fillExtrusionGroundOcclusionUniformValues(intensity, radius, tuckTileUnits, tileTranslate, coord.canonical);

        program.draw(context, gl.TRIANGLES, DepthMode.disabled, StencilMode.disabled, ColorMode.plusLighter, CullFaceMode.disabled,
            uniformValues, null, frameRenderContext.getProjectionDataForTile(coord),
            vertexArrayKey, bucket.layoutVertexBuffer, bucket.indexBuffer, bucket.segments, layer.paint, projectedCamera.zoom, programConfiguration);
        drewAny = true;

        if (worldBounds) {
            const tileSize = projectedCamera.worldSize / scale;
            const tileX = (coord.canonical.x + coord.wrap * scale) * tileSize;
            const tileY = coord.canonical.y * tileSize;
            const pad = radiusMargin + tileSize * (1024 / EXTENT);
            worldBounds[0] = Math.min(worldBounds[0], tileX - pad);
            worldBounds[1] = Math.min(worldBounds[1], tileY - pad);
            worldBounds[2] = Math.max(worldBounds[2], tileX + tileSize + pad);
            worldBounds[3] = Math.max(worldBounds[3], tileY + tileSize + pad);
        }
    }
    return drewAny;
}

function drawGroundOcclusionComposite(
    painter: Painter,
    width: number,
    height: number,
    depthMode: Readonly<DepthMode>,
    projection: RendererProjectionData,
    frameRenderContext: FrameRenderContext): void {
    const context = frameRenderContext.context;
    const gl = context.gl;
    context.activeTexture.set(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, painter.groundOcclusionFbo.colorAttachment.get());
    const uniformValues = fillExtrusionGroundOcclusionCompositeUniformValues(1 / width, 1 / height, frameRenderContext.data.light);
    const colorMode = frameRenderContext.data.showOverdrawInspector ? frameRenderContext.colorModeForRenderPass() : GROUND_OCCLUSION_COLOR_MODE;
    frameRenderContext.useProgram('fillExtrusionGroundOcclusion', null, false, GROUND_OCCLUSION_COMPOSITE_DEFINES).draw(
        context, gl.TRIANGLES, depthMode, StencilMode.disabled, colorMode,
        CullFaceMode.disabled, uniformValues, null, projection,
        projection.uniformBufferKey ?? 'groundOcclusionComposite', painter.viewportBuffer, painter.quadTriangleIndexBuffer, painter.viewportSegments);
}

/**
 * Darkens the ground along the walls of all `fill-extrusion` layers by the strongest strip at each pixel:
 * `MAX`-blended into a half-resolution `R8` texture in the offscreen pass, then bilinearly composited with a depth-tested ground quad.
 */
export function drawFillExtrusionGroundOcclusion(
    painter: Painter,
    style: Style,
    coordsDescending: Readonly<Record<string, OverscaledTileID[]>>,
    frameRenderContext: FrameRenderContext): void {
    if (frameRenderContext.terrain || frameRenderContext.data.isRenderingGlobe) return;

    if (frameRenderContext.currentPass === 'translucent') {
        compositeGroundOcclusion(painter, frameRenderContext);
        return;
    }

    renderGroundOcclusionOffscreen(painter, style, coordsDescending, frameRenderContext);
}

function compositeGroundOcclusion(painter: Painter, frameRenderContext: FrameRenderContext): void {
    const bounds = frameRenderContext.groundOcclusionBounds;
    if (!bounds || !painter.groundOcclusionFbo) return;

    const {context, projectedCamera} = frameRenderContext;
    const quadMatrix = createMat4f64();
    mat4.set(quadMatrix,
        bounds[2] - bounds[0], 0, 0, 0,
        0, bounds[3] - bounds[1], 0, 0,
        0, 0, 1, 0,
        bounds[0], bounds[1], 0, 1);
    const projection: RendererProjectionData = {
        ...getCameraMath(projectedCamera).getProjectionData(projectedCamera, {overscaledTileID: null}),
        mainMatrix: new Float32Array(mat4.multiply(quadMatrix, projectedCamera.modelViewProjectionMatrix, quadMatrix)),
    };
    const depthMode = new DepthMode(context.gl.LESS, DepthMode.ReadOnly, frameRenderContext.depthRangeFor3D);
    drawGroundOcclusionComposite(painter, painter.width, painter.height, depthMode, projection, frameRenderContext);
}

function renderGroundOcclusionOffscreen(
    painter: Painter,
    style: Style,
    coordsDescending: Readonly<Record<string, OverscaledTileID[]>>,
    frameRenderContext: FrameRenderContext): void {
    const {context, projectedCamera} = frameRenderContext;
    const gl = context.gl;

    let started = false;
    let lastFillExtrusionLayer = -1;
    const worldBounds: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
    const tuckWorldPixels = (GROUND_OCCLUSION_TUCK_PX / Math.max(1, frameRenderContext.data.pixelRatio)) / Math.max(0.25, Math.cos(projectedCamera.pitchInRadians));

    for (let i = 0; i < style._order.length; i++) {
        const layer = style._layers[style._order[i]];
        if (!isFillExtrusionStyleLayer(layer) || layer.isHidden(projectedCamera.zoom)) continue;
        lastFillExtrusionLayer = i;
        if (!layer.hasGroundOcclusion()) continue;
        const coords = coordsDescending[layer.source];
        if (!coords?.length) continue;

        if (!started) {
            started = true;
            bindGroundOcclusionFbo(painter, Math.max(1, (painter.width + 1) >> 1), Math.max(1, (painter.height + 1) >> 1));
            context.blendEquation.set(gl.MAX);
        }

        drawGroundOcclusionTiles(style.tileManagers[layer.source], layer, coords, tuckWorldPixels, frameRenderContext, worldBounds);
    }

    if (!started) {
        painter.groundOcclusionFbo?.destroy();
        painter.groundOcclusionFbo = null;
        return;
    }

    context.blendEquation.set(gl.FUNC_ADD);
    if (worldBounds[0] < worldBounds[2]) {
        frameRenderContext.groundOcclusionBounds = worldBounds;
        frameRenderContext.groundOcclusionLayerIndex = lastFillExtrusionLayer;
    }
}

/** Drapes the ground occlusion of `layerIds` into a terrain tile's RTT texture via the shared `R8` texture. */
export function drawFillExtrusionGroundOcclusionToTexture(
    painter: Painter,
    style: Style,
    layerIds: string[],
    coordsBySource: Readonly<Record<string, Record<string, OverscaledTileID[]>>>,
    tileKey: string,
    target: RTTObject,
    frameRenderContext: FrameRenderContext): void {
    const context = frameRenderContext.context;
    const gl = context.gl;
    let started = false;
    let drewAny = false;

    for (const layerId of layerIds) {
        const layer = style._layers[layerId] as FillExtrusionStyleLayer;
        const coords = coordsBySource[layer.source]?.[tileKey];
        if (!coords?.length) continue;

        if (!started) {
            started = true;
            // Mesa 24.3 to 25.3.1 on Intel Gen12 (#9003): flush before re-clearing an FBO sampled earlier in the frame.
            if (frameRenderContext.groundOcclusionSampled) {
                gl.flush();
            }
            bindGroundOcclusionFbo(painter, target.size, target.size);
            context.blendEquation.set(gl.MAX);
        }

        if (drawGroundOcclusionTiles(style.tileManagers[layer.source], layer, coords, 0, frameRenderContext)) {
            drewAny = true;
        }
    }

    if (!started) return;

    context.blendEquation.set(gl.FUNC_ADD);
    if (!drewAny) return;

    painter.bindRTT(target);
    context.viewport.set([0, 0, target.size, target.size]);

    const projection: RendererProjectionData = {
        ...getCameraMath(frameRenderContext.projectedCamera).getProjectionData(frameRenderContext.projectedCamera, {overscaledTileID: null}),
        mainMatrix: RTT_COMPOSITE_MATRIX,
        uniformBufferKey: 'groundOcclusionRTT',
    };
    drawGroundOcclusionComposite(painter, target.size, target.size, DepthMode.disabled, projection, frameRenderContext);
    frameRenderContext.groundOcclusionSampled = true;
}

function drawExtrusionTiles(
    tileManager: TileManager,
    layer: FillExtrusionStyleLayer,
    coords: OverscaledTileID[],
    depthMode: DepthMode,
    stencilMode: Readonly<StencilMode>,
    colorMode: Readonly<ColorMode>,
    frameRenderContext: FrameRenderContext) {
    const context = frameRenderContext.context;
    const gl = context.gl;
    const fillPropertyName = 'fill-extrusion-pattern';
    const patternProperty = layer.paint.get(fillPropertyName);
    const image = patternProperty.constantOr(1 as any);
    const crossfade = layer.getCrossfadeParameters();
    const constantPattern = patternProperty.constantOr(null);
    const projectedCamera = frameRenderContext.projectedCamera;
    const aoWallIntensity = layer.paint.get('fill-extrusion-ambient-occlusion-wall-intensity');
    const aoWallRadius = layer.paint.get('fill-extrusion-ambient-occlusion-wall-radius');
    const defines = aoWallIntensity > 0 && aoWallRadius > 0 ? WALL_AMBIENT_OCCLUSION_DEFINES : undefined;

    for (const coord of coords) {
        const tile = tileManager.getTile(coord);
        const bucket: FillExtrusionBucket = (tile.getBucket(layer) as any);
        if (!bucket) continue;

        const terrainData = frameRenderContext.getTerrainDataForTile(coord);
        const programConfiguration = bucket.programConfigurations.get(layer.id);
        const program = frameRenderContext.useProgram(image ? 'fillExtrusionPattern' : 'fillExtrusion', programConfiguration, false, defines);

        if (image) {
            context.activeTexture.set(gl.TEXTURE0);
            tile.imageAtlasTexture.bind('linear', 'clamp-to-edge');
            programConfiguration.updatePaintBuffers(crossfade);
        }

        const projectionData = frameRenderContext.getProjectionDataForTile(coord);
        updatePatternPositionsInProgram(programConfiguration, fillPropertyName, constantPattern, tile, layer);

        const translate = translatePosition(
            projectedCamera,
            tile,
            layer.paint.get('fill-extrusion-translate'),
            layer.paint.get('fill-extrusion-translate-anchor')
        );

        const shouldUseVerticalGradient = layer.paint.get('fill-extrusion-vertical-gradient');
        const uniformValues = image ?
            fillExtrusionPatternUniformValues(projectedCamera, frameRenderContext.data.light, shouldUseVerticalGradient, translate, aoWallIntensity, aoWallRadius, coord, crossfade, tile) :
            fillExtrusionUniformValues(projectedCamera, frameRenderContext.data.light, shouldUseVerticalGradient, translate, aoWallIntensity, aoWallRadius);

        program.draw(context, context.gl.TRIANGLES, depthMode, stencilMode, colorMode, CullFaceMode.backCCW,
            uniformValues, terrainData, projectionData, layer.id, bucket.layoutVertexBuffer, bucket.indexBuffer,
            bucket.segments, layer.paint, frameRenderContext.projectedCamera.zoom,
            programConfiguration, frameRenderContext.terrain && bucket.centroidVertexBuffer);
    }
}
