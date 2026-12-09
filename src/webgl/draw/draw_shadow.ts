import {mat4} from 'gl-matrix';
import {Color} from '@maplibre/maplibre-gl-style-spec';
import {DepthMode} from '../depth_mode.ts';
import {StencilMode} from '../stencil_mode.ts';
import {ColorMode} from '../color_mode.ts';
import {CullFaceMode} from '../cull_face_mode.ts';
import {UBO_BINDINGS, UniformBuffer, std140Layout} from '../uniform_buffer.ts';
import {SHADOW_MAP_TEXTURE_UNIT, fillExtrusionUniformValues, type FillExtrusionUniformsType, type ShadowGroundUniformsType} from '../program/fill_extrusion_program.ts';
import {EXTENT} from '../../data/extent.ts';
import {translatePosition, type Mat4f32} from '../../util/util.ts';
import {isFillExtrusionStyleLayer} from '../../style/style_layer/fill_extrusion_style_layer.ts';
import {MercatorShaderVariantKey} from '../../geo/projection/mercator_projection.ts';
import {getCameraMath} from '../../camera/camera_math_factory.ts';

import type {Painter} from '../../render/painter.ts';
import type {FrameRenderContext} from '../../render/frame_render_context.ts';
import type {Style} from '../../style/style.ts';
import type {OverscaledTileID} from '../../tile/tile_id.ts';
import type {RendererProjectionData} from '../../geo/projection/projection_data.ts';
import type {UniformValues} from '../uniform_binding.ts';
import type {FillExtrusionBucket} from '../../data/bucket/fill_extrusion_bucket.ts';
import type {FillExtrusionStyleLayer} from '../../style/style_layer/fill_extrusion_style_layer.ts';

const SHADOW_MAP_SIZE = 2048;
/** Height in meters up to which extrusions lie in front of the light's near plane. */
const MAX_CASTER_HEIGHT = 1000;
/** Polar angle in degrees beyond which the light stops lowering, so that shadows keep a finite length. */
const MAX_POLAR_ANGLE = 80;
const DEG_TO_RAD = Math.PI / 180;
export const SHADOW_DEFINES: string[] = ['#define SHADOWS', `#define SHADOW_MAP_SIZE ${SHADOW_MAP_SIZE}.0`];
const SHADOW_CASTER_DEFINES: string[] = ['#define SHADOW_CASTER'];
const layout = std140Layout([
    {name: 'u_shadow_matrix', type: 'mat4'},
    {name: 'u_shadow_intensity', type: 'float'},
    {name: 'u_ground_shadow_ratio', type: 'float'},
]);
const VIEWPORT: [number, number, number, number] = [0, 0, SHADOW_MAP_SIZE, SHADOW_MAP_SIZE];
const CLEAR_DEPTH = {depth: 1};
const CASTER_DEPTH_MODE = new DepthMode(0x0203 /* LEQUAL */, DepthMode.ReadWrite, [0, 1]);
const GROUND_DEPTH_MODE = new DepthMode(0x0201 /* LESS */, DepthMode.ReadOnly, [0, 1]);
/** `ZERO, SRC_COLOR`: multiplies the ground by the remaining light factor. */
const GROUND_SHADOW_COLOR_MODE = new ColorMode([0x0000, 0x0300], Color.transparent, [true, true, true, true]);
const NO_TRANSLATE: [number, number] = [0, 0];
const GROUND_UNIFORMS: UniformValues<ShadowGroundUniformsType> = {'u_shadow_map': SHADOW_MAP_TEXTURE_UNIT};
const quad = new Float64Array(16);

/** @internal The depth texture the light renders fill-extrusions into, and the matrices that project into it. */
export type ShadowMap = {
    texture: WebGLTexture;
    framebuffer: WebGLFramebuffer;
    uniformBuffer: UniformBuffer;
    /** The camera matrix and light the matrices below were computed for. */
    cameraMatrix: mat4;
    azimuth: number;
    polar: number;
    anchor: string;
    /** Projects x and y in world pixels, and z in meters, into the light's clip space. */
    lightMatrix: mat4;
    /** Project a quad spanning 0..1 that covers the shadow map on the ground onto the screen, and into the light's clip space. */
    ground: RendererProjectionData;
    groundShadowMatrix: Mat4f32;
    caster: RendererProjectionData;
    casterUniforms: UniformValues<FillExtrusionUniformsType>;
    /** Vertex array keys of the caster pass, apart from the receivers' so that neither rebinds the other's. */
    casterVaoKeys: Record<string, string>;
    /** Layer index after which to draw the ground shadow with depth testing, or -1 to draw it before 3D layers without. */
    groundShadowLayer: number;
};

