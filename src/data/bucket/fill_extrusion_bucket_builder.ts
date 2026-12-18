import {PosArray} from '../array_types.g.ts';
import {type Segment, SegmentVector} from '../segment.ts';
import {EXTENT} from '../extent.ts';
import {isBoundaryEdge, isEntirelyOutside, isHeldWholeByEveryTile} from '../extent_bounds.ts';
import {VectorTileFeature} from '@mapbox/vector-tile';
import {classifyRings} from '@maplibre/maplibre-gl-style-spec';
import Point from '@mapbox/point-geometry';
import {hasPattern, addPatternDependencies} from './pattern_bucket_features.ts';
import {loadGeometry, scaleToExtent} from '../load_geometry.ts';
import {toEvaluationFeature} from '../evaluation_feature.ts';
import {EvaluationParameters} from '../../style/evaluation_parameters.ts';
import {subdividePolygon, subdivideVertexLine} from '../../render/subdivision.ts';
import {fillLargeMeshArrays} from '../../render/fill_large_mesh_arrays.ts';
import {getTileUnitsForMeters, roundPolygonCornersIfNeeded, roundedWallNormals} from './round_polygon_corners.ts';
import {EARCUT_MAX_RINGS, getFillExtrusionPolygonCentroid, roofMetersPerTileUnit, type FillExtrusionBucket} from './fill_extrusion_bucket.ts';
import {buildOutlineFrame, type RoofFrame} from './roof/roof_frame.ts';
import {buildRoof, clipRoofMesh, type RoofGeometry} from './roof/build_roof.ts';
import {evaluateRoofShape, evaluateRoofStyle, usesOutlineFrame, type RoofInput, type RoofMesh, type RoofStyle, type WallStop} from './roof/roof_shapes.ts';
import {getSlicedPolygons, type SlicedPolygons} from '../../source/vector_tile_overzoomed.ts';

import type {CanonicalTileID} from '../../tile/tile_id.ts';
import type {
    BucketBuilder,
    BucketFeature,
    BucketDependencyParameters,
    IndexedFeature,
    PopulateParameters
} from '../bucket.ts';
import type {ImagePosition} from '../../render/image_atlas.ts';
import type {SubdivisionGranularitySetting} from '../../render/subdivision_granularity_settings.ts';

const FACTOR = Math.pow(2, 13);
const INT16_MIN = -32768;
const INT16_MAX = 32767;
const ORDINARY_VERTEX = -1;
const PAINT_ONLY_HEIGHT = -1;
const UNIT_RISE = 1;
const FLAT_ROOF_STYLE: RoofStyle = {shape: 'flat'};

function addVertex(vertexArray, x, y, nx, ny, nz, t, e) {
    vertexArray.emplaceBack(
        // a_pos
        x,
        y,
        // a_normal_ed: 3-component normal and 1-component edgedistance
        Math.floor(nx * FACTOR) * 2 + t,
        ny * FACTOR * 2,
        nz * FACTOR * 2,
        // edgedistance (used for wrapping patterns around extrusion sides)
        Math.round(e)
    );
}

/** Packed `a_roof.y`: pitch in cm, −1 when only paint can supply a rise, 0 for a level fallback. */
function storedRoofHeight(geometry: RoofGeometry | null, styledRoofHeight: number | undefined): number {
    if (!geometry || geometry.roofHeight <= 0) return 0;
    if (styledRoofHeight !== undefined) return PAINT_ONLY_HEIGHT;
    return Math.max(1, Math.min(INT16_MAX, Math.round(geometry.roofHeight * 100)));
}

function encodeRoofFraction(fraction: number): number {
    if (fraction < 0) return ORDINARY_VERTEX;
    return Math.round(Math.max(0, Math.min(1, fraction)) * INT16_MAX);
}

function clampInt16(value: number): number {
    return Math.max(INT16_MIN, Math.min(INT16_MAX, value));
}

type ExtrudedPolygon = {footprint: Point[][]; whole: boolean};

type WallStrip = {
    segment: Segment;
    roofHeight: number;
    distance: number;
    startNx: number;
    startNy: number;
    endNx: number;
    endNy: number;
};

type FillExtrusionFeature = BucketFeature & {
    roofStyle?: RoofStyle;
    roofPolygons?: ExtrudedPolygon[];
    roofFrame?: RoofFrame;
};

