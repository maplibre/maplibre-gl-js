import {describe, beforeEach, afterEach, test, expect, vi} from 'vitest';
import {createMap, beforeMapTest} from '../../util/test/util.ts';
import {setNow, restoreNow} from '../../util/time_control.ts';
import {fixedLngLat, fixedNum} from '../../../test/unit/lib/fixed.ts';
import {LngLatBounds, type LngLatBoundsLike} from '../../geo/lng_lat_bounds.ts';

import type {ProjectionSpecification, StyleSpecification} from '@maplibre/maplibre-gl-style-spec';

function createPhoneContainer(): HTMLElement {
    const container = window.document.createElement('div');
    Object.defineProperty(container, 'clientWidth', {value: 390});
    Object.defineProperty(container, 'clientHeight', {value: 844});
    return container;
}

beforeEach(() => {
    beforeMapTest();
    global.fetch = null;
});

test('initial bounds in constructor options', () => {
    const container = window.document.createElement('div');
    Object.defineProperty(container, 'offsetWidth', {value: 512});
    Object.defineProperty(container, 'offsetHeight', {value: 512});

    const bounds: [[number, number], [number, number]] = [[-133, 16], [-68, 50]];
    const map = createMap({container, bounds});

    expect(fixedLngLat(map.getCenter(), 4)).toEqual({lng: -100.5, lat: 34.7171});
    expect(fixedNum(map.getZoom(), 3)).toBe(2.113);
});

test('initial bounds options in constructor options', () => {
    const bounds: [[number, number], [number, number]] = [[-133, 16], [-68, 50]];

    const map = (fitBoundsOptions) => {
        const container = window.document.createElement('div');
        Object.defineProperty(container, 'offsetWidth', {value: 512});
        Object.defineProperty(container, 'offsetHeight', {value: 512});
        return createMap({container, bounds, fitBoundsOptions});
    };

    const unpadded = map(undefined);
    const padded = map({padding: 100});

    expect(unpadded.getZoom() > padded.getZoom()).toBeTruthy();
});

