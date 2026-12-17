import Point from '@mapbox/point-geometry';
import {polygonIntersectsBufferedPoint} from '../util/intersection_tests.ts';
import {renderedProjectedCamera, type ProjectedCamera} from '../camera/projected_camera.ts';
import {projectMercatorTileCoordinates} from '../camera/mercator_camera_math.ts';
import {projectVerticalPerspectiveTileCoordinates} from '../camera/vertical_perspective_camera_math.ts';

import type {PointProjection} from '../symbol/projection.ts';
import type {PossiblyEvaluatedPropertyValue} from './properties.ts';
import type {QueryIntersectsFeatureParams, StyleLayer} from './style_layer.ts';
import type {Bucket} from '../data/bucket.ts';
import type {CircleBucket} from '../data/bucket/circle_bucket.ts';
import type {LineBucket} from '../data/bucket/line_bucket.ts';
import type {UnwrappedTileID} from '../tile/tile_id.ts';
import type {GetElevation} from '../geo/world_types.ts';

/** Attaches main-thread hit testing without allocating callbacks per layer. */
export function withLayerQuery<T extends StyleLayer>(layer: T, query: LayerQuery<T>): T {
    layer.queryRadius = query.queryRadius;
    layer.queryIntersectsFeature = query.queryIntersectsFeature;
    return layer;
}

/** Main-thread hit testing for a layer with a vector tile bucket. */
export type LayerQuery<T extends StyleLayer> = {
    queryRadius(this: T, bucket: Bucket): number;
    queryIntersectsFeature(this: T, params: QueryIntersectsFeatureParams): boolean | number;
};

export function getMaximumPaintValue(
    property: string,
    layer: StyleLayer,
    bucket: CircleBucket<any> | LineBucket
): number {
    const value = ((layer.paint as any).get(property) as PossiblyEvaluatedPropertyValue<any>).value;
    if (value.kind === 'constant') {
        return value.value;
    } else {
        return bucket.programConfigurations.get(layer.id).getMaxValue(property);
    }
}

export function translateDistance(translate: [number, number]): number {
    return Math.sqrt(translate[0] * translate[0] + translate[1] * translate[1]);
}

/**
 * @internal
 * Translates a geometry by a certain pixels in tile coordinates
 * @param queryGeometry - The geometry to translate in tile coordinates
 * @param translate - The translation in pixels
 * @param translateAnchor - The anchor of the translation
 * @param bearing - The bearing of the map
 * @param pixelsToTileUnits - The scale factor from pixels to tile units
 * @returns the translated geometry in tile coordinates
 */
export function translate(queryGeometry: Point[],
    translate: [number, number],
    translateAnchor: 'viewport' | 'map',
    bearing: number,
    pixelsToTileUnits: number): Point[] {
    if (!translate[0] && !translate[1]) {
        return queryGeometry;
    }
    const pt = Point.convert(translate)._mult(pixelsToTileUnits);

    if (translateAnchor === 'viewport') {
        pt._rotate(-bearing);
    }

    const translated: Point[] = [];
    for (const point of queryGeometry) {
        translated.push(point.sub(pt));
    }
    return translated;
}

/**
 * Filter out consecutive duplicate points from a line
 */
function _stripDuplicates(ring: Point[]): Point[] {
    const filteredRing: Point[] = [];
    for (let index = 0; index < ring.length; index++) {
        const point = ring[index];
        const prevPoint = filteredRing.at(-1);
        if (index === 0 || (prevPoint && !(point.equals(prevPoint)))) {
            filteredRing.push(point);
        }
    }
    return filteredRing;
}

export function offsetLine(rings: Point[][], offset: number): Point[][] {
    const newRings: Point[][] = [];
    for (const rawRing of rings) {
        const ring = _stripDuplicates(rawRing);
        const newRing: Point[] = [];
        for (let index = 0; index < ring.length; index++) {
            const point = ring[index];
            const prevPoint = ring[index - 1];
            const nextPoint = ring[index + 1];
            // perpendicular unit vectors (outward unit normal vector):
            // these indicate which direction the segments should be offset in
            const unitNormalAB: Point = index === 0 ? new Point(0, 0) : point.sub(prevPoint)._unit()._perp();
            const unitNormalBC: Point = index === ring.length - 1 ? new Point(0, 0) : nextPoint.sub(point)._unit()._perp();
            // unit bisector direction
            const bisectorDir = unitNormalAB._add(unitNormalBC)._unit();
            const cosHalfAngle = bisectorDir.x * unitNormalBC.x + bisectorDir.y * unitNormalBC.y;
            if (cosHalfAngle !== 0) {
                bisectorDir._mult(1 / cosHalfAngle);
            }
            newRing.push(bisectorDir._mult(offset)._add(point));
        }
        newRings.push(newRing);
    }
    return newRings;
}

