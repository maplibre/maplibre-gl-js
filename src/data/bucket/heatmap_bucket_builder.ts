import {classifyRings} from '@maplibre/maplibre-gl-style-spec';
import {addCircles} from './circle_bucket_builder.ts';
import {loadGeometry} from '../load_geometry.ts';
import {toEvaluationFeature} from '../evaluation_feature.ts';
import {EvaluationParameters} from '../../style/evaluation_parameters.ts';
import {EXTENT} from '../extent.ts';
import {clipGeometry, clipLine} from '../../symbol/clip_line.ts';
import {subdividePolygon, subdivideVertexLine} from '../../render/subdivision.ts';
import {fillLargeMeshArrays} from '../../render/fill_large_mesh_arrays.ts';

import type Point from '@mapbox/point-geometry';
import type {BucketBuilder, BucketFeature, IndexedFeature, PopulateParameters} from '../bucket.ts';
import type {CanonicalTileID} from '../../tile/tile_id.ts';
import type {SubdivisionGranularitySetting} from '../../render/subdivision_granularity_settings.ts';
import type {HeatmapBucket} from './heatmap_bucket.ts';

const EARCUT_MAX_RINGS = 500;

/**
 * The fewest cells per tile side that lines and polygons are subdivided into. Their shaders place
 * each vertex at the terrain's elevation, so a shape follows the ground only as closely as its
 * vertices are spaced; without terrain the extra vertices change nothing.
 */
const MIN_SHAPE_GRANULARITY = 16;

/** Vector tile geometry types, as `feature.type` holds them. */
const LINE_STRING = 2;
const POLYGON = 3;

/**
 * Returns the part of a polygon ring inside the tile, as a closed ring, or an empty ring when none
 * of it is inside. Every vertex of the result lies inside the tile, where the terrain under it is
 * known, so a polygon can be drawn at its elevation.
 */
function clipRingToTile(ring: Point[]): Point[] {
    const clipped = clipGeometry([ring], 3, 0, 0, EXTENT, EXTENT)[0] ?? [];
    return clipped.map(p => p.round());
}

/** Returns `ring` ending at its first point, so that drawn as a line it goes all the way round. */
function closeRing(ring: Point[]): Point[] {
    if (ring.length < 2 || ring[0].equals(ring[ring.length - 1])) return ring;
    return [...ring, ring[0]];
}

/**
 * @internal
 * Builds a {@link HeatmapBucket} on the worker: a quad for each point, and lines and polygons as
 * `heatmap-geometry-mode` asks.
 */
export class HeatmapBucketBuilder implements BucketBuilder {
    private readonly bucket: HeatmapBucket;
    readonly hasDependencies = false;

    constructor(bucket: HeatmapBucket) {
        this.bucket = bucket;
    }

    populate(features: IndexedFeature[], options: PopulateParameters, canonical: CanonicalTileID): void {
        const layer = this.bucket.layers[0];
        const globalProperties = new EvaluationParameters(this.bucket.zoom);
        const needGeometry = layer._featureFilter.needGeometry;
        for (const {feature, id, index, sourceLayerIndex} of features) {
            const evaluationFeature = toEvaluationFeature(feature, needGeometry);
            if (!layer._featureFilter.filter(globalProperties, evaluationFeature, canonical)) continue;

            const geometry = needGeometry ? evaluationFeature.geometry : loadGeometry(feature);
            const bucketFeature: BucketFeature = {
                id,
                properties: feature.properties,
                type: feature.type,
                sourceLayerIndex,
                index,
                geometry,
                patterns: {}
            };
            this.addFeature(bucketFeature, geometry, index, canonical, options.subdivisionGranularity);
            options.featureIndex.insert(feature, geometry, index, sourceLayerIndex, this.bucket.index);
        }
    }

    build(): HeatmapBucket {
        return this.bucket;
    }

    private addFeature(feature: BucketFeature, geometry: Point[][], index: number, canonical: CanonicalTileID, subdivisionGranularity: SubdivisionGranularitySetting): void {
        const layer = this.bucket.layers[0];
        if (layer.isFillingPolygons() && feature.type === POLYGON) {
            this.addPolygonFeature(feature, geometry, index, canonical, subdivisionGranularity);
        } else if (layer.isSpreadingLines() && feature.type === POLYGON) {
            this.addLineFeature(feature, geometry.map(closeRing), index, canonical, subdivisionGranularity);
        } else if (layer.isSpreadingLines() && feature.type === LINE_STRING) {
            this.addLineFeature(feature, geometry, index, canonical, subdivisionGranularity);
        } else {
            this.addPointFeature(feature, geometry, index, canonical, subdivisionGranularity);
        }
    }

