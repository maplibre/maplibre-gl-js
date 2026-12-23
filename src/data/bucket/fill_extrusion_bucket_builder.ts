import {type Segment, SegmentVector} from '../segment.ts';
import {isBoundaryEdge, isEntirelyOutside} from '../extent_bounds.ts';
import {VectorTileFeature} from '@mapbox/vector-tile';
import {classifyRings} from '@maplibre/maplibre-gl-style-spec';
import {hasPattern, addPatternDependencies} from './pattern_bucket_features.ts';
import {loadGeometry} from '../load_geometry.ts';
import {toEvaluationFeature} from '../evaluation_feature.ts';
import {EvaluationParameters} from '../../style/evaluation_parameters.ts';
import {subdividePolygon, subdivideVertexLine} from '../../render/subdivision.ts';
import {fillLargeMeshArrays} from '../../render/fill_large_mesh_arrays.ts';
import {getTileUnitsForMeters, roundPolygonCornersIfNeeded, roundedWallNormals} from './round_polygon_corners.ts';
import {EARCUT_MAX_RINGS, getFillExtrusionPolygonCentroid, type FillExtrusionBucket} from './fill_extrusion_bucket.ts';

import type {CanonicalTileID} from '../../tile/tile_id.ts';
import type {
    BucketBuilder,
    BucketFeature,
    BucketDependencyParameters,
    IndexedFeature,
    PopulateParameters
} from '../bucket.ts';
import type Point from '@mapbox/point-geometry';
import type {ImagePosition} from '../../render/image_atlas.ts';
import type {SubdivisionGranularitySetting} from '../../render/subdivision_granularity_settings.ts';

const FACTOR = Math.pow(2, 13);
const ROOF_NORMAL_Z = FACTOR * 2;
const MAX_WALL_LENGTH = 16383;

/** `z` is stored as is: {@link ROOF_NORMAL_Z} for roofs, {@link wallEndData} for walls. */
function addVertex(vertexArray, x, y, nx, ny, z, t, e) {
    vertexArray.emplaceBack(
        // a_pos
        x,
        y,
        // a_normal_ed: 3-component normal and 1-component edgedistance
        Math.floor(nx * FACTOR) * 2 + t,
        ny * FACTOR * 2,
        z,
        // edgedistance (used for wrapping patterns around extrusion sides)
        Math.round(e)
    );
}

/**
 * Packs the ground occlusion data of one wall end into `a_normal_ed.z`: the sign marks the first end,
 * bit 0 a convex corner, the other bits the wall's length in tile units.
 */
function wallEndData(isFirstEnd: boolean, length: number, isConvex: boolean): number {
    const data = 2 * Math.min(Math.round(length), MAX_WALL_LENGTH) + (isConvex ? 1 : 0);
    return isFirstEnd ? data : -data;
}

/** Whether the outline turns convex at `corner`, i.e. `neighbour` lies on the side `inwardNormal` points to. */
function isConvexCorner(corner: Point, neighbour: Point | undefined, inwardNormal: Point): boolean {
    if (!neighbour || isBoundaryEdge(corner, neighbour)) return false;
    return (neighbour.x - corner.x) * inwardNormal.x + (neighbour.y - corner.y) * inwardNormal.y > 0;
}

/** The nearest point before (`step = -1`) or after (`step = 1`) `index` that differs from it, wrapping around a closed ring. */
function distinctNeighbour(geometry: Point[], index: number, step: 1 | -1): Point | undefined {
    const last = geometry.length - 1;
    const isRing = last > 0 && geometry[0].equals(geometry[last]);
    const point = geometry[index];
    for (let i = index + step, visited = 0; visited < last; i += step, visited++) {
        if (isRing) {
            if (i > last) i = 1;
            else if (i < 0) i = last - 1;
        } else if (i < 0 || i > last) {
            return undefined;
        }
        if (!geometry[i].equals(point)) return geometry[i];
    }
    return undefined;
}

/**
 * @internal
 * Builds a {@link FillExtrusionBucket} on the worker.
 */