function extrudedPolygons(geometry: Point[][], isWhole: (outer: Point[]) => boolean): ExtrudedPolygon[] {
    return classifyRings(geometry, EARCUT_MAX_RINGS).map((footprint) => ({footprint, whole: isWhole(footprint[0] ?? [])}));
}

function slicedRoofPolygons(sliced: SlicedPolygons, extent: number): ExtrudedPolygon[] {
    return [
        ...sliced.whole.map((polygon) => ({footprint: scaleToExtent(polygon, extent), whole: true})),
        ...sliced.pieces.flatMap((polygon) => extrudedPolygons(scaleToExtent(polygon, extent), () => false)),
    ];
}

/** Clips segment `(a, b)` to `[min, max]` on both axes, returning `null` when outside or degenerate. */
function clipSegmentToSquare(a: Point, b: Point, min: number, max: number): [Point, Point] | null {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    let t0 = 0;
    let t1 = 1;

    if (dx === 0) {
        if (a.x < min || a.x > max) return null;
    } else {
        const tx0 = (min - a.x) / dx;
        const tx1 = (max - a.x) / dx;
        t0 = Math.max(t0, Math.min(tx0, tx1));
        t1 = Math.min(t1, Math.max(tx0, tx1));
    }

    if (dy === 0) {
        if (a.y < min || a.y > max) return null;
    } else {
        const ty0 = (min - a.y) / dy;
        const ty1 = (max - a.y) / dy;
        t0 = Math.max(t0, Math.min(ty0, ty1));
        t1 = Math.min(t1, Math.max(ty0, ty1));
    }

    if (t1 - t0 < 1e-9) return null;
    return [
        t0 === 0 ? a : new Point(a.x + dx * t0, a.y + dy * t0),
        t1 === 1 ? b : new Point(a.x + dx * t1, a.y + dy * t1),
    ];
}

/**
 * @internal
 * Builds a {@link FillExtrusionBucket} on the worker.
 */
export class FillExtrusionBucketBuilder implements BucketBuilder {
    private readonly bucket: FillExtrusionBucket;
    private readonly needsPitch: boolean;
    private readonly needsPaintedRise: boolean;
    hasDependencies: boolean;
    features: FillExtrusionFeature[];

    constructor(bucket: FillExtrusionBucket) {
        this.bucket = bucket;
        this.hasDependencies = false;
        const mayDrawRoofs = bucket.layers[0].mayDrawPitchedRoofs();
        this.needsPitch = mayDrawRoofs && bucket.layers.some(layer => layer.roofHeightMode() === 'pitch');
        this.needsPaintedRise = mayDrawRoofs && bucket.layers.some(layer => layer.roofHeightMode() === 'paint');
    }

    populate(features: IndexedFeature[], options: PopulateParameters, canonical: CanonicalTileID): void {
        this.features = [];
        this.hasDependencies = hasPattern('fill-extrusion', this.bucket.layers, options);

        const globalProperties = new EvaluationParameters(this.bucket.zoom);
        const layer = this.bucket.layers[0];
        const mayDrawRoofs = this.needsPitch || this.needsPaintedRise;
        const roundedCornerDistanceInMeters = layer.layout.get('fill-extrusion-rounded-corner-distance');
        const roundedCornerDistance = roundedCornerDistanceInMeters > 0 ? getTileUnitsForMeters(roundedCornerDistanceInMeters, canonical) : 0;
        const checkZeroHeightShape = !mayDrawRoofs && roundedCornerDistance > 0 && layer.mayDrawPitchedRoofs();
        const needGeometry = layer._featureFilter.needGeometry;

        for (const {feature, id, index, sourceLayerIndex} of features) {
            const evaluationFeature = toEvaluationFeature(feature, needGeometry);

            if (!layer._featureFilter.filter(globalProperties, evaluationFeature, canonical)) continue;

            const rawGeometry = needGeometry ? evaluationFeature.geometry : loadGeometry(feature);
            const bucketFeature: FillExtrusionFeature = {
                id,
                sourceLayerIndex,
                index,
                geometry: rawGeometry,
                properties: feature.properties,
                type: feature.type,
                patterns: {}
            };

            const roofStyle = mayDrawRoofs ? evaluateRoofStyle(bucketFeature, layer, canonical) : FLAT_ROOF_STYLE;
            const pitchedShape = roofStyle.shape !== 'flat';
            if (mayDrawRoofs) bucketFeature.roofStyle = roofStyle;
            const flat = checkZeroHeightShape ? evaluateRoofShape(bucketFeature, layer, canonical) === 'flat' : !pitchedShape;
            if (flat && roundedCornerDistance > 0) bucketFeature.geometry = roundPolygonCornersIfNeeded(rawGeometry, roundedCornerDistance);
            const sliced = pitchedShape ? getSlicedPolygons(feature) : undefined;
            if (sliced) bucketFeature.roofPolygons = slicedRoofPolygons(sliced, feature.extent);
            const outline = options.roofOutlines?.[layer.sourceLayer]?.[String(id)];
            if (outline && usesOutlineFrame(roofStyle.shape)) bucketFeature.roofFrame = buildOutlineFrame(outline, roofStyle.direction);

            if (this.hasDependencies) {
                this.features.push(addPatternDependencies('fill-extrusion', this.bucket.layers, bucketFeature, {zoom: this.bucket.zoom}, options));
            } else {
                this.addFeature(bucketFeature, bucketFeature.geometry, index, canonical, {}, options.subdivisionGranularity, roofStyle);
            }

            options.featureIndex.insert(feature, bucketFeature.geometry, index, sourceLayerIndex, this.bucket.index, true, bucketFeature.roofFrame);
        }
    }

