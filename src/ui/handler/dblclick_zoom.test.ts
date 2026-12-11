import {describe, beforeEach, test, expect, onTestFinished, vi} from 'vitest';
import simulate from '../../../test/unit/lib/simulate_interaction.ts';
import {browser} from '../../util/browser.ts';
import * as timeControl from '../../util/time_control.ts';
import {beforeMapTest, sleep} from '../../util/test/util.ts';
import {Map, type MapOptions} from '../map.ts';

function createMap(options: any = {}) {
    return new Map({
        container: window.document.createElement('div'),
        ...options
    } as MapOptions);
}

async function simulateDoubleTap(map, delay = 100) {
    const canvas = map.getCanvas();

    simulate.touchstart(canvas, {touches: [{target: canvas, clientX: 0, clientY: 0}]});
    simulate.touchend(canvas);

    await sleep(delay);

    simulate.touchstart(canvas, {touches: [{target: canvas, clientX: 0, clientY: 0}]});
    simulate.touchend(canvas);
    map._renderTaskQueue.run();
}

beforeEach(() => {
    beforeMapTest();
});

describe('dbclick_zoom', () => {
    test('DoubleClickZoomHandler zooms on dblclick event', () => {
        const map = createMap();

        const zoom = vi.fn();
        map.on('zoomstart', zoom);

        simulate.dblclick(map.getCanvas());
        map._renderTaskQueue.run();

        expect(zoom).toHaveBeenCalled();

        map.remove();
    });

    test('zooms out on a coarse zoom grid when shift-double-clicking', () => {
        const reducedMotion = vi.spyOn(browser, 'prefersReducedMotion', 'get').mockReturnValue(true);
        onTestFinished(() => { reducedMotion.mockRestore(); });
        const map = createMap({zoom: 12, zoomSnap: 2});
        onTestFinished(() => { map.remove(); });

        map.getCanvas().dispatchEvent(new MouseEvent('dblclick', {bubbles: true, shiftKey: true}));

        expect(map.getZoom()).toBe(10);
    });

    test('zooms in on a coarse zoom grid when double-tapping', () => {
        const reducedMotion = vi.spyOn(browser, 'prefersReducedMotion', 'get').mockReturnValue(true);
        onTestFinished(() => { reducedMotion.mockRestore(); });
        const map = createMap({zoom: 12, zoomSnap: 3});
        onTestFinished(() => { map.remove(); });
        const canvas = map.getCanvas();
        const touches = [{target: canvas, identifier: 1, clientX: 0, clientY: 0}];

        simulate.touchstart(canvas, {touches});
        simulate.touchend(canvas);
        simulate.touchstart(canvas, {touches});
        simulate.touchend(canvas);

        expect(map.getZoom()).toBe(15);
    });

    test('zooms out on a coarse zoom grid when tapping with two fingers', () => {
        const reducedMotion = vi.spyOn(browser, 'prefersReducedMotion', 'get').mockReturnValue(true);
        onTestFinished(() => { reducedMotion.mockRestore(); });
        const map = createMap({zoom: 12, zoomSnap: 2});
        onTestFinished(() => { map.remove(); });
        const canvas = map.getCanvas();
        const touches = [
            {target: canvas, identifier: 1, clientX: 0, clientY: 0},
            {target: canvas, identifier: 2, clientX: 10, clientY: 0},
        ];

        simulate.touchstart(canvas, {touches});
        simulate.touchend(canvas);

        expect(map.getZoom()).toBe(10);
    });

    test('DoubleClickZoomHandler zooms around the center when double-clicking above the horizon', () => {
        const timeControlNow = vi.spyOn(timeControl, 'now');
        timeControlNow.mockReturnValue(0);
        const map = createMap({maxPitch: 85, pitch: 80});

        map.getCanvas().dispatchEvent(new MouseEvent('dblclick', {bubbles: true, clientX: 100, clientY: 10}));
        map._renderTaskQueue.run();
        timeControlNow.mockReturnValue(400);
        map._renderTaskQueue.run();

        expect(map.getCenter().lng).toBeCloseTo(0, 10);
        expect(map.getCenter().lat).toBeCloseTo(0, 10);
        expect(map.getZoom()).toBeCloseTo(1, 10);

        map.remove();
    });

    test('DoubleClickZoomHandler does not zoom if preventDefault is called on the dblclick event', () => {
        const map = createMap();

        map.on('dblclick', e => { e.preventDefault(); });

        const zoom = vi.fn();
        map.on('zoomstart', zoom);

        simulate.dblclick(map.getCanvas());
        map._renderTaskQueue.run();

        expect(zoom).not.toHaveBeenCalled();

        map.remove();
    });

    test('DoubleClickZoomHandler snaps to nearest zoomSnap', () => {
        const map = new Map({
            container: window.document.createElement('div'),
            zoomSnap: 1.0,
            zoom: 9.7
        });
        const spy = vi.spyOn(map._camera, 'easeTo');

        simulate.dblclick(map.getCanvas());
        map._renderTaskQueue.run();

        expect(spy).toHaveBeenCalled();
        expect(spy.mock.calls[0][0].zoom).toBe(11.0);
        map.remove();
    });

    test('DoubleClickZoomHandler double-tap snaps to nearest zoomSnap', async () => {
        const map = new Map({
            container: window.document.createElement('div'),
            zoomSnap: 1.0,
            zoom: 9.7
        });
        const spy = vi.spyOn(map._camera, 'easeTo');

        const canvas = map.getCanvas();
        simulate.touchstart(canvas, {touches: [{target: canvas, clientX: 0, clientY: 0}]});
        simulate.touchend(canvas);
        await sleep(100);
        simulate.touchstart(canvas, {touches: [{target: canvas, clientX: 0, clientY: 0}]});
        simulate.touchend(canvas);

        await sleep(10);

        expect(spy).toHaveBeenCalled();
        expect(spy.mock.calls[0][0].zoom).toBe(11.0);
        map.remove();
    });

    test('DoubleClickZoomHandler zooms on double tap if touchstart events are < 300ms apart', async () => {
        const map = createMap();

        const zoom = vi.fn();
        map.on('zoomstart', zoom);

        await simulateDoubleTap(map, 100);
        expect(zoom).toHaveBeenCalled();

        map.remove();
    });

    test('DoubleClickZoomHandler zooms around the center on a double tap above the horizon', async () => {
        const timeControlNow = vi.spyOn(timeControl, 'now');
        timeControlNow.mockReturnValue(0);
        const map = createMap({maxPitch: 85, pitch: 80});

        await simulateDoubleTap(map, 100);
        map._renderTaskQueue.run();
        timeControlNow.mockReturnValue(400);
        map._renderTaskQueue.run();

        expect(map.getCenter().lng).toBeCloseTo(0, 10);
        expect(map.getCenter().lat).toBeCloseTo(0, 10);
        expect(map.getZoom()).toBeCloseTo(1, 10);

        map.remove();
    });

    test('DoubleClickZoomHandler does not zoom on double tap if touchstart events are > 500ms apart', async () => {
        const map = createMap();

        const zoom = vi.fn();
        map.on('zoom', zoom);

        await simulateDoubleTap(map, 500);

        expect(zoom).not.toHaveBeenCalled();
        map.remove();
    });

    test('DoubleClickZoomHandler does not zoom on double tap if touchstart events are in different locations', async () => {
        const map = createMap();

        const zoom = vi.fn();
        map.on('zoom', zoom);

        const canvas = map.getCanvas();

        simulate.touchstart(canvas, {touches: [{clientX: 0, clientY: 0}]});
        simulate.touchend(canvas);
        await sleep(100);
        simulate.touchstart(canvas, {touches: [{clientX: 30.5, clientY: 30.5}]});
        simulate.touchend(canvas);
        map._renderTaskQueue.run();

        expect(zoom).not.toHaveBeenCalled();

        map.remove();
    });

    test('DoubleClickZoomHandler zooms on the second touchend event of a double tap', () => {
        const map = createMap();

        const zoom = vi.fn();
        map.on('zoomstart', zoom);

        const canvas = map.getCanvas();
        const touchOptions = {touches: [{target: canvas, clientX: 0.5, clientY: 0.5}]};

        simulate.touchstart(canvas, touchOptions);
        simulate.touchend(canvas);
        simulate.touchstart(canvas, touchOptions);
        map._renderTaskQueue.run();
        map._renderTaskQueue.run();
        expect(zoom).not.toHaveBeenCalled();

        simulate.touchcancel(canvas);
        simulate.touchend(canvas);
        map._renderTaskQueue.run();
        expect(zoom).not.toHaveBeenCalled();

        simulate.touchstart(canvas, touchOptions);
        simulate.touchend(canvas);
        simulate.touchstart(canvas, touchOptions);
        map._renderTaskQueue.run();
        expect(zoom).not.toHaveBeenCalled();

        simulate.touchend(canvas);
        map._renderTaskQueue.run();

        expect(zoom).toHaveBeenCalled();

    });

    test('DoubleClickZoomHandler does not zoom on double tap if second touchend is >300ms after first touchstart', async () => {
        const map = createMap();

        const zoom = vi.fn();
        map.on('zoom', zoom);

        const canvas = map.getCanvas();

        simulate.touchstart(canvas);
        simulate.touchend(canvas);
        simulate.touchstart(canvas);
        await sleep(300);
        simulate.touchend(canvas);
        map._renderTaskQueue.run();
        expect(zoom).not.toHaveBeenCalled();
    });

    test('DoubleClickZoomHandler snaps to nearest zoomSnap on a non-interactive map', () => {
        const map = createMap({zoom: 9.7, zoomSnap: 1.0});
        const spy = vi.spyOn(map._camera, 'easeTo');

        simulate.dblclick(map.getCanvas());
        map._renderTaskQueue.run();

        expect(spy).toHaveBeenCalled();
        expect(spy.mock.calls[0][0].zoom).toBe(11.0);
        map.remove();
    });

    test('DoubleClickZoomHandler double-tap snaps to nearest zoomSnap on a non-interactive map', async () => {
        const map = createMap({zoom: 9.7, zoomSnap: 1.0});
        const spy = vi.spyOn(map._camera, 'easeTo');

        await simulateDoubleTap(map, 100);

        expect(spy).toHaveBeenCalled();
        expect(spy.mock.calls[0][0].zoom).toBe(11.0);
        map.remove();
    });
});
