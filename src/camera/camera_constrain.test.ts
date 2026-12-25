import {describe, expect, test} from 'vitest';
import Point from '@mapbox/point-geometry';
import {LngLat} from '../geo/lng_lat.ts';
import {LngLatBounds} from '../geo/lng_lat_bounds.ts';
import {getZoomAdjustment} from '../geo/projection/globe_utils.ts';
import {createCameraContext} from './camera_context.ts';
import {setCenter, setMaxBounds, setZoom} from './camera_updates.ts';
import {VerticalPerspectiveCameraMotions} from './vertical_perspective_camera_motions.ts';
import {MercatorCameraMotions} from './mercator_camera_motions.ts';
import {createTestCamera} from '../util/test/util.ts';

import type {MapControlsDeltas} from './camera_motions.ts';

describe('defaultConstrain with max bounds on a globe', () => {
    test('stops the center at the edges of the bounds', () => {
        const {state, context} = createTestCamera({width: 512, height: 512, zoom: 5, center: [0, 0]}, {projection: 'globe'});
        const view = setMaxBounds(state, context, new LngLatBounds([-15, -10], [15, 20]));

        const northEast = setCenter(view, context, new LngLat(40, 50)).center;
        const southWest = setCenter(view, context, new LngLat(-40, -50)).center;

        expect(northEast.lng).toBe(15);
        expect(northEast.lat).toBe(20);
        expect(southWest.lng).toBe(-15);
        expect(southWest.lat).toBe(-10);
    });

    test('moves the center into the bounds as soon as they are set', () => {
        const {state, context} = createTestCamera({width: 512, height: 512, zoom: 5, center: [60, 60]}, {projection: 'globe'});

        const view = setMaxBounds(state, context, new LngLatBounds([-15, -10], [15, 20]));

        expect(view.center.lng).toBe(15);
        expect(view.center.lat).toBe(20);
    });

    test('keeps the center on the near side of bounds that cross the antimeridian', () => {
        const {state, context} = createTestCamera({width: 512, height: 512, zoom: 7, center: [179, -18]}, {projection: 'globe'});
        const view = setMaxBounds(state, context, new LngLatBounds([175, -23], [-175, -12]));

        expect(setCenter(view, context, new LngLat(-178, -18)).center.lng).toBe(-178);
        expect(setCenter(view, context, new LngLat(170, -18)).center.lng).toBe(175);
        expect(setCenter(view, context, new LngLat(-170, -18)).center.lng).toBe(-175);
    });

    test('lets the globe turn all the way around under bounds that only limit latitude', () => {
        const {state, context} = createTestCamera({width: 512, height: 512, zoom: 3, center: [0, 0], renderWorldCopies: false}, {projection: 'globe'});
        const view = setMaxBounds(state, context, new LngLatBounds([-Infinity, -50], [Infinity, 65]));

        const {center, zoom} = setCenter(view, context, new LngLat(170, 80));

        expect(center.lng).toBe(170);
        expect(center.lat).toBeCloseTo(65, 10);
        expect(zoom).toBe(3);
    });

    test('lets the center reach the pole under bounds that do', () => {
        const {state, context} = createTestCamera({width: 512, height: 512, zoom: 1, center: [0, 0]}, {projection: 'globe'});
        const view = setMaxBounds(state, context, new LngLatBounds([-180, -90], [180, 90]));

        expect(setCenter(view, context, new LngLat(0, 90)).center.lat).toBe(90);
    });

    test('stops zooming out where the bounds fill the viewport', () => {
        const {state, context} = createTestCamera({width: 1024, height: 512, zoom: 8, center: [0, 0]}, {projection: 'globe'});
        const view = setMaxBounds(state, context, new LngLatBounds([-22.5, -22.5], [22.5, 22.5]));

        expect(setZoom(view, context, 0).zoom).toBeCloseTo(4, 10);
    });

    test('keeps the size of the planet when panning on the lowest zoom', () => {
        const {state, context, projectedCamera} = createTestCamera({width: 512, height: 512, zoom: 8, center: [5, 55]}, {projection: 'globe'});
        const view = setZoom(setMaxBounds(state, context, new LngLatBounds([0, 40], [20, 70])), context, 0);

        const panned = new VerticalPerspectiveCameraMotions(new MercatorCameraMotions()).pan(
            view, context, {panDelta: new Point(0, -120), around: projectedCamera.centerPoint} as MapControlsDeltas, view.center);

        expect(panned.center.lat).toBeLessThan(view.center.lat - 2);
        expect(panned.zoom).toBeCloseTo(view.zoom + getZoomAdjustment(view.center.lat, panned.center.lat), 10);
    });

    test('approaches the mercator constrain as the globe turns into mercator', () => {
        const globe = createTestCamera({width: 512, height: 512, zoom: 11.999, center: [0, 50]}, {projection: 'globe', projectionTransition: 1e-6});
        const bounds = new LngLatBounds([-0.2, 49.8], [0.2, 50.2]);
        const corner = new LngLat(0.2, 50.2);
        const view = setMaxBounds(globe.state, globe.context, bounds);

        const drawnAsGlobe = setCenter(view, globe.context, corner);
        const drawnAsMercator = setCenter(view, createCameraContext({projection: 'globe', projectionTransition: 0}), corner);

        expect(drawnAsMercator.center.lng).toBeLessThan(0.17);
        expect(drawnAsGlobe.center.lng).toBeCloseTo(drawnAsMercator.center.lng, 6);
        expect(drawnAsGlobe.center.lat).toBeCloseTo(drawnAsMercator.center.lat, 6);
    });

    test('keeps the lowest zoom of mercator as the globe turns into it', () => {
        const {state, context} = createTestCamera({width: 512, height: 512, zoom: 12, center: [0.1, 50.1]}, {projection: 'globe', projectionTransition: 1e-6});
        const bounds = new LngLatBounds([-0.1, 49.9], [0.1, 50.1]);
        const mercator = createCameraContext({projection: 'globe', projectionTransition: 0});

        const globeZoom = setZoom(setMaxBounds(state, context, bounds), context, 5).zoom;
        const mercatorZoom = setZoom(setMaxBounds(state, mercator, bounds), mercator, 5).zoom;

        expect(globeZoom).toBeCloseTo(mercatorZoom, 6);
    });

    test('keeps the center in the bounds when the padding covers the whole viewport', () => {
        const {state, context} = createTestCamera({width: 512, height: 512, zoom: 5, center: [0, 0]}, {projection: 'globe'});
        const padded = {...state, padding: {top: 300, bottom: 300, left: 300, right: 300}};
        const view = setMaxBounds(padded, context, new LngLatBounds([-15, -10], [15, 20]));

        const {center, zoom} = setCenter(view, context, new LngLat(40, 50));

        expect(center.lng).toBe(15);
        expect(center.lat).toBe(20);
        expect(zoom).toBe(5);
    });
});
