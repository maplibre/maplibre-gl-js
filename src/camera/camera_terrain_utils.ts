import {lerp, zoomScale} from '../util/util.ts';
import {getCameraMath} from './camera_math_factory.ts';
import {getCameraSolver} from './camera_solver_factory.ts';
import {setPitch, setZoom} from './camera_updates.ts';
import {projectCamera} from './project_camera.ts';
import {sampleAt} from '../render/terrain_coverage.ts';

import type {LngLat} from '../geo/lng_lat.ts';
import type {Terrain} from '../render/terrain.ts';
import type {CameraContext} from './camera_context.ts';
import type {ProjectedCamera} from './projected_camera.ts';
import type {CameraViewState} from '../store/camera_view_state.ts';
import type {WorldCoordinateHelper} from '../geo/world_types.ts';

/**
 * How far the drawn terrain may rise above where the center would sit at maxZoom, see
 * {@link getTerrainHeightAboveMaxZoomForCenter}, and still count as below it: a center on the ground at maxZoom sits
 * there already, and two reads of the same surface under it differ by rounding.
 */
const MAX_ZOOM_FOR_CENTER_TOLERANCE_M = 0.01;

/**
 * How many times a camera update outside a held gesture raises a camera it found inside the terrain, each time by as far
 * as the terrain still reaches above it; the new pitch and zoom move the near clipping plane, so the remainder shrinks
 * with each pass, and three leave it within a few meters of a floor 20 km above the center in the tests.
 */
const MAX_CAMERA_RAISES = 3;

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
 * How far a hold lifts the elevation the camera's center is drawn at, in meters, to keep the camera out of the terrain:
 * once the hold keeps the drawn terrain below where the center would sit at maxZoom, see
 * {@link HeldCenterElevation.keepsTerrainBelowMaxZoomForCenter}, far enough to keep it there, so the end does not move
 * the camera back; and for a gesture, far enough to keep the camera and its near clipping plane above the terrain, see
 * {@link getTerrainHeightAboveCamera}, so its pitch and zoom stay where the user puts them. The lift follows the
 * camera and the terrain, so it is lowered again as soon as the terrain allows. A camera drawn as a globe, which clips
 * what is behind the globe, is not lifted.
 * @param hold - the hold
 * @param projectedCamera - the camera at the held elevation
 * @param worldCoordinateHelper - the camera's lng/lat to world coordinate mapping
 * @param terrain - the terrain the camera is drawn over
 */
