import {LineLayoutArray, LineExtLayoutArray, LineOffsetLayoutArray, LineHeightLayoutArray} from '../array_types.g.ts';
import {GEOJSONVT_CLIP_END, GEOJSONVT_CLIP_START} from '@maplibre/geojson-vt';
import {members as layoutAttributes} from './line_attributes.ts';
import {members as layoutAttributesExt} from './line_attributes_ext.ts';
import {members as layoutAttributesOffset} from './line_attributes_offset.ts';
import {members as layoutAttributesHeight} from './line_attributes_height.ts';
import {SegmentVector} from '../segment.ts';
import {ProgramConfigurationSet} from '../program_configuration.ts';
import {TriangleIndexArray} from '../array_types.g.ts';
import {EXTENT} from '../extent.ts';
import {VectorTileFeature} from '@mapbox/vector-tile';
import {register} from '../../util/web_worker_transfer.ts';
import {hasPattern, addPatternDependencies} from './pattern_bucket_features.ts';
import {loadGeometry} from '../load_geometry.ts';
import {toEvaluationFeature} from '../evaluation_feature.ts';
import {EvaluationParameters} from '../../style/evaluation_parameters.ts';
import {subdivideVertexLine} from '../../render/subdivision.ts';
import {clamp} from '../../util/util.ts';

import type {CanonicalTileID} from '../../tile/tile_id.ts';
import type {
    Bucket,
    BucketParameters,
    BucketFeature,
    BucketDependencyParameters,
    IndexedFeature,
    PopulateParameters
} from '../bucket.ts';
import type {LineStyleLayer} from '../../style/style_layer/line_style_layer.ts';
import type Point from '@mapbox/point-geometry';
import type {Segment} from '../segment.ts';
import type {RGBAImage} from '../../util/image.ts';
import type {Context} from '../../webgl/context.ts';
import type {Texture} from '../../webgl/texture.ts';
import type {IndexBuffer} from '../../webgl/index_buffer.ts';
import type {VertexBuffer} from '../../webgl/vertex_buffer.ts';
import type {FeatureStates} from '../../source/source_state.ts';
import type {ImagePosition} from '../../render/image_atlas.ts';
import type {SubdivisionGranularitySetting} from '../../render/subdivision_granularity_settings.ts';
import type {DashEntry} from '../../render/line_atlas.ts';
import type {VectorTileFeatureLike, VectorTileLayerLike} from '@maplibre/vt-pbf';

// NOTE ON EXTRUDE SCALE:
// scale the extrusion vector so that the normal length is this value.
// contains the "texture" normals (-1..1). this is distinct from the extrude
// normals for line joins, because the x-value remains 0 for the texture
// normal array, while the extrude normal actually moves the vertex to create
// the acute/bevelled line join.
const EXTRUDE_SCALE = 63;

/*
 * Sharp corners cause dashed lines to tilt because the distance along the line
 * is the same at both the inner and outer corners. To improve the appearance of
 * dashed lines we add extra points near sharp corners so that a smaller part
 * of the line is tilted.
 *
 * COS_HALF_SHARP_CORNER controls how sharp a corner has to be for us to add an
 * extra vertex. The default is 75 degrees.
 *
 * The newly created vertices are placed SHARP_CORNER_OFFSET pixels from the corner.
 */
const COS_HALF_SHARP_CORNER = Math.cos(75 / 2 * (Math.PI / 180));
const SHARP_CORNER_OFFSET = 15;

// Angle per triangle for approximating round line joins.
const DEG_PER_TRIANGLE = 20;

/**
 * Longest miter vector `line-offset` follows into a corner. It is also as far as the vector can be
 * stored: a_offset_normal holds bytes scaled by EXTRUDE_SCALE, which cap out at 127 / 63.
 */
const MAX_OFFSET_MITER_LENGTH = 2;

/**
 * Miter length at which `line-offset` starts easing from the miter vector of a join to the plain
 * segment normals. The bisector of a near hairpin points along the line rather than across it, so a
 * corner that sharp is offset forwards past its neighbours instead of sideways.
 */
const OFFSET_FALLBACK_START = 3;

/** Miter length at which `line-offset` follows the segment normals alone. */
const OFFSET_FALLBACK_END = 8;

/**
 * Dash pattern for a feature whose data-driven `line-dasharray` evaluates to null. One dash with no gap
 * draws a solid line, the same as a layer without `line-dasharray`.
 */
const DEFAULT_DASHARRAY = [1];

/**
 * Returns the vector `line-offset` moves a vertex along when the vertex sits on a segment close to a join.
 *
 * Offsetting a join moves its corner along the segment as well as across it, by `line-offset` times the
 * part of `offsetNormal` that runs along the segment. A vertex near the join has to move along the segment
 * by the same amount, or a corner offset past it folds the offset line back on itself. The result keeps
 * the vertex on the offset segment, one `line-offset` away along `normal`, and is no longer than
 * {@link MAX_OFFSET_MITER_LENGTH} so that it fits in a_offset_normal.
 *
 * @param normal - the unit normal of the segment the vertex is on
 * @param offsetNormal - the vector `line-offset` moves the join along
 */
