import Point from '@mapbox/point-geometry';
import {LngLat} from '../geo/lng_lat.ts';
import {latFromMercatorY, mercatorXfromLng, mercatorYfromLat} from '../geo/mercator_coordinate.ts';
import {clamp, degreesToRadians, differenceOfAnglesDegrees, MAX_VALID_LATITUDE, radiansToDegrees, remapSaturate, scaleZoom, wrap, zoomScale} from '../util/util.ts';
import {lngLatBoxToWorldBox, projectToWorldCoordinates, unprojectFromWorldCoordinates} from '../geo/projection/mercator_utils.ts';
import {getGlobeRadiusPixels, getZoomAdjustment} from '../geo/projection/globe_utils.ts';
import {renderedProjection} from './camera_context.ts';
import {getMaxBounds} from '../store/camera_view_state.ts';

import type {CameraViewState} from '../store/camera_view_state.ts';
import type {CameraContext} from './camera_context.ts';
import type {WorldCoordinateHelper} from '../geo/world_types.ts';

/**
 * How many times larger than the viewport the area past the mercator edge has grown when the center is back on that edge.
 * While the area fits in the viewport the center can be on the pole.
 */
const POLE_AREA_FADE_SCALE = 4;

/**
 * @internal
 * Where the camera's constrain puts a center and a zoom: the override the map was given, or the projection's own,
 * see {@link defaultConstrain}.
 */
export function applyConstrain(view: CameraViewState, context: CameraContext, lngLat: LngLat, zoom: number): {center: LngLat; zoom: number} {
    return context.constrainOverride !== null ?
        context.constrainOverride(lngLat, zoom) :
        defaultConstrain(view, context, lngLat, zoom);
}

/**
 * @internal
 * Where the projection's own constrain puts a center and a zoom, for a camera with the given size, padding and limits.
 * A globe constrains like the projection it draws with.
 */
export function defaultConstrain(view: CameraViewState, context: CameraContext, lngLat: LngLat, zoom: number): {center: LngLat; zoom: number} {
    return renderedProjection(context) === 'mercator' ?
        mercatorConstrain(view, context.worldCoordinateHelper, lngLat, zoom) :
        verticalPerspectiveConstrain(view, context, lngLat, zoom);
}

/**
 * The mercator constrain, which returns the center and the zoom so that everything beyond the bounds is excluded,
 * and the given location is as near the center as possible. The bounds are those set by maxBounds, or the north and
 * south poles and, if only one copy of the world is drawn, the antimeridian. A world that does not wrap (a registered
 * planar CRS) keeps its center inside its world square instead, see {@link constrainToWorldSquare}.
 */