export function getHeldCenterElevationLift(hold: HeldCenterElevation, projectedCamera: ProjectedCamera, worldCoordinateHelper: WorldCoordinateHelper, terrain: Terrain): number {
    if (getCameraMath(projectedCamera).getClippingPlane(projectedCamera)) return 0;
    const terrainAboveMaxZoomForCenter = hold.keepsTerrainBelowMaxZoomForCenter ? getTerrainHeightAboveMaxZoomForCenter(projectedCamera, worldCoordinateHelper, terrain) : undefined;
    const heightForMaxZoom = terrainAboveMaxZoomForCenter ?? -Infinity;
    const heightForCamera = hold.holder === 'gesture' ? getTerrainHeightAboveCamera(projectedCamera, worldCoordinateHelper, terrain) : -Infinity;
    return Math.max(0, heightForCamera, heightForMaxZoom);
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
function getTerrainHeightAboveMaxZoomForCenter(projectedCamera: ProjectedCamera, worldCoordinateHelper: WorldCoordinateHelper, terrain: Terrain): number | undefined {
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

/**
 * How far the terrain reaches above the camera, or the drawn terrain above one of nine points spread over its near
 * clipping plane, in meters, whichever is more; zero or less while all are clear. The renderer drops whatever is nearer
 * than that plane, so terrain reaching above it would show as a hole into the ground. The points are a 3 by 3 grid
 * weighted bilinearly over the plane's four corners, the frustum's first four points in order around the plane. The
 * plane is checked on mercator only, where the frustum is in mercator coordinates.
 * @param projectedCamera - the camera that is checked
 * @param worldCoordinateHelper - the camera's lng/lat to world coordinate mapping
 * @param terrain - the terrain the camera is drawn over
 */
function getTerrainHeightAboveCamera(projectedCamera: ProjectedCamera, worldCoordinateHelper: WorldCoordinateHelper, terrain: Terrain): number {
    const cameraMath = getCameraMath(projectedCamera);
    const cameraLngLat = cameraMath.getCameraLngLat(projectedCamera, worldCoordinateHelper);
    const cameraAltitude = cameraMath.getCameraAltitude(projectedCamera);
    let height = terrain.getElevationForLngLat(cameraLngLat, projectedCamera.tileZoom) - cameraAltitude;
    const index = cameraMath.getClippingPlane(projectedCamera) ? null : terrain.getCoverageIndex();
    if (!index) {
        return height;
    }
    const [p0, p1, p2, p3] = cameraMath.getCameraFrustum(projectedCamera).points;
    for (let row = 0; row <= 2; row++) {
        const v = row / 2;
        for (let column = 0; column <= 2; column++) {
            const u = column / 2;
            const w0 = (1 - u) * (1 - v), w1 = u * (1 - v), w2 = u * v, w3 = (1 - u) * v;
            const x = w0 * p0[0] + w1 * p1[0] + w2 * p2[0] + w3 * p3[0];
            const y = w0 * p0[1] + w1 * p1[1] + w2 * p2[1] + w3 * p3[1];
            const altitude = w0 * p0[2] + w1 * p1[2] + w2 * p2[2] + w3 * p3[2];
            const sample = sampleAt(index, terrain.exaggeration, x, y, worldCoordinateHelper.wraps);
            if (sample.covered) {
                height = Math.max(height, sample.elevation - altitude);
            }
        }
    }
    return height;
}

/**
 * Where the camera is inside the terrain, re-solves pitch and zoom so the camera sits above it at the same ground
 * position, still looking at the same center at the same elevation; over mercator terrain high enough that its near
 * clipping plane clears the terrain too. Without terrain the camera is kept above sea level, which only needs checking
 * where the center elevation is negative or the pitch passes 90 degrees.
 * @param view - the camera to check
 * @param context - the camera's context
 * @param terrain - the terrain the camera is drawn over, if any
 * @returns `view` while the camera is clear, else the corrected camera
 */
export function raiseCameraByPitchAndZoom(view: CameraViewState, context: CameraContext, terrain: Terrain): CameraViewState {
    const projectedCamera = projectCamera(view, context);
    if (!terrain && view.elevation >= 0 && projectedCamera.pitch <= 90) {
        return view;
    }
    const cameraLngLat = getCameraMath(projectedCamera).getCameraLngLat(projectedCamera, context.worldCoordinateHelper);
    let height = getHeightAboveCamera(projectedCamera, context.worldCoordinateHelper, terrain);
    if (height <= 0) {
        return view;
    }
    let corrected = view;
    for (let pass = 0; pass < MAX_CAMERA_RAISES && height > 0; pass++) {
        const correctedCamera = projectCamera(corrected, context);
        const altitude = getCameraMath(correctedCamera).getCameraAltitude(correctedCamera);
        const {zoom, pitch} = getCameraSolver(context).calculateCameraOptionsFromTo(corrected, context, cameraLngLat, altitude + height, corrected.center, corrected.elevation);
        corrected = setPitch(setZoom(corrected, context, zoom), pitch);
        height = getHeightAboveCamera(projectCamera(corrected, context), context.worldCoordinateHelper, terrain);
    }
    return corrected;
}

/** How far the terrain, or without terrain sea level, reaches above the camera, see {@link getTerrainHeightAboveCamera}. */
function getHeightAboveCamera(projectedCamera: ProjectedCamera, worldCoordinateHelper: WorldCoordinateHelper, terrain: Terrain): number {
    return terrain ? getTerrainHeightAboveCamera(projectedCamera, worldCoordinateHelper, terrain) : -getCameraMath(projectedCamera).getCameraAltitude(projectedCamera);
}
