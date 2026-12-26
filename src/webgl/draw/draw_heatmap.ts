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
    heatmapBlurUniformValues,
    heatmapAreaUniformValues,
    heatmapScaleUniformValues
} from '../program/heatmap_program.ts';
import {HEATMAP_FULL_RENDER_FBO_KEY} from '../../style/style_layer/heatmap_style_layer.ts';
import {getCameraMath} from '../../camera/camera_math_factory.ts';
import {pixelsToTileUnits} from '../../source/pixels_to_tile_units.ts';
import {clamp} from '../../util/util.ts';
import {RADIUS_LEVELS_PER_DOUBLING} from '../../data/bucket/heatmap_bucket.ts';
import {coveringTiles} from '../../geo/projection/covering_tiles.ts';
import {EXTENT} from '../../data/extent.ts';
import {Mesh} from '../../render/mesh.ts';
import {PosArray, TriangleIndexArray} from '../../data/array_types.g.ts';
import {SegmentVector} from '../../data/segment.ts';
import posAttributes from '../../data/pos_attributes.ts';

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
import type {ProjectedCamera} from '../../camera/projected_camera.ts';
import type {RenderTextureFormat} from '../../render/texture_settings.ts';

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
 * every radius.
 */
const POLYGON_BLUR_TEXELS = 3;

/** The coarsest the polygon textures get, as a fraction of the screen, unless the blur needs coarser. */
const MAX_POLYGON_SCALE = 16;

/**
 * The most texels, across and down, of the texture polygons are drawn into that one texel of the
 * texture they are blurred in spans. Polygons are drawn at `LINE_DENSITY_SCALE`, or as much finer
 * than the blur's texture as this allows, and averaged down to it, so that a polygon narrower than
 * a texel of the blur's texture adds the part of the texel it covers. Drawn into that texture
 * itself, it would add all of a texel or none, depending on where the texels fall, and as they are
 * fixed to the screen, its heat would change from frame to frame as the map moved.
 */
const MAX_POLYGON_AREA_RATIO = 8;

/**
 * The widest spread, in texels, that the blur shader reaches 3σ for: it samples at most
 * `MAX_POLYGON_BLUR_REACH` texels to each side. Past this the polygon textures get coarser rather than the blur getting cut short.
 */
const MAX_POLYGON_BLUR_TEXELS = 10;

/** The most texels to each side that the blur shader samples. */
const MAX_POLYGON_BLUR_REACH = 32;

/**
 * The margin that the polygon textures have around the screen is a multiple of this many texels, so
 * that blurs of nearby radii share textures, and a changing pitch seldom calls for new ones.
 */
const POLYGON_MARGIN_STEP = 8;

/**
 * The most samples to each texel that polygons are drawn with, so that one narrower than a texel
 * adds about the part of it that it covers.
 */
const POLYGON_SAMPLES = 4;

/**
 * The most blurs a layer's polygons are drawn with in a frame. Each one draws every polygon again
 * and blurs the whole screen, so when the polygons use more levels than this at
 * `RADIUS_LEVELS_PER_DOUBLING`, they are drawn at levels spaced further apart instead. Each blur
 * whose textures are a different size keeps a coverage and a blur texture of its own between
 * frames, as well as the finer texture its polygons are drawn into, which blurs of nearby sizes
 * share, so a layer holds at most this many pairs of them and as many finer textures.
 */
const MAX_POLYGON_BLURS = 8;

/** The start of the keys in `heatmapFbos` of the polygon coverage and blur textures. */
const POLYGON_FBO_PREFIX = 'polygon-';

/** The key in `heatmapFbos` of the texture of the ground scale that the polygon blur follows. */
const GROUND_SCALE_FBO_KEY = `${POLYGON_FBO_PREFIX}ground-scale`;

/**
 * How many times smaller than the screen the ground scale texture is. The scale changes slowly
 * across the screen, and the blur reads it with linear filtering.
 */