function mercatorConstrain(view: CameraViewState, worldCoordinateHelper: WorldCoordinateHelper, lngLat: LngLat, zoom: number): {center: LngLat; zoom: number} {
    zoom = clamp(+zoom, view.minZoom, view.maxZoom);
    if (!worldCoordinateHelper.wraps) return constrainToWorldSquare(view, worldCoordinateHelper, lngLat, zoom);
    const result = {
        center: new LngLat(lngLat.lng, lngLat.lat),
        zoom
    };

    let lngRange = view.lngRange;

    if (lngRange && (lngRange[1] - lngRange[0]) % 360 === 0) {
        lngRange = null;
    }

    if (!view.renderWorldCopies && lngRange === null) {
        const almost180 = 180 - 1e-10;
        lngRange = [-almost180, almost180];
    }

    const worldSize = view.tileSize * zoomScale(result.zoom); // A world size for the requested zoom level, not the current world size
    let minY = 0;
    let maxY = worldSize;
    let minX = 0;
    let maxX = worldSize;
    let scaleY = 0;
    let scaleX = 0;
    const {top, bottom, left, right} = view.padding;
    const screenWidth = view.width - left - right;
    const screenHeight = view.height - top - bottom;

    if (view.latRange) {
        const latRange = view.latRange;
        minY = mercatorYfromLat(latRange[1]) * worldSize;
        maxY = mercatorYfromLat(latRange[0]) * worldSize;
        const shouldZoomIn = maxY - minY < screenHeight;
        if (shouldZoomIn) scaleY = screenHeight / (maxY - minY);
    }

    if (lngRange) {
        minX = wrap(
            mercatorXfromLng(lngRange[0]) * worldSize,
            0,
            worldSize
        );
        maxX = wrap(
            mercatorXfromLng(lngRange[1]) * worldSize,
            0,
            worldSize
        );

        if (maxX < minX) maxX += worldSize;

        const shouldZoomIn = maxX - minX < screenWidth;
        if (shouldZoomIn) scaleX = screenWidth / (maxX - minX);
    }

    const {x: originalX, y: originalY} = projectToWorldCoordinates(worldSize, lngLat, worldCoordinateHelper);
    let modifiedX, modifiedY;

    const scale = Math.max(scaleX || 0, scaleY || 0);

    if (scale) {
        // zoom in to exclude all beyond the given lng/lat ranges
        const newPoint = new Point(
            scaleX ? (maxX + minX) / 2 : originalX,
            scaleY ? (maxY + minY) / 2 : originalY);
        result.center = unprojectFromWorldCoordinates(worldSize, newPoint, worldCoordinateHelper).wrap();
        result.zoom += scaleZoom(scale);
        return result;
    }

    if (view.latRange) {
        const h2 = screenHeight / 2;
        if (originalY - h2 < minY) modifiedY = minY + h2;
        if (originalY + h2 > maxY) modifiedY = maxY - h2;
    }

    if (lngRange) {
        const centerX = (minX + maxX) / 2;
        let wrappedX = originalX;
        if (view.renderWorldCopies) {
            wrappedX = wrap(originalX, centerX - worldSize / 2, centerX + worldSize / 2);
        }
        const w2 = screenWidth / 2;

        if (wrappedX - w2 < minX) modifiedX = minX + w2;
        if (wrappedX + w2 > maxX) modifiedX = maxX - w2;
    }

    // pan the map if the screen goes off the range
    if (modifiedX !== undefined || modifiedY !== undefined) {
        const newPoint = new Point(modifiedX ?? originalX, modifiedY ?? originalY);
        result.center = unprojectFromWorldCoordinates(worldSize, newPoint, worldCoordinateHelper).wrap();
    }

    return result;
}

/**
 * The constrain for a projection whose world does not wrap. Without max bounds only the center stays inside the
 * 0..1 world square and the zoom is left to `minZoom`: the square is the grid the tile matrix set picked, which
 * can be much larger than the area of interest or narrower than the window. With max bounds, projected as a box
 * since both world axes may depend on lng and lat, the view may not leave them and the map zooms in until they
 * fill the screen.
 */
function constrainToWorldSquare(view: CameraViewState, worldCoordinateHelper: WorldCoordinateHelper, lngLat: LngLat, zoom: number): {center: LngLat; zoom: number} {
    const lngRange = view.lngRange;
    const worldSize = view.tileSize * zoomScale(zoom);
    if (!lngRange) {
        const {x, y} = projectToWorldCoordinates(worldSize, lngLat, worldCoordinateHelper);
        const clampedX = clamp(x, 0, worldSize);
        const clampedY = clamp(y, 0, worldSize);
        if (clampedX !== x || clampedY !== y) {
            return {center: unprojectFromWorldCoordinates(worldSize, new Point(clampedX, clampedY), worldCoordinateHelper), zoom};
        }
        return {center: new LngLat(lngLat.lng, lngLat.lat), zoom};
    }
    const box = projectMaxBounds(worldCoordinateHelper, lngRange, view.latRange);
    const minX = Math.max(box.minX, 0) * worldSize;
    const maxX = Math.min(box.maxX, 1) * worldSize;
    const minY = Math.max(box.minY, 0) * worldSize;
    const maxY = Math.min(box.maxY, 1) * worldSize;
    const {width: screenWidth, height: screenHeight} = view;
    const scaleX = maxX - minX < screenWidth ? screenWidth / (maxX - minX) : 0;
    const scaleY = maxY - minY < screenHeight ? screenHeight / (maxY - minY) : 0;
    const {x, y} = projectToWorldCoordinates(worldSize, lngLat, worldCoordinateHelper);

    const scale = Math.max(scaleX, scaleY);
    if (scale) {
        const newPoint = new Point(scaleX ? (maxX + minX) / 2 : x, scaleY ? (maxY + minY) / 2 : y);
        return {center: unprojectFromWorldCoordinates(worldSize, newPoint, worldCoordinateHelper), zoom: zoom + scaleZoom(scale)};
    }

    const constrainedX = clamp(x, minX + screenWidth / 2, maxX - screenWidth / 2);
    const constrainedY = clamp(y, minY + screenHeight / 2, maxY - screenHeight / 2);
    if (constrainedX !== x || constrainedY !== y) {
        return {center: unprojectFromWorldCoordinates(worldSize, new Point(constrainedX, constrainedY), worldCoordinateHelper), zoom};
    }
    return {center: new LngLat(lngLat.lng, lngLat.lat), zoom};
}