function offsetNormalNearJoin(normal: Point, offsetNormal: Point): Point {
    const across = offsetNormal.x * normal.x + offsetNormal.y * normal.y;
    const along = offsetNormal.sub(normal.mult(across));
    const maxAlong = Math.sqrt(MAX_OFFSET_MITER_LENGTH * MAX_OFFSET_MITER_LENGTH - 1);
    const alongLength = along.mag();
    if (alongLength > maxAlong) along._mult(maxAlong / alongLength);
    return along._add(normal);
}

/** Whether a layer draws dashes along a `line-offset` line, which needs {@link LineBucket.offsetDistanceArray}. */
function dashesOffsetLine(layer: LineStyleLayer): boolean {
    return !!layer.paint.get('line-dasharray').constantOr(1 as any) &&
        layer.paint.get('line-offset').constantOr(1) !== 0;
}

// The number of bits that is used to store the line distance in the buffer.
const LINE_DISTANCE_BUFFER_BITS = 15;

// We don't have enough bits for the line distance as we'd like to have, so
// use this value to scale the line distance (in tile units) down to a smaller
// value. This lets us store longer distances while sacrificing precision.
const LINE_DISTANCE_SCALE = 1 / 2;

// The maximum line distance, in tile units, that fits in the buffer.
const MAX_LINE_DISTANCE = Math.pow(2, LINE_DISTANCE_BUFFER_BITS - 1) / LINE_DISTANCE_SCALE;

/**
 * The least number of cells per tile side that a line with heights is subdivided into. A line raised from the ground
 * samples the terrain only at its vertices, so without them it would cut through the terrain between two vertices, and
 * would step where it crosses a tile edge, as each tile's copy of the line samples it at different places. The grid
 * puts a vertex on every tile edge, where both tiles sample the same terrain.
 */
const RAISED_LINE_GRANULARITY = 64;

/**
 * Returns the height of each vertex of `subdivided`, interpolated along the segment of `line` it lies on.
 *
 * `subdivided` is `line` after {@link subdivideVertexLine}: it holds the vertices of `line` in order, at their exact
 * coordinates, with vertices added between them, so a vertex equal to the end of the current segment moves on to
 * the next one.
 */
function interpolateHeights(line: Point[], heights: number[], subdivided: Point[]): number[] {
    const result = new Array<number>(subdivided.length);
    const last = line.length - 1;
    let k = 0;
    for (let i = 0; i < subdivided.length; i++) {
        while (k < last && line[k].equals(line[k + 1])) k++;
        if (k >= last) {
            result[i] = heights[last];
            continue;
        }
        const p = subdivided[i];
        const a = line[k];
        const b = line[k + 1];
        if (p.equals(b)) {
            result[i] = heights[++k];
            continue;
        }
        const t = clamp(a.dist(p) / a.dist(b), 0, 1);
        result[i] = heights[k] + (heights[k + 1] - heights[k]) * t;
    }
    return result;
}

type LineClips = {
    start: number;
    end: number;
};

type GradientTexture = {
    texture?: Texture;
    gradient?: RGBAImage;
    version?: number;
};

/**
 * @internal
 * Line bucket class
 */
export class LineBucket implements Bucket {
    distance: number;
    totalDistance: number;
    maxLineLength: number;
    scaledDistance: number;
    lineClips?: LineClips;

    e1: number;
    e2: number;

    index: number;
    zoom: number;
    overscaling: number;
    layers: LineStyleLayer[];
    layerIds: string[];
    gradients: {[x: string]: GradientTexture};
    stateDependentLayers: any[];
    stateDependentLayerIds: string[];
    patternFeatures: BucketFeature[];
    lineClipsArray: LineClips[];

    layoutVertexArray: LineLayoutArray;
    layoutVertexBuffer: VertexBuffer;
    layoutVertexArray2: LineExtLayoutArray;
    layoutVertexBuffer2: VertexBuffer;

    /**
     * Per vertex, how much longer the `line-offset` line is than the line itself up to that vertex, per unit of
     * offset. An offset line is shorter on the inside of a turn and longer on the outside, so dashes measured along
     * the line itself would be squeezed or stretched there. Filled only when a layer draws dashes with an offset.
     */
    offsetDistanceArray?: LineOffsetLayoutArray;
    offsetDistanceBuffer?: VertexBuffer;

    /**
     * Per vertex, the height in meters its source gives it, see {@link HeightMode}. Created with the first feature that
     * carries heights, so buckets of sources without heights pay nothing for it.
     */
    heightArray?: LineHeightLayoutArray;
    heightBuffer?: VertexBuffer;
    /** The height {@link addHalfVertex} gives the vertices it adds. */
    vertexHeight: number;
    /** The greatest height in {@link heightArray}, which tile culling keeps in view. */
    maxHeight: number;

    indexArray: TriangleIndexArray;
    indexBuffer: IndexBuffer;

    hasDependencies: boolean;
    programConfigurations: ProgramConfigurationSet<LineStyleLayer>;
    segments: SegmentVector;
    uploaded: boolean;

