import {Texture} from '../texture.ts';
import {Color} from '@maplibre/maplibre-gl-style-spec';
import {DepthMode} from '../depth_mode.ts';
import {StencilMode} from '../stencil_mode.ts';
import {ColorMode} from '../color_mode.ts';
import {CullFaceMode} from '../cull_face_mode.ts';
import {
    heatmapPointUniformValues,
    heatmapTextureUniformValues,
    heatmapLineUniformValues,
    heatmapFillUniformValues,
    heatmapBlurUniformValues
} from '../program/heatmap_program.ts';
import {HEATMAP_FULL_RENDER_FBO_KEY} from '../../style/style_layer/heatmap_style_layer.ts';
import {getCameraMath} from '../../camera/camera_math_factory.ts';
import {pixelsToTileUnits} from '../../source/pixels_to_tile_units.ts';
import {clamp} from '../../util/util.ts';

import type {Texture} from '../texture.ts';
import type {FrameRenderContext} from '../../render/frame_render_context.ts';
import type {Context} from '../context.ts';
import type {Framebuffer} from '../framebuffer.ts';
import type {Tile} from '../../tile/tile.ts';
import type {Painter} from '../../render/painter.ts';
import type {TileManager} from '../../tile/tile_manager.ts';
import type {HeatmapStyleLayer} from '../../style/style_layer/heatmap_style_layer.ts';
import type {HeatmapBucket} from '../../data/bucket/heatmap_bucket.ts';
import type {OverscaledTileID} from '../../tile/tile_id.ts';

/** How many times smaller than the screen the density texture is with `heatmap-geometry-mode: point`. */
const POINT_DENSITY_SCALE = 4;

/**
 * How many times smaller than the screen the density texture is with `heatmap-geometry-mode: line`
 * or `polygon`: finer than with `point`, so that lines and polygon edges stay sharp when the radius
 * is small.
 */
const LINE_DENSITY_SCALE = 2;

/**
 * The spread of the polygon blur in texels of its own textures. Their size is chosen from the
 * radius so that the blur always spans about this many texels, which keeps its cost the same at
 * every radius; the coverage is smooth enough at that point for a coarser texture to lose nothing.
 */
const POLYGON_BLUR_TEXELS = 3;

/** The coarsest the polygon textures get, as a fraction of the screen, unless the blur needs coarser. */
const MAX_POLYGON_SCALE = 16;

/**
 * The widest spread, in texels, that the blur shader reaches 3σ for: it samples at most 32 texels
 * to each side. Past this the polygon textures get coarser rather than the blur getting cut short.
 */
const MAX_POLYGON_BLUR_TEXELS = 10;

/**
 * How many polygon blur levels there are to each doubling of the radius. A radius between two
 * levels is drawn as a mix of the blurs at both, which is close to a blur at the radius itself
 * when the levels are this close together.
 */
const LEVELS_PER_DOUBLING = 2;

/** The start of the keys in `heatmapFbos` of the polygon coverage and blur textures. */
const POLYGON_FBO_PREFIX = 'polygon-';

/** One of the blurs that a layer's polygons are drawn with. */
type PolygonBlur = {
    /** The radius, in pixels, as a level: `LEVELS_PER_DOUBLING` levels to each doubling, from 0 at 1 px. */
    level: number;
    /** The radius, in pixels, that the blur spreads polygon edges over. */
    radius: number;
};

export function drawHeatmap(painter: Painter, tileManager: TileManager, layer: HeatmapStyleLayer, tileIDs: OverscaledTileID[], frameRenderContext: FrameRenderContext): void {
    if (layer.paint.get('heatmap-opacity') === 0) {
        return;
    }
    const context = frameRenderContext.context;

    if (!layer.isFillingPolygons()) releasePolygonFramebuffers(layer);

    if (frameRenderContext.terrain && !layer.isSpreadingLines()) {
        for (const coord of tileIDs) {
            const tile = tileManager.getTile(coord);
            // Skip tiles that have uncovered parents to avoid flickering; we don't need
            // to use complex tile masking here because the change between zoom levels is subtle,
            // so it's fine to simply render the parent until all its 4 children are loaded
            if (tileManager.hasRenderableParent(coord)) continue;
            if (frameRenderContext.currentPass === 'offscreen') {
                prepareHeatmapTerrain(tile, layer, coord, frameRenderContext);
            } else if (frameRenderContext.currentPass === 'translucent') {
                renderHeatmapTerrain(painter, layer, coord, frameRenderContext);
            }
        }
        context.viewport.set([0, 0, painter.width, painter.height]);
    } else {
        if (frameRenderContext.currentPass === 'offscreen') {
            prepareHeatmapFlat(painter, tileManager, layer, tileIDs, frameRenderContext);
        } else if (frameRenderContext.currentPass === 'translucent') {
            renderHeatmapFlat(painter, layer, frameRenderContext);
        }

    }
}

