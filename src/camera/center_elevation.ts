import {lerp, zoomScale} from '../util/util.ts';
import {getCameraMath} from './camera_math_factory.ts';
import {sampleAt} from '../render/terrain_coverage.ts';

import type {LngLat} from '../geo/lng_lat.ts';
import type {Terrain} from '../render/terrain.ts';
import type {ProjectedCamera} from './projected_camera.ts';
import type {WorldCoordinateHelper} from '../geo/world_types.ts';

/**
 * How far the drawn terrain may rise above where the center would sit at maxZoom, see
 * {@link getTerrainHeightAboveMaxZoomForCenter}, and still count as below it: a center on the ground at maxZoom sits
 * there already, and two reads of the same surface under it differ by rounding.
 */
const MAX_ZOOM_FOR_CENTER_TOLERANCE_M = 0.01;

/** Who holds the center elevation: a gesture, or an animation with `freezeElevation`. */
export type ElevationHolder = 'gesture' | 'animation';

/**
 * Where a hold stands with the DEM data under the center:
 * - `loaded`: the tile under the center had its DEM data when the hold started, so the hold keeps its elevation.
 * - `awaiting`: no DEM data under the center yet, from the start or since a terrain change left none there; the
 * hold follows the terrain drawn there, see {@link takeDrawnElevation}.
 * - `taken`: the hold waited and then took the elevation of the tile's own DEM data. Unlike `loaded`, the elevation
 * came during the hold, so the end keeps the zoom where that data is missing again, see
 * {@link Camera.putCenterBackOnTerrain}.
 */
export type DEMHoldState = 'loaded' | 'awaiting' | 'taken';

/**
 * A movement's hold on the center elevation: the frames of a gesture or of an animation with `freezeElevation` leave
 * the proposed elevation where it is, so the camera does not bob over the terrain, and the end puts the center back
 * onto the terrain, see {@link Camera.releaseElevation}.
 */
export type HeldCenterElevation = {
    rule: 'held';
    holder: ElevationHolder;
    dem: DEMHoldState;
    /**
     * Whether the camera is lifted far enough that the drawn terrain stays below where the center would sit at maxZoom,
     * see {@link getTerrainHeightAboveMaxZoomForCenter}: from the start of a hold that starts with the terrain below
     * that point, as on the ground at rest, or from the first frame the terrain is below it, see
     * {@link noteTerrainBelowMaxZoomForCenter}. A hold that starts with the terrain above it, as behind a crest, leaves
     * the terrain there.
     */
    keepsTerrainBelowMaxZoomForCenter: boolean;
};

/**
 * How the proposed center elevation follows the terrain while the center is clamped to the ground:
 * - `ground`: the center sits on the terrain, keeping the elevation it has while the DEM data under it loads.
 * - `held`: a movement holds it, see {@link HeldCenterElevation}.
 * - `eased`: an animation eases it to the terrain under the center it ends on.
 *
 * Without terrain the center is drawn at sea level whatever the rule, and the proposed elevation is left for the
 * terrain to come back to.
 */
export type CenterElevationRule = {rule: 'ground'} | {rule: 'eased'} | HeldCenterElevation;

/**
 * The hold a gesture or an animation with `freezeElevation` starts on the center elevation, see
 * {@link HeldCenterElevation}. A hold that starts without DEM data under a center clamped to the ground waits for it,
 * see {@link takeDrawnElevation}.
 * @param holder - who holds it
 * @param projectedCamera - the camera the hold starts from
 * @param worldCoordinateHelper - the camera's lng/lat to world coordinate mapping
 * @param centerClampedToGround - whether the center is clamped to the ground
 * @param terrain - the terrain the camera is drawn over, if any
 */
export function createHeldCenterElevation(holder: ElevationHolder, projectedCamera: ProjectedCamera, worldCoordinateHelper: WorldCoordinateHelper, centerClampedToGround: boolean, terrain?: Terrain): HeldCenterElevation {
    const startedWithoutDem = !!terrain && centerClampedToGround && terrain.getElevationAndDEMStateForLngLat(projectedCamera.center, projectedCamera.tileZoom).demState !== 'loaded';
    return {
        rule: 'held',
        holder,
        dem: startedWithoutDem ? 'awaiting' : 'loaded',
        keepsTerrainBelowMaxZoomForCenter: !!terrain && isTerrainBelowMaxZoomForCenter(projectedCamera, worldCoordinateHelper, terrain)
    };
}

/**
 * What a hold that waits for DEM data under the center takes from the terrain drawn there: a loaded parent tile's DEM
 * data, drawn in place of the tile's own until that lands, and then the tile's own, which ends the wait.
 * @returns the hold and the elevation it takes, or null where it takes nothing
 */