    constructor(options: BucketParameters<LineStyleLayer>) {
        this.zoom = options.zoom;
        this.overscaling = options.overscaling;
        this.layers = options.layers;
        this.layerIds = this.layers.map(layer => layer.id);
        this.index = options.index;
        this.hasDependencies = false;
        this.patternFeatures = [];
        this.lineClipsArray = [];
        this.gradients = {};
        for (const layer of this.layers) {
            this.gradients[layer.id] = {};
        }

        this.layoutVertexArray = new LineLayoutArray();
        this.layoutVertexArray2 = new LineExtLayoutArray();
        this.offsetDistanceArray = this.layers.some(dashesOffsetLine) ? new LineOffsetLayoutArray() : undefined;
        this.offsetDistanceBuffer = undefined;
        this.vertexHeight = 0;
        this.maxHeight = 0;
        this.indexArray = new TriangleIndexArray();
        this.programConfigurations = new ProgramConfigurationSet(options.layers, options.zoom);
        this.segments = new SegmentVector();
        this.maxLineLength = 0;

        this.stateDependentLayerIds = this.layers.filter((l) => l.isStateDependent()).map((l) => l.id);
    }

    populate(features: IndexedFeature[], options: PopulateParameters, canonical: CanonicalTileID): void {
        this.hasDependencies = hasPattern('line', this.layers, options) || this.hasLineDasharray(this.layers);
        const lineSortKey = this.layers[0].layout.get('line-sort-key');
        const sortFeaturesByKey = !lineSortKey.isConstant();
        const bucketFeatures: BucketFeature[] = [];

        const globalProperties = new EvaluationParameters(this.zoom);
        const needGeometry = this.layers[0]._featureFilter.needGeometry;
        for (const {feature, id, index, sourceLayerIndex} of features) {
            const evaluationFeature = toEvaluationFeature(feature, needGeometry);

            if (!this.layers[0]._featureFilter.filter(globalProperties, evaluationFeature, canonical)) continue;

            const sortKey = sortFeaturesByKey ?
                lineSortKey.evaluate(evaluationFeature, {}, canonical) :
                undefined;

            const bucketFeature: BucketFeature = {
                id,
                properties: feature.properties,
                type: feature.type,
                sourceLayerIndex,
                index,
                geometry: needGeometry ? evaluationFeature.geometry : loadGeometry(feature),
                heights: feature.loadHeights?.(),
                patterns: {},
                dashes: {},
                sortKey
            };

            if (!sortFeaturesByKey) {
                this.addBucketFeature(bucketFeature, feature, options, canonical);
                continue;
            }

            bucketFeatures.push(bucketFeature);
        }

        if (!sortFeaturesByKey) return;

        bucketFeatures.sort((a, b) => {
            return (a.sortKey) - (b.sortKey);
        });

        for (const bucketFeature of bucketFeatures) {
            this.addBucketFeature(bucketFeature, features[bucketFeature.index].feature, options, canonical);
        }
    }

    /**
     * Adds a feature to the bucket, or to the features waiting for their pattern or dash, and to the feature
     * index.
     *
     * Without a sort key, {@link populate} calls it as soon as a feature is read, so that its geometry can be
     * garbage collected without waiting for the rest of the layer.
     */
    private addBucketFeature(bucketFeature: BucketFeature, feature: VectorTileFeatureLike, options: PopulateParameters, canonical: CanonicalTileID): void {
        const {geometry, index, sourceLayerIndex} = bucketFeature;

        if (this.hasDependencies) {
            if (hasPattern('line', this.layers, options)) {
                addPatternDependencies('line', this.layers, bucketFeature, {zoom: this.zoom}, options);
            } else if (this.hasLineDasharray(this.layers)) {
                this.addLineDashDependencies(this.layers, bucketFeature, this.zoom, options);
            }

            // pattern features are added only once the pattern is loaded into the image atlas
            // so are stored during populate until later updated with positions by tile worker in addFeatures
            this.patternFeatures.push(bucketFeature);
        } else {
            this.addFeature(bucketFeature, geometry, index, canonical, {}, {}, options.subdivisionGranularity);
        }

        options.featureIndex.insert(feature, geometry, index, sourceLayerIndex, this.index);
    }

    update(states: FeatureStates, vtLayer: VectorTileLayerLike, imagePositions: {[_: string]: ImagePosition}, dashPositions: {[_: string]: DashEntry}): void {
        if (!this.stateDependentLayers.length) return;
        this.programConfigurations.updatePaintArrays(states, vtLayer, this.stateDependentLayers, {
            imagePositions,
            dashPositions
        });
    }

    addFeatures({options, canonical, patternPositions, dashPositions}: BucketDependencyParameters): void {
        for (const feature of this.patternFeatures) {
            this.addFeature(feature, feature.geometry, feature.index, canonical, patternPositions, dashPositions, options.subdivisionGranularity);
        }
    }

    isEmpty(): boolean {
        return this.layoutVertexArray.length === 0;
    }

    uploadPending(): boolean {
        return !this.uploaded || this.programConfigurations.needsUpload;
    }

