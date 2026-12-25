import {type QueryIntersectsFeatureParams, StyleLayer} from '../style_layer.ts';
import {EARCUT_MAX_RINGS, getFillExtrusionPolygonCentroid} from '../../data/bucket/fill_extrusion_bucket.ts';
import {classifyRings} from '@maplibre/maplibre-gl-style-spec';
import {polygonIntersectsPolygon, polygonIntersectsMultiPolygon} from '../../util/intersection_tests.ts';
import {projectTileCoordinates, translateDistance, translate} from '../query_utils.ts';
import {isWorker, warnOnce} from '../../util/util.ts';
import {MAX_DETAILED_HEIGHT, readsElevation, renderElevationColorRamp, type ElevationColorRamp} from '../../util/elevation_color_ramp.ts';
import properties, {type FillExtrusionLayoutPropsPossiblyEvaluated, type FillExtrusionPaintPropsPossiblyEvaluated} from './fill_extrusion_style_layer_properties.g.ts';
import Point from '@mapbox/point-geometry';

import type {Layout, Transitionable, Transitioning, PossiblyEvaluated} from '../properties.ts';
import type {LayerSpecification, StylePropertyExpression} from '@maplibre/maplibre-gl-style-spec';
import type {FillExtrusionLayoutProps, FillExtrusionPaintProps} from './fill_extrusion_style_layer_properties.g.ts';
import type {ProjectedCamera} from '../../camera/projected_camera.ts';
import type {UnwrappedTileID} from '../../tile/tile_id.ts';
import type {GetElevation} from '../../geo/world_types.ts';
import type {Context} from '../../webgl/context.ts';
import type {Texture} from '../../webgl/texture.ts';

/** An {@link ElevationColorRamp} on the GPU. */
export type ElevationColorRampTexture = Omit<ElevationColorRamp, 'image'> & {
    texture: Texture;
    /** The zoom at which the colors were evaluated. */
    zoom: number;
};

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

    /** Whether `fill-extrusion-color` gives a color per height, by reading `["elevation"]` in an expression that does not depend on the feature. */
    hasElevationColor: boolean;
    private _colorRamp: ElevationColorRampTexture;

    constructor(layer: LayerSpecification, globalState: Record<string, any>) {
        super(layer, properties, globalState);
    }

    queryRadius(): number {
        return translateDistance(this.paint.get('fill-extrusion-translate'));
    }

    is3D(): boolean {
        return true;
    }

    _handleSpecialPaintPropertyUpdate(name: string): void {
        if (name !== 'fill-extrusion-color') return;
        this.releaseGPUResources();

        const color = this._transitionablePaint._values['fill-extrusion-color'].value;
        const isElevationColor = readsElevation(color.expression);
        this.hasElevationColor = isElevationColor && !color.isDataDriven();
        if (isElevationColor && color.isDataDriven() && !isWorker(self)) {
            warnOnce(`layers[${this.id}].paint.fill-extrusion-color: "elevation" is not supported in an expression that depends on the feature. The extrusions take the color for an elevation of 0.`);
        }
    }

    private _getColorExpression(): StylePropertyExpression {
        return this._transitionablePaint._values['fill-extrusion-color'].value.expression;
    }

    /**
     * Returns the colors of a `fill-extrusion-color` that reads `["elevation"]`, from the ground up to at least
     * `maxHeight` meters. They are kept until the color changes, a taller extrusion needs a longer ramp, or the zoom
     * changes and the color depends on it.
     *
     * An infinite height, which a division by zero gives, is not drawn. It must not stretch the ramp either, or the
     * other extrusions would lose their colors.
     */
    getElevationColorRamp(context: Context, maxHeight: number, zoom: number): ElevationColorRampTexture {
        if (maxHeight === Infinity) maxHeight = MAX_DETAILED_HEIGHT;

        const expression = this._getColorExpression();
        const isZoomCurrent = expression.kind === 'constant' || this._colorRamp?.zoom === zoom;
        if (isZoomCurrent && this._colorRamp?.maxElevation >= maxHeight) return this._colorRamp;

        const {image, ...ramp} = renderElevationColorRamp(expression, maxHeight, zoom, context.maxTextureSize);
        let texture = this._colorRamp?.texture;
        if (texture) {
            texture.update(image, {useMipmap: true});
        } else {
            texture = context.createTexture(image, 'rgba', {useMipmap: true});
        }
        this._colorRamp = {...ramp, texture, zoom};
        return this._colorRamp;
    }

    releaseGPUResources(): void {
        this._colorRamp?.texture.destroy();
        this._colorRamp = null;
    }

    /**
     * Tests whether the query geometry intersects an extruded feature in clip space.
     *
     * When terrain is active, the query geometry was mapped onto the terrain surface and is projected
     * back from that elevation to recover its screen position. Each polygon's base and height are
     * clamped to ground level and raised by the terrain elevation at its centroid (with a 10 m
     * basement for ground-level bases), matching `fill_extrusion.vertex.glsl`.
     */
    queryIntersectsFeature({
        queryGeometry,
        feature,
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

        const height = this.paint.get('fill-extrusion-height').evaluate(feature, featureState);
        const base = this.paint.get('fill-extrusion-base').evaluate(feature, featureState);

        const projectedQueryGeometry = translatedPolygon.map(p => projectPoint(p, getElevation ? getElevation(p.x, p.y) : 0, projectedCamera, unwrappedTileID));

        const terrainOffsets = getElevation ? getRingTerrainElevations(geometry, getElevation) : undefined;
        const projectedBase: Point3D[][] = [];
        const projectedTop: Point3D[][] = [];
        for (const ring of geometry) {
            const terrainElevation = terrainOffsets?.get(ring) ?? 0;
            const baseElevation = Math.max(0, base) + terrainElevation - (getElevation && !(base > 0) ? 10 : 0);
            const topElevation = Math.max(0, height) + terrainElevation;
            projectedBase.push(ring.map(p => projectPoint(p, baseElevation, projectedCamera, unwrappedTileID)));
            projectedTop.push(ring.map(p => projectPoint(p, topElevation, projectedCamera, unwrappedTileID)));
        }
        return checkIntersection(projectedBase, projectedTop, projectedQueryGeometry);
    }
}

/**
 * The terrain elevation that the renderer raises each ring of a feature by: the elevation at the centroid of the
 * polygon the ring belongs to, see `FillExtrusionBucketBuilder.addFeature`.
 */
function getRingTerrainElevations(geometry: Point[][], getElevation: GetElevation): Map<Point[], number> {
    const elevations = new Map<Point[], number>();
    for (const polygon of classifyRings(geometry, EARCUT_MAX_RINGS)) {
        const centroid = getFillExtrusionPolygonCentroid(polygon);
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