/** Additive blending, which is what turns overlapping kernels into a density. */
function additiveColorMode(context: Context): ColorMode {
    const gl = context.gl;
    return new ColorMode([gl.ONE, gl.ONE], Color.transparent, [true, true, true, true]);
}

/**
 * Returns the tiles to draw and their buckets, leaving out tiles that have a renderable parent:
 * the parent is drawn until all its children are loaded, so nothing is counted twice.
 */
function bucketsToDraw(tileManager: TileManager, layer: HeatmapStyleLayer, coords: OverscaledTileID[]): Array<{coord: OverscaledTileID; tile: Tile; bucket: HeatmapBucket}> {
    const result = [];
    for (const coord of coords) {
        if (tileManager.hasRenderableParent(coord)) continue;
        const tile = tileManager.getTile(coord);
        const bucket = tile.getBucket(layer) as HeatmapBucket;
        if (bucket) result.push({coord, tile, bucket});
    }
    return result;
}

function prepareHeatmapFlat(painter: Painter, tileManager: TileManager, layer: HeatmapStyleLayer, coords: OverscaledTileID[], frameRenderContext: FrameRenderContext) {
    const context = frameRenderContext.context;

    if (layer.isSpreadingLines()) {
        prepareLinesAndPolygonsFlat(painter, tileManager, layer, coords, frameRenderContext);
        context.viewport.set([0, 0, painter.width, painter.height]);
        return;
    }

    bindFramebuffer(context, painter, layer);
    context.clear({color: Color.transparent});
    drawPointKernelsFlat(tileManager, layer, coords, frameRenderContext);

    context.viewport.set([0, 0, painter.width, painter.height]);
}

/** Draws each point (or each vertex, with `heatmap-geometry-mode: point`) as a kernel into the bound density texture. */
function drawPointKernelsFlat(tileManager: TileManager, layer: HeatmapStyleLayer, coords: OverscaledTileID[], frameRenderContext: FrameRenderContext) {
    const context = frameRenderContext.context;
    const gl = context.gl;
    const projectedCamera = frameRenderContext.projectedCamera;

    // Allow kernels to be drawn across boundaries, so that
    // large kernels are not clipped to tiles
    const stencilMode = StencilMode.disabled;
    const colorMode = additiveColorMode(context);

    for (const coord of coords) {

        // Skip tiles that have uncovered parents to avoid flickering; we don't need
        // to use complex tile masking here because the change between zoom levels is subtle,
        // so it's fine to simply render the parent until all its 4 children are loaded
        if (tileManager.hasRenderableParent(coord)) continue;

        const tile = tileManager.getTile(coord);
        const bucket: HeatmapBucket = (tile.getBucket(layer) as any);
        if (!bucket) continue;

        const programConfiguration = bucket.programConfigurations.get(layer.id);
        const program = frameRenderContext.useProgram('heatmapPoint', programConfiguration);

        const projectionData = frameRenderContext.getProjectionDataForTile(coord, {applyTerrainMatrix: false});

        const radiusCorrectionFactor = getCameraMath(projectedCamera).getCircleRadiusCorrection(projectedCamera);

        program.draw(context, gl.TRIANGLES, DepthMode.disabled, stencilMode, colorMode, CullFaceMode.backCCW,
            heatmapPointUniformValues(tile, projectedCamera.zoom, layer.paint.get('heatmap-intensity'), radiusCorrectionFactor),
            frameRenderContext.getTerrainDataForTile(coord), projectionData,
            layer.id, bucket.layoutVertexBuffer, bucket.indexBuffer,
            bucket.segments, layer.paint, projectedCamera.zoom,
            programConfiguration);
    }
}

/**
 * Builds the density texture of a layer with `heatmap-geometry-mode: line` or `polygon`: polygons
 * first, because their blur passes use framebuffers of their own and end by adding into the density
 * texture, then lines (and, with `line`, polygon outlines) and points straight into it.
 *
 * The texture is an image of the screen, with or without terrain: every vertex is projected at its
 * elevation, so lines and polygons that cross tiles land where the terrain puts them.
 */