/**
 * `maxBounds` projected into the world square, by the range arrays of the camera view state it was projected for, which
 * are never written to. Projecting a box samples it on a grid and every constrain reads it.
 */
const maxBoundsWorldBoxes = new WeakMap<[number, number], {latRange: [number, number]; worldCoordinateHelper: WorldCoordinateHelper; box: {minX: number; minY: number; maxX: number; maxY: number}}>();

function projectMaxBounds(worldCoordinateHelper: WorldCoordinateHelper, lngRange: [number, number], latRange: [number, number]): {minX: number; minY: number; maxX: number; maxY: number} {
    const cached = maxBoundsWorldBoxes.get(lngRange);
    if (cached?.latRange === latRange && cached.worldCoordinateHelper === worldCoordinateHelper) return cached.box;
    const box = lngLatBoxToWorldBox(worldCoordinateHelper, lngRange[0], latRange[0], lngRange[1], latRange[1]);
    maxBoundsWorldBoxes.set(lngRange, {latRange, worldCoordinateHelper, box});
    return box;
}

/**
 * The vertical perspective constrain, which keeps the zoom within its limits, adjusted for the planet's scale at the
 * latitude, and the center as close to a pole as {@link getMaxLatitude} allows. Max bounds limit both further, see
 * {@link constrainToGlobeBounds}.
 */
function verticalPerspectiveConstrain(view: CameraViewState, context: CameraContext, lngLat: LngLat, zoom: number): {center: LngLat; zoom: number} {
    if (getMaxBounds(view) !== null) return constrainToGlobeBounds(view, context, lngLat, zoom);
    const constrainedZoom = clamp(+zoom, view.minZoom + getZoomAdjustment(0, lngLat.lat), view.maxZoom);
    const maxLatitude = getMaxLatitude(view, constrainedZoom);
    return {
        center: new LngLat(
            lngLat.lng,
            clamp(lngLat.lat, -maxLatitude, maxLatitude)
        ),
        zoom: constrainedZoom
    };
}

/**
 * The vertical perspective constrain for a camera with max bounds. The bounds hold the center rather than the edges of
 * the viewport, as a viewport that shows the horizon has no edges on the planet. Mercator holds the edges, so while a
 * globe turns into mercator the center draws back from the bounds, until the viewport is inside them. A latitude bound
 * at the mercator edge leaves the pole behind it in reach.
 */
