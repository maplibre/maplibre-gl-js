import {lerp, zoomScale} from '../util/util.ts';
import {getCameraMath} from './camera_math_factory.ts';
import {getCameraSolver} from './camera_solver_factory.ts';
import {setElevation, setMinElevationForCurrentTile, setPitch, setZoom} from './camera_updates.ts';
import {getCameraMetrics, projectCamera} from './project_camera.ts';
import {isGlobeRendering} from './projected_camera.ts';
import {getPitch} from '../store/camera_view_state.ts';

import type {LngLat} from '../geo/lng_lat.ts';
import type {CameraContext} from './camera_context.ts';
import type {ProjectedCamera} from './projected_camera.ts';
import type {CameraViewState} from '../store/camera_view_state.ts';
import type {WorldCoordinateHelper} from '../geo/world_types.ts';

/**
 * @internal
 * Where the DEM data under a location stands, see {@link CameraTerrain.getElevationAndDEMStateForLngLat}:
 * - `loaded`: it has loaded.
 * - `loading`: none has loaded yet, but it can still arrive.
 * - `none`: none has loaded and none will: the location is outside the source's bounds or zoom range, or its tile
 * failed to load.
 */
export type DEMState = 'loaded' | 'loading' | 'none';

/** @internal What the terrain draws at a world position. */
export type TerrainSample = {
    covered: boolean;
    /** Whether the elevation comes from loaded DEM data rather than the flat surface rendered while it loads. */
    demLoaded: boolean;
    elevation: number;
};

/**
 * @internal
 * The surface of the terrain as drawn, in respect of exaggeration, for a ray or a point of the camera to be checked
 * against.
 */
export interface DrawnSurface {
    /** An elevation the whole surface lies above, in meters. */
    readonly minElevation: number;
    /** An elevation the whole surface lies below, in meters. */
    readonly maxElevation: number;
    /**
     * Elevation of the surface at a world position, and whether it is covered at all. A covered tile whose DEM has not
     * loaded yet is flat at zero, which is what the terrain mesh renders.
     * @param wraps - whether x wraps into world copies (mercator); a planar CRS has no terrain outside its world square
     */
    sampleAt(worldX: number, worldY: number, wraps: boolean): TerrainSample;
}

/**
 * @internal
 * What the camera reads of the terrain it is drawn over. The camera depends on this alone, and `Terrain` provides it.
 */
export interface CameraTerrain {
    /**
     * The elevation at a location, in respect of exaggeration. Where a drawn tile with loaded DEM data covers the
     * location this samples the surface as drawn, so the result agrees with the screen; elsewhere it goes up the zoom
     * levels to the first tile with data. Where no DEM data has loaded it gives 0, which
     * {@link getElevationAndDEMStateForLngLat} tells apart from 0 m.
     * @param tileZoom - the camera's tile zoom, at which the terrain's tiles are loaded
     */
    getElevationForLngLat(lnglat: LngLat, tileZoom: number): number;
    /**
     * {@link getElevationForLngLat} together with where the DEM data it reads stands. DEM data has loaded where a drawn
     * tile or the tile it falls back to has it, its own or a loaded parent's, and any elevation other than 0 comes from
     * loaded DEM data.
     */
    getElevationAndDEMStateForLngLat(lnglat: LngLat, tileZoom: number): {elevation: number; demState: DEMState};
    /**
     * The elevation of the terrain as drawn at a location, in respect of exaggeration, or undefined where no drawn tile
     * has DEM data there: its own, or a loaded parent's drawn in its place, which can be a few hundred meters off until
     * the tile's own loads.
     * @param ownDemOnly - whether only a drawn tile's own DEM data counts, false by default
     */
    getDrawnElevationForLngLat(lnglat: LngLat, ownDemOnly?: boolean): number | undefined;
    /** The lowest elevation of the terrain's tile at a location and zoom, in respect of exaggeration, 0 where no DEM data has loaded for it. */
    getMinTileElevationForLngLatZoom(lnglat: LngLat, zoom: number): number;
    /** The surface as drawn, or null when no terrain tile is drawn. It is a snapshot: read it again on the next frame. */
    getDrawnSurface(): DrawnSurface | null;
}