describe('initial bounds on a globe', () => {
    const europe: LngLatBoundsLike = [[-11, 35], [32, 71]];
    const flatStyle: StyleSpecification = {version: 8, sources: {}, layers: []};
    const globeStyle: StyleSpecification = {...flatStyle, projection: {type: 'globe'}};

    test('fit inside the padding once the style has loaded', async () => {
        const map = createMap({container: createPhoneContainer(), style: globeStyle, bounds: europe, fitBoundsOptions: {padding: 20}});
        await map.once('style.load');

        expect(map.project([-11, 35]).x).toBeCloseTo(20, 1);
        expect(map.project([32, 35]).x).toBeCloseTo(370, 1);
    });

    test('fit when the application switches to the globe as the style loads', async () => {
        const map = createMap({container: createPhoneContainer(), style: flatStyle, bounds: europe, fitBoundsOptions: {padding: 20}});
        map.on('style.load', () => map.setProjection({type: 'globe'}));
        await map.once('load');

        expect(map.project([-11, 35]).x).toBeCloseTo(20, 1);
        expect(map.project([32, 35]).x).toBeCloseTo(370, 1);
    });

    test('fit when the application passes on options it has no value for', async () => {
        const fitBoundsOptions = {padding: 20, center: undefined, zoom: undefined};
        const map = createMap({container: createPhoneContainer(), style: globeStyle, bounds: europe, fitBoundsOptions});
        await map.once('style.load');

        expect(map.project([-11, 35]).x).toBeCloseTo(20, 1);
        expect(map.project([32, 35]).x).toBeCloseTo(370, 1);
    });

    test('fit when the map is resized before the style has loaded', async () => {
        const container = window.document.createElement('div');
        Object.defineProperty(container, 'clientWidth', {value: 200, configurable: true});
        Object.defineProperty(container, 'clientHeight', {value: 200, configurable: true});
        const map = createMap({container, style: globeStyle, bounds: europe, fitBoundsOptions: {padding: 20}});
        Object.defineProperty(container, 'clientWidth', {value: 390});
        Object.defineProperty(container, 'clientHeight', {value: 844});
        map.resize();
        await map.once('style.load');

        expect(map.project([-11, 35]).x).toBeCloseTo(20, 1);
        expect(map.project([32, 35]).x).toBeCloseTo(370, 1);
    });

    test('fit on both sides of the antimeridian', async () => {
        const map = createMap({container: createPhoneContainer(), style: globeStyle, bounds: [[169, 35], [-148, 71]], fitBoundsOptions: {padding: 20}});
        await map.once('style.load');

        expect(map.project([169, 35]).x).toBeCloseTo(20, 1);
        expect(map.project([-148, 35]).x).toBeCloseTo(370, 1);
    });

    test('keep their camera when the globe would have turned into a plane at the zoom that fits them', async () => {
        const projection = {type: ['interpolate', ['linear'], ['zoom'], 1, 'vertical-perspective', 2, 'mercator']} as ProjectionSpecification;
        const container = window.document.createElement('div');
        Object.defineProperty(container, 'clientWidth', {value: 600});
        Object.defineProperty(container, 'clientHeight', {value: 844});
        const map = createMap({container, style: {...flatStyle, projection}, bounds: [[-60, 15], [60, 35]], fitBoundsOptions: {padding: 20}});
        const zoom = map.getZoom();
        await map.once('load');

        expect(map.getZoom()).toBe(zoom);
    });

    test('stop fitting when a listener of their fit goes on switching the projection', async () => {
        const map = createMap({container: createPhoneContainer(), style: globeStyle, bounds: europe});
        const onMoveEnd = vi.fn(() => queueMicrotask(() => {
            if (onMoveEnd.mock.calls.length > 5) return;
            map.setProjection({type: map.getProjection().type === 'globe' ? 'mercator' : 'globe'});
        }));
        map.on('moveend', onMoveEnd);
        await map.once('load');

        expect(onMoveEnd).toHaveBeenCalledTimes(2);
    });

    test('fit again when the application switches back from the globe as the style loads', async () => {
        const map = createMap({container: createPhoneContainer(), style: globeStyle, bounds: [[175, 35], [185, 45]]});
        const zoom = map.getZoom();
        map.on('style.load', () => map.setProjection({type: 'mercator'}));
        await map.once('load');

        expect(map.getZoom()).toBeCloseTo(zoom, 9);
        expect(map.getCenter().lng).toBe(180);
    });

    test('snap the zoom of a flat map like any other fit', () => {
        const map = createMap({container: createPhoneContainer(), style: flatStyle, bounds: [[-30, -10], [30, 10]], zoomSnap: 1, fitBoundsOptions: {zoom: 2.4}});

        expect(map.getZoom()).toBe(2);
    });

    test('leave the map at rest when a listener of their fit throws', async () => {
        const map = createMap({container: createPhoneContainer(), style: flatStyle, bounds: europe});
        await map.once('style.load');
        map.once('move', () => { throw new Error('listener'); });

        expect(() => map.setProjection({type: 'globe'})).toThrow('listener');
        expect(map.isMoving()).toBe(false);
    });

    test('leave the camera to the style when their padding leaves no room for them', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const map = createMap({container: createPhoneContainer(), style: {...globeStyle, center: [100, 10], zoom: 4}, bounds: europe, fitBoundsOptions: {padding: 500}});
        await map.once('style.load');
        warn.mockRestore();

        expect(map.getZoom()).toBe(4);
    });

    test('fit the bounds and padding the map was created with when the application changes its own copies', async () => {
        const bounds = new LngLatBounds([-11, 35], [32, 71]);
        const padding = {top: 20, bottom: 20, left: 20, right: 20};
        const map = createMap({container: createPhoneContainer(), style: globeStyle, bounds, fitBoundsOptions: {padding}});
        bounds.extend([105, 15]);
        padding.left = 200;
        await map.once('style.load');

        expect(map.project([-11, 35]).x).toBeCloseTo(20, 1);
        expect(map.project([32, 35]).x).toBeCloseTo(370, 1);
    });

    test('keep their camera without reporting a move when the globe would hide a corner of them', async () => {
        const padding = {top: 80, bottom: 300, left: 20, right: 20};
        const map = createMap({container: createPhoneContainer(), style: globeStyle, bounds: [[-30, -35], [55, 37]], fitBoundsOptions: {padding}});
        const onMove = vi.fn();
        map.on('move', onMove);
        await map.once('style.load');

        expect(fixedLngLat(map.unproject(map.project([-30, 37])), 6)).toEqual({lng: -30, lat: 37});
        expect(onMove).not.toHaveBeenCalled();
    });

    test('keep their camera when the globe would hide a part of their edge between the corners', async () => {
        const container = window.document.createElement('div');
        Object.defineProperty(container, 'clientWidth', {value: 800});
        Object.defineProperty(container, 'clientHeight', {value: 600});
        const padding = {top: 0, bottom: 150, left: 200, right: 0};
        const map = createMap({container, style: globeStyle, bounds: [[20, 40], [-140, 85]], fitBoundsOptions: {padding}});
        await map.once('style.load');

        expect(fixedLngLat(map.unproject(map.project([175, 40])), 6)).toEqual({lng: 175, lat: 40});
    });

    test('keep their camera when their offset would hide a corner of them', async () => {
        const map = createMap({container: createPhoneContainer(), style: globeStyle, bounds: [[-40, -35], [40, 35]], fitBoundsOptions: {offset: [0, -80]}});
        await map.once('style.load');

        expect(fixedLngLat(map.unproject(map.project([40, 35])), 6)).toEqual({lng: 40, lat: 35});
    });

    test('keep their camera when they are wider than half the globe', async () => {
        const map = createMap({container: createPhoneContainer(), style: globeStyle, bounds: [[1, -85], [-1, 85]]});
        const zoom = map.getZoom();
        await map.once('style.load');

        expect(map.getZoom()).toBe(zoom);
    });

    test('do not move a flat map again', async () => {
        const map = createMap({container: createPhoneContainer(), style: {...flatStyle, center: [100, 10], zoom: 5}, bounds: europe});
        const onMove = vi.fn();
        map.on('move', onMove);
        await map.once('load');

        expect(onMove).not.toHaveBeenCalled();
    });

    test('give way to a camera set before the style has loaded', async () => {
        const map = createMap({container: createPhoneContainer(), style: globeStyle, bounds: europe});
        map.jumpTo({center: [100, 10], zoom: 5});
        await map.once('style.load');

        expect(fixedLngLat(map.getCenter(), 9)).toEqual({lng: 100, lat: 10});
        expect(map.getZoom()).toBe(5);
    });

    test('give way to a camera set by a listener of their own fit', async () => {
        const map = createMap({container: createPhoneContainer(), style: globeStyle, bounds: europe});
        map.once('movestart', () => map.jumpTo({center: [100, 10], zoom: 5}));
        await map.once('style.load');
        map.setProjection({type: 'mercator'});

        expect(fixedLngLat(map.getCenter(), 9)).toEqual({lng: 100, lat: 10});
        expect(map.getZoom()).toBe(5);
    });

    test('give way to an animation started just before the switch to the globe', async () => {
        const map = createMap({container: createPhoneContainer(), style: flatStyle, bounds: europe});
        await map.once('style.load');
        map.easeTo({center: [100, 10], duration: 50});
        map.setProjection({type: 'globe'});
        await map.once('moveend');

        expect(fixedLngLat(map.getCenter(), 9)).toEqual({lng: 100, lat: 10});
    });

    test('let a listener of their fit replace the style', async () => {
        const map = createMap({container: createPhoneContainer(), style: flatStyle, bounds: europe});
        await map.once('style.load');
        map.once('move', () => map.setStyle({...flatStyle, name: 'replaced'}, {diff: false}));
        map.setProjection({type: 'globe'});
        await map.once('style.load');

        expect(map.getStyle().name).toBe('replaced');
    });

    test('do not fit again when the projection changes after the map has loaded', async () => {
        const map = createMap({container: createPhoneContainer(), style: flatStyle, bounds: europe});
        await map.once('load');
        const zoom = map.getZoom();
        map.setProjection({type: 'globe'});

        expect(map.getZoom()).toBe(zoom);
    });
});

