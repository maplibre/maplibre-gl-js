import {describe, expect, test} from 'vitest';
import {LngLat} from '../geo/lng_lat.ts';
import {LngLatBounds} from '../geo/lng_lat_bounds.ts';
import {createCameraViewState, getMaxBounds} from '../store/camera_view_state.ts';
import {MAX_VALID_LATITUDE} from '../util/util.ts';
import {createCameraContext} from './camera_context.ts';
import {projectCamera} from './project_camera.ts';
import {normalizeCenter, resize, setCenter, setMaxBounds, setZoom} from './camera_updates.ts';
import {CRSWorldCoordinateHelper, identityCrs} from '../geo/projection/crs.ts';
import {createRotatedCrs, createTestCamera} from '../util/test/util.ts';

import type {CameraViewState} from '../store/camera_view_state.ts';
import type {CameraContext} from './camera_context.ts';

function createSizedState(context: CameraContext): CameraViewState {
    const view = resize(createCameraViewState({renderWorldCopies: true}), context, 200, 200);
    return setZoom(view, context, 10);
}

describe('setMaxBounds', () => {
    test('constrains latitude while leaving longitude unbounded', () => {
        const context = createCameraContext();
        let view = createSizedState(context);

        view = setMaxBounds(view, context, new LngLatBounds([-Infinity, -50], [Infinity, 65]));
        view = setCenter(view, context, new LngLat(180, 80));

        expect(view.center.lng).toBe(180);
        expect(view.center.lat).toBeLessThan(65);
        expect(view.lngRange).toBeNull();
        expect(view.latRange).toEqual([-50, 65]);
    });

    test('leaves longitude unbounded when the longitude bounds span 360 degrees', () => {
        const context = createCameraContext();
        let view = createSizedState(context);

        view = setMaxBounds(view, context, new LngLatBounds([-180, -50], [180, 65]));
        view = setCenter(view, context, new LngLat(180, 80));

        expect(view.zoom).toBe(10);
        expect(view.center.lng).toBe(180);
        expect(view.center.lat).toBeLessThan(65);
        expect(view.lngRange).toEqual([-180, 180]);
    });

    test('rejects one-sided infinite longitude bounds', () => {
        const context = createCameraContext();
        const view = createCameraViewState();

        expect(() => setMaxBounds(view, context, new LngLatBounds([-Infinity, -50], [30, 65]))).toThrow(
            'Longitude maxBounds values must either be finite or span from -Infinity to Infinity'
        );
        expect(() => setMaxBounds(view, context, new LngLatBounds([-30, -50], [Infinity, 65]))).toThrow(
            'Longitude maxBounds values must either be finite or span from -Infinity to Infinity'
        );
    });

    test('can constrain longitude without further restricting latitude', () => {
        const context = createCameraContext();
        let view = createSizedState(context);

        view = setMaxBounds(view, context, new LngLatBounds([-30, -90], [30, 90]));
        view = setCenter(view, context, new LngLat(80, 80));

        expect(view.center.lng).toBeLessThan(30);
        expect(view.center.lat).toBe(80);
    });

    test('clears bounds when both axes span their valid ranges', () => {
        const context = createCameraContext();
        let view = createCameraViewState();

        view = setMaxBounds(view, context, new LngLatBounds([-30, -50], [30, 65]));
        view = setMaxBounds(view, context, new LngLatBounds([-Infinity, -90], [Infinity, 90]));

        expect(view).toEqual(createCameraViewState());
    });

    test('clamps latitude bounds to the mercator range in a world that wraps', () => {
        const context = createCameraContext();
        const view = setMaxBounds(createSizedState(context), context, new LngLatBounds([-30, -90], [30, 90]));

        expect(view.latRange).toEqual([-MAX_VALID_LATITUDE, MAX_VALID_LATITUDE]);
    });

    test('keeps latitude bounds beyond the mercator range in a world that does not wrap', () => {
        const {state, context} = createTestCamera({width: 200, height: 200, zoom: 3}, {worldCoordinateHelper: new CRSWorldCoordinateHelper(identityCrs)});

        let view = setMaxBounds(state, context, new LngLatBounds([-90, -90], [90, 90]));
        view = setCenter(view, context, new LngLat(0, -89));

        expect(view.latRange).toEqual([-90, 90]);
        expect(getMaxBounds(view, context.worldCoordinateHelper).getSouth()).toBe(-90);
        const halfHeightInDegrees = 100 * 180 / (512 * 2 ** 3);
        expect(view.center.lat).toBeCloseTo(-90 + halfHeightInDegrees, 6);
    });

    test('clears bounds when latitude spans from pole to pole in a world that does not wrap', () => {
        const context = createCameraContext({worldCoordinateHelper: new CRSWorldCoordinateHelper(identityCrs)});
        let view = createCameraViewState();

        view = setMaxBounds(view, context, new LngLatBounds([-30, -50], [30, 65]));
        view = setMaxBounds(view, context, new LngLatBounds([-Infinity, -90], [Infinity, 90]));

        expect(getMaxBounds(view, context.worldCoordinateHelper)).toBeNull();
    });

    test('keeps latitude bounds at the mercator range in a world that does not wrap', () => {
        const context = createCameraContext({worldCoordinateHelper: new CRSWorldCoordinateHelper(identityCrs)});

        const view = setMaxBounds(createCameraViewState(), context, new LngLatBounds([-Infinity, -MAX_VALID_LATITUDE], [Infinity, MAX_VALID_LATITUDE]));

        expect(getMaxBounds(view, context.worldCoordinateHelper).toArray()).toEqual([[-Infinity, -MAX_VALID_LATITUDE], [Infinity, MAX_VALID_LATITUDE]]);
    });

    test('clamps latitude bounds to the latRange of a registered projection', () => {
        const context = createCameraContext({worldCoordinateHelper: new CRSWorldCoordinateHelper({...identityCrs, latRange: [-60, 30]})});

        const view = setMaxBounds(createCameraViewState(), context, new LngLatBounds([-30, -90], [30, 90]));

        expect(view.latRange).toEqual([-60, 30]);
        expect(getMaxBounds(view, context.worldCoordinateHelper).toArray()).toEqual([[-30, -60], [30, 30]]);
    });

    test('clears bounds when latitude spans the latRange of a registered projection', () => {
        const context = createCameraContext({worldCoordinateHelper: new CRSWorldCoordinateHelper({...identityCrs, latRange: [-60, 30]})});
        let view = createCameraViewState();

        view = setMaxBounds(view, context, new LngLatBounds([-30, -50], [30, 20]));
        expect(getMaxBounds(view, context.worldCoordinateHelper).toArray()).toEqual([[-30, -50], [30, 20]]);
        view = setMaxBounds(view, context, new LngLatBounds([-Infinity, -60], [Infinity, 30]));

        expect(getMaxBounds(view, context.worldCoordinateHelper)).toBeNull();
    });
});