/**
 * How far the drawn terrain may rise above where the center would sit at maxZoom, and still count as below it: a center
 * on the ground at maxZoom sits there already, and two reads of the same surface under it differ by rounding.
 */
const MAX_ZOOM_FOR_CENTER_TOLERANCE_M = 0.01;

/**
 * How many times a camera update outside a held gesture raises a camera it found inside the terrain, each time by as far
 * as the terrain still reaches above it; the new pitch and zoom move the near clipping plane, so the remainder shrinks
 * with each pass, and three leave it within a few meters of a floor 20 km above the center in the tests.
 */
const MAX_CAMERA_RAISES = 3;

/**
 * How far from the terrain a zoom-in frame's re-solve may leave the held center and still count as moving it onto the
 * terrain. A re-solve that lands leaves the center within a millimeter; a meter or more means the terrain the center ray
 * hits and the terrain the DEM reports under the new center disagree, over a rise the scene has not drawn yet or past a
 * crest the ray slipped over, and the frame keeps the held center instead.
 */
const MAX_CENTER_OFF_TERRAIN_M = 1;

/** Who holds the center elevation: a gesture, or an animation with `freezeElevation`. */
export type ElevationHolder = 'gesture' | 'animation';

/**
 * Where a hold stands with the DEM data under the center:
 * - `loaded`: the tile under the center had its DEM data when the hold started, so the hold keeps its elevation.
 * - `awaiting`: no DEM data under the center yet, from the start or since a terrain change left none there; the hold
 * follows the terrain drawn there.
 * - `taken`: the hold waited and then took the elevation of the tile's own DEM data. Unlike `loaded`, the elevation
 * came during the hold, so the end keeps the zoom where that data is missing again.
 */
export type DEMHoldState = 'loaded' | 'awaiting' | 'taken';

/**
 * A movement's hold on the center elevation: the frames of a gesture or of an animation with `freezeElevation` leave
 * the proposed elevation where it is, so the camera does not bob over the terrain, and the end puts the center back
 * onto the terrain.
 */
export type HeldCenterElevation = {
    rule: 'held';
    holder: ElevationHolder;
    dem: DEMHoldState;
    /**
     * Whether the camera is lifted far enough that the drawn terrain stays below where the center would sit at maxZoom:
     * from the start of a hold that starts with the terrain below that point, as on the ground at rest, or from the
     * first frame the terrain is below it. A hold that starts with the terrain above it, as behind a crest, leaves the
     * terrain there.
     */
    keepsTerrainBelowMaxZoomForCenter: boolean;
};

/**
 * How the proposed center elevation follows the terrain while the center is clamped to the ground:
 * - `ground`: the center sits on the terrain, keeping the elevation it has while the DEM data under it loads.
 * - `held`: a movement holds it.
 * - `eased`: an animation eases it to the terrain under the center it ends on.
 *
 * Without terrain the center is drawn at sea level whatever the rule, and the proposed elevation is left for the
 * terrain to come back to.
 */
export type CenterElevationRule = {rule: 'ground'} | {rule: 'eased'} | HeldCenterElevation;

/**
 * The hold a gesture or an animation with `freezeElevation` starts on the center elevation. A hold that starts without
 * DEM data under a center clamped to the ground waits for it.
 * @param holder - who holds it
 * @param projectedCamera - the camera the hold starts from
 * @param worldCoordinateHelper - the camera's lng/lat to world coordinate mapping
 * @param centerClampedToGround - whether the center is clamped to the ground
 * @param terrain - the terrain the camera is drawn over, if any
 */