const GROUND_SCALE_TEXTURE_SCALE = 4;

/**
 * The most screen pixels that a pixel of ground is taken to span when the polygon textures are
 * sized, which keeps a camera at a pitch near the horizon from making them as coarse as the screen.
 */
const MAX_GROUND_SCALE = 8;

/**
 * For each context, the quads that carry the ground of the top and bottom rows of Mercator tiles on
 * past the north and south edges of the world, where there are no tiles, so that the ground scale
 * reaches as far as the blur of a polygon on an edge does. Each spans the part of the 16-bit range
 * of tile coordinates that lies past its edge, about four tiles, up to the two coordinates that mark
 * a vertex at a pole, -32768 and 32767.
 */
const pastWorldEdgeMeshes = new WeakMap<Context, {north: Mesh; south: Mesh}>();

/** One of the blurs that a layer's polygons are drawn with. */
type PolygonBlur = {
    /** The radius, in pixels, as a level of its `PolygonBlurLadder`: 0 at 1 px. */
    level: number;
    /** The radius, in pixels, that the blur spreads polygon edges over. */
    radius: number;
};

/**
 * The size of a texture that polygons are drawn into or blurred in, which holds the screen in its
 * middle and around it a margin as wide as the blur reaches, so that what lies just past an edge of
 * the screen spreads onto it.
 */
type PolygonTextureSize = {
    /** The width in texels, with the margins. */
    width: number;
    /** The height in texels, with the margins. */
    height: number;
    /** The part of the width and height that the screen takes up. */
    screenShare: [number, number];
};

/** The blurs that a layer's polygons are drawn with in a frame. */
type PolygonBlurLadder = {
    /** How many levels there are to each doubling of the radius. */
    levelsPerDoubling: number;
    /** One blur for each level, from the smallest radius to the largest. */
    blurs: PolygonBlur[];
};

