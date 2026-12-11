import {describe, expect, test} from 'vitest';
import {LngLat, earthRadius} from '../lng_lat.ts';
import {getAtmosphereAltitudeBlend, getGlobeCenterInViewSpace, getGlobeCircumferencePixels, getGlobeFogRange, getGlobeRadiusPixels, getZoomAdjustment, globeDistanceOfLocationsPixels} from './globe_utils.ts';
import {createCameraViewState} from '../../store/camera_view_state.ts';
import {createCameraContext} from '../../camera/camera_context.ts';
import {projectCamera} from '../../camera/project_camera.ts';
import {resize, setCenter, setPitch, setZoom} from '../../camera/camera_updates.ts';
import {MAX_VALID_LATITUDE} from '../../util/util.ts';

describe('globe utils', () => {
    const digitsPrecision = 10;

    test('getGlobeCircumferencePixels', () => {
        expect(getGlobeCircumferencePixels({
            worldSize: 1,
            center: {
                lat: 0
            }
        })).toBeCloseTo(1, digitsPrecision);
        expect(getGlobeCircumferencePixels({
            worldSize: 1,
            center: {
                lat: 60
            }
        })).toBeCloseTo(2, digitsPrecision);
    });

    test('globeDistanceOfLocationsPixels', () => {
        expect(globeDistanceOfLocationsPixels({
            worldSize: 1,
            center: {
                lat: 0
            }
        }, new LngLat(0, 0), new LngLat(90, 0))).toBeCloseTo(0.25, digitsPrecision);

        expect(globeDistanceOfLocationsPixels({
            worldSize: 1,
            center: {
                lat: 0
            }
        }, new LngLat(0, -45), new LngLat(0, 45))).toBeCloseTo(0.25, digitsPrecision);

        expect(globeDistanceOfLocationsPixels({
            worldSize: 1,
            center: {
                lat: 0
            }
        }, new LngLat(0, 0), new LngLat(45, 45))).toBeCloseTo(0.16666666666666666, digitsPrecision);

        expect(globeDistanceOfLocationsPixels({
            worldSize: 1,
            center: {
                lat: 0
            }
        }, new LngLat(-180, -58), new LngLat(180, -58))).toBe(0);
    });

    test('getZoomAdjustment', () => {
        expect(getZoomAdjustment(0, 60)).toBeCloseTo(-1, digitsPrecision);
        expect(getZoomAdjustment(60, 0)).toBeCloseTo(1, digitsPrecision);
    });

    test('getZoomAdjustment keeps the globe size past the mercator range', () => {
        expect(getZoomAdjustment(MAX_VALID_LATITUDE, 90)).toBe(0);
    });

    test('getGlobeCenterInViewSpace', () => {
        const context = createCameraContext({projection: 'globe'});
        let view = createCameraViewState({maxPitch: 85});
        view = resize(view, context, 256, 512);
        view = setCenter(view, context, new LngLat(11.64, 47.55));
        view = setZoom(view, context, 11);
        const radius = getGlobeRadiusPixels(projectCamera(view, context).worldSize, view.center.lat);

        const straightDown = projectCamera(setPitch(view, 0), context);
        const straightDownCenter = getGlobeCenterInViewSpace(straightDown);
        expect(straightDownCenter[0]).toBeCloseTo(0, 6);
        expect(straightDownCenter[1]).toBeCloseTo(0, 6);
        expect(straightDownCenter[2]).toBeCloseTo(-(straightDown.cameraToCenterDistance + radius), 2);

        const pitched = projectCamera(setPitch(view, 85), context);
        const pitchedCenter = getGlobeCenterInViewSpace(pitched);
        expect(Math.hypot(...pitchedCenter) / radius).toBeCloseTo(Math.hypot(...pitched.cameraPosition), 8);
    });
});

describe('getAtmosphereAltitudeBlend', () => {
    const earthRadius = 6371000;

    test('is 0 inside the atmosphere and 1 from ten times its height', () => {
        expect(getAtmosphereAltitudeBlend(0, earthRadius)).toBe(0);
        expect(getAtmosphereAltitudeBlend(100000, earthRadius)).toBe(0);
        expect(getAtmosphereAltitudeBlend(1000000, earthRadius)).toBe(1);
        expect(getAtmosphereAltitudeBlend(100 * earthRadius, earthRadius)).toBe(1);
    });

    test('follows a smoothstep between', () => {
        expect(getAtmosphereAltitudeBlend(325000, earthRadius)).toBeCloseTo(0.15625, 6);
        expect(getAtmosphereAltitudeBlend(775000, earthRadius)).toBeCloseTo(0.84375, 6);
    });
});

describe('getGlobeFogRange', () => {
    const unitGlobeWorldSize = 2 * Math.PI * 100;

    test('measures fog from map center to the horizon', () => {
        const range = getGlobeFogRange({
            worldSize: unitGlobeWorldSize,
            center: {lat: 0},
            cameraToCenterDistance: 25,
            pitchInRadians: 0,
            elevation: 0
        });

        expect(range[0]).toBeCloseTo(0.25, 10);
        expect(range[1]).toBeCloseTo(0.75, 10);
    });

    test('uses the sea-level horizon when the map center is above sea level', () => {
        const range = getGlobeFogRange({
            worldSize: unitGlobeWorldSize,
            center: {lat: 0},
            cameraToCenterDistance: 15,
            pitchInRadians: 0,
            elevation: 0.1 * earthRadius
        });

        expect(range[0]).toBeCloseTo(0.15, 10);
        expect(range[1]).toBeCloseTo(0.75, 10);
    });

    test('lowers the horizon to the map center when it is below sea level', () => {
        const range = getGlobeFogRange({
            worldSize: unitGlobeWorldSize,
            center: {lat: 0},
            cameraToCenterDistance: 20,
            pitchInRadians: 0,
            elevation: -0.2 * earthRadius
        });

        expect(range[0]).toBeCloseTo(0.2, 10);
        expect(range[1]).toBeCloseTo(0.6, 10);
    });

    test('starts fog at the horizon when map center lies past it', () => {
        const range = getGlobeFogRange({
            worldSize: unitGlobeWorldSize,
            center: {lat: 0},
            cameraToCenterDistance: 100,
            pitchInRadians: Math.acos(-0.375),
            elevation: 0
        });

        expect(range[0]).toBeCloseTo(0.5, 10);
        expect(range[1]).toBeCloseTo(1, 10);
    });
});
