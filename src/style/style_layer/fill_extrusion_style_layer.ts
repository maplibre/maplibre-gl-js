import {type QueryIntersectsFeatureParams, StyleLayer} from '../style_layer.ts';
import {EARCUT_MAX_RINGS, getFillExtrusionPolygonCentroid, roofMetersPerTileUnit} from '../../data/bucket/fill_extrusion_bucket.ts';
import {DEFAULT_TILE_BUFFER, isBoundaryEdge, isHeldWholeByEveryTile} from '../../data/extent_bounds.ts';
import {buildRoof, type RoofGeometry} from '../../data/bucket/roof/build_roof.ts';
import {evaluateRoofStyle} from '../../data/bucket/roof/roof_shapes.ts';
import {subdivideVertexLine} from '../../render/subdivision.ts';
import {classifyRings} from '@maplibre/maplibre-gl-style-spec';
import {polygonIntersectsPolygon, polygonIntersectsMultiPolygon} from '../../util/intersection_tests.ts';
import {projectTileCoordinates, translateDistance, translate} from '../query_utils.ts';
import properties, {type FillExtrusionLayoutPropsPossiblyEvaluated, type FillExtrusionPaintPropsPossiblyEvaluated} from './fill_extrusion_style_layer_properties.g.ts';
import Point from '@mapbox/point-geometry';

import type {Layout, Transitionable, Transitioning, PossiblyEvaluated, PropertyValue} from '../properties.ts';
import type {LayerSpecification} from '@maplibre/maplibre-gl-style-spec';
import type {FillExtrusionLayoutProps, FillExtrusionPaintProps} from './fill_extrusion_style_layer_properties.g.ts';
import type {ProjectedCamera} from '../../camera/projected_camera.ts';
import type {UnwrappedTileID} from '../../tile/tile_id.ts';
import type {GetElevation} from '../../geo/world_types.ts';
import type {RoofFrame} from '../../data/bucket/roof/roof_frame.ts';

export class Point3D extends Point {
    z: number;
}

export const isFillExtrusionStyleLayer = (layer: StyleLayer): layer is FillExtrusionStyleLayer => layer.type === 'fill-extrusion';

export class FillExtrusionStyleLayer extends StyleLayer {
    _unevaluatedLayout: Layout<FillExtrusionLayoutProps>;
    layout: PossiblyEvaluated<FillExtrusionLayoutProps, FillExtrusionLayoutPropsPossiblyEvaluated>;

    _transitionablePaint: Transitionable<FillExtrusionPaintProps>;
    _transitioningPaint: Transitioning<FillExtrusionPaintProps>;
    paint: PossiblyEvaluated<FillExtrusionPaintProps, FillExtrusionPaintPropsPossiblyEvaluated>;

    constructor(layer: LayerSpecification, globalState: Record<string, any>) {
        super(layer, properties, globalState);
    }

    hasRoofColor(): boolean {
        const roofColor = this.paint.get('fill-extrusion-roof-color').value;
        return roofColor.kind !== 'constant' || roofColor.value !== undefined;
    }

    setsRoofShape(): boolean {
        return this.getLayoutProperty('fill-extrusion-roof-shape') !== undefined;
    }

    /** How the roof height is supplied. Only a literal zero means the roof never rises. */
    roofHeightMode(): 'pitch' | 'zero' | 'paint' {
        const height = this.getPaintProperty('fill-extrusion-roof-height');
        if (height === undefined) return 'pitch';
        return typeof height === 'number' && height <= 0 ? 'zero' : 'paint';
    }

    override _paintPropertyRequiresRelayout<T, R>(name: string, oldValue: PropertyValue<T, R>, newValue: PropertyValue<T, R>): boolean {
        if (name === 'fill-extrusion-roof-color') {
            return (oldValue.value === undefined) !== (newValue.value === undefined);
        }
        if (name === 'fill-extrusion-roof-height') {
            return this.setsRoofShape() && !(shaderScalesRoofHeight(oldValue.value) && shaderScalesRoofHeight(newValue.value));
        }
        return false;
    }

    mayDrawPitchedRoofs(): boolean {
        const shape = this.layout.get('fill-extrusion-roof-shape');
        return !shape.isConstant() || shape.constantOr('flat') !== 'flat';
    }

    queryRadius(): number {
        return translateDistance(this.paint.get('fill-extrusion-translate'));
    }

    is3D(): boolean {
        return true;
    }