/** Returns a shadow map, or null when the GPU cannot render into a depth texture. */
function createShadowMap({context, projectedCamera, data}: FrameRenderContext): ShadowMap | null {
    const gl = context.gl;
    context.activeTexture.set(gl.TEXTURE0 + SHADOW_MAP_TEXTURE_UNIT);
    const texture = context.createRenderTexture(gl.DEPTH_COMPONENT16, SHADOW_MAP_SIZE, SHADOW_MAP_SIZE, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    const framebuffer = gl.createFramebuffer();
    context.bindFramebuffer.set(framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, texture, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        gl.deleteFramebuffer(framebuffer);
        gl.deleteTexture(texture);
        return null;
    }
    const cameraMath = getCameraMath(projectedCamera);
    return {
        texture,
        framebuffer,
        uniformBuffer: new UniformBuffer(context, UBO_BINDINGS.ShadowUBO, layout),
        cameraMatrix: new Float64Array(16),
        azimuth: 0,
        polar: 0,
        anchor: '',
        lightMatrix: new Float64Array(16),
        ground: cameraMath.getProjectionData(projectedCamera, {overscaledTileID: null}),
        groundShadowMatrix: new Float32Array(16),
        caster: cameraMath.getProjectionData(projectedCamera, {overscaledTileID: null}),
        casterUniforms: fillExtrusionUniformValues(projectedCamera, data.light, false, NO_TRANSLATE),
        casterVaoKeys: {},
        groundShadowLayer: -1,
    };
}

export function destroyShadowMap(painter: Painter): void {
    if (!painter.shadowMap) return;
    painter.context.gl.deleteFramebuffer(painter.shadowMap.framebuffer);
    painter.context.gl.deleteTexture(painter.shadowMap.texture);
    painter.shadowMap.uniformBuffer.destroy();
    painter.shadowMap = null;
}

/**
 * Renders the visible fill-extrusions into the shadow map from the light and returns it, or null when nothing casts a shadow
 * or the map is not mercator without terrain. Slope-scaled depth bias: Microsoft, "Common Techniques to Improve Shadow Depth Maps".
 */
export function drawShadowMap(painter: Painter, style: Style, coordsBySource: Record<string, OverscaledTileID[]>, frameRenderContext: FrameRenderContext): ShadowMap | null {
    const {context, projectedCamera, data, terrain} = frameRenderContext;
    const light = data.light;
    const intensity = light?.['shadow-intensity'] ?? 0;
    if (!intensity) {
        destroyShadowMap(painter);
        return null;
    }
    if (!light.intensity || light.position[2] >= 90 || terrain || data.isRenderingGlobe ||
        data.projectionShaderVariant?.name !== MercatorShaderVariantKey || painter.shadowsUnsupported) {
        return null;
    }

    let shadowMap: ShadowMap | null = null;
    let lastFillExtrusionLayer = -1;
    let hasPatternedExtrusion = false;

    for (let i = 0; i < style._order.length; i++) {
        const layer = style._layers[style._order[i]];
        if (!isFillExtrusionStyleLayer(layer) || layer.isHidden(projectedCamera.zoom)) continue;
        lastFillExtrusionLayer = i;
        if (layer.paint.get('fill-extrusion-pattern').constantOr(1 as any)) hasPatternedExtrusion = true;
        const coords = coordsBySource[layer.source];
        if (!coords?.length || layer.paint.get('fill-extrusion-opacity').constantOr(1) === 0) continue;

        if (!shadowMap) {
            shadowMap = painter.shadowMap ??= createShadowMap(frameRenderContext);
            painter.shadowsUnsupported = !shadowMap;
            if (!shadowMap) return null;
            prepareShadowMap(shadowMap, frameRenderContext, intensity);
            context.gl.enable(context.gl.POLYGON_OFFSET_FILL);
            context.gl.polygonOffset(2, 4);
        }
        drawLayerCasters(shadowMap, style, layer, coords, frameRenderContext);
    }

    if (!shadowMap) return null;
    context.gl.disable(context.gl.POLYGON_OFFSET_FILL);
    shadowMap.groundShadowLayer = !hasPatternedExtrusion && !data.showOverdrawInspector ? lastFillExtrusionLayer : -1;
    return shadowMap;
}

function prepareShadowMap(shadowMap: ShadowMap, frameRenderContext: FrameRenderContext, intensity: number): void {
    const {context, data: {light}} = frameRenderContext;
    updateLightMatrix(shadowMap, frameRenderContext);
    const direct = light.intensity * Math.max(0, Math.cos(light.position[2] * DEG_TO_RAD));
    const ratio = direct / Math.max(1 - light.intensity + direct, 1e-4);
    const pending = shadowMap.uniformBuffer.pending;
    pending[layout.offsets.u_shadow_intensity] = intensity;
    pending[layout.offsets.u_ground_shadow_ratio] = ratio;
    context.bindFramebuffer.set(shadowMap.framebuffer);
    context.viewport.set(VIEWPORT);
    context.clear(CLEAR_DEPTH);
}

function drawLayerCasters(shadowMap: ShadowMap, style: Style, layer: FillExtrusionStyleLayer, coords: OverscaledTileID[], frameRenderContext: FrameRenderContext): void {
    const {context, projectedCamera} = frameRenderContext;
    const translate = layer.paint.get('fill-extrusion-translate');
    const translateAnchor = layer.paint.get('fill-extrusion-translate-anchor');
    const hasTranslate = translate[0] !== 0 || translate[1] !== 0;
    const vaoKey = shadowMap.casterVaoKeys[layer.id] ??= `${layer.id}/shadow`;

    for (const coord of coords) {
        const tile = style.tileManagers[layer.source].getTile(coord);
        const bucket = tile.getBucket(layer) as FillExtrusionBucket;
        if (!bucket) continue;
        const programConfiguration = bucket.programConfigurations.get(layer.id);
        setTileShadowMatrix(shadowMap.caster.mainMatrix, 0, shadowMap.lightMatrix, coord, projectedCamera.worldSize);
        shadowMap.casterUniforms.u_fill_translate = hasTranslate ? translatePosition(projectedCamera, tile, translate, translateAnchor) : NO_TRANSLATE;
        frameRenderContext.useProgram('fillExtrusion', programConfiguration, false, SHADOW_CASTER_DEFINES).draw(context, context.gl.TRIANGLES, CASTER_DEPTH_MODE, StencilMode.disabled,
            ColorMode.disabled, CullFaceMode.frontCCW, shadowMap.casterUniforms, null, shadowMap.caster, vaoKey,
            bucket.layoutVertexBuffer, bucket.indexBuffer, bucket.segments, layer.paint, projectedCamera.zoom, programConfiguration);
    }
}

/** Darkens the ground drawn so far where it lies in shadow, removing only the directional light's share. */
export function drawGroundShadow(painter: Painter, frameRenderContext: FrameRenderContext, depthTest: boolean = false): void {
    const {context, shadowMap} = frameRenderContext;
    shadowMap.uniformBuffer.pending.set(shadowMap.groundShadowMatrix, layout.offsets.u_shadow_matrix);
    bindShadowMap(frameRenderContext);
    let depthMode: Readonly<DepthMode> = DepthMode.disabled;
    if (depthTest) {
        GROUND_DEPTH_MODE.range = frameRenderContext.depthRangeFor3D;
        depthMode = GROUND_DEPTH_MODE;
    }
    frameRenderContext.useProgram('shadowGround', null, false, SHADOW_DEFINES).draw(context, context.gl.TRIANGLES, depthMode,
        StencilMode.disabled, GROUND_SHADOW_COLOR_MODE, CullFaceMode.disabled, GROUND_UNIFORMS, null, shadowMap.ground,
        'shadowGround', painter.viewportBuffer, painter.quadTriangleIndexBuffer, painter.viewportSegments);
}

/** Binds the shadow map for the tile a shadow receiver draws next. */
export function setShadowTile(frameRenderContext: FrameRenderContext, tileID: OverscaledTileID): void {
    const shadowMap = frameRenderContext.shadowMap;
    setTileShadowMatrix(shadowMap.uniformBuffer.pending, layout.offsets.u_shadow_matrix, shadowMap.lightMatrix, tileID, frameRenderContext.projectedCamera.worldSize);
    bindShadowMap(frameRenderContext);
}

function bindShadowMap({context, shadowMap}: FrameRenderContext): void {
    shadowMap.uniformBuffer.upload();
    context.activeTexture.set(context.gl.TEXTURE0 + SHADOW_MAP_TEXTURE_UNIT);
    context.gl.bindTexture(context.gl.TEXTURE_2D, shadowMap.texture);
}

/** Writes the light matrix multiplied by the matrix that places tile coordinates in world pixels. */
function setTileShadowMatrix(out: Float32Array, offset: number, lightMatrix: mat4, tileID: OverscaledTileID, worldSize: number): void {
    const {x, y, z} = tileID.canonical;
    const numTiles = Math.pow(2, z);
    const tileSize = worldSize / numTiles;
    const scale = tileSize / EXTENT;
    const tileX = (x + tileID.wrap * numTiles) * tileSize;
    const tileY = y * tileSize;
    for (let i = 0; i < 4; i++) {
        out[offset + i] = lightMatrix[i] * scale;
        out[offset + 4 + i] = lightMatrix[4 + i] * scale;
        out[offset + 8 + i] = lightMatrix[8 + i];
        out[offset + 12 + i] = lightMatrix[i] * tileX + lightMatrix[4 + i] * tileY + lightMatrix[12 + i];
    }
}

/**
 * Fits an orthographic light to a ground square aligned with its azimuth that moves ahead of the map center as the camera pitches,
 * snapped to shadow-map texel increments along both light axes so shadows do not shimmer while panning, unless neither changed.
 */
function updateLightMatrix(shadowMap: ShadowMap, {projectedCamera, data: {light}}: FrameRenderContext): void {
    const [, azimuth, polar] = light.position;
    const {pitchInRadians, bearingInRadians, cameraToCenterDistance, fovInRadians, modelViewProjectionMatrix} = projectedCamera;
    if (mat4.exactEquals(shadowMap.cameraMatrix, modelViewProjectionMatrix) &&
        azimuth === shadowMap.azimuth && polar === shadowMap.polar && light.anchor === shadowMap.anchor) return;

    mat4.copy(shadowMap.cameraMatrix, modelViewProjectionMatrix);
    shadowMap.azimuth = azimuth;
    shadowMap.polar = polar;
    shadowMap.anchor = light.anchor;

    const sinPitch = Math.sin(pitchInRadians);
    const radius = Math.hypot(projectedCamera.width, projectedCamera.height) / 2 * (1 + sinPitch);
    const nearDist = Math.max(0, cameraToCenterDistance * Math.cos(pitchInRadians) * Math.tan(pitchInRadians - fovInRadians / 2));
    const ahead = Math.min((cameraToCenterDistance + radius / 2) * sinPitch, nearDist + radius * 0.85);
    const rawCenterX = projectedCamera.cameraPosition[0] + Math.sin(bearingInRadians) * ahead;
    const rawCenterY = projectedCamera.cameraPosition[1] - Math.cos(bearingInRadians) * ahead;
    const theta = azimuth * DEG_TO_RAD + (light.anchor === 'viewport' ? bearingInRadians : 0);
    const phi = Math.min(polar, MAX_POLAR_ANGLE) * DEG_TO_RAD;
    const sinPhi = Math.sin(phi);
    const cosPhi = Math.cos(phi);
    const lightX = Math.sin(theta);
    const lightY = -Math.cos(theta);
    const metersToPixels = projectedCamera.pixelsPerMeter;
    const distance = radius * sinPhi + MAX_CASTER_HEIGHT * metersToPixels * cosPhi;
    const far = distance + radius * sinPhi;
    const k = 2 * sinPhi / far;
    const texelSize = 2 * radius / SHADOW_MAP_SIZE;
    const centerAcrossLight = Math.round((lightY * rawCenterX - lightX * rawCenterY) / texelSize) * texelSize;
    const centerAlongLight = Math.round((lightX * rawCenterX + lightY * rawCenterY) / texelSize) * texelSize;
    const centerX = centerAcrossLight * lightY + centerAlongLight * lightX;
    const centerY = -centerAcrossLight * lightX + centerAlongLight * lightY;

    const lightMatrix = mat4.set(shadowMap.lightMatrix,
        lightY / radius, lightX / radius, -k * lightX, 0,
        -lightX / radius, lightY / radius, -k * lightY, 0,
        0, -Math.tan(phi) * metersToPixels / radius, -2 * cosPhi * metersToPixels / far, 0,
        -centerAcrossLight / radius, -centerAlongLight / radius, k * centerAlongLight + 2 * distance / far - 1, 1);
    mat4.set(quad,
        2 * radius * lightY, -2 * radius * lightX, 0, 0,
        2 * radius * lightX, 2 * radius * lightY, 0, 0,
        0, 0, 1, 0,
        centerX - radius * (lightX + lightY), centerY + radius * (lightX - lightY), 0, 1);
    mat4.multiply(shadowMap.ground.mainMatrix, modelViewProjectionMatrix, quad);
    mat4.multiply(shadowMap.groundShadowMatrix, lightMatrix, quad);
}