    upload(context: Context): void {
        if (!this.uploaded) {
            if (this.layoutVertexArray2.length !== 0) {
                this.layoutVertexBuffer2 = context.createVertexBuffer(this.layoutVertexArray2, layoutAttributesExt);
            }
            if (this.offsetDistanceArray?.length) {
                this.offsetDistanceBuffer = context.createVertexBuffer(this.offsetDistanceArray, layoutAttributesOffset);
            }
            if (this.heightArray?.length) {
                this.heightBuffer = context.createVertexBuffer(this.heightArray, layoutAttributesHeight);
            }
            this.layoutVertexBuffer = context.createVertexBuffer(this.layoutVertexArray, layoutAttributes);
            this.indexBuffer = context.createIndexBuffer(this.indexArray);
        }
        this.programConfigurations.upload(context);
        this.uploaded = true;
    }

    destroy(): void {
        if (!this.layoutVertexBuffer) return;
        this.layoutVertexBuffer.destroy();
        this.offsetDistanceBuffer?.destroy();
        this.heightBuffer?.destroy();
        this.indexBuffer.destroy();
        this.programConfigurations.destroy();
        this.segments.destroy();
    }

    lineFeatureClips(feature: BucketFeature): LineClips | undefined {
        if (!!feature.properties && Object.hasOwn(feature.properties, GEOJSONVT_CLIP_START) && Object.hasOwn(feature.properties, GEOJSONVT_CLIP_END)) {
            const start = +feature.properties[GEOJSONVT_CLIP_START];
            const end = +feature.properties[GEOJSONVT_CLIP_END];
            return {start, end};
        }
    }

    addFeature(feature: BucketFeature, geometry: Point[][], index: number, canonical: CanonicalTileID, imagePositions: {[_: string]: ImagePosition}, dashPositions: Record<string, DashEntry>, subdivisionGranularity: SubdivisionGranularitySetting): void {
        const layout = this.layers[0].layout;
        const join = layout.get('line-join').evaluate(feature, {});
        const cap = layout.get('line-cap').evaluate(feature, {});
        const miterLimit = layout.get('line-miter-limit').evaluate(feature, {});
        const roundLimit = layout.get('line-round-limit').evaluate(feature, {});
        this.lineClips = this.lineFeatureClips(feature);
        if (feature.heights && !this.heightArray) this.createHeightArray();

        for (let i = 0; i < geometry.length; i++) {
            const line = geometry[i];
            const start = this.layoutVertexArray.length;
            this.addLine(line, feature, join, cap, miterLimit, roundLimit, canonical, subdivisionGranularity, feature.heights?.[i]);
            if (this.offsetDistanceArray) this.addOffsetDistances(start);
        }

        this.programConfigurations.populatePaintArrays(this.layoutVertexArray.length, feature, index, {imagePositions, dashPositions, canonical});
    }

    /**
     * Gives the bucket a {@link heightArray}, with a height of 0 for each vertex it already holds.
     */
    private createHeightArray(): void {
        this.heightArray = new LineHeightLayoutArray();
        this.heightArray.resize(this.layoutVertexArray.length);
    }