    /**
     * Tests whether the query geometry intersects an extruded feature in clip space.
     *
     * When terrain is active, the query geometry was mapped onto the terrain surface and is projected
     * back from that elevation to recover its screen position. Each polygon's base and height are
     * clamped to ground level and raised by the terrain elevation at its centroid (with a 10 m
     * basement for ground-level bases), matching `fill_extrusion.vertex.glsl`.
     * Point queries are refined against pitched roofs; box queries use the extrusion prism.
     */
    queryIntersectsFeature({
        queryGeometry,
        feature,
        featureId,
        roofFrame,
        featureState,
        geometry,
        projectedCamera,
        pixelsToTileUnits,
        unwrappedTileID,
        getElevation}: QueryIntersectsFeatureParams
    ): boolean | number {

        const translatedPolygon = translate(queryGeometry,
            this.paint.get('fill-extrusion-translate'),
            this.paint.get('fill-extrusion-translate-anchor'),
            -projectedCamera.bearingInRadians, pixelsToTileUnits);

        const evaluation = featureId === undefined ? feature : {type: feature.type, properties: feature.properties, geometry, id: featureId};
        const height = this.paint.get('fill-extrusion-height').evaluate(evaluation, featureState);
        const base = this.paint.get('fill-extrusion-base').evaluate(evaluation, featureState);

        const projectedQueryGeometry = translatedPolygon.map(p => projectPoint(p, getElevation ? getElevation(p.x, p.y) : 0, projectedCamera, unwrappedTileID));

        const terrainOffsets = getElevation ? getRingTerrainElevations(geometry, getElevation, roofFrame) : undefined;
        const projectedBase: Point3D[][] = [];
        const projectedTop: Point3D[][] = [];
        for (const ring of geometry) {
            const terrainElevation = terrainOffsets?.get(ring) ?? 0;
            const baseElevation = Math.max(0, base) + terrainElevation - (getElevation && !(base > 0) ? 10 : 0);
            const topElevation = Math.max(0, height) + terrainElevation;
            projectedBase.push(ring.map(p => projectPoint(p, baseElevation, projectedCamera, unwrappedTileID)));
            projectedTop.push(ring.map(p => projectPoint(p, topElevation, projectedCamera, unwrappedTileID)));
        }
        const hit = checkIntersection(projectedBase, projectedTop, projectedQueryGeometry);
        if (hit === false || projectedQueryGeometry.length !== 1 || feature.type !== 3 || !this.mayDrawPitchedRoofs()) return hit;

        const {canonical} = unwrappedTileID;
        const style = evaluateRoofStyle(evaluation, this, canonical);
        if (style.shape === 'flat') return hit;
        const roofHeight = this.paint.get('fill-extrusion-roof-height').evaluate(evaluation, featureState, canonical);
        if (roofHeight <= 0 || height <= Math.max(0, base)) return hit;

        let closest = Infinity;
        for (const polygon of classifyRings(geometry, EARCUT_MAX_RINGS)) {
            const clipped = !isHeldWholeByEveryTile(polygon[0], DEFAULT_TILE_BUFFER);
            const frame = clipped ? roofFrame : undefined;
            if (clipped && !frame) return hit;
            const footprint = polygon.map(ring => subdivideVertexLine(ring, 0, true));
            const metersPerTileUnit = roofMetersPerTileUnit(polygon, canonical, frame);
            const roof = buildRoof({...style, footprint, metersPerTileUnit, roofHeight, frame, clipped});
            const terrain = terrainOffsets?.get(polygon[0]) ?? 0;
            const bottom = Math.max(0, base) + terrain - (getElevation && !(base > 0) ? 10 : 0);
            const rise = Math.min(roof.roofHeight, height - Math.max(0, base));
            const distance = roofIntersection(roof, footprint, projectedQueryGeometry, bottom, height + terrain, rise, projectedCamera, unwrappedTileID);
            closest = Math.min(closest, distance);
        }
        return closest === Infinity ? false : closest;
    }
}

function roofIntersection(
    roof: RoofGeometry, footprint: Point[][], query: Point3D[], bottom: number, peak: number, rise: number,
    camera: ProjectedCamera, tile: UnwrappedTileID,
): number {
    function project(point: Point, fraction: number): Point3D {
        return projectPoint(point.round(), peak - rise * (1 - fraction), camera, tile);
    }
    let closest = Infinity;
    function testFace(face: Point3D[]): void {
        if (polygonIntersectsPolygon(query, face)) closest = Math.min(closest, getIntersectionDistance(query, face));
    }
    const cap = roof.fractions.map((f, i) => project(new Point(roof.positions[i * 2], roof.positions[i * 2 + 1]), f));
    for (let i = 0; i < roof.indices.length; i += 3) {
        testFace([cap[roof.indices[i]], cap[roof.indices[i + 1]], cap[roof.indices[i + 2]]]);
    }
    for (const ring of footprint) {
        for (let i = 1; i < ring.length; i++) {
            if (isBoundaryEdge(ring[i - 1], ring[i])) continue;
            const stops = roof.wallProfile(ring[i - 1], ring[i]);
            for (let j = 1; j < stops.length; j++) {
                const a = stops[j - 1];
                const b = stops[j];
                testFace([project(a.point, a.fraction), project(b.point, b.fraction),
                    projectPoint(b.point.round(), bottom, camera, tile), projectPoint(a.point.round(), bottom, camera, tile)]);
            }
        }
    }
    return closest;
}