    build(dependencies?: BucketDependencyParameters): FillExtrusionBucket {
        if (!this.hasDependencies) return this.bucket;

        const {options, canonical, patternPositions} = dependencies;
        for (const feature of this.features) {
            this.addFeature(feature, feature.geometry, feature.index, canonical, patternPositions, options.subdivisionGranularity, feature.roofStyle);
        }
        return this.bucket;
    }

    addFeature(
        feature: FillExtrusionFeature,
        geometry: Point[][],
        index: number,
        canonical: CanonicalTileID,
        imagePositions: Record<string, ImagePosition>,
        subdivisionGranularity: SubdivisionGranularitySetting,
        roofStyle: RoofStyle = FLAT_ROOF_STYLE,
    ): void {
        const bucket = this.bucket;
        if (roofStyle.shape === 'flat') {
            for (const footprint of classifyRings(geometry, EARCUT_MAX_RINGS)) {
                const oldVertexCount = bucket.layoutVertexArray.length;
                this.processPolygon(canonical, feature, footprint, subdivisionGranularity, null);
                this.addCentroids(footprint, bucket.layoutVertexArray.length - oldVertexCount);
            }
            bucket.programConfigurations.populatePaintArrays(bucket.layoutVertexArray.length, feature, index, {imagePositions, canonical});
            return;
        }

        const polygons = feature.roofPolygons ?? this.roofPolygons(geometry);

        for (const polygon of polygons) {
            const oldVertexCount = bucket.layoutVertexArray.length;
            const roofInput = this.roofInputFor(polygon, roofStyle, feature.roofFrame, canonical);
            this.processPolygon(canonical, feature, polygon.footprint, subdivisionGranularity, roofInput);
            this.addCentroids(polygon.footprint, bucket.layoutVertexArray.length - oldVertexCount, roofInput?.frame);
        }

        bucket.programConfigurations.populatePaintArrays(bucket.layoutVertexArray.length, feature, index, {imagePositions, canonical});
    }

    private enableRoofAttributes(): void {
        const bucket = this.bucket;
        if (bucket.usesRoofAttributes) return;
        bucket.usesRoofAttributes = true;
        bucket.roofVertexArray = new PosArray();
        const missing = bucket.layoutVertexArray.length;
        for (let i = 0; i < missing; i++) {
            bucket.roofVertexArray.emplaceBack(ORDINARY_VERTEX, 0);
        }
    }

    private addLayoutVertex(
        x: number,
        y: number,
        nx: number,
        ny: number,
        nz: number,
        t: number,
        e: number,
        roofFraction: number,
        roofHeight: number,
    ): void {
        addVertex(this.bucket.layoutVertexArray, Math.round(x), Math.round(y), nx, ny, nz, t, e);
        if (this.bucket.usesRoofAttributes) {
            this.bucket.roofVertexArray.emplaceBack(encodeRoofFraction(roofFraction), roofHeight);
        }
    }

    private roofPolygons(geometry: Point[][]): ExtrudedPolygon[] {
        return extrudedPolygons(geometry, (outer) => isHeldWholeByEveryTile(outer, this.bucket.tileBuffer));
    }