export function takeDrawnElevation(hold: HeldCenterElevation, center: LngLat, terrain: Terrain): {hold: HeldCenterElevation; elevation: number} | null {
    if (hold.dem !== 'awaiting') return null;
    const ownElevation = terrain.getDrawnElevationForLngLat(center, true);
    if (ownElevation !== undefined) return {hold: {...hold, dem: 'taken'}, elevation: ownElevation};
    const drawnElevation = terrain.getDrawnElevationForLngLat(center);
    return drawnElevation === undefined ? null : {hold, elevation: drawnElevation};
}

/**
 * Lets a hold that does not yet keep the drawn terrain below where the center would sit at maxZoom keep it there from
 * the first frame it is, see {@link HeldCenterElevation.keepsTerrainBelowMaxZoomForCenter}. At a pitch of 90 degrees
 * or more, and where the camera checks its near clipping plane against the terrain, it is not checked.
 * @param hold - the hold
 * @param projectedCamera - the camera the hold has reached
 * @param worldCoordinateHelper - the camera's lng/lat to world coordinate mapping
 * @param terrain - the terrain the camera is drawn over
 * @returns the hold that keeps the terrain there, or `hold` itself
 */
export function noteTerrainBelowMaxZoomForCenter(hold: HeldCenterElevation, projectedCamera: ProjectedCamera, worldCoordinateHelper: WorldCoordinateHelper, terrain: Terrain): HeldCenterElevation {
    if (projectedCamera.pitch >= 90 || getCameraMath(projectedCamera).getClippingPlane(projectedCamera)) return hold;
    return isTerrainBelowMaxZoomForCenter(projectedCamera, worldCoordinateHelper, terrain) ? {...hold, keepsTerrainBelowMaxZoomForCenter: true} : hold;
}

/**
 * How far the drawn terrain rises above the point on the center ray where the center would sit at maxZoom, with the
 * camera where it is, in meters; zero or less while the terrain is below that point, undefined where no terrain is
 * drawn under it. A hold's end puts the center onto the drawn terrain the center ray meets, with the camera where it
 * is, see {@link Camera.putCenterBackOnTerrain}; terrain above that point puts it nearer than maxZoom allows, and
 * `setZoom` clamps the zoom it needs by moving the camera back.
 * @param projectedCamera - the camera whose center ray is checked
 * @param worldCoordinateHelper - the camera's lng/lat to world coordinate mapping
 * @param terrain - the terrain the camera is drawn over
 */
export function getTerrainHeightAboveMaxZoomForCenter(projectedCamera: ProjectedCamera, worldCoordinateHelper: WorldCoordinateHelper, terrain: Terrain): number | undefined {
    const index = terrain.getCoverageIndex();
    if (!index) {
        return undefined;
    }
    const cameraLngLat = getCameraMath(projectedCamera).getCameraLngLat(projectedCamera, worldCoordinateHelper);
    const camera = worldCoordinateHelper.worldFromLngLat(cameraLngLat.lng, cameraLngLat.lat);
    const center = worldCoordinateHelper.worldFromLngLat(projectedCamera.center.lng, projectedCamera.center.lat);
    const distanceFractionAtMaxZoom = zoomScale(projectedCamera.zoom - projectedCamera.maxZoom);
    const maxZoomCenterX = lerp(camera.x, center.x, distanceFractionAtMaxZoom);
    const maxZoomCenterY = lerp(camera.y, center.y, distanceFractionAtMaxZoom);
    const sample = sampleAt(index, terrain.exaggeration, maxZoomCenterX, maxZoomCenterY, worldCoordinateHelper.wraps);
    if (!sample.covered) {
        return undefined;
    }
    const cameraAltitude = getCameraMath(projectedCamera).getCameraAltitude(projectedCamera);
    const maxZoomCenterElevation = lerp(cameraAltitude, projectedCamera.elevation, distanceFractionAtMaxZoom);
    return sample.elevation - maxZoomCenterElevation;
}

/** Whether the drawn terrain is below where the center would sit at maxZoom, see {@link getTerrainHeightAboveMaxZoomForCenter}. */
function isTerrainBelowMaxZoomForCenter(projectedCamera: ProjectedCamera, worldCoordinateHelper: WorldCoordinateHelper, terrain: Terrain): boolean {
    const height = getTerrainHeightAboveMaxZoomForCenter(projectedCamera, worldCoordinateHelper, terrain);
    return height !== undefined && height <= MAX_ZOOM_FOR_CENTER_TOLERANCE_M;
}