function prepareLinesAndPolygonsFlat(painter: Painter, tileManager: TileManager, layer: HeatmapStyleLayer, coords: OverscaledTileID[], frameRenderContext: FrameRenderContext) {
    const context = frameRenderContext.context;
    const width = Math.ceil(painter.width / LINE_DENSITY_SCALE);
    const height = Math.ceil(painter.height / LINE_DENSITY_SCALE);
    const density = layerFramebuffer(context, layer, HEATMAP_FULL_RENDER_FBO_KEY, width, height);
    useFramebuffer(context, density);
    context.clear({color: Color.transparent});

    const buckets = bucketsToDraw(tileManager, layer, coords);
    drawPolygonDensityFlat(painter, layer, buckets, density, frameRenderContext);

    useFramebuffer(context, density);
    drawLineKernels(layer, buckets, frameRenderContext);
    drawPointKernelsFlat(tileManager, layer, coords, frameRenderContext);
}

/**
 * Returns the blurs that polygons are drawn with.
 *
 * A radius that does not depend on feature properties is a single blur at exactly that radius.
 * One that does is spread over a ladder of fixed radii, `LEVELS_PER_DOUBLING` to each doubling from
 * 1 px, running from the level at or below the smallest radius of the polygons in `buckets` to the
 * level at or above the largest. Each polygon is drawn into the two levels around its own radius,
 * so how it looks depends on its radius alone, and not on which other polygons are loaded.
 */
function polygonBlurs(layer: HeatmapStyleLayer, buckets: ReturnType<typeof bucketsToDraw>): PolygonBlur[] {
    const radius = layer.paint.get('heatmap-radius');
    if (radius.value.kind === 'constant') {
        return [{level: radiusLevel(radius.value.value), radius: radius.value.value}];
    }

    let smallest = Infinity;
    let largest = 0;
    for (const {bucket} of buckets) {
        const programConfiguration = bucket.fills.programConfigurations.get(layer.id);
        smallest = Math.min(smallest, programConfiguration.getMinValue('heatmap-radius'));
        largest = Math.max(largest, programConfiguration.getMaxValue('heatmap-radius'));
    }
    if (smallest > largest) return [];

    const blurs = [];
    for (let level = Math.floor(radiusLevel(smallest)); level <= Math.ceil(radiusLevel(largest)); level++) {
        blurs.push({level, radius: 2 ** (level / LEVELS_PER_DOUBLING)});
    }
    return blurs;
}

/** Returns a radius in pixels as a level of the polygon blur; radii under 1 px count as 1 px. */
function radiusLevel(radius: number): number {
    return LEVELS_PER_DOUBLING * Math.log2(Math.max(radius, 1));
}

/**
 * Draws the polygons of `buckets` into `target`, through one blur for each of `polygonBlurs`, and
 * frees the textures of any blur the frame did not use.
 */
function drawPolygonDensityFlat(painter: Painter, layer: HeatmapStyleLayer, buckets: ReturnType<typeof bucketsToDraw>, target: Framebuffer, frameRenderContext: FrameRenderContext) {
    const withPolygons = buckets.filter(({bucket}) => bucket.fills.segments.get().length > 0);
    const usedFramebuffers = new Set<string>();
    if (withPolygons.length) {
        for (const blur of polygonBlurs(layer, withPolygons)) {
            drawPolygonBlur(painter, layer, withPolygons, blur, target, usedFramebuffers, frameRenderContext);
        }
    }
    releasePolygonFramebuffers(layer, usedFramebuffers);
}

/**
 * Draws each polygon's share of `blur` as coverage into a texture sized from the blur, then blurs
 * it in two passes, the second adding the result into `target`. Each tile holds only its own part
 * of a polygon, so no part is drawn twice. The keys of the textures it draws with are added to
 * `usedFramebuffers`.
 *
 * The blur's spread is a third of its radius, as for the point kernel, and the same everywhere on
 * the screen, whereas a line or point kernel is sized in tile units and shrinks with distance, so
 * under pitch or on the globe a polygon's edge fades over more of the map towards the horizon than
 * a line of the same radius does.
 */