    /**
     * Adds the vertices and triangles of one line.
     * @param heights - the height of each of `vertices`, when the source keeps heights
     */
    addLine(vertices: Point[], feature: BucketFeature, join: string, cap: string, miterLimit: number, roundLimit: number, canonical: CanonicalTileID | undefined, subdivisionGranularity: SubdivisionGranularitySetting, heights?: number[]): void {
        this.distance = 0;
        this.scaledDistance = 0;
        this.totalDistance = 0;
        this.vertexHeight = 0;

        // First, subdivide the line if needed (mostly for globe rendering)
        const projectionGranularity = canonical ? subdivisionGranularity.line.getGranularityForZoomLevel(canonical.z) : 1;
        const granularity = heights ? Math.max(projectionGranularity, RAISED_LINE_GRANULARITY) : projectionGranularity;
        const originalVertices = vertices;
        vertices = subdivideVertexLine(vertices, granularity);
        const vertexHeights = heights && this.heightArray ? interpolateHeights(originalVertices, heights, vertices) : undefined;

        if (this.lineClips) {
            this.lineClipsArray.push(this.lineClips);
            // Calculate the total distance, in tile units, of this tiled line feature
            for (let i = 0; i < vertices.length - 1; i++) {
                this.totalDistance += vertices[i].dist(vertices[i + 1]);
            }
            this.updateScaledDistance();
            this.maxLineLength = Math.max(this.maxLineLength, this.totalDistance);
        }

        const isPolygon = VectorTileFeature.types[feature.type] === 'Polygon';

        // If the line has duplicate vertices at the ends, adjust start/length to remove them.
        let len = vertices.length;
        while (len >= 2 && vertices[len - 1].equals(vertices[len - 2])) {
            len--;
        }
        let first = 0;
        while (first < len - 1 && vertices[first].equals(vertices[first + 1])) {
            first++;
        }

        // Ignore invalid geometry.
        if (len - first < (isPolygon ? 3 : 2)) return;

        if (join === 'bevel') miterLimit = 1.05;

        const sharpCornerOffset = this.overscaling <= 16 ?
            SHARP_CORNER_OFFSET * EXTENT / (512 * this.overscaling) :
            0;

        // we could be more precise, but it would only save a negligible amount of space
        const segment = this.segments.prepareSegment(len * 10, this.layoutVertexArray, this.indexArray);

        let currentVertex: Point;
        let prevVertex: Point;
        let nextVertex: Point;
        let prevNormal: Point;
        let nextNormal: Point;
        let currentHeight = 0;
        let prevHeight = 0;

        // the last two vertices added
        this.e1 = this.e2 = -1;

        if (isPolygon) {
            currentVertex = vertices[len - 2];
            currentHeight = vertexHeights?.[len - 2] ?? 0;
            nextNormal = vertices[first].sub(currentVertex)._unit()._perp();
        }

        for (let i = first; i < len; i++) {

            nextVertex = i === len - 1 ?
                (isPolygon ? vertices[first + 1] : undefined) : // if it's a polygon, treat the last vertex like the first
                vertices[i + 1]; // just the next vertex

            // if two consecutive vertices exist, skip the current one
            if (nextVertex && vertices[i].equals(nextVertex)) continue;

            if (nextNormal) prevNormal = nextNormal;
            if (currentVertex) {
                prevVertex = currentVertex;
                prevHeight = currentHeight;
            }

            currentVertex = vertices[i];
            currentHeight = vertexHeights?.[i] ?? 0;
            this.vertexHeight = currentHeight;

            // Calculate the normal towards the next vertex in this line. In case
            // there is no next vertex, pretend that the line is continuing straight,
            // meaning that we are just using the previous normal.
            nextNormal = nextVertex ? nextVertex.sub(currentVertex)._unit()._perp() : prevNormal;

            // If we still don't have a previous normal, this is the beginning of a
            // non-closed line, so we're doing a straight "join".
            prevNormal ||= nextNormal;

            // Determine the normal of the join extrusion. It is the angle bisector
            // of the segments between the previous line and the next line.
            // In the case of 180° angles, the prev and next normals cancel each other out:
            // prevNormal + nextNormal = (0, 0), its magnitude is 0, so the unit vector would be
            // undefined. In that case, we're keeping the joinNormal at (0, 0), so that the cosHalfAngle
            // below will also become 0 and miterLength will become Infinity.
            let joinNormal = prevNormal.add(nextNormal);
            if (joinNormal.x !== 0 || joinNormal.y !== 0) {
                joinNormal._unit();
            }
            /*  joinNormal     prevNormal
             *             ↖      ↑
             *                .________. prevVertex
             *                |
             * nextNormal  ←  |  currentVertex
             *                |
             *     nextVertex !
             *
             */

            // calculate cosines of the angle (and its half) using dot product
            const cosAngle = prevNormal.x * nextNormal.x + prevNormal.y * nextNormal.y;
            const cosHalfAngle = joinNormal.x * nextNormal.x + joinNormal.y * nextNormal.y;

            // Calculate the length of the miter (the ratio of the miter to the width)
            // as the inverse of cosine of the angle between next and join normals
            const miterLength = cosHalfAngle !== 0 ? 1 / cosHalfAngle : Infinity;

            // approximate angle from cosine
            const approxAngle = 2 * Math.sqrt(2 - 2 * cosHalfAngle);

            const isSharpCorner = cosHalfAngle < COS_HALF_SHARP_CORNER && prevVertex && nextVertex;
            const lineTurnsLeft = prevNormal.x * nextNormal.y - prevNormal.y * nextNormal.x > 0;

            const offsetNormal = joinNormal.mult(Math.min(miterLength, MAX_OFFSET_MITER_LENGTH));
            const offsetFallback = clamp((miterLength - OFFSET_FALLBACK_START) / (OFFSET_FALLBACK_END - OFFSET_FALLBACK_START), 0, 1);

            if (isSharpCorner && i > first) {
                const prevSegmentLength = currentVertex.dist(prevVertex);
                if (prevSegmentLength > 2 * sharpCornerOffset) {
                    const newPrevVertex = currentVertex.sub(currentVertex.sub(prevVertex)._mult(sharpCornerOffset / prevSegmentLength)._round());
                    const newPrevHeight = currentHeight + (prevHeight - currentHeight) * sharpCornerOffset / prevSegmentLength;
                    this.updateDistance(prevVertex, newPrevVertex);
                    this.vertexHeight = newPrevHeight;
                    this.addCurrentVertex(newPrevVertex, prevNormal, 0, 0, segment, false, offsetNormalNearJoin(prevNormal, offsetNormal), offsetFallback);
                    this.vertexHeight = currentHeight;
                    prevVertex = newPrevVertex;
                    prevHeight = newPrevHeight;
                }
            }

            // The join if a middle vertex, otherwise the cap.
            const middleVertex = prevVertex && nextVertex;
            let currentJoin = middleVertex ? join : isPolygon ? 'butt' : cap;

            if (middleVertex && currentJoin === 'round') {
                if (miterLength < roundLimit) {
                    currentJoin = 'miter';
                } else if (miterLength <= 2) {
                    currentJoin = 'fakeround';
                }
            }

            if (currentJoin === 'miter' && miterLength > miterLimit) {
                currentJoin = 'bevel';
            }

            if (currentJoin === 'bevel') {
                // The maximum extrude length is 128 / 63 = 2 times the width of the line
                // so if miterLength >= 2 we need to draw a different type of bevel here.
                if (miterLength > 2) currentJoin = 'flipbevel';

                // If the miterLength is really small and the line bevel wouldn't be visible,
                // just draw a miter join to save a triangle.
                if (miterLength < miterLimit) currentJoin = 'miter';
            }

            // Calculate how far along the line the currentVertex is
            if (prevVertex) this.updateDistance(prevVertex, currentVertex);

            if (currentJoin === 'miter') {

                joinNormal._mult(miterLength);
                this.addCurrentVertex(currentVertex, joinNormal, 0, 0, segment, false, offsetNormal);

            } else if (currentJoin === 'flipbevel') {
                // miter is too big, flip the direction to make a beveled join

                if (miterLength > 100) {
                    // Almost parallel lines
                    joinNormal = nextNormal.mult(-1);

                } else {
                    const bevelLength = miterLength * prevNormal.add(nextNormal).mag() / prevNormal.sub(nextNormal).mag();
                    joinNormal._perp()._mult(bevelLength * (lineTurnsLeft ? -1 : 1));
                }
                this.addCurrentVertex(currentVertex, joinNormal, 0, 0, segment, false, offsetNormal, offsetFallback);
                this.addCurrentVertex(currentVertex, joinNormal.mult(-1), 0, 0, segment, false, offsetNormal, offsetFallback);

            } else if (currentJoin === 'bevel' || currentJoin === 'fakeround') {
                const offset = -Math.sqrt(miterLength * miterLength - 1);
                const offsetA = lineTurnsLeft ? offset : 0;
                const offsetB = lineTurnsLeft ? 0 : offset;

                // Close previous segment with a bevel
                if (prevVertex) {
                    this.addCurrentVertex(currentVertex, prevNormal, offsetA, offsetB, segment, false, offsetNormal);
                }

                if (currentJoin === 'fakeround') {
                    // The join angle is sharp enough that a round join would be visible.
                    // Bevel joins fill the gap between segments with a single pie slice triangle.
                    // Create a round join by adding multiple pie slices. The join isn't actually round, but
                    // it looks like it is at the sizes we render lines at.

                    // pick the number of triangles for approximating round join by based on the angle between normals
                    const n = Math.round((approxAngle * 180 / Math.PI) / DEG_PER_TRIANGLE);

                    for (let m = 1; m < n; m++) {
                        let t = m / n;
                        if (t !== 0.5) {
                            // approximate spherical interpolation https://observablehq.com/@mourner/approximating-geometric-slerp
                            const t2 = t - 0.5;
                            const A = 1.0904 + cosAngle * (-3.2452 + cosAngle * (3.55645 - cosAngle * 1.43519));
                            const B = 0.848013 + cosAngle * (-1.06021 + cosAngle * 0.215638);
                            t = t + t * t2 * (t - 1) * (A * t2 * t2 + B);
                        }
                        const extrude = nextNormal.sub(prevNormal)._mult(t)._add(prevNormal)._unit()._mult(lineTurnsLeft ? -1 : 1);
                        this.addHalfVertex(currentVertex, extrude.x, extrude.y,
                            lineTurnsLeft ? -offsetNormal.x : offsetNormal.x,
                            lineTurnsLeft ? -offsetNormal.y : offsetNormal.y,
                            false, lineTurnsLeft, segment);
                    }
                }

                if (nextVertex) {
                    // Start next segment
                    this.addCurrentVertex(currentVertex, nextNormal, -offsetA, -offsetB, segment, false, offsetNormal);
                }

            } else if (currentJoin === 'butt') {
                this.addCurrentVertex(currentVertex, joinNormal, 0, 0, segment, false, offsetNormal); // butt cap

            } else if (currentJoin === 'square') {
                const offset = prevVertex ? 1 : -1; // closing or starting square cap
                this.addCurrentVertex(currentVertex, joinNormal, offset, offset, segment, false, offsetNormal);

            } else if (currentJoin === 'round') {

                if (prevVertex) {
                    // Close previous segment with butt
                    this.addCurrentVertex(currentVertex, prevNormal, 0, 0, segment, false, offsetNormal, offsetFallback);

                    // Add round cap or linejoin at end of segment
                    this.addCurrentVertex(currentVertex, prevNormal, 1, 1, segment, true, offsetNormal, offsetFallback);
                }
                if (nextVertex) {
                    // Add round cap before first segment
                    this.addCurrentVertex(currentVertex, nextNormal, -1, -1, segment, true, offsetNormal, offsetFallback);

                    // Start next segment with a butt
                    this.addCurrentVertex(currentVertex, nextNormal, 0, 0, segment, false, offsetNormal, offsetFallback);
                }
            }

            if (isSharpCorner && i < len - 1) {
                const nextSegmentLength = currentVertex.dist(nextVertex);
                if (nextSegmentLength > 2 * sharpCornerOffset) {
                    const newCurrentVertex = currentVertex.add(nextVertex.sub(currentVertex)._mult(sharpCornerOffset / nextSegmentLength)._round());
                    const nextHeight = vertexHeights?.[i + 1] ?? 0;
                    currentHeight += (nextHeight - currentHeight) * sharpCornerOffset / nextSegmentLength;
                    this.updateDistance(currentVertex, newCurrentVertex);
                    this.vertexHeight = currentHeight;
                    this.addCurrentVertex(newCurrentVertex, nextNormal, 0, 0, segment, false, offsetNormalNearJoin(nextNormal, offsetNormal), offsetFallback);
                    currentVertex = newCurrentVertex;
                }
            }
        }
    }