export function createHeldCenterElevation(holder: ElevationHolder, projectedCamera: ProjectedCamera, worldCoordinateHelper: WorldCoordinateHelper, centerClampedToGround: boolean, terrain?: CameraTerrain): HeldCenterElevation {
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
export function takeDrawnElevation(hold: HeldCenterElevation, center: LngLat, terrain: CameraTerrain): {hold: HeldCenterElevation; elevation: number} | null {
    if (hold.dem !== 'awaiting') return null;
    const ownElevation = terrain.getDrawnElevationForLngLat(center, true);
    if (ownElevation !== undefined) return {hold: {...hold, dem: 'taken'}, elevation: ownElevation};
    const drawnElevation = terrain.getDrawnElevationForLngLat(center);
    return drawnElevation === undefined ? null : {hold, elevation: drawnElevation};
}

/**
 * Lets a hold that does not yet keep the drawn terrain below where the center would sit at maxZoom keep it there from
 * the first frame it is. At a pitch of 90 degrees or more, and where the camera checks its near clipping plane against
 * the terrain, it is not checked.
 * @param hold - the hold
 * @param projectedCamera - the camera the hold has reached
 * @param worldCoordinateHelper - the camera's lng/lat to world coordinate mapping
 * @param terrain - the terrain the camera is drawn over
 * @returns the hold that keeps the terrain there, or `hold` itself
 */
export function noteTerrainBelowMaxZoomForCenter(hold: HeldCenterElevation, projectedCamera: ProjectedCamera, worldCoordinateHelper: WorldCoordinateHelper, terrain: CameraTerrain): HeldCenterElevation {
    if (projectedCamera.pitch >= 90 || getCameraMath(projectedCamera).getClippingPlane(projectedCamera)) return hold;
    return isTerrainBelowMaxZoomForCenter(projectedCamera, worldCoordinateHelper, terrain) ? {...hold, keepsTerrainBelowMaxZoomForCenter: true} : hold;
}

/**
 * How far a hold lifts the elevation the camera's center is drawn at, in meters, to keep the camera out of the terrain:
 * once the hold keeps the drawn terrain below where the center would sit at maxZoom, far enough to keep it there, so
 * the end does not move the camera back; and for a gesture, far enough to keep the camera and its near clipping plane
 * above the terrain, so its pitch and zoom stay where the user puts them. The lift follows the camera and the terrain,
 * so it is lowered again as soon as the terrain allows. A camera drawn as a globe, which clips what is behind the
 * globe, is not lifted.
 * @param hold - the hold
 * @param projectedCamera - the camera at the held elevation
 * @param worldCoordinateHelper - the camera's lng/lat to world coordinate mapping
 * @param terrain - the terrain the camera is drawn over
 */
function getHeldCenterElevationLift(hold: HeldCenterElevation, projectedCamera: ProjectedCamera, worldCoordinateHelper: WorldCoordinateHelper, terrain: CameraTerrain): number {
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
 * is; terrain above that point puts it nearer than maxZoom allows, and `setZoom` clamps the zoom it needs by moving the
 * camera back.
 * @param projectedCamera - the camera whose center ray is checked
 * @param worldCoordinateHelper - the camera's lng/lat to world coordinate mapping
 * @param terrain - the terrain the camera is drawn over
 */
function getTerrainHeightAboveMaxZoomForCenter(projectedCamera: ProjectedCamera, worldCoordinateHelper: WorldCoordinateHelper, terrain: CameraTerrain): number | undefined {
    const surface = terrain.getDrawnSurface();
    if (!surface) {
        return undefined;
    }
    const cameraLngLat = getCameraMath(projectedCamera).getCameraLngLat(projectedCamera, worldCoordinateHelper);
    const camera = worldCoordinateHelper.worldFromLngLat(cameraLngLat.lng, cameraLngLat.lat);
    const center = worldCoordinateHelper.worldFromLngLat(projectedCamera.center.lng, projectedCamera.center.lat);
    const distanceFractionAtMaxZoom = zoomScale(projectedCamera.zoom - projectedCamera.maxZoom);
    const maxZoomCenterX = lerp(camera.x, center.x, distanceFractionAtMaxZoom);
    const maxZoomCenterY = lerp(camera.y, center.y, distanceFractionAtMaxZoom);
    const sample = surface.sampleAt(maxZoomCenterX, maxZoomCenterY, worldCoordinateHelper.wraps);
    if (!sample.covered) {
        return undefined;
    }
    const cameraAltitude = getCameraMath(projectedCamera).getCameraAltitude(projectedCamera);
    const maxZoomCenterElevation = lerp(cameraAltitude, projectedCamera.elevation, distanceFractionAtMaxZoom);
    return sample.elevation - maxZoomCenterElevation;
}

/** Whether the drawn terrain is below where the center would sit at maxZoom. */
function isTerrainBelowMaxZoomForCenter(projectedCamera: ProjectedCamera, worldCoordinateHelper: WorldCoordinateHelper, terrain: CameraTerrain): boolean {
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
function getTerrainHeightAboveCamera(projectedCamera: ProjectedCamera, worldCoordinateHelper: WorldCoordinateHelper, terrain: CameraTerrain): number {
    const cameraMath = getCameraMath(projectedCamera);
    const cameraLngLat = cameraMath.getCameraLngLat(projectedCamera, worldCoordinateHelper);
    const cameraAltitude = cameraMath.getCameraAltitude(projectedCamera);
    let height = terrain.getElevationForLngLat(cameraLngLat, projectedCamera.tileZoom) - cameraAltitude;
    const surface = cameraMath.getClippingPlane(projectedCamera) ? null : terrain.getDrawnSurface();
    if (!surface) {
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
            const sample = surface.sampleAt(x, y, worldCoordinateHelper.wraps);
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
export function raiseCameraByPitchAndZoom(view: CameraViewState, context: CameraContext, terrain: CameraTerrain): CameraViewState {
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

/** How far the terrain, or without terrain sea level, reaches above the camera. */
function getHeightAboveCamera(projectedCamera: ProjectedCamera, worldCoordinateHelper: WorldCoordinateHelper, terrain: CameraTerrain): number {
    return terrain ? getTerrainHeightAboveCamera(projectedCamera, worldCoordinateHelper, terrain) : -getCameraMath(projectedCamera).getCameraAltitude(projectedCamera);
}

/**
 * Puts the center back onto the terrain at the end of a hold, re-solving zoom and center with the camera in place.
 * After a hold that took DEM data, a center over a tile without its own DEM data yet keeps the zoom and takes the
 * drawn elevation instead, with the camera check keeping the camera out of the terrain.
 * @param view - the camera the end starts from
 * @param context - the camera's context
 * @param terrain - the terrain the gesture or animation ends over
 * @param tookDem - whether the hold carried an elevation it took from DEM data
 * @returns the camera with its center on the terrain
 */
export function putCenterBackOnTerrain(view: CameraViewState, context: CameraContext, terrain: CameraTerrain, tookDem: boolean): CameraViewState {
    if (!tookDem || terrain.getDrawnElevationForLngLat(view.center, true) !== undefined) {
        return getCameraSolver(context).recenterOnTerrain(view, context, terrain);
    }
    const elevation = terrain.getElevationForLngLat(view.center, getCameraMetrics(view, context.worldCoordinateHelper).tileZoom);
    return raiseCameraByPitchAndZoom(setElevation(view, context, elevation), context, terrain);
}

/**
 * Moves the center a zoom gesture holds onto the terrain the camera looks at and draws, with the camera where it is,
 * so a zoom toward rising terrain slows down before it instead of running into it. Farther terrain is followed only by
 * less than the frame zooms in, so the zoom keeps going in and speeds up gradually; a center ray that slips over a
 * crest onto terrain far behind it, and terrain so near that the zoom passes maxZoom, which would move the camera back,
 * are left to the gesture's end, as is everything with the center not clamped to the ground, and a globe.
 * @param view - the camera
 * @param context - the camera's context
 * @param terrain - the terrain the camera is drawn over, if any
 * @param centerClampedToGround - whether the center is clamped to the ground
 * @param zoomDelta - how far the frame zooms in
 * @returns the camera with its center on the terrain, or `view` where it stays
 */
export function moveCenterOntoTerrain(view: CameraViewState, context: CameraContext, terrain: CameraTerrain, centerClampedToGround: boolean, zoomDelta: number): CameraViewState {
    if (!terrain || !centerClampedToGround || isGlobeRendering(projectCamera(view, context))) {
        return view;
    }
    const moved = getCameraSolver(context).recenterOnTerrain(view, context, terrain);
    const keepsZoomingIn = moved.zoom > view.zoom - zoomDelta && moved.zoom < moved.maxZoom;
    if (!keepsZoomingIn) return view;
    const terrainElevation = terrain.getElevationForLngLat(moved.center, getCameraMetrics(moved, context.worldCoordinateHelper).tileZoom);
    return Math.abs(terrainElevation - moved.elevation) < MAX_CENTER_OFF_TERRAIN_M ? moved : view;
}

/**
 * The lowest elevation of the terrain tile under a camera's center, or 0 without terrain.
 * @param view - the camera
 * @param context - the camera's context
 * @param terrain - the terrain the camera is drawn over, if any
 */
export function getMinElevationUnderCenter(view: CameraViewState, context: CameraContext, terrain: CameraTerrain): number {
    return terrain ? terrain.getMinTileElevationForLngLatZoom(view.center, getCameraMetrics(view, context.worldCoordinateHelper).tileZoom) : 0;
}

/**
 * The camera's view at the elevation its center is drawn at, and with the lowest elevation of the terrain tile under it.
 * @param view - the camera's view
 * @param rule - how the center elevation follows the terrain
 * @param context - the camera's context
 * @param terrain - the terrain the camera is drawn over, if any
 * @param centerClampedToGround - whether the center is clamped to the ground
 */
export function getViewAsDrawn(view: CameraViewState, rule: CenterElevationRule, context: CameraContext, terrain: CameraTerrain, centerClampedToGround: boolean): CameraViewState {
    const onTile = setMinElevationForCurrentTile(view, getMinElevationUnderCenter(view, context, terrain));
    const elevation = getDrawnElevation(onTile, rule, context, terrain, centerClampedToGround);
    return elevation === onTile.elevation ? onTile : setElevation(onTile, context, elevation);
}

/**
 * The elevation the camera's center is drawn at: sea level without terrain under a center clamped to the ground, and
 * while a gesture or an animation holds the center elevation, below a pitch of 90 degrees, the held elevation lifted out
 * of the terrain. The camera of an animation, and of any movement without a hold, is kept above the terrain by a change
 * of its pitch and zoom instead.
 * @param view - the camera
 * @param rule - how the center elevation follows the terrain
 * @param context - the camera's context
 * @param terrain - the terrain the camera is drawn over, if any
 * @param centerClampedToGround - whether the center is clamped to the ground
 */
function getDrawnElevation(view: CameraViewState, rule: CenterElevationRule, context: CameraContext, terrain: CameraTerrain, centerClampedToGround: boolean): number {
    if (!centerClampedToGround) return view.elevation;
    if (!terrain) return 0;
    if (rule.rule !== 'held' || getPitch(view) >= 90) return view.elevation;
    const projectedCamera = projectCamera(view, context);
    return view.elevation + getHeldCenterElevationLift(rule, projectedCamera, context.worldCoordinateHelper, terrain);
}

/**
 * Whether the drawn camera keeps the camera out of the terrain by its held elevation alone, which a gesture's hold
 * lifts, so that its pitch and zoom stay where the user puts them.
 * @param view - the drawn camera
 * @param rule - how the center elevation follows the terrain
 * @param context - the camera's context
 * @param terrain - the terrain the camera is drawn over, if any
 * @param centerClampedToGround - whether the center is clamped to the ground
 */
function isLiftedByHold(view: CameraViewState, rule: CenterElevationRule, context: CameraContext, terrain: CameraTerrain, centerClampedToGround: boolean): boolean {
    return !!terrain && rule.rule === 'held' && rule.holder === 'gesture' && centerClampedToGround && getPitch(view) < 90 && !isGlobeRendering(projectCamera(view, context));
}

/**
 * A movement's camera kept out of the terrain: by a gesture's lift, or by a change of its pitch and zoom.
 * @param drawn - the drawn camera
 * @param rule - how the center elevation follows the terrain
 * @param context - the camera's context
 * @param terrain - the terrain the camera is drawn over, if any
 * @param centerClampedToGround - whether the center is clamped to the ground
 */
export function keepCameraOutOfTerrain(drawn: CameraViewState, rule: CenterElevationRule, context: CameraContext, terrain: CameraTerrain, centerClampedToGround: boolean): CameraViewState {
    return isLiftedByHold(drawn, rule, context, terrain, centerClampedToGround) ? drawn : raiseCameraByPitchAndZoom(drawn, context, terrain);
}