    /** A split polygon without a shared frame can only take a painted rise. */
    private roofInputFor({footprint, whole}: ExtrudedPolygon, style: RoofStyle, sharedFrame: RoofFrame | undefined, canonical: CanonicalTileID): RoofInput | null {
        const frame = whole ? undefined : sharedFrame;
        const canDerivePitch = whole || !!frame;
        if (!canDerivePitch && !this.needsPaintedRise) return null;
        const metersPerTileUnit = canonical && canDerivePitch ? roofMetersPerTileUnit(footprint, canonical, frame) : 1;
        return {
            ...style, footprint, frame, clipped: !whole, metersPerTileUnit,
            roofHeight: this.needsPitch && canDerivePitch ? undefined : UNIT_RISE,
        };
    }

    /** Gives each of the `addedVertices` just emitted for `polygon` the point at which the GPU samples its terrain elevation. */
    private addCentroids(polygon: Point[][], addedVertices: number, frame?: RoofFrame): void {
        if (addedVertices === 0) return;
        const centroid = getFillExtrusionPolygonCentroid(polygon, frame);
        const x = clampInt16(centroid.x);
        const y = clampInt16(centroid.y);
        for (let i = 0; i < addedVertices; i++) {
            this.bucket.centroidVertexArray.emplaceBack(x, y);
        }
    }

    private processPolygon(
        canonical: CanonicalTileID,
        feature: BucketFeature,
        polygon: Point[][],
        subdivisionGranularity: SubdivisionGranularitySetting,
        roofInput: RoofInput | null,
    ): void {
        if (polygon.length < 1 || isEntirelyOutside(polygon[0])) {
            return;
        }

        const bucket = this.bucket;
        const granularity = subdivisionGranularity.fill.getGranularityForZoomLevel(canonical.z);
        const isPolygon = VectorTileFeature.types[feature.type] === 'Polygon';

        const subdividedFootprint: Point[][] = [];
        let roofGeometry: RoofGeometry | null = null;
        const whole = roofInput !== null && !roofInput.clipped;

        if (roofInput) {
            this.enableRoofAttributes();
            for (const ring of polygon) {
                subdividedFootprint.push(ring.length === 0 ? ring : subdivideVertexLine(ring, granularity, isPolygon));
            }
            roofGeometry = buildRoof({...roofInput, footprint: subdividedFootprint});
        }
        const roofHeight = storedRoofHeight(roofGeometry, roofInput?.roofHeight);
        const wallProfile = roofGeometry?.wallProfile ?? null;
        const wall: WallStrip = {
            segment: bucket.segments.prepareSegment(4, bucket.layoutVertexArray, bucket.indexArray),
            roofHeight, distance: 0, startNx: 0, startNy: 0, endNx: 0, endNy: 0,
        };

        for (let ringIndex = 0; ringIndex < polygon.length; ringIndex++) {
            const ring = polygon[ringIndex];
            if (ring.length === 0 || (!whole && isEntirelyOutside(ring))) {
                continue;
            }

            const subdividedRing = roofInput
                ? subdividedFootprint[ringIndex]
                : subdivideVertexLine(ring, granularity, isPolygon);

            this._generateSideFaces(subdividedRing, wall, wallProfile, whole);
        }

        // Only triangulate and draw the area of the feature if it is a polygon
        // Other feature types (e.g. LineString) do not have area, so triangulation is pointless / undefined
        if (!isPolygon)
            return;

        if (roofGeometry) {
            this._emitRoofCap(clipRoofMesh(roofGeometry, -bucket.tileBuffer, EXTENT + bucket.tileBuffer), roofHeight);
            return;
        }

        // Do not generate outlines, since outlines already got subdivided earlier.
        const subdividedPolygon = subdividePolygon(polygon, canonical, granularity, false);
        fillLargeMeshArrays(
            (x, y) => {
                this.addLayoutVertex(x, y, 0, 0, 1, 1, 0, 1, 0);
            },
            bucket.segments,
            bucket.layoutVertexArray,
            bucket.indexArray,
            subdividedPolygon.verticesFlattened,
            subdividedPolygon.indicesTriangles
        );
    }