    /**
     * Adds a quad for each vertex of the feature, subdivided so that its kernel follows the globe:
     * heatmap kernels are usually large, and lie flat on the map.
     */
    private addPointFeature(feature: BucketFeature, geometry: Point[][], index: number, canonical: CanonicalTileID, subdivisionGranularity: SubdivisionGranularitySetting): void {
        const {points} = this.bucket;
        addCircles(points, geometry, subdivisionGranularity.circle);
        points.programConfigurations.populatePaintArrays(points.layoutVertexArray.length, feature, index, {imagePositions: {}, canonical});
    }

    /**
     * Adds one quad per segment of each line, clipped to the tile and subdivided so that it follows
     * the globe. Joins need no geometry of their own: the kernel integrated along a polyline is the sum
     * of its integrals along the segments.
     */
    private addLineFeature(feature: BucketFeature, geometry: Point[][], index: number, canonical: CanonicalTileID, subdivisionGranularity: SubdivisionGranularitySetting): void {
        const granularity = Math.max(subdivisionGranularity.line.getGranularityForZoomLevel(canonical.z), MIN_SHAPE_GRANULARITY);
        // A segment along the tile's right or bottom edge is left out: the tile beside it holds the
        // same segment on its left or top edge, so it is drawn once rather than by both tiles.
        const subdivided = geometry.map(line => subdivideVertexLine(line, granularity));
        for (const points of clipLine(subdivided, 0, 0, EXTENT, EXTENT)) {
            for (let i = 0; i < points.length - 1; i++) {
                this.addLineSegment(points[i], points[i + 1]);
            }
        }
        this.bucket.lines.programConfigurations.populatePaintArrays(this.bucket.lines.layoutVertexArray.length, feature, index, {imagePositions: {}, canonical});
    }

    private addLineSegment(a: Point, b: Point): void {
        const x0 = Math.round(a.x), y0 = Math.round(a.y), x1 = Math.round(b.x), y1 = Math.round(b.y);
        if (x0 === x1 && y0 === y1) return;

        const {layoutVertexArray, indexArray, segments} = this.bucket.lines;
        const segment = segments.prepareSegment(4, layoutVertexArray, indexArray);
        const first = segment.vertexLength;
        layoutVertexArray.emplaceBack(x0, y0, x1, y1, 0, -1);
        layoutVertexArray.emplaceBack(x0, y0, x1, y1, 0, 1);
        layoutVertexArray.emplaceBack(x0, y0, x1, y1, 1, -1);
        layoutVertexArray.emplaceBack(x0, y0, x1, y1, 1, 1);
        indexArray.emplaceBack(first, first + 1, first + 2);
        indexArray.emplaceBack(first + 1, first + 3, first + 2);
        segment.vertexLength += 4;
        segment.primitiveLength += 2;
    }

    /**
     * Triangulates the part of each polygon inside the tile, subdivided to follow the globe and the
     * terrain, and records the radius it is drawn with.
     */
    private addPolygonFeature(feature: BucketFeature, geometry: Point[][], index: number, canonical: CanonicalTileID, subdivisionGranularity: SubdivisionGranularitySetting): void {
        const granularity = Math.max(subdivisionGranularity.fill.getGranularityForZoomLevel(canonical.z), MIN_SHAPE_GRANULARITY);
        const {layoutVertexArray: vertexArray, indexArray, segments} = this.bucket.fills;
        for (const polygon of classifyRings(geometry, EARCUT_MAX_RINGS)) {
            const outer = clipRingToTile(polygon[0]);
            if (outer.length < 4) continue;
            const holes = polygon.slice(1).map(clipRingToTile).filter(ring => ring.length >= 4);
            const subdivided = subdividePolygon([outer, ...holes], canonical, granularity, false);
            fillLargeMeshArrays(
                (x, y) => vertexArray.emplaceBack(x, y),
                segments,
                vertexArray,
                indexArray,
                subdivided.verticesFlattened,
                subdivided.indicesTriangles
            );
        }
        this.bucket.fills.programConfigurations.populatePaintArrays(vertexArray.length, feature, index, {imagePositions: {}, canonical});
        for (const layer of this.bucket.layers) this.bucket.recordPolygonRadius(layer, feature, {}, canonical);
        if (feature.id !== undefined) this.bucket.polygonFeatures.add(feature.id, index, 0, 0);
    }
}