function constrainToGlobeBounds(view: CameraViewState, context: CameraContext, lngLat: LngLat, zoom: number): {center: LngLat; zoom: number} {
    const globeness = context.projection === 'globe' ? context.projectionTransition : 1;
    const south = Math.min(...view.latRange);
    const north = Math.max(...view.latRange);
    const boundedLat = clamp(lngLat.lat, south, north);
    const minZoom = Math.max(view.minZoom + getZoomAdjustment(0, boundedLat), getGlobeBoundsMinZoom(view, globeness, boundedLat));
    const constrainedZoom = clamp(+zoom, minZoom, view.maxZoom);

    const inset = (1 - globeness) / 2 / (view.tileSize * zoomScale(constrainedZoom));
    const {width, height} = getPaddedSize(view);
    const insetX = inset * width;
    const insetY = inset * height;
    const maxLatitude = getMaxLatitude(view, constrainedZoom);
    const minLat = south === -MAX_VALID_LATITUDE ? -maxLatitude : Math.max(south, latFromMercatorY(mercatorYfromLat(south) - insetY));
    const maxLat = north === MAX_VALID_LATITUDE ? maxLatitude : Math.min(north, latFromMercatorY(mercatorYfromLat(north) + insetY));
    return {
        center: new LngLat(
            clampLngToRange(lngLat.lng, view.lngRange, insetX * 360),
            minLat > maxLat ? (south + north) / 2 : clamp(lngLat.lat, minLat, maxLat)
        ),
        zoom: constrainedZoom
    };
}

/**
 * The lowest zoom of a globe with max bounds, at a latitude: the one that draws the planet at the size it has where the
 * bounds fill the viewport with the center in the middle of them. The planet keeps that size at every latitude, so that
 * panning does not zoom. The adjustment for it fades with the globe, as mercator has the same lowest zoom everywhere.
 */
function getGlobeBoundsMinZoom(view: CameraViewState, globeness: number, latitude: number): number {
    const {lngRange, latRange: [south, north]} = view;
    const {width, height} = getPaddedSize(view);
    const boundsWidth = getLngSpan(lngRange) / 360;
    const boundsHeight = Math.abs(mercatorYfromLat(south) - mercatorYfromLat(north));
    const worldSize = Math.max(width / boundsWidth, height / boundsHeight);
    return scaleZoom(worldSize / view.tileSize) + globeness * getZoomAdjustment((south + north) / 2, latitude);
}

/** The size of the viewport inside its padding, at least a pixel, as the padding can cover all of it. */
function getPaddedSize({width, height, padding}: CameraViewState): {width: number; height: number} {
    return {
        width: Math.max(width - padding.left - padding.right, 1),
        height: Math.max(height - padding.top - padding.bottom, 1)
    };
}

/** How many degrees a longitude range covers from west to east, or infinity if it goes all the way around the planet. */
function getLngSpan(lngRange: [number, number] | null): number {
    if (!lngRange) return Infinity;
    const span = lngRange[1] - lngRange[0];
    if (span >= 360) return Infinity;
    return span < 0 ? span + 360 : span;
}

/**
 * The longitude nearest to `lng` that is inside a longitude range and at least `inset` degrees from its ends, or in the
 * middle of a range too narrow for that. It does not matter which copy of the world `lng` is in.
 */
function clampLngToRange(lng: number, lngRange: [number, number] | null, inset: number): number {
    const span = getLngSpan(lngRange);
    if (span === Infinity) return lng;
    const middle = lngRange[0] + span / 2;
    const reach = Math.max(span / 2 - inset, 0);
    const offset = differenceOfAnglesDegrees(middle, lng);
    return Math.abs(offset) <= reach ? lng : wrap(middle + Math.sign(offset) * reach, -180, 180);
}

/**
 * Returns how close to a pole the center can be at the given zoom. Past the mercator edge there is no data,
 * so the center reaches the pole only while that area fits in the viewport, and eases back to the edge as it outgrows it.
 */
function getMaxLatitude(view: CameraViewState, zoom: number): number {
    const areaRadians = degreesToRadians(90 - MAX_VALID_LATITUDE);
    const areaPixels = getGlobeRadiusPixels(view.tileSize * zoomScale(zoom), MAX_VALID_LATITUDE) * areaRadians;
    const reachPixels = Math.min(view.width, view.height) / 2;
    const centerPixels = Math.min(areaPixels, reachPixels) * remapSaturate(areaPixels, reachPixels, reachPixels * POLE_AREA_FADE_SCALE, 1, 0);
    return MAX_VALID_LATITUDE + radiansToDegrees(areaRadians * centerPixels / areaPixels);
}