    /**
     * Add two vertices to the buffers.
     *
     * @param p - the line vertex to add buffer vertices for
     * @param normal - vertex normal
     * @param endLeft - extrude to shift the left vertex along the line
     * @param endRight - extrude to shift the left vertex along the line
     * @param segment - the segment object to add the vertex to
     * @param round - whether this is a round cap
     * @param offsetNormal - the vector `line-offset` moves this vertex along. An offset line turns its corner where
     * the two offset segments meet, on the angle bisector `miterLength` away, so every vertex of a join shares that
     * vector. Defaults to the vertex normal, which is where a vertex outside a join belongs.
     * @param offsetFallback - how far to ease `offsetNormal` back to the vertex normal, see {@link OFFSET_FALLBACK_START}
     */
    addCurrentVertex(p: Point, normal: Point, endLeft: number, endRight: number, segment: Segment, round: boolean = false, offsetNormal: Point = normal, offsetFallback: number = 0): void {
        // left and right extrude vectors, perpendicularly shifted by endLeft/endRight
        const leftX = normal.x + normal.y * endLeft;
        const leftY = normal.y - normal.x * endLeft;
        const rightX = -normal.x + normal.y * endRight;
        const rightY = -normal.y - normal.x * endRight;

        const offsetX = offsetNormal.x + (normal.x - offsetNormal.x) * offsetFallback;
        const offsetY = offsetNormal.y + (normal.y - offsetNormal.y) * offsetFallback;

        this.addHalfVertex(p, leftX, leftY, offsetX, offsetY, round, false, segment);
        this.addHalfVertex(p, rightX, rightY, -offsetX, -offsetY, round, true, segment);

        // There is a maximum "distance along the line" that we can store in the buffers.
        // When we get close to the distance, reset it to zero and add the vertex again with
        // a distance of zero. The max distance is determined by the number of bits we allocate
        // to `linesofar`.
        if (this.distance > MAX_LINE_DISTANCE / 2 && this.totalDistance === 0) {
            this.distance = 0;
            this.updateScaledDistance();
            this.addCurrentVertex(p, normal, endLeft, endRight, segment, round, offsetNormal, offsetFallback);
        }
    }