test('derives no projection matrices until the camera has a width and a height', () => {
    const context = createCameraContext();
    const view = createCameraViewState();

    expect(projectCamera(resize(view, context, 0, 480, false), context).projectionMatrix).toBeUndefined();
    expect(projectCamera(resize(view, context, 640, 0, false), context).projectionMatrix).toBeUndefined();
    expect(projectCamera(resize(view, context, 640, 480, false), context).projectionMatrix).toBeDefined();
});

test('normalizeCenter extends the target past the antimeridian when that path is shorter in a wrapping world', () => {
    const {state: view, context} = createTestCamera({renderWorldCopies: true, width: 200, height: 200, center: [170, 0]});
    const target = new LngLat(-170, 0);

    normalizeCenter(view, context.worldCoordinateHelper, target);

    expect(target.lng).toBe(190);
});

test('normalizeCenter leaves the target alone in a world that does not wrap', () => {
    const {state: view, context} = createTestCamera({renderWorldCopies: true, width: 200, height: 200, zoom: 4, center: [140, 0]}, {worldCoordinateHelper: new CRSWorldCoordinateHelper(createRotatedCrs())});
    const target = new LngLat(-140, 0);

    normalizeCenter(view, context.worldCoordinateHelper, target);

    expect(target.lng).toBe(-140);
});