/** Projects a query point with the projection currently drawn, including the globe's switch to Mercator. */
export function projectTileCoordinates(projectedCamera: ProjectedCamera, x: number, y: number, unwrappedTileID: UnwrappedTileID, elevation?: number): PointProjection {
    const camera = renderedProjectedCamera(projectedCamera);
    return camera.projection === 'mercator'
        ? projectMercatorTileCoordinates(camera, x, y, unwrappedTileID, elevation)
        : projectVerticalPerspectiveTileCoordinates(camera, x, y, unwrappedTileID, elevation);
}

type CircleIntersectionTestParams = {
    queryGeometry: Point[];
    size: number;
    projectedCamera: ProjectedCamera;
    unwrappedTileID: UnwrappedTileID;
    getElevation: GetElevation | undefined;
    pitchAlignment?: 'map' | 'viewport';
    pitchScale?: 'map' | 'viewport';
};

function intersectionTestMapMap({queryGeometry, size}: CircleIntersectionTestParams, point: Point): boolean {
    return polygonIntersectsBufferedPoint(queryGeometry, point, size);
}

function intersectionTestMapViewport({queryGeometry, size, projectedCamera, unwrappedTileID, getElevation}: CircleIntersectionTestParams, point: Point): boolean {
    const w = projectPoint(point, projectedCamera, unwrappedTileID, getElevation).signedDistanceFromCamera;
    const adjustedSize = size * (w / projectedCamera.cameraToCenterDistance);
    return polygonIntersectsBufferedPoint(queryGeometry, point, adjustedSize);
}

function intersectionTestViewportMap({queryGeometry, size, projectedCamera, unwrappedTileID, getElevation}: CircleIntersectionTestParams, point: Point): boolean {
    const projection = projectPoint(point, projectedCamera, unwrappedTileID, getElevation);
    const adjustedSize = size * (projectedCamera.cameraToCenterDistance / projection.signedDistanceFromCamera);
    return polygonIntersectsBufferedPoint(queryGeometry, toScreenPoint(projection.point, projectedCamera), adjustedSize);
}

function intersectionTestViewportViewport({queryGeometry, size, projectedCamera, unwrappedTileID, getElevation}: CircleIntersectionTestParams, point: Point): boolean {
    const projection = projectPoint(point, projectedCamera, unwrappedTileID, getElevation);
    return polygonIntersectsBufferedPoint(queryGeometry, toScreenPoint(projection.point, projectedCamera), size);
}

export function circleIntersection(params: CircleIntersectionTestParams, geometry: Point[][]): boolean {
    const {pitchAlignment = 'map', pitchScale = 'map'} = params;
    const intersectionTest = pitchAlignment === 'map'
        ? (pitchScale === 'map' ? intersectionTestMapMap : intersectionTestMapViewport)
        : (pitchScale === 'map' ? intersectionTestViewportMap : intersectionTestViewportViewport);

    for (const ring of geometry) {
        for (const point of ring) {
            if (intersectionTest(params, point)) {
                return true;
            }
        }
    }
    return false;
}

function projectPoint(point: Point, projectedCamera: ProjectedCamera, unwrappedTileID: UnwrappedTileID, getElevation: GetElevation | undefined): PointProjection {
    return projectTileCoordinates(projectedCamera, point.x, point.y, unwrappedTileID, getElevation?.(point.x, point.y));
}

function toScreenPoint(clipPoint: Point, projectedCamera: ProjectedCamera): Point {
    return new Point(
        (clipPoint.x * 0.5 + 0.5) * projectedCamera.width,
        (-clipPoint.y * 0.5 + 0.5) * projectedCamera.height
    );
}

export function projectQueryGeometry(queryGeometry: Point[], projectedCamera: ProjectedCamera, unwrappedTileID: UnwrappedTileID, getElevation: GetElevation | undefined): Point[] {
    return queryGeometry.map(point => {
        const projection = projectPoint(point, projectedCamera, unwrappedTileID, getElevation);
        return toScreenPoint(projection.point, projectedCamera);
    });
}