    /**
     * Add a single vertex to the buffers.
     *
     * @param p - the line vertex to add a buffer vertex for
     * @param extrudeX - x of the vector the vertex is extruded along by half the line width
     * @param extrudeY - y of the vector the vertex is extruded along by half the line width
     * @param offsetX - x of the vector `line-offset` moves the vertex along
     * @param offsetY - y of the vector `line-offset` moves the vertex along
     * @param round - whether this is a round cap
     * @param up - whether this is the vertex on the positive side of the normal
     * @param segment - the segment object to add the vertex to
     */
    addHalfVertex({x, y}: Point, extrudeX: number, extrudeY: number, offsetX: number, offsetY: number, round: boolean, up: boolean, segment: Segment): void {
        const totalDistance = this.lineClips ? this.scaledDistance * (MAX_LINE_DISTANCE - 1) : this.scaledDistance;
        // scale down so that we can store longer distances while sacrificing precision.
        const linesofarScaled = totalDistance * LINE_DISTANCE_SCALE;

        this.layoutVertexArray.emplaceBack(
            // a_pos_normal
            // Encode round/up the least significant bits
            (x << 1) + (round ? 1 : 0),
            (y << 1) + (up ? 1 : 0),
            // a_data
            // add 128 to store a byte in an unsigned byte
            Math.round(EXTRUDE_SCALE * extrudeX) + 128,
            Math.round(EXTRUDE_SCALE * extrudeY) + 128,
            // The lower 6 bits of `linesofarScaled`, past the two unused bits of `z`, then the upper 8
            (linesofarScaled & 0x3F) << 2,
            linesofarScaled >> 6,
            // a_offset_normal
            Math.round(EXTRUDE_SCALE * offsetX),
            Math.round(EXTRUDE_SCALE * offsetY));

        // Constructs a second vertex buffer with higher precision line progress
        if (this.lineClips) {
            const progressRealigned = this.scaledDistance - this.lineClips.start;
            const endClipRealigned = this.lineClips.end - this.lineClips.start;
            const uvX = progressRealigned / endClipRealigned;
            this.layoutVertexArray2.emplaceBack(uvX, this.lineClipsArray.length);
        }
        if (this.heightArray) {
            this.heightArray.emplaceBack(this.vertexHeight);
            this.maxHeight = Math.max(this.maxHeight, this.vertexHeight);
        }

        const e = segment.vertexLength++;
        if (this.e1 >= 0 && this.e2 >= 0) {
            this.indexArray.emplaceBack(this.e1, e, this.e2);
            segment.primitiveLength++;
        }
        if (up) {
            this.e2 = e;
        } else {
            this.e1 = e;
        }
    }