    private _emitRoofCap(mesh: RoofMesh, roofHeight: number): void {
        if (mesh.positions.length === 0) return;
        fillLargeMeshArrays(
            (x, y, v) => {
                const nx = mesh.normals[v * 3];
                const ny = mesh.normals[v * 3 + 1];
                const nz = mesh.normals[v * 3 + 2];
                this.addLayoutVertex(x, y, nx, ny, nz, 1, 0, mesh.fractions[v], roofHeight);
            },
            this.bucket.segments,
            this.bucket.layoutVertexArray,
            this.bucket.indexArray,
            mesh.positions,
            mesh.indices,
        );
    }

    private _emitWallQuad(
        wall: WallStrip,
        p0: Point,
        p1: Point,
        dist: number,
        f0 = ORDINARY_VERTEX,
        f1 = ORDINARY_VERTEX,
    ): void {
        const bucket = this.bucket;
        if (wall.segment.vertexLength + 4 > SegmentVector.MAX_VERTEX_ARRAY_LENGTH) {
            wall.segment = bucket.segments.prepareSegment(4, bucket.layoutVertexArray, bucket.indexArray);
        }
        const {segment, roofHeight, startNx, startNy, endNx, endNy} = wall;
        if (wall.distance + dist > 32768) wall.distance = 0;

        this.addLayoutVertex(p1.x, p1.y, endNx, endNy, 0, 0, wall.distance, ORDINARY_VERTEX, roofHeight);
        this.addLayoutVertex(p1.x, p1.y, endNx, endNy, 0, 1, wall.distance, f1, roofHeight);

        wall.distance += dist;

        this.addLayoutVertex(p0.x, p0.y, startNx, startNy, 0, 0, wall.distance, ORDINARY_VERTEX, roofHeight);
        this.addLayoutVertex(p0.x, p0.y, startNx, startNy, 0, 1, wall.distance, f0, roofHeight);

        const bottomRight = segment.vertexLength;

        // ┌──────┐
        // │ 0  1 │ Counter-clockwise winding order.
        // │      │ Triangle 1: 0 => 2 => 1
        // │ 2  3 │ Triangle 2: 1 => 2 => 3
        // └──────┘
        bucket.indexArray.emplaceBack(bottomRight, bottomRight + 2, bottomRight + 1);
        bucket.indexArray.emplaceBack(bottomRight + 1, bottomRight + 2, bottomRight + 3);

        segment.vertexLength += 4;
        segment.primitiveLength += 2;
    }

    /**
     * Generates side faces for the supplied geometry. Assumes `geometry` to be a line string, like the output of {@link subdivideVertexLine}.
     * For rings, it is assumed that the first and last vertex of `geometry` are equal.
     */
    private _generateSideFaces(
        geometry: Point[],
        wall: WallStrip,
        wallProfile: ((a: Point, b: Point) => WallStop[]) | null = null,
        whole = false,
    ): void {
        wall.distance = 0;
        const tileBuffer = this.bucket.tileBuffer;
        const hasRoundedCorners = !wallProfile && this.bucket.layers[0].layout.get('fill-extrusion-rounded-corner-distance') > 0;
        const wallNormals = hasRoundedCorners ? roundedWallNormals(geometry) : null;

        for (let p = 1; p < geometry.length; p++) {
            let a = geometry[p - 1];
            let b = geometry[p];
            if (whole) {
                const clipped = clipSegmentToSquare(a, b, -tileBuffer, EXTENT + tileBuffer);
                if (!clipped) continue;
                [a, b] = clipped;
            } else if (isBoundaryEdge(b, a) || (wallNormals && !wallNormals[p])) {
                continue;
            }

            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const edgeLen = Math.sqrt(dx * dx + dy * dy);
            const nx = -dy / edgeLen;
            const ny = dx / edgeLen;
            const normals = wallNormals?.[p];
            wall.startNx = normals ? normals.start.x : nx;
            wall.startNy = normals ? normals.start.y : ny;
            wall.endNx = normals ? normals.end.x : nx;
            wall.endNy = normals ? normals.end.y : ny;

            if (!wallProfile) {
                this._emitWallQuad(wall, a, b, edgeLen);
                continue;
            }

            const edgeStops = wallProfile(a, b);
            for (let s = 1; s < edgeStops.length; s++) {
                const stop0 = edgeStops[s - 1];
                const stop1 = edgeStops[s];
                const dist = edgeStops.length === 2 ? edgeLen : stop0.point.dist(stop1.point);
                this._emitWallQuad(wall, stop0.point, stop1.point, dist, stop0.fraction, stop1.fraction);
            }
        }
    }
}