function drawPolygonBlur(painter: Painter, layer: HeatmapStyleLayer, buckets: ReturnType<typeof bucketsToDraw>, blur: PolygonBlur, target: Framebuffer, usedFramebuffers: Set<string>, frameRenderContext: FrameRenderContext) {
    const context = frameRenderContext.context;
    const gl = context.gl;
    const sigma = blur.radius / 3 * frameRenderContext.data.pixelRatio;
    const scale = polygonTextureScale(sigma);
    const width = Math.ceil(painter.width / scale);
    const height = Math.ceil(painter.height / scale);
    const coverageKey = `${POLYGON_FBO_PREFIX}coverage-${scale}`;
    const blurKey = `${POLYGON_FBO_PREFIX}blur-${scale}`;
    usedFramebuffers.add(coverageKey);
    usedFramebuffers.add(blurKey);

    const coverage = layerFramebuffer(context, layer, coverageKey, width, height);
    useFramebuffer(context, coverage);
    context.clear({color: Color.transparent});

    const zoom = frameRenderContext.projectedCamera.zoom;
    const uniformValues = heatmapFillUniformValues(layer.paint.get('heatmap-intensity'), blur.level, LEVELS_PER_DOUBLING);
    const colorMode = additiveColorMode(context);
    for (const {coord, bucket} of buckets) {
        const programConfiguration = bucket.fills.programConfigurations.get(layer.id);
        frameRenderContext.useProgram('heatmapFill', programConfiguration).draw(context, gl.TRIANGLES,
            DepthMode.disabled, StencilMode.disabled, colorMode, CullFaceMode.disabled,
            uniformValues, frameRenderContext.getTerrainDataForTile(coord), frameRenderContext.getProjectionDataForTile(coord, {applyTerrainMatrix: false}),
            layer.id, bucket.fills.layoutVertexBuffer, bucket.fills.indexBuffer, bucket.fills.segments,
            layer.paint, zoom, programConfiguration);
    }

    const blurred = layerFramebuffer(context, layer, blurKey, width, height);
    blurPolygonCoverage(painter, layer, coverage, blurred, target, sigma / scale, frameRenderContext);
}

/**
 * Returns how many times smaller than the screen the polygon textures are for a blur of `sigma`
 * screen pixels: about `POLYGON_BLUR_TEXELS` texels per σ, and never so fine that the blur shader
 * falls short of 3σ.
 */
function polygonTextureScale(sigma: number): number {
    const scale = clamp(Math.round(sigma / POLYGON_BLUR_TEXELS), LINE_DENSITY_SCALE, MAX_POLYGON_SCALE);
    return Math.max(scale, Math.ceil(sigma / MAX_POLYGON_BLUR_TEXELS));
}

/** Frees the polygon coverage and blur textures, except those whose keys are in `keep`. */
function releasePolygonFramebuffers(layer: HeatmapStyleLayer, keep: ReadonlySet<string> = new Set()) {
    for (const [key, fbo] of layer.heatmapFbos) {
        if (!key.startsWith(POLYGON_FBO_PREFIX) || keep.has(key)) continue;
        fbo.destroy();
        layer.heatmapFbos.delete(key);
    }
}

/**
 * Blurs `coverage` in place, horizontally into `scratch` and vertically back, then adds it into
 * `target` with one filtered sample per pixel. `sigma` is in texels of `coverage`. Both blur passes
 * run at the coverage texture's size, which coarsens as the radius grows, so a large radius blurs
 * fewer texels than a small one.
 */
function blurPolygonCoverage(painter: Painter, layer: HeatmapStyleLayer, coverage: Framebuffer, scratch: Framebuffer, target: Framebuffer, sigma: number, frameRenderContext: FrameRenderContext) {
    const context = frameRenderContext.context;
    const gl = context.gl;
    const program = frameRenderContext.useProgram('heatmapBlur');
    const zoom = frameRenderContext.projectedCamera.zoom;

    const pass = (source: Framebuffer, destination: Framebuffer, step: [number, number], passSigma: number, colorMode: Readonly<ColorMode>) => {
        useFramebuffer(context, destination);
        context.activeTexture.set(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, source.colorAttachment.get());
        program.draw(context, gl.TRIANGLES, DepthMode.disabled, StencilMode.disabled, colorMode, CullFaceMode.disabled,
            heatmapBlurUniformValues(0, step, passSigma), null, null,
            layer.id, painter.viewportBuffer, painter.quadTriangleIndexBuffer, painter.viewportSegments, layer.paint, zoom);
    };

    pass(coverage, scratch, [1 / coverage.width, 0], sigma, ColorMode.unblended);
    pass(scratch, coverage, [0, 1 / scratch.height], sigma, ColorMode.unblended);
    pass(coverage, target, [0, 0], 0, additiveColorMode(context));
}

