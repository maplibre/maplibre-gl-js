import {mat2, mat4} from 'gl-matrix';
import {zoomScale} from '../util/util.ts';
import {Bounds} from '../geo/bounds.ts';
import {getBearing, getCenterPoint, getFov, getPitch, getRoll, type CameraViewState} from '../store/camera_view_state.ts';
import Point from '@mapbox/point-geometry';

import type {vec3, vec4} from 'gl-matrix';
import type {Frustum} from '../util/primitives/frustum.ts';
import type {Mat4f32, Mat4f64} from '../util/util.ts';
import type {WorldCoordinateHelper} from '../geo/world_types.ts';

/**
 * @internal
 * A camera seen through a projection: its {@link CameraMetrics} and the matrices that take world coordinates to the
 * screen and back. Drawing, symbol placement, tile selection and feature queries read it, through a projection's
 * {@link CameraMath}, which takes the world mapping alongside it wherever it turns lng/lat into world coordinates.
 *
 * It holds values only, and nothing writes them: {@link projectCamera} computes a new one for each new {@link CameraViewState},
 * so one taken for a frame keeps describing that frame. `projection` tells the three kinds apart.
 */
export type ProjectedCamera = MercatorProjectedCamera | VerticalPerspectiveProjectedCamera | GlobeProjectedCamera;

/**
 * @internal
 * A {@link CameraViewState} together with the values that follow from it the same way in every projection: the scale
 * and size of the world at its zoom, its angles in degrees, the screen point it looks at, and the matrices between
 * screen pixels and clip space. Reading these needs no projection matrices, so it is cheaper than a
 * {@link ProjectedCamera}, which includes them; see {@link createCameraMetrics}.
 */
export type CameraMetrics = CameraViewState & {
    /** The zoom level of the tiles drawn at this zoom: the zoom rounded down, and never below 0. */
    readonly tileZoom: number;
    /** How many times larger the world is than at zoom 0: `2 ^ zoom`. */
    readonly scale: number;
    /** The width of the world in pixels at this zoom: `tileSize * scale`. */
    readonly worldSize: number;
    /** How many world pixels a meter of altitude is at the center. */
    readonly pixelsPerMeter: number;
    /** The distance from the camera to the center, in pixels; undefined while the camera has no size. */
    readonly cameraToCenterDistance: number;
    /** Turns a screen offset by the bearing. */
    readonly rotationMatrix: mat2;
    /** How much of clip space one pixel is, in x and y; undefined while the camera has no size. */
    readonly pixelsToGLUnits: [number, number];
    /** From screen pixels to clip space; undefined while the camera has no size. */
    readonly pixelsToClipSpaceMatrix: mat4;
    /** From clip space to screen pixels; undefined while the camera has no size. */
    readonly clipSpaceToPixelsMatrix: mat4;
    /** The pitch in degrees, see {@link CameraViewState.pitchInRadians}. */
    readonly pitch: number;
    /** The bearing in degrees, see {@link CameraViewState.bearingInRadians}. */
    readonly bearing: number;
    /** The roll in degrees, see {@link CameraViewState.rollInRadians}. */
    readonly roll: number;
    /** The vertical field of view in degrees, see {@link CameraViewState.fovInRadians}. */
    readonly fov: number;
    /** The screen point the camera looks at: the middle of the area inside the padding. */
    readonly centerPoint: Point;
};

/** The values every kind of {@link ProjectedCamera} has. */
type ProjectedCameraFields = CameraMetrics & {
    /** The distance from the camera to its near clipping plane, in the projection's units. */
    readonly nearZ: number;
    /** The distance from the camera to its far clipping plane, in the projection's units. */
    readonly farZ: number;
    /** From camera space to clip space. */
    readonly projectionMatrix: mat4;
    /** From the projection's world space to clip space: world pixels on mercator, the unit sphere on the globe. */
    readonly modelViewProjectionMatrix: mat4;
    /** From clip space to camera space. */
    readonly inverseProjectionMatrix: mat4;
    /** The camera's position in the projection's world space. */
    readonly cameraPosition: vec3;
    /** The plane that clips the far side of the globe, or null on mercator. */
    readonly clippingPlane: vec4 | null;
};

/** @internal A {@link ProjectedCamera} on mercator, or on a registered planar CRS. */
export type MercatorProjectedCamera = ProjectedCameraFields & {
    readonly projection: 'mercator';
    /** From mercator coordinates, 0..1 from the northwest corner, to clip space. */
    readonly mercatorMatrix: mat4;
    /** From clip space to world pixels. */
    readonly inverseModelViewProjectionMatrix: mat4;
    /** The model view projection matrix moved onto the pixel grid, so raster tiles draw sharp. */
    readonly alignedModelViewProjectionMatrix: mat4;
    /** From world pixels on the ground to screen pixels. */
    readonly pixelMatrix: mat4;
    /** From world pixels at an elevation to screen pixels. */
    readonly pixelMatrix3D: mat4;
    /** From screen pixels to world pixels on the ground. */
    readonly pixelMatrixInverse: mat4;
    /** The model view projection matrix with its near plane at the center, for the depth of the fog. */
    readonly fogMatrix: mat4;
};