export class FillExtrusionBucketBuilder implements BucketBuilder {
    private readonly bucket: FillExtrusionBucket;
    hasDependencies: boolean;
    features: BucketFeature[];

    constructor(bucket: FillExtrusionBucket) {
        this.bucket = bucket;
        this.hasDependencies = false;
    }

    populate(features: IndexedFeature[], options: PopulateParameters, canonical: CanonicalTileID): void {
        this.features = [];
        this.hasDependencies = hasPattern('fill-extrusion', this.bucket.layers, options);

        const globalProperties = new EvaluationParameters(this.bucket.zoom);
        const layer = this.bucket.layers[0];
        const roundedCornerDistanceInMeters = layer.layout.get('fill-extrusion-rounded-corner-distance');
        const roundedCornerDistance = roundedCornerDistanceInMeters > 0 ? getTileUnitsForMeters(roundedCornerDistanceInMeters, canonical) : 0;
        const needGeometry = layer._featureFilter.needGeometry;

        for (const {feature, id, index, sourceLayerIndex} of features) {
            const evaluationFeature = toEvaluationFeature(feature, needGeometry);

            if (!layer._featureFilter.filter(globalProperties, evaluationFeature, canonical)) continue;

            const rawGeometry = needGeometry ? evaluationFeature.geometry : loadGeometry(feature);
            const geometry = roundPolygonCornersIfNeeded(rawGeometry, roundedCornerDistance);

            const bucketFeature: BucketFeature = {
                id,
                sourceLayerIndex,
                index,
                geometry,
                properties: feature.properties,
                type: feature.type,
                patterns: {}
            };

            if (this.hasDependencies) {
                this.features.push(addPatternDependencies('fill-extrusion', this.bucket.layers, bucketFeature, {zoom: this.bucket.zoom}, options));
            } else {
                this.addFeature(bucketFeature, bucketFeature.geometry, index, canonical, {}, options.subdivisionGranularity);
            }

            options.featureIndex.insert(feature, bucketFeature.geometry, index, sourceLayerIndex, this.bucket.index, true);
        }
    }

    build(dependencies?: BucketDependencyParameters): FillExtrusionBucket {
        if (!this.hasDependencies) return this.bucket;

        const {options, canonical, patternPositions} = dependencies;
        for (const feature of this.features) {
            const {geometry} = feature;
            this.addFeature(feature, geometry, feature.index, canonical, patternPositions, options.subdivisionGranularity);
        }
        return this.bucket;
    }

    addFeature(feature: BucketFeature, geometry: Point[][], index: number, canonical: CanonicalTileID, imagePositions: {[_: string]: ImagePosition}, subdivisionGranularity: SubdivisionGranularitySetting): void {
        for (const polygon of classifyRings(geometry, EARCUT_MAX_RINGS)) {
            const oldVertexCount = this.bucket.layoutVertexArray.length;
            this.processPolygon(canonical, feature, polygon, subdivisionGranularity);

            const addedVertices = this.bucket.layoutVertexArray.length - oldVertexCount;
            if (addedVertices === 0) continue;

            // Compute polygon centroid to calculate elevation in GPU
            const centroid = getFillExtrusionPolygonCentroid(polygon);

            for (let i = 0; i < addedVertices; i++) {
                this.bucket.centroidVertexArray.emplaceBack(
                    centroid.x,
                    centroid.y
                );
            }
        }

        this.bucket.programConfigurations.populatePaintArrays(this.bucket.layoutVertexArray.length, feature, index, {imagePositions, canonical});
    }