/**
 * Draws each line segment's kernel into the bound density texture. On the globe the shader scales
 * each segment by its own latitude, so the scale passed here carries only the camera's part.
 */
function drawLineKernels(layer: HeatmapStyleLayer, buckets: ReturnType<typeof bucketsToDraw>, frameRenderContext: FrameRenderContext) {
    const context = frameRenderContext.context;
    const gl = context.gl;
    const projectedCamera = frameRenderContext.projectedCamera;
    const pixelScale = getCameraMath(projectedCamera).getPixelScale(projectedCamera);
    const intensity = layer.paint.get('heatmap-intensity');
    const colorMode = additiveColorMode(context);

    for (const {coord, tile, bucket} of buckets) {
        if (!bucket.lines.segments.get().length) continue;

        const programConfiguration = bucket.lines.programConfigurations.get(layer.id);
        const program = frameRenderContext.useProgram('heatmapLine', programConfiguration);
        const projectionData = frameRenderContext.getProjectionDataForTile(coord, {applyTerrainMatrix: false});
        const extrudeScale = pixelsToTileUnits(tile, 1, projectedCamera.zoom) / pixelScale;

        program.draw(context, gl.TRIANGLES, DepthMode.disabled, StencilMode.disabled, colorMode, CullFaceMode.disabled,
            heatmapLineUniformValues(extrudeScale, intensity),
            frameRenderContext.getTerrainDataForTile(coord), projectionData,
            layer.id, bucket.lines.layoutVertexBuffer, bucket.lines.indexBuffer, bucket.lines.segments,
            layer.paint, projectedCamera.zoom, programConfiguration);
    }
}

function renderHeatmapFlat(painter: Painter, layer: HeatmapStyleLayer, frameRenderContext: FrameRenderContext) {
    const context = frameRenderContext.context;
    const gl = context.gl;

    context.setColorMode(frameRenderContext.colorModeForRenderPass());

    // Here we bind two different textures from which we'll sample in drawing
    // heatmaps: the kernel texture, prepared in the offscreen pass, and a
    // color ramp texture.
    const fbo = layer.heatmapFbos.get(HEATMAP_FULL_RENDER_FBO_KEY);
    if (!fbo) return;
    context.activeTexture.set(gl.TEXTURE0);
    fbo.bindColorTexture();

    context.activeTexture.set(gl.TEXTURE1);
    const colorRampTexture = getColorRampTexture(context, layer);
    colorRampTexture.bind('linear', 'clamp-to-edge');

    frameRenderContext.useProgram('heatmapTexture').draw(context, gl.TRIANGLES,
        DepthMode.disabled, StencilMode.disabled, frameRenderContext.colorModeForRenderPass(), CullFaceMode.disabled,
        heatmapTextureUniformValues(painter, layer, 0, 1), null, null,
        layer.id, painter.viewportBuffer, painter.quadTriangleIndexBuffer,
        painter.viewportSegments, layer.paint, frameRenderContext.projectedCamera.zoom);
}

function prepareHeatmapTerrain(tile: Tile, layer: HeatmapStyleLayer, coord: OverscaledTileID, frameRenderContext: FrameRenderContext) {
    const context = frameRenderContext.context;
    const gl = context.gl;

    const stencilMode = StencilMode.disabled;
    // Turn on additive blending for kernels, which is a key aspect of kernel density estimation formula
    const colorMode = new ColorMode([gl.ONE, gl.ONE], Color.transparent, [true, true, true, true]);

    const bucket: HeatmapBucket = (tile.getBucket(layer) as any);
    if (!bucket) return;

    const tileKey = coord.key;
    let fbo = layer.heatmapFbos.get(tileKey);
    if (!fbo) {
        fbo = createHeatmapFbo(context, tile.tileSize, tile.tileSize);
        layer.heatmapFbos.set(tileKey, fbo);
    }

    context.bindFramebuffer.set(fbo.framebuffer);
    context.viewport.set([0, 0, tile.tileSize, tile.tileSize]);

    context.clear({color: Color.transparent});

    const programConfiguration = bucket.programConfigurations.get(layer.id);
    const program = frameRenderContext.useProgram('heatmapPoint', programConfiguration, !frameRenderContext.data.isRenderingGlobe);

    const projectionData = frameRenderContext.getProjectionDataForTile(tile.tileID);

    const terrainData = frameRenderContext.getTerrainDataForTile(coord);
    program.draw(context, gl.TRIANGLES, DepthMode.disabled, stencilMode, colorMode, CullFaceMode.disabled,
        heatmapPointUniformValues(tile, frameRenderContext.projectedCamera.zoom, layer.paint.get('heatmap-intensity'), 1.0), terrainData, projectionData,
        layer.id, bucket.layoutVertexBuffer, bucket.indexBuffer,
        bucket.segments, layer.paint, frameRenderContext.projectedCamera.zoom,
        programConfiguration);
}