/** @internal A {@link ProjectedCamera} on the vertical perspective: a globe seen from a point in space. */
export type VerticalPerspectiveProjectedCamera = ProjectedCameraFields & {
    readonly projection: 'vertical-perspective';
    /** The model view projection matrix as 32 bit floats, which the shaders take. */
    readonly modelViewProjectionMatrix32f: Mat4f32;
    /** From clip space to the unit sphere's space. */
    readonly inverseModelViewProjectionMatrix: mat4;
    readonly clippingPlane: vec4;
    /** The camera's view volume in the unit sphere's space, which tile selection tests tiles against. */
    readonly frustum: Frustum;
};

/**
 * @internal
 * A {@link ProjectedCamera} on the globe, which draws with the vertical perspective at low zoom and turns into
 * mercator as it zooms in. It holds the camera projected both ways; its own matrices are those of the one it draws
 * with, the vertical perspective while `globeness` is above 0.
 */
export type GlobeProjectedCamera = ProjectedCameraFields & {
    readonly projection: 'globe';
    /** How far the globe has turned from mercator, at 0, into the vertical perspective, at 1. */
    readonly globeness: number;
    readonly mercator: MercatorProjectedCamera;
    readonly verticalPerspective: VerticalPerspectiveProjectedCamera;
};

/** The tile matrices a mercator camera's math computed, by tile key, kept for as long as its data. */
export type MercatorMatrixCache = {
    readonly posMatrices: Map<string, {f64: Mat4f64; f32: Mat4f32}>;
    readonly alignedPosMatrices: Map<string, {f64: Mat4f64; f32: Mat4f32}>;
    readonly fogMatrices: Map<string, mat4>;
};

/** Selects the tile zoom for a camera's continuous zoom. */
export function getCameraTileZoom(zoom: number): number {
    return Math.max(0, Math.floor(zoom));
}

/**
 * @internal
 * Derives the {@link CameraMetrics} of a camera view state. The world mapping gives the number of world pixels in a meter
 * at the center. The pixel matrices and the distance to the center need a size, so they are left undefined while the
 * camera has none.
 */
export function createCameraMetrics(view: CameraViewState, worldCoordinateHelper: WorldCoordinateHelper): CameraMetrics {
    const scale = zoomScale(view.zoom);
    const worldSize = view.tileSize * scale;
    const sized = !!view.width && !!view.height;
    const pixelValues = sized ? getPixelValues(view.width, view.height) : undefined;
    return {
        ...view,
        tileZoom: getCameraTileZoom(view.zoom),
        scale,
        worldSize,
        pixelsPerMeter: worldCoordinateHelper.worldZFromAltitude(1, view.center) * worldSize,
        cameraToCenterDistance: sized ? 0.5 / Math.tan(view.fovInRadians / 2) * view.height : undefined,
        rotationMatrix: mat2.rotate(mat2.create(), mat2.create(), -view.bearingInRadians),
        pixelsToGLUnits: pixelValues?.pixelsToGLUnits,
        pixelsToClipSpaceMatrix: pixelValues?.pixelsToClipSpaceMatrix,
        clipSpaceToPixelsMatrix: pixelValues?.clipSpaceToPixelsMatrix,
        pitch: getPitch(view),
        bearing: getBearing(view),
        roll: getRoll(view),
        fov: getFov(view),
        centerPoint: getCenterPoint(view),
    };
}

/** The values of {@link CameraMetrics} that depend only on the size of the camera, and the size they are for. */
type PixelValues = {
    readonly width: number;
    readonly height: number;
    readonly pixelsToGLUnits: [number, number];
    readonly pixelsToClipSpaceMatrix: mat4;
    readonly clipSpaceToPixelsMatrix: mat4;
};

/**
 * The {@link PixelValues} computed last. A camera keeps its size while it moves, so every camera state of a movement
 * shares them; a camera of another size computes its own.
 */
let lastPixelValues: PixelValues | undefined;

/**
 * Returns the {@link PixelValues} of a camera size. They are shared by every camera of that size, so nothing may write
 * into them.
 */
function getPixelValues(width: number, height: number): PixelValues {
    if (lastPixelValues?.width !== width || lastPixelValues.height !== height) {
        lastPixelValues = {
            width,
            height,
            pixelsToGLUnits: [2 / width, -2 / height],
            pixelsToClipSpaceMatrix: pixelsToClipSpaceMatrix(width, height),
            clipSpaceToPixelsMatrix: clipSpaceToPixelsMatrix(width, height),
        };
    }
    return lastPixelValues;
}