    updateScaledDistance(): void {
        // Knowing the ratio of the full linestring covered by this tiled feature, as well
        // as the total distance (in tile units) of this tiled feature, and the distance
        // (in tile units) of the current vertex, we can determine the relative distance
        // of this vertex along the full linestring feature and scale it to [0, 2^15)
        this.scaledDistance = this.lineClips ?
            this.lineClips.start + (this.lineClips.end - this.lineClips.start) * this.distance / this.totalDistance :
            this.distance;
    }

    updateDistance(prev: Point, next: Point): void {
        this.distance += prev.dist(next);
        this.updateScaledDistance();
    }

    /**
     * Fills {@link offsetDistanceArray} for the vertices of the line that {@link addLine} added from `start` on.
     *
     * It reads the vertices back rather than tracking the offset line while they are added, so lines without
     * dashes along an offset pay nothing for it. Between two vertices of one segment, the offset line is longer than
     * the segment by the offset times the change in how far their offset vectors reach along it. The vertices of a
     * join share one position and are offset to the same corner, so the offset line gains nothing there.
     *
     * @param start - the index of the first vertex of the line in {@link layoutVertexArray}
     */
    addOffsetDistances(start: number): void {
        const {int16, int8} = this.layoutVertexArray;
        const linesofarPerDistance = this.lineClips ?
            (this.lineClips.end - this.lineClips.start) * (MAX_LINE_DISTANCE - 1) / this.totalDistance :
            1;

        let offsetDistance = 0;
        let x = 0, y = 0, offsetX = 0, offsetY = 0;
        for (let i = start; i < this.layoutVertexArray.length; i++) {
            const nextX = int16[i * 5] >> 1;
            const nextY = int16[i * 5 + 1] >> 1;
            const side = (int16[i * 5 + 1] & 1) ? -1 : 1;
            const nextOffsetX = side * int8[i * 10 + 8] / EXTRUDE_SCALE;
            const nextOffsetY = side * int8[i * 10 + 9] / EXTRUDE_SCALE;

            const dx = nextX - x;
            const dy = nextY - y;
            if (i > start && (dx !== 0 || dy !== 0)) {
                offsetDistance += ((nextOffsetX - offsetX) * dx + (nextOffsetY - offsetY) * dy) / Math.hypot(dx, dy);
            }
            this.offsetDistanceArray.emplaceBack(offsetDistance * linesofarPerDistance);

            x = nextX;
            y = nextY;
            offsetX = nextOffsetX;
            offsetY = nextOffsetY;
        }
    }

    private hasLineDasharray(layers: LineStyleLayer[]): boolean {
        for (const layer of layers) {
            const dasharrayProperty = layer.paint.get('line-dasharray');
            if (dasharrayProperty && !dasharrayProperty.isConstant()) {
                return true;
            }
        }
        return false;
    }

    /**
     * Adds the dash patterns that each layer with a data-driven `line-dasharray` needs for this feature.
     *
     * When the expression fails for a feature, it falls back to the property default, which is null for
     * `line-dasharray`. Those features get {@link DEFAULT_DASHARRAY}.
     */
    private addLineDashDependencies(layers: LineStyleLayer[], bucketFeature: BucketFeature, zoom: number, options: PopulateParameters) {
        for (const layer of layers) {
            const dasharrayProperty = layer.paint.get('line-dasharray');

            if (!dasharrayProperty || dasharrayProperty.value.kind === 'constant') {
                continue;
            }

            const round = layer.layout.get('line-cap').evaluate(bucketFeature, {}) === 'round';

            const min = {
                dasharray: dasharrayProperty.value.evaluate({zoom: zoom - 1}, bucketFeature, {}) ?? DEFAULT_DASHARRAY,
                round
            };
            const mid = {
                dasharray: dasharrayProperty.value.evaluate({zoom}, bucketFeature, {}) ?? DEFAULT_DASHARRAY,
                round
            };
            const max = {
                dasharray: dasharrayProperty.value.evaluate({zoom: zoom + 1}, bucketFeature, {}) ?? DEFAULT_DASHARRAY,
                round
            };

            const minKey = `${min.dasharray.join(',')},${min.round}`;
            const midKey = `${mid.dasharray.join(',')},${mid.round}`;
            const maxKey = `${max.dasharray.join(',')},${max.round}`;

            options.dashDependencies[minKey] = min;
            options.dashDependencies[midKey] = mid;
            options.dashDependencies[maxKey] = max;

            bucketFeature.dashes[layer.id] = {min: minKey, mid: midKey, max: maxKey};
        }
    }
}

register('LineBucket', LineBucket, {omit: ['layers', 'patternFeatures']});