describe('getBounds', () => {

    test('getBounds', () => {
        const map = createMap({zoom: 0});
        expect(parseFloat(map.getBounds().getCenter().lng.toFixed(10))).toBeCloseTo(0, 10);
        expect(parseFloat(map.getBounds().getCenter().lat.toFixed(10))).toBeCloseTo(0, 10);

        expect(toFixed(map.getBounds().toArray())).toEqual(toFixed([
            [-70.31249999999976, -57.326521225216965],
            [70.31249999999977, 57.32652122521695]]));
    });

    test('rotated bounds', () => {
        const map = createMap({zoom: 1, bearing: 45});
        expect(
            toFixed([[-49.718445552178764, -44.44541580601936], [49.7184455522, 44.445415806019355]])
        ).toEqual(toFixed(map.getBounds().toArray()));

        map.setBearing(135);
        expect(
            toFixed([[-49.718445552178764, -44.44541580601936], [49.7184455522, 44.445415806019355]])
        ).toEqual(toFixed(map.getBounds().toArray()));

    });

    function toFixed(bounds) {
        const n = 10;
        return [
            [normalizeFixed(bounds[0][0], n), normalizeFixed(bounds[0][1], n)],
            [normalizeFixed(bounds[1][0], n), normalizeFixed(bounds[1][1], n)]
        ];
    }

    function normalizeFixed(num, n) {
        // workaround for "-0.0000000000" ≠ "0.0000000000"
        return parseFloat(num.toFixed(n)).toFixed(n);
    }
});