    private processPolygon(
        canonical: CanonicalTileID,
        feature: BucketFeature,
        polygon: Point[][],
        subdivisionGranularity: SubdivisionGranularitySetting
    ): void {
        if (polygon.length < 1) {
            return;
        }

        if (isEntirelyOutside(polygon[0])) {
            return;
        }

        const segmentReference = {
            segment: this.bucket.segments.prepareSegment(4, this.bucket.layoutVertexArray, this.bucket.indexArray)
        };
        const granularity = subdivisionGranularity.fill.getGranularityForZoomLevel(canonical.z);
        const isPolygon = VectorTileFeature.types[feature.type] === 'Polygon';

        for (const ring of polygon) {
            if (isEntirelyOutside(ring)) {
                continue;
            }

            const subdividedRing = subdivideVertexLine(ring, granularity, isPolygon);
            this._generateSideFaces(subdividedRing, segmentReference);
        }

        // Only triangulate and draw the area of the feature if it is a polygon
        // Other feature types (e.g. LineString) do not have area, so triangulation is pointless / undefined
        if (!isPolygon)
            return;

        // Do not generate outlines, since outlines already got subdivided earlier.
        const subdividedPolygon = subdividePolygon(polygon, canonical, granularity, false);
        const vertexArray = this.bucket.layoutVertexArray;

        fillLargeMeshArrays(
            (x, y) => {
                addVertex(vertexArray, x, y, 0, 0, ROOF_NORMAL_Z, 1, 0);
            },
            this.bucket.segments,
            this.bucket.layoutVertexArray,
            this.bucket.indexArray,
            subdividedPolygon.verticesFlattened,
            subdividedPolygon.indicesTriangles
        );
    }

    /**
     * Generates side faces for the supplied geometry. Assumes `geometry` to be a line string, like the output of {@link subdivideVertexLine}.
     * For rings, it is assumed that the first and last vertex of `geometry` are equal.
     */
    private _generateSideFaces(geometry: Point[], segmentReference: {segment: Segment}): void {
        let edgeDistance = 0;
        const hasRoundedCorners = this.bucket.layers[0].layout.get('fill-extrusion-rounded-corner-distance') > 0;
        const wallNormals = hasRoundedCorners ? roundedWallNormals(geometry) : null;

        for (let p = 1; p < geometry.length; p++) {
            const p1 = geometry[p];
            const p2 = geometry[p - 1];

            if (isBoundaryEdge(p1, p2) || (wallNormals && !wallNormals[p])) {
                continue;
            }

            if (segmentReference.segment.vertexLength + 4 > SegmentVector.MAX_VERTEX_ARRAY_LENGTH) {
                segmentReference.segment = this.bucket.segments.prepareSegment(4, this.bucket.layoutVertexArray, this.bucket.indexArray);
            }

            const perp = p1.sub(p2)._perp()._unit();
            const {start, end} = wallNormals ? wallNormals[p] : {start: perp, end: perp};
            const dist = p2.dist(p1);
            if (edgeDistance + dist > 32768) edgeDistance = 0;

            const firstEnd = wallEndData(true, dist, !wallNormals && isConvexCorner(p1, distinctNeighbour(geometry, p, 1), perp));
            const secondEnd = wallEndData(false, dist, !wallNormals && isConvexCorner(p2, distinctNeighbour(geometry, p - 1, -1), perp));

            addVertex(this.bucket.layoutVertexArray, p1.x, p1.y, end.x, end.y, firstEnd, 0, edgeDistance);
            addVertex(this.bucket.layoutVertexArray, p1.x, p1.y, end.x, end.y, firstEnd, 1, edgeDistance);

            edgeDistance += dist;

            addVertex(this.bucket.layoutVertexArray, p2.x, p2.y, start.x, start.y, secondEnd, 0, edgeDistance);
            addVertex(this.bucket.layoutVertexArray, p2.x, p2.y, start.x, start.y, secondEnd, 1, edgeDistance);

            const bottomRight = segmentReference.segment.vertexLength;

            // ┌──────┐
            // │ 0  1 │ Counter-clockwise winding order.
            // │      │ Triangle 1: 0 => 2 => 1
            // │ 2  3 │ Triangle 2: 1 => 2 => 3
            // └──────┘
            this.bucket.indexArray.emplaceBack(bottomRight, bottomRight + 2, bottomRight + 1);
            this.bucket.indexArray.emplaceBack(bottomRight + 1, bottomRight + 2, bottomRight + 3);

            segmentReference.segment.vertexLength += 4;
            segmentReference.segment.primitiveLength += 2;
        }
    }
}