function clipSpaceToPixelsMatrix(width: number, height: number): mat4 {
    const m = mat4.identity(new Float64Array(16));
    mat4.scale(m, m, [width / 2, -height / 2, 1]);
    mat4.translate(m, m, [1, -1, 0]);
    return m;
}

function pixelsToClipSpaceMatrix(width: number, height: number): mat4 {
    const m = mat4.identity(new Float64Array(16));
    mat4.scale(m, m, [1, -1, 1]);
    mat4.translate(m, m, [-1, -1, 0]);
    mat4.scale(m, m, [2 / width, 2 / height, 1]);
    return m;
}

/**
 * @internal
 * The camera as the projection it is drawn with projects it: as it is, or for the globe as the vertical perspective
 * projects it while the globe renders and as mercator does once it has turned into mercator.
 */
export function renderedProjectedCamera(projectedCamera: ProjectedCamera): MercatorProjectedCamera | VerticalPerspectiveProjectedCamera {
    if (projectedCamera.projection !== 'globe') return projectedCamera;
    return projectedCamera.globeness > 0 ? projectedCamera.verticalPerspective : projectedCamera.mercator;
}

/**
 * @internal
 * Whether the camera draws the globe rather than mercator, which a globe does until it has turned into mercator at
 * high zoom levels.
 */
export function isGlobeRendering(projectedCamera: ProjectedCamera): boolean {
    return renderedProjectedCamera(projectedCamera).projection === 'vertical-perspective';
}

/**
 * @internal
 * The point on the screen right under the camera: the center point moved down by the pitch and turned by the roll.
 */
export function getCameraPoint(projectedCamera: ProjectedCamera): Point {
    const offset = Math.tan(projectedCamera.pitchInRadians) * (projectedCamera.cameraToCenterDistance || 1);
    return projectedCamera.centerPoint.add(new Point(offset * Math.sin(projectedCamera.rollInRadians), offset * Math.cos(projectedCamera.rollInRadians)));
}

/**
 * @internal
 * The geometry a query for features that may extrude up into the query area covers on a plane: for a point query the
 * line from the point to the camera point, see {@link getCameraPoint}, and for other geometries their envelope with the
 * camera point. Every position on the screen where the base of a visible extrusion could be is inside it.
 */
export function cameraPointQueryGeometry(projectedCamera: ProjectedCamera, queryGeometry: Point[]): Point[] {
    const cameraPoint = getCameraPoint(projectedCamera);
    if (queryGeometry.length === 1) {
        return [queryGeometry[0], cameraPoint];
    }
    const {minX, minY, maxX, maxY} = Bounds.fromPoints(queryGeometry).extend(cameraPoint);
    return [
        new Point(minX, minY),
        new Point(maxX, minY),
        new Point(maxX, maxY),
        new Point(minX, maxY),
        new Point(minX, minY)
    ];
}

/**
 * @internal
 * Divides a clip point, a position already transformed by `clipSpaceToPixelsMatrix`, by its `w` to get its screen
 * point in pixels. A position behind the camera (`w <= 0`) gets a point outside the viewport, on the side it left
 * the screen through.
 */
export function clipPointToScreenPoint(projectedCamera: ProjectedCamera, p: vec4): Point {
    const w = p[3];
    if (w > 0) {
        return new Point(p[0] / w, p[1] / w);
    }
    return offScreenPointBehindCamera(projectedCamera, p[0], p[1], w);
}

/**
 * Returns a screen point outside the viewport for a coordinate that is behind the camera.
 * The point lies on the boundary of the viewport enlarged by one viewport size on each side,
 * on whichever edge the ray from the screen center in the coordinate's direction reaches first.
 * A coordinate exactly behind the camera has no direction to leave through, so it is placed straight down.
 * @param x - the x component of the position in pixels, before the division by w
 * @param y - the y component of the position in pixels, before the division by w
 * @param w - the w component of the clip space position, zero or negative
 * @returns screen point outside the viewport
 */
function offScreenPointBehindCamera(projectedCamera: ProjectedCamera, x: number, y: number, w: number): Point {
    const cx = projectedCamera.width / 2;
    const cy = projectedCamera.height / 2;
    const dx = x - cx * w;
    let dy = y - cy * w;
    if (dx === 0 && dy === 0) {
        dy = 1;
    }
    const halfExtentX = cx + projectedCamera.width;
    const halfExtentY = cy + projectedCamera.height;
    const scale = Math.min(
        dx !== 0 ? halfExtentX / Math.abs(dx) : Infinity,
        dy !== 0 ? halfExtentY / Math.abs(dy) : Infinity);
    return new Point(cx + dx * scale, cy + dy * scale);
}