function renderHeatmapTerrain(painter: Painter, layer: HeatmapStyleLayer, coord: OverscaledTileID, frameRenderContext: FrameRenderContext) {
    const context = frameRenderContext.context;
    const gl = context.gl;
    const projectedCamera = frameRenderContext.projectedCamera;

    context.setColorMode(frameRenderContext.colorModeForRenderPass());

    const colorRampTexture = getColorRampTexture(context, layer);

    // Here we bind two different textures from which we'll sample in drawing
    // heatmaps: the kernel texture, prepared in the offscreen pass, and a
    // color ramp texture.
    const tileKey = coord.key;
    const fbo = layer.heatmapFbos.get(tileKey);
    if (!fbo) return;

    context.activeTexture.set(gl.TEXTURE0);
    fbo.bindColorTexture();

    context.activeTexture.set(gl.TEXTURE1);
    colorRampTexture.bind('linear', 'clamp-to-edge');

    const projectionData = frameRenderContext.getProjectionDataForTile(coord, {applyTerrainMatrix: frameRenderContext.data.isRenderingGlobe});

    frameRenderContext.useProgram('heatmapTexture').draw(context, gl.TRIANGLES,
        DepthMode.disabled, StencilMode.disabled, frameRenderContext.colorModeForRenderPass(), CullFaceMode.disabled,
        heatmapTextureUniformValues(painter, layer, 0, 1), null, projectionData,
        layer.id, painter.rasterBoundsBuffer, painter.quadTriangleIndexBuffer,
        painter.rasterBoundsSegments, layer.paint, projectedCamera.zoom);

    // destroy the FBO after rendering
    fbo.destroy();
    layer.heatmapFbos.delete(tileKey);
}

function bindFramebuffer(context: Context, painter: Painter, layer: HeatmapStyleLayer) {
    const gl = context.gl;
    context.activeTexture.set(gl.TEXTURE1);

    // Use a 4x downscaled screen texture for better performance
    const width = painter.width / POINT_DENSITY_SCALE;
    const height = painter.height / POINT_DENSITY_SCALE;
    context.viewport.set([0, 0, width, height]);

    let fbo = layer.heatmapFbos.get(HEATMAP_FULL_RENDER_FBO_KEY);

    if (fbo && (fbo.width !== width || fbo.height !== height)) {
        fbo.destroy();
        fbo = undefined;
    }

    if (!fbo) {
        fbo = createHeatmapFbo(context, width, height);
        layer.heatmapFbos.set(HEATMAP_FULL_RENDER_FBO_KEY, fbo);
    } else {
        fbo.bindColorTexture();
        context.bindFramebuffer.set(fbo.framebuffer);
    }
}

/** Returns the layer's framebuffer under `key`, creating it, or replacing one of another size. */
function layerFramebuffer(context: Context, layer: HeatmapStyleLayer, key: string, width: number, height: number): Framebuffer {
    let fbo = layer.heatmapFbos.get(key);
    if (fbo?.width === width && fbo.height === height) return fbo;

    fbo?.destroy();
    fbo = createHeatmapFbo(context, width, height);
    layer.heatmapFbos.set(key, fbo);
    return fbo;
}

function useFramebuffer(context: Context, fbo: Framebuffer) {
    context.bindFramebuffer.set(fbo.framebuffer);
    context.viewport.set([0, 0, fbo.width, fbo.height]);
}

function createHeatmapFbo(context: Context, width: number, height: number): Framebuffer {
    const fbo = context.createFramebuffer(width, height, false, false);
    fbo.createColorAttachment('rgba16float', 'linear');
    return fbo;
}

function getColorRampTexture(context: Context, layer: HeatmapStyleLayer): Texture {
    layer.colorRampTexture ||= context.createTexture(layer.colorRamp, 'rgba');
    return layer.colorRampTexture;
}