export function drawHeatmap(painter: Painter, tileManager: TileManager, layer: HeatmapStyleLayer, tileIDs: OverscaledTileID[], frameRenderContext: FrameRenderContext): void {
    if (layer.paint.get('heatmap-opacity') === 0) {
        return;
    }
    const context = frameRenderContext.context;

    if (!layer.isFillingPolygons()) releasePolygonFramebuffers(layer);

    if (frameRenderContext.isTerrainDrawn && !layer.isSpreadingLines()) {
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
        const bucket = tile.getBucket(layer) as HeatmapBucket;
        if (!bucket?.points.segments.get().length) continue;

        const programConfiguration = bucket.points.programConfigurations.get(layer.id);
        const program = frameRenderContext.useProgram('heatmapPoint', programConfiguration);

        const projectionData = frameRenderContext.getProjectionDataForTile(coord, {applyTerrainMatrix: false});

        const radiusCorrectionFactor = getCameraMath(projectedCamera).getCircleRadiusCorrection(projectedCamera);

        program.draw(context, gl.TRIANGLES, DepthMode.disabled, stencilMode, colorMode, CullFaceMode.backCCW,
            heatmapPointUniformValues(tile, projectedCamera.zoom, layer.paint.get('heatmap-intensity'), radiusCorrectionFactor),
            frameRenderContext.getTerrainDataForTile(coord), projectionData,
            layer.id, bucket.points.layoutVertexBuffer, bucket.points.indexBuffer,
            bucket.points.segments, layer.paint, projectedCamera.zoom,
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
 * A radius that does not depend on feature properties is a single blur at exactly that radius, as
 * is one that does when every polygon in `buckets` has the same radius. Otherwise the polygons are
 * drawn at a ladder of fixed radii, `RADIUS_LEVELS_PER_DOUBLING` to each doubling from 1 px, and each
 * polygon into the two levels around its own radius, so how it looks depends on its radius alone,
 * and not on which other polygons are loaded. Only the levels some polygon is drawn into are
 * blurred, and if there are more of those than `MAX_POLYGON_BLURS`, the ladder is spaced further
 * apart, so that the smallest radius to the largest spans no more than that many levels.
 *
 * A radius that depends on feature properties is held between 1 px and the longer side of the
 * screen, `screenSize` pixels, which keeps an infinite radius from calling for infinitely many
 * levels, and a polygon with a radius outside them is blurred as though its radius were the nearer
 * of the two. A constant radius is held only at 1 px or more.
 */
function polygonBlurs(layer: HeatmapStyleLayer, buckets: ReturnType<typeof bucketsToDraw>, screenSize: number): PolygonBlurLadder {
    const radius = layer.paint.get('heatmap-radius');
    if (radius.value.kind === 'constant') return exactPolygonBlur(Math.max(radius.value.value, 1));

    let smallest = Infinity;
    let largest = -Infinity;
    let levels = 0;
    for (const {bucket} of buckets) {
        const recorded = bucket.polygonRadii[layer.id];
        smallest = Math.min(smallest, recorded.min);
        largest = Math.max(largest, recorded.max);
        levels |= recorded.levels;
    }
    if (!(smallest <= largest)) return {levelsPerDoubling: RADIUS_LEVELS_PER_DOUBLING, blurs: []};

    smallest = clamp(smallest, 1, screenSize);
    largest = clamp(largest, 1, screenSize);
    if (smallest === largest) return exactPolygonBlur(smallest);

    const fineFirst = Math.floor(RADIUS_LEVELS_PER_DOUBLING * Math.log2(smallest));
    const fineLast = Math.ceil(RADIUS_LEVELS_PER_DOUBLING * Math.log2(largest));
    const fine = polygonBlurLadder(levels, RADIUS_LEVELS_PER_DOUBLING, fineFirst, fineLast);
    if (fine.blurs.length <= MAX_POLYGON_BLURS) return fine;

    const levelsPerDoubling = (MAX_POLYGON_BLURS - 2) / Math.log2(largest / smallest);
    const first = Math.floor(levelsPerDoubling * Math.log2(smallest));
    const last = Math.min(Math.ceil(levelsPerDoubling * Math.log2(largest)), first + MAX_POLYGON_BLURS - 1);
    return polygonBlurLadder(levels, levelsPerDoubling, first, last);
}

/**
 * Returns the ladder of `levelsPerDoubling` levels to each doubling that runs from level `first`
 * to level `last`, with a blur at each level that a polygon drawn at one of `levels` is drawn into.
 * `levels` is a bitmask of the levels at `RADIUS_LEVELS_PER_DOUBLING`, as `PolygonRadii` holds
 * them, and a level outside the ladder is drawn at its nearer end.
 *
 * At `RADIUS_LEVELS_PER_DOUBLING` the levels are the ones in `levels`. On a coarser ladder, level `k`
 * of `levels` stands for radii anywhere between level `k - 1` and level `k + 1`, so it calls for
 * every level of the ladder that those radii are drawn into.
 */
function polygonBlurLadder(levels: number, levelsPerDoubling: number, first: number, last: number): PolygonBlurLadder {
    const scale = levelsPerDoubling / RADIUS_LEVELS_PER_DOUBLING;
    const used = new Set<number>();
    for (let level = 0; levels >> level; level++) {
        if (!(levels & (1 << level))) continue;
        const lowest = scale === 1 ? level : Math.floor((level - 1) * scale);
        const highest = scale === 1 ? level : Math.ceil((level + 1) * scale);
        for (let rung = lowest; rung <= highest; rung++) {
            used.add(clamp(rung, first, last));
        }
    }
    const blurs = [...used].sort((a, b) => a - b).map(level => ({level, radius: 2 ** (level / levelsPerDoubling)}));
    return {levelsPerDoubling, blurs};
}

/** Returns a ladder of the one blur at `radius`, which every polygon is drawn with in full. */
function exactPolygonBlur(radius: number): PolygonBlurLadder {
    return {levelsPerDoubling: RADIUS_LEVELS_PER_DOUBLING, blurs: [{level: RADIUS_LEVELS_PER_DOUBLING * Math.log2(radius), radius}]};
}

/**
 * Draws the polygons of `buckets` into `target`, through one blur for each of `polygonBlurs` that
 * follows the ground scale, and frees the textures of any blur the frame did not use.
 */
function drawPolygonDensityFlat(painter: Painter, layer: HeatmapStyleLayer, buckets: ReturnType<typeof bucketsToDraw>, target: Framebuffer, frameRenderContext: FrameRenderContext) {
    const withPolygons = buckets.filter(({bucket}) => bucket.fills.segments.get().length > 0);
    const usedFramebuffers = new Set<string>();
    if (withPolygons.length) {
        const groundScale = drawGroundScale(painter, layer, usedFramebuffers, frameRenderContext);
        const largestScale = largestGroundScale(frameRenderContext.projectedCamera);
        const screenSize = Math.max(painter.width, painter.height) / frameRenderContext.data.pixelRatio;
        const ladder = polygonBlurs(layer, withPolygons, screenSize);
        for (const blur of ladder.blurs) {
            drawPolygonBlur(painter, layer, withPolygons, ladder, blur, groundScale, largestScale, target, usedFramebuffers, frameRenderContext);
        }
    }
    releasePolygonFramebuffers(layer, usedFramebuffers);
}

/**
 * Draws the ground of the tiles that cover the screen, whatever source they would come from, into a
 * texture `GROUND_SCALE_TEXTURE_SCALE` times smaller than the screen, holding how many screen pixels
 * a pixel of ground spans there, across the screen and down it, and returns it. A pixel of ground is
 * the length that a radius of 1 px is for a line kernel. On Mercator the ground goes on past the
 * north and south edges of the world, as kernels drawn there do; on the globe it covers the caps
 * around the poles, and the texture holds 0 off the edge of the globe, so the polygon blur leaves
 * it as it is. On terrain a Mercator tile's ground is raised only at its corners, as each polygon
 * is raised only at its own vertices.
 */
function drawGroundScale(painter: Painter, layer: HeatmapStyleLayer, usedFramebuffers: Set<string>, frameRenderContext: FrameRenderContext): Framebuffer {
    const context = frameRenderContext.context;
    const gl = context.gl;
    const projectedCamera = frameRenderContext.projectedCamera;
    const tileSize = projectedCamera.tileSize;
    const tileIDs = coveringTiles(projectedCamera, frameRenderContext.worldCoordinateHelper, {tileSize, elevationProvider: frameRenderContext.terrain?.elevationProvider});
    const pastEdges = frameRenderContext.data.isRenderingGlobe ? null : getPastWorldEdgeMeshes(context);
    const pixelScale = getCameraMath(projectedCamera).getPixelScale(projectedCamera);
    const texelSize = GROUND_SCALE_TEXTURE_SCALE / frameRenderContext.data.pixelRatio;

    usedFramebuffers.add(GROUND_SCALE_FBO_KEY);
    const groundScale = layerFramebuffer(context, layer, GROUND_SCALE_FBO_KEY,
        Math.ceil(painter.width / GROUND_SCALE_TEXTURE_SCALE), Math.ceil(painter.height / GROUND_SCALE_TEXTURE_SCALE), 'rg16float');
    useFramebuffer(context, groundScale);
    context.clear({color: Color.transparent});

    const program = frameRenderContext.useProgram('heatmapScale');
    for (const tileID of tileIDs) {
        const meshes = [frameRenderContext.getMeshFromTileID(tileID.canonical, false, true, 'raster')];
        const lastRow = (1 << tileID.canonical.z) - 1;
        if (pastEdges && tileID.canonical.y === 0) meshes.push(pastEdges.north);
        if (pastEdges && tileID.canonical.y === lastRow) meshes.push(pastEdges.south);

        const uniformValues = heatmapScaleUniformValues(pixelsToTileUnits({tileID, tileSize}, 1, projectedCamera.zoom) / pixelScale, texelSize, [groundScale.width, groundScale.height]);
        const terrainData = frameRenderContext.getTerrainDataForTile(tileID);
        const projectionData = frameRenderContext.getProjectionDataForTile(tileID, {applyTerrainMatrix: false});
        for (const mesh of meshes) {
            program.draw(context, gl.TRIANGLES, DepthMode.disabled, StencilMode.disabled, ColorMode.unblended, CullFaceMode.disabled,
                uniformValues, terrainData, projectionData, layer.id, mesh.vertexBuffer, mesh.indexBuffer, mesh.segments);
        }
    }
    return groundScale;
}

/** Returns the quads of `pastWorldEdgeMeshes` for `context`, creating them the first time. */
function getPastWorldEdgeMeshes(context: Context): {north: Mesh; south: Mesh} {
    let meshes = pastWorldEdgeMeshes.get(context);
    if (!meshes) {
        meshes = {north: createTileStripMesh(context, -32767, 0), south: createTileStripMesh(context, EXTENT, 32766)};
        pastWorldEdgeMeshes.set(context, meshes);
    }
    return meshes;
}

/** Returns a quad as wide as a tile, from tile coordinate `top` down to `bottom`. */
function createTileStripMesh(context: Context, top: number, bottom: number): Mesh {
    const vertices = new PosArray();
    vertices.emplaceBack(0, top);
    vertices.emplaceBack(EXTENT, top);
    vertices.emplaceBack(0, bottom);
    vertices.emplaceBack(EXTENT, bottom);
    const indices = new TriangleIndexArray();
    indices.emplaceBack(1, 0, 2);
    indices.emplaceBack(1, 2, 3);
    return new Mesh(context.createVertexBuffer(vertices, posAttributes.members), context.createIndexBuffer(indices), SegmentVector.simpleSegment(0, 0, 4, 2));
}

/**
 * Returns about the most screen pixels that a pixel of ground spans anywhere on the screen, at most
 * `MAX_GROUND_SCALE`: 1 seen from straight above, and under pitch the ratio of the depth of the
 * center to that of the bottom of the screen, which is nearer the camera. It takes the ground to be
 * flat, so terrain that rises towards the camera can span more, and the blur is cut short there.
 */
function largestGroundScale(camera: ProjectedCamera): number {
    const below = Math.atan((camera.height - camera.centerPoint.y) / camera.cameraToCenterDistance);
    const scale = Math.cos(camera.pitchInRadians - below) / (Math.cos(camera.pitchInRadians) * Math.cos(below));
    return clamp(scale, 1, MAX_GROUND_SCALE);
}

/**
 * Draws each polygon's share of `blur`, one of the blurs of `ladder`, as coverage into a texture
 * finer than the blur's, averages it down to a texture sized from the blur, then blurs that in two
 * passes, the second adding the result into `target`. Each tile holds only its own part of a
 * polygon, so no part is drawn twice. The keys of the textures it draws with are added to
 * `usedFramebuffers`.
 *
 * The blur's spread is a third of its radius, as for the point kernel, in pixels of ground: at each
 * pixel it is scaled by the ground scale there, which `groundScale` holds, so that a polygon's edge
 * narrows with distance under pitch and on the globe as a line's does. The textures are sized for
 * the spread seen from straight above, and coarser only if the blur shader would otherwise fall
 * short where the spread is widest, `largestScale` times that. All of them reach past the screen by
 * as much as the blur does.
 */
function drawPolygonBlur(painter: Painter, layer: HeatmapStyleLayer, buckets: ReturnType<typeof bucketsToDraw>, ladder: PolygonBlurLadder, blur: PolygonBlur, groundScale: Framebuffer, largestScale: number, target: Framebuffer, usedFramebuffers: Set<string>, frameRenderContext: FrameRenderContext) {
    const context = frameRenderContext.context;
    const gl = context.gl;
    const sigma = blur.radius / 3 * frameRenderContext.data.pixelRatio;
    const scale = polygonTextureScale(sigma, largestScale);

    const areaScale = polygonAreaScale(scale);
    const size = polygonTextureSize(painter, scale, 3 * sigma * largestScale / scale);
    const areaSize = areaScale === scale ? size : finerPolygonTextureSize(painter, areaScale, size);

    const area = polygonFramebuffer(layer, 'area', areaSize, usedFramebuffers, context);
    area.bindMultisampled();
    context.viewport.set([0, 0, area.width, area.height]);
    context.clear({color: Color.transparent});

    const zoom = frameRenderContext.projectedCamera.zoom;
    const radiusRange: [number, number] = [ladder.blurs[0].radius, ladder.blurs[ladder.blurs.length - 1].radius];
    const uniformValues = heatmapFillUniformValues(layer.paint.get('heatmap-intensity'), blur.level, ladder.levelsPerDoubling, radiusRange, size.screenShare);
    const colorMode = additiveColorMode(context);
    for (const {coord, bucket} of buckets) {
        const programConfiguration = bucket.fills.programConfigurations.get(layer.id);
        frameRenderContext.useProgram('heatmapFill', programConfiguration).draw(context, gl.TRIANGLES,
            DepthMode.disabled, StencilMode.disabled, colorMode, CullFaceMode.disabled,
            uniformValues, frameRenderContext.getTerrainDataForTile(coord), frameRenderContext.getProjectionDataForTile(coord, {applyTerrainMatrix: false}),
            layer.id, bucket.fills.layoutVertexBuffer, bucket.fills.indexBuffer, bucket.fills.segments,
            layer.paint, zoom, programConfiguration);
    }

    area.resolveMultisampled();

    const coverage = areaScale === scale ? area : polygonFramebuffer(layer, 'coverage', size, usedFramebuffers, context);
    if (coverage !== area) averagePolygonCoverage(painter, layer, area, coverage, frameRenderContext);

    const blurred = polygonFramebuffer(layer, 'blur', size, usedFramebuffers, context);
    blurPolygonCoverage(painter, layer, coverage, blurred, groundScale, target, sigma / scale, size.screenShare, frameRenderContext);
}

/**
 * Returns the size of the textures of a blur that reaches `reach` texels to each side, with texels
 * `scale` times larger than the screen's pixels.
 */
function polygonTextureSize(painter: Painter, scale: number, reach: number): PolygonTextureSize {
    const margin = Math.min(Math.ceil(reach / POLYGON_MARGIN_STEP) * POLYGON_MARGIN_STEP, MAX_POLYGON_BLUR_REACH);
    const screenWidth = Math.ceil(painter.width / scale);
    const screenHeight = Math.ceil(painter.height / scale);
    const width = screenWidth + 2 * margin;
    const height = screenHeight + 2 * margin;
    return {width, height, screenShare: [screenWidth / width, screenHeight / height]};
}

/** Returns the size of a texture that spans the same part of the plane of the screen as `size`, with texels `scale` times larger than the screen's pixels. */
function finerPolygonTextureSize(painter: Painter, scale: number, {screenShare}: PolygonTextureSize): PolygonTextureSize {
    return {
        width: Math.ceil(painter.width / scale / screenShare[0]),
        height: Math.ceil(painter.height / scale / screenShare[1]),
        screenShare
    };
}

/**
 * Returns the texture of `size` that polygons are drawn into (`area`), averaged down to
 * (`coverage`) or blurred through (`blur`), and adds its key to `usedFramebuffers`.
 */
function polygonFramebuffer(layer: HeatmapStyleLayer, kind: 'area' | 'coverage' | 'blur', {width, height}: PolygonTextureSize, usedFramebuffers: Set<string>, context: Context): Framebuffer {
    const key = `${POLYGON_FBO_PREFIX}${kind}-${width}x${height}`;
    usedFramebuffers.add(key);
    const existing = layer.heatmapFbos.get(key);
    if (existing) return existing;

    const fbo = context.createFramebuffer(width, height, false, false);
    if (kind === 'area') {
        fbo.createMultisampledColorAttachment('r16float', 'linear', POLYGON_SAMPLES);
    } else {
        fbo.createColorAttachment('r16float', 'linear');
    }
    layer.heatmapFbos.set(key, fbo);
    return fbo;
}

/**
 * Returns how many times smaller than the screen the texture is that polygons are drawn into before
 * they are averaged down to a blur's textures `scale` times smaller than the screen.
 */
function polygonAreaScale(scale: number): number {
    return Math.max(LINE_DENSITY_SCALE, Math.ceil(scale / MAX_POLYGON_AREA_RATIO));
}

/**
 * Averages `source` down into `destination`, a coarser texture of the same screen, each texel of
 * `destination` taking the mean of the part of `source` it spans.
 */
function averagePolygonCoverage(painter: Painter, layer: HeatmapStyleLayer, source: Framebuffer, destination: Framebuffer, frameRenderContext: FrameRenderContext) {
    const context = frameRenderContext.context;
    const gl = context.gl;
    useFramebuffer(context, destination);
    context.activeTexture.set(gl.TEXTURE0);
    source.bindColorTexture();
    frameRenderContext.useProgram('heatmapArea').draw(context, gl.TRIANGLES, DepthMode.disabled, StencilMode.disabled, ColorMode.unblended, CullFaceMode.disabled,
        heatmapAreaUniformValues(0, [source.width / destination.width, source.height / destination.height]), null, null,
        layer.id, painter.viewportBuffer, painter.quadTriangleIndexBuffer, painter.viewportSegments, layer.paint, frameRenderContext.projectedCamera.zoom);
}

/**
 * Returns how many times smaller than the screen the polygon textures are for a blur of `sigma`
 * screen pixels where a pixel of ground spans a pixel of screen: about `POLYGON_BLUR_TEXELS` texels
 * per σ, and never so fine that the blur shader falls short of 3σ where a pixel of ground spans
 * `largestScale` pixels of screen.
 */
function polygonTextureScale(sigma: number, largestScale: number): number {
    const scale = clamp(Math.round(sigma / POLYGON_BLUR_TEXELS), LINE_DENSITY_SCALE, MAX_POLYGON_SCALE);
    return Math.max(scale, Math.ceil(sigma * largestScale / MAX_POLYGON_BLUR_TEXELS));
}

/** Frees the polygon textures, except those whose keys are in `keep`. */
function releasePolygonFramebuffers(layer: HeatmapStyleLayer, keep: ReadonlySet<string> = new Set()) {
    for (const [key, fbo] of layer.heatmapFbos) {
        if (!key.startsWith(POLYGON_FBO_PREFIX) || keep.has(key)) continue;
        fbo.destroy();
        layer.heatmapFbos.delete(key);
    }
}

/**
 * Blurs `coverage` in place, horizontally into `scratch` and vertically back, then adds it into
 * `target` with one filtered sample per pixel. `sigma` is in texels of `coverage` where a pixel of
 * ground spans a pixel of screen, and each pass scales it by the ground scale that `groundScale`
 * holds along its direction. Each pixel gathers its neighbours with the spread at that pixel, which
 * is close to spreading each one with its own as long as the scale changes slowly across the
 * spread. Both blur passes run at the coverage texture's size, which coarsens as the radius grows,
 * so a large radius blurs fewer texels than a small one. The screen takes up the middle
 * `screenShare` of `coverage` and `scratch`, and that part alone is added into `target`; in the
 * margin around it, the ground scale is taken to be the one at the nearest edge of the screen.
 */
function blurPolygonCoverage(painter: Painter, layer: HeatmapStyleLayer, coverage: Framebuffer, scratch: Framebuffer, groundScale: Framebuffer, target: Framebuffer, sigma: number, screenShare: [number, number], frameRenderContext: FrameRenderContext) {
    const context = frameRenderContext.context;
    const gl = context.gl;
    const program = frameRenderContext.useProgram('heatmapBlur');
    const zoom = frameRenderContext.projectedCamera.zoom;

    context.activeTexture.set(gl.TEXTURE1);
    groundScale.bindColorTexture();

    const pass = (source: Framebuffer, destination: Framebuffer, step: [number, number], axis: [number, number], imageShare: [number, number], targetShare: [number, number], colorMode: Readonly<ColorMode>) => {
        useFramebuffer(context, destination);
        context.activeTexture.set(gl.TEXTURE0);
        source.bindColorTexture();
        program.draw(context, gl.TRIANGLES, DepthMode.disabled, StencilMode.disabled, colorMode, CullFaceMode.disabled,
            heatmapBlurUniformValues(0, 1, step, sigma, axis, imageShare, targetShare), null, null,
            layer.id, painter.viewportBuffer, painter.quadTriangleIndexBuffer, painter.viewportSegments, layer.paint, zoom);
    };

    const withMargin: [number, number] = [1 / screenShare[0], 1 / screenShare[1]];
    pass(coverage, scratch, [1 / coverage.width, 0], [1, 0], [1, 1], withMargin, ColorMode.unblended);
    pass(scratch, coverage, [0, 1 / scratch.height], [0, 1], [1, 1], withMargin, ColorMode.unblended);
    pass(coverage, target, [0, 0], [0, 0], screenShare, [1, 1], additiveColorMode(context));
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
    if (!bucket.points.segments.get().length) return;

    const programConfiguration = bucket.points.programConfigurations.get(layer.id);
    const program = frameRenderContext.useProgram('heatmapPoint', programConfiguration, !frameRenderContext.data.isRenderingGlobe);

    const projectionData = frameRenderContext.getProjectionDataForTile(tile.tileID);

    const terrainData = frameRenderContext.getTerrainDataForTile(coord);
    const projectedCamera = frameRenderContext.projectedCamera;
    const radiusCorrectionFactor = getCameraMath(projectedCamera).getCircleRadiusCorrection(projectedCamera);
    program.draw(context, gl.TRIANGLES, DepthMode.disabled, stencilMode, colorMode, CullFaceMode.disabled,
        heatmapPointUniformValues(tile, projectedCamera.zoom, layer.paint.get('heatmap-intensity'), radiusCorrectionFactor), terrainData, projectionData,
        layer.id, bucket.points.layoutVertexBuffer, bucket.points.indexBuffer,
        bucket.points.segments, layer.paint, projectedCamera.zoom,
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
function layerFramebuffer(context: Context, layer: HeatmapStyleLayer, key: string, width: number, height: number, format: RenderTextureFormat = 'r16float'): Framebuffer {
    let fbo = layer.heatmapFbos.get(key);
    if (fbo?.width === width && fbo.height === height) return fbo;

    fbo?.destroy();
    fbo = createHeatmapFbo(context, width, height, format);
    layer.heatmapFbos.set(key, fbo);
    return fbo;
}

function useFramebuffer(context: Context, fbo: Framebuffer) {
    context.bindFramebuffer.set(fbo.framebuffer);
    context.viewport.set([0, 0, fbo.width, fbo.height]);
}

function createHeatmapFbo(context: Context, width: number, height: number, format: RenderTextureFormat = 'r16float'): Framebuffer {
    const fbo = context.createFramebuffer(width, height, false, false);
    fbo.createColorAttachment(format, 'linear');
    return fbo;
}

function getColorRampTexture(context: Context, layer: HeatmapStyleLayer): Texture {
    layer.colorRampTexture ||= context.createTexture(layer.colorRamp, 'rgba');
    return layer.colorRampTexture;
}