describe('setMaxBounds', () => {
    afterEach(() => {
        restoreNow();
    });

    test('constrains map bounds', () => {
        const map = createMap({zoom: 0});
        map.setMaxBounds([[-130.4297, 50.0642], [-61.52344, 24.20688]]);
        expect(
            toFixed([[-130.4297000000, 7.0136641176], [-61.5234400000, 60.2398142283]])
        ).toEqual(toFixed(map.getBounds().toArray()));
    });

    test('when no argument is passed, map bounds constraints are removed', () => {
        const map = createMap({zoom: 0});
        map.setMaxBounds([[-130.4297, 50.0642], [-61.52344, 24.20688]]);
        expect(
            toFixed([[-166.28906999999964, -27.6835270554], [-25.664070000000066, 73.8248206697]])
        ).toEqual(toFixed(map.setMaxBounds(null).setZoom(0).getBounds().toArray()));
    });

    test('should not zoom out farther than bounds', () => {
        const map = createMap();
        map.setMaxBounds([[-130.4297, 50.0642], [-61.52344, 24.20688]]);
        expect(map.setZoom(0).getZoom()).not.toBe(0);
    });

    test('fires move and zoom events when the new bounds constrain the camera', () => {
        const map = createMap({zoom: 0});
        const moveend = vi.fn();
        const zoomend = vi.fn();
        map.on('moveend', moveend);
        map.on('zoomend', zoomend);

        map.setMaxBounds([[-130.4297, 50.0642], [-61.52344, 24.20688]]);

        expect(moveend).toHaveBeenCalledTimes(1);
        expect(zoomend).toHaveBeenCalledTimes(1);
    });

    test('fires move events without zoom events when the new bounds only shift the center', () => {
        const map = createMap({zoom: 6, center: [-96, 37]});
        const moveend = vi.fn();
        const zoomend = vi.fn();
        map.on('moveend', moveend);
        map.on('zoomend', zoomend);

        map.setMaxBounds([[-95, 24.20688], [-61.52344, 50.0642]]);

        expect(moveend).toHaveBeenCalledTimes(1);
        expect(zoomend).not.toHaveBeenCalled();
    });

    test('does not fire events when the camera is unchanged', () => {
        const map = createMap({zoom: 6, center: [-96, 37]});
        const moveend = vi.fn();
        const zoomend = vi.fn();
        map.on('moveend', moveend);
        map.on('zoomend', zoomend);

        map.setMaxBounds([[-130.4297, 24.20688], [-61.52344, 50.0642]]);

        expect(moveend).not.toHaveBeenCalled();
        expect(zoomend).not.toHaveBeenCalled();
    });

    test('keeps the bounds set during easeTo when transformCameraUpdate is set', async () => {
        const map = createMap({transformCameraUpdate: () => ({})});
        await map.once('load');
        setNow(0);
        map.easeTo({center: [1, 1], duration: 1000});
        map.setMaxBounds([[-20, -20], [20, 20]]);
        setNow(1000);
        map.redraw();
        expect(map.getMaxBounds().toArray()).toEqual([[-20, -20], [20, 20]]);
    });

    function toFixed(bounds) {
        const n = 9;
        return [
            [bounds[0][0].toFixed(n), bounds[0][1].toFixed(n)],
            [bounds[1][0].toFixed(n), bounds[1][1].toFixed(n)]
        ];
    }

});

describe('getMaxBounds', () => {
    test('returns null when no bounds set', () => {
        const map = createMap({zoom: 0});
        expect(map.getMaxBounds()).toBeNull();
    });

    test('returns bounds', () => {
        const map = createMap({zoom: 0});
        const bounds = [[-130.4297, 50.0642], [-61.52344, 24.20688]] as LngLatBoundsLike;
        map.setMaxBounds(bounds);
        expect(map.getMaxBounds().toArray()).toEqual(bounds);
    });

});