/**
 * The terrain elevation that the renderer raises each ring of a feature by: the elevation at the centroid of the
 * polygon the ring belongs to, see `FillExtrusionBucketBuilder.addFeature`.
 */
function getRingTerrainElevations(geometry: Point[][], getElevation: GetElevation, frame?: RoofFrame): Map<Point[], number> {
    const elevations = new Map<Point[], number>();
    for (const polygon of classifyRings(geometry, EARCUT_MAX_RINGS)) {
        const shared = frame && !isHeldWholeByEveryTile(polygon[0], DEFAULT_TILE_BUFFER) ? frame : undefined;
        const centroid = getFillExtrusionPolygonCentroid(polygon, shared);
        const elevation = getElevation(centroid.x, centroid.y);
        for (const ring of polygon) {
            elevations.set(ring, elevation);
        }
    }
    return elevations;
}

/**
 * Projects a point in tile coordinates at `elevation` to clip space, with the distance from the camera as its `z`.
 */
function projectPoint(point: Point, elevation: number, projectedCamera: ProjectedCamera, tileID: UnwrappedTileID): Point3D {
    const {point: projected, signedDistanceFromCamera} = projectTileCoordinates(projectedCamera, point.x, point.y, tileID, elevation);
    const result = projected as Point3D;
    result.z = signedDistanceFromCamera;
    return result;
}

/** Unset roof heights come from the pitch and zero builds no roof, so only a height above zero can be rescaled without rebuilding tiles. */
function shaderScalesRoofHeight(roofHeight: unknown): boolean {
    return typeof roofHeight === 'number' && roofHeight > 0;
}

function dot(a, b) {
    return a.x * b.x + a.y * b.y;
}

export function getIntersectionDistance(projectedQueryGeometry: Point3D[], projectedFace: Point3D[]): number {

    if (projectedQueryGeometry.length === 1) {
        // For point queries calculate the z at which the point intersects the face
        // using barycentric coordinates.

        // Find the barycentric coordinates of the projected point within the first
        // triangle of the face, using only the xy plane. It doesn't matter if the
        // point is outside the first triangle because all the triangles in the face
        // are in the same plane.
        //
        // Check whether points are coincident and use other points if they are.
        let i = 0;
        const a = projectedFace[i++];
        let b;
        while (!b || a.equals(b)) {
            b = projectedFace[i++];
            if (!b) return Infinity;
        }

        // Loop until point `c` is not colinear with points `a` and `b`.
        for (; i < projectedFace.length; i++) {
            const c = projectedFace[i];

            const p = projectedQueryGeometry[0];

            const ab = b.sub(a);
            const ac = c.sub(a);
            const ap = p.sub(a);

            const dotABAB = dot(ab, ab);
            const dotABAC = dot(ab, ac);
            const dotACAC = dot(ac, ac);
            const dotAPAB = dot(ap, ab);
            const dotAPAC = dot(ap, ac);
            const denom = dotABAB * dotACAC - dotABAC * dotABAC;

            const v = (dotACAC * dotAPAB - dotABAC * dotAPAC) / denom;
            const w = (dotABAB * dotAPAC - dotABAC * dotAPAB) / denom;
            const u = 1 - v - w;

            // Use the barycentric weighting along with the original triangle z coordinates to get the point of intersection.
            const distance = a.z * u + b.z * v + c.z * w;

            if (isFinite(distance)) return distance;
        }

        return Infinity;

    } else {
        // The counts as closest is less clear when the query is a box. This
        // returns the distance to the nearest point on the face, whether it is
        // within the query or not. It could be more correct to return the
        // distance to the closest point within the query box but this would be
        // more complicated and expensive to calculate with little benefit.
        let closestDistance = Infinity;
        for (const p of projectedFace) {
            closestDistance = Math.min(closestDistance, p.z);
        }
        return closestDistance;
    }
}

function checkIntersection(projectedBase: Point3D[][], projectedTop: Point3D[][], projectedQueryGeometry: Point3D[]) {
    let closestDistance = Infinity;

    if (polygonIntersectsMultiPolygon(projectedQueryGeometry, projectedTop)) {
        closestDistance = getIntersectionDistance(projectedQueryGeometry, projectedTop[0]);
    }

    for (let r = 0; r < projectedTop.length; r++) {
        const ringTop = projectedTop[r];
        const ringBase = projectedBase[r];
        for (let p = 0; p < ringTop.length - 1; p++) {
            const topA = ringTop[p];
            const topB = ringTop[p + 1];
            const baseA = ringBase[p];
            const baseB = ringBase[p + 1];
            const face = [topA, topB, baseB, baseA, topA];
            if (polygonIntersectsPolygon(projectedQueryGeometry, face)) {
                closestDistance = Math.min(closestDistance, getIntersectionDistance(projectedQueryGeometry, face));
            }
        }
    }

    return closestDistance === Infinity ? false : closestDistance;
}
