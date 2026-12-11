import {describe, beforeEach, afterEach, test, expect, onTestFinished, vi} from 'vitest';
import simulate from '../../../test/unit/lib/simulate_interaction.ts';
import {browser} from '../../util/browser.ts';
import {createMap as globalCreateMap, beforeMapTest} from '../../util/test/util.ts';
import {NavigationControl} from './navigation_control.ts';

function createMap() {
    return globalCreateMap();
}

let map;

beforeEach(() => {
    beforeMapTest();
    map = createMap();
});

afterEach(() => {
    map.remove();
});

describe('NavigationControl', () => {
    test('zooms out to the next level on a coarse zoom grid', () => {
        const reducedMotion = vi.spyOn(browser, 'prefersReducedMotion', 'get').mockReturnValue(true);
        onTestFinished(() => { reducedMotion.mockRestore(); });
        map.setZoomSnap(2).setZoom(12).addControl(new NavigationControl());

        map.getContainer().querySelector('.maplibregl-ctrl-zoom-out').click();

        expect(map.getZoom()).toBe(10);
    });

    test('appears in the top-right', () => {
        map.addControl(new NavigationControl());

        expect(
            map.getContainer().querySelectorAll('.maplibregl-ctrl-top-right > .maplibregl-ctrl')
        ).toHaveLength(1);
    });

    test('contains zoom in button', () => {
        map.addControl(new NavigationControl());

        expect(
            map.getContainer().querySelectorAll('.maplibregl-ctrl-zoom-in')
        ).toHaveLength(1);
    });

    test('contains zoom out button', () => {
        map.addControl(new NavigationControl());

        expect(
            map.getContainer().querySelectorAll('.maplibregl-ctrl-zoom-out')
        ).toHaveLength(1);
    });

    test('contains compass button', () => {
        map.addControl(new NavigationControl());

        expect(
            map.getContainer().querySelectorAll('.maplibregl-ctrl-compass')
        ).toHaveLength(1);
    });

    test('compass button reset action', () => {
        map.setPitch(10);
        map.setBearing(10);

        map.addControl(new NavigationControl({
            visualizePitch: true,
            showZoom: true,
            showCompass: true
        }));
        const spyReset = vi.spyOn(map, 'resetNorthPitch');
        const navButton = map.getContainer().querySelector('.maplibregl-ctrl-compass');

        simulate.click(navButton);
        map._renderTaskQueue.run();

        expect(spyReset).toHaveBeenCalledTimes(1);
    });

    test('compass button drag horizontal', () => {
        const navControl = new NavigationControl({
            visualizePitch: true,
            showZoom: true,
            showCompass: true
        });
        map.addControl(navControl);

        const spySetPitch = vi.spyOn(map, 'setPitch');
        const spySetBearing = vi.spyOn(map, 'setBearing');

        const navButton = map.getContainer().querySelector('.maplibregl-ctrl-compass');
        const navRect = navButton.getClientRects();

        const buttonX = (navRect.x ?? 0) + (navRect.width ?? 0) / 2;
        const buttonY = (navRect.y ?? 0) + (navRect.height ?? 0) / 2 - 1;

        simulate.mousedown(navButton, {buttons: 1, button: 0, clientX: buttonX, clientY: buttonY});
        simulate.mousemove(window, {buttons: 1, button: 0, clientX: buttonX - 50, clientY: buttonY});
        simulate.mousemove(window, {buttons: 1, button: 0, clientX: buttonX - 100, clientY: buttonY});
        simulate.mouseup(window,   {button: 0, clientX: buttonX - 100, clientY: buttonY});

        map._renderTaskQueue.run();

        expect(spySetPitch).not.toHaveBeenCalled();
        expect(spySetBearing).toHaveBeenCalled();
    });

    test('compass button drag vertical', () => {
        const navControl = new NavigationControl({
            visualizePitch: true,
            showZoom: true,
            showCompass: true
        });
        map.addControl(navControl);

        const spySetPitch = vi.spyOn(map, 'setPitch');
        const spySetBearing = vi.spyOn(map, 'setBearing');

        const navButton = map.getContainer().querySelector('.maplibregl-ctrl-compass');
        const navRect = navButton.getClientRects();

        const buttonX = (navRect.x ?? 0) + (navRect.width ?? 0) / 2;
        const buttonY = (navRect.y ?? 0) + (navRect.height ?? 0) / 2;

        simulate.mousedown(navButton, {buttons: 1, button: 0, clientX: buttonX, clientY: buttonY});
        simulate.mousemove(window, {buttons: 1, button: 0, clientX: buttonX, clientY: buttonY - 50});
        simulate.mousemove(window, {buttons: 1, button: 0, clientX: buttonX, clientY: buttonY - 100});
        simulate.mouseup(window,   {button: 0, clientX: buttonX, clientY: buttonY - 100});

        map._renderTaskQueue.run();

        expect(spySetPitch).toHaveBeenCalled();
        expect(spySetBearing).not.toHaveBeenCalled();
    });

    test('compass button drag diagonal', () => {
        const navControl = new NavigationControl({
            visualizePitch: true,
            showZoom: true,
            showCompass: true
        });
        map.addControl(navControl);

        const spySetPitch = vi.spyOn(map, 'setPitch');
        const spySetBearing = vi.spyOn(map, 'setBearing');

        const navButton = map.getContainer().querySelector('.maplibregl-ctrl-compass');
        const navRect = navButton.getClientRects();

        const buttonX = (navRect.x ?? 0) + (navRect.width ?? 0) / 2;
        const buttonY = (navRect.y ?? 0) + (navRect.height ?? 0) / 2;

        simulate.mousedown(navButton, {buttons: 1, button: 0, clientX: buttonX, clientY: buttonY});
        simulate.mousemove(window, {buttons: 1, button: 0, clientX: buttonX - 50, clientY: buttonY - 50});
        simulate.mousemove(window, {buttons: 1, button: 0, clientX: buttonX - 100, clientY: buttonY - 100});
        simulate.mouseup(window,   {button: 0, clientX: buttonX - 100, clientY: buttonY - 100});

        map._renderTaskQueue.run();

        expect(spySetPitch).toHaveBeenCalled();
        expect(spySetBearing).toHaveBeenCalled();
    });

    test('compass button touch drag horizontal', () => {
        const navControl = new NavigationControl({
            visualizePitch: true,
            showZoom: true,
            showCompass: true
        });
        map.addControl(navControl);

        const spySetPitch = vi.spyOn(map, 'setPitch');
        const spySetBearing = vi.spyOn(map, 'setBearing');

        const navButton = map.getContainer().querySelector('.maplibregl-ctrl-compass');
        const navRect = navButton.getClientRects();

        const buttonX = (navRect.x ?? 0) + (navRect.width ?? 0) / 2;
        const buttonY = (navRect.y ?? 0) + (navRect.height ?? 0) / 2 - 1;

        simulate.touchstart(navButton, {touches: [{clientX: buttonX, clientY: buttonY}], targetTouches: [{clientX: buttonX, clientY: buttonY}]});
        simulate.touchmove(window, {touches: [{clientX: buttonX - 50, clientY: buttonY}], targetTouches: [{clientX: buttonX - 50, clientY: buttonY}]});
        simulate.touchmove(window, {touches: [{clientX: buttonX - 100, clientY: buttonY}], targetTouches: [{clientX: buttonX - 100, clientY: buttonY}]});
        simulate.touchend(window);

        map._renderTaskQueue.run();

        expect(spySetPitch).not.toHaveBeenCalled();
        expect(spySetBearing).toHaveBeenCalled();
    });

    test('compass button touch drag vertical', () => {
        const navControl = new NavigationControl({
            visualizePitch: true,
            showZoom: true,
            showCompass: true
        });
        map.addControl(navControl);

        const spySetPitch = vi.spyOn(map, 'setPitch');
        const spySetBearing = vi.spyOn(map, 'setBearing');

        const navButton = map.getContainer().querySelector('.maplibregl-ctrl-compass');
        const navRect = navButton.getClientRects();

        const buttonX = (navRect.x ?? 0) + (navRect.width ?? 0) / 2;
        const buttonY = (navRect.y ?? 0) + (navRect.height ?? 0) / 2;

        simulate.touchstart(navButton, {touches: [{clientX: buttonX, clientY: buttonY}], targetTouches: [{clientX: buttonX, clientY: buttonY}]});
        simulate.touchmove(window, {touches: [{clientX: buttonX, clientY: buttonY - 50}], targetTouches: [{clientX: buttonX, clientY: buttonY - 50}]});
        simulate.touchmove(window, {touches: [{clientX: buttonX, clientY: buttonY - 100}], targetTouches: [{clientX: buttonX, clientY: buttonY - 100}]});
        simulate.touchend(window);

        map._renderTaskQueue.run();

        expect(spySetPitch).toHaveBeenCalled();
        expect(spySetBearing).not.toHaveBeenCalled();
    });

    test('compass button touch drag diagonal', () => {
        const navControl = new NavigationControl({
            visualizePitch: true,
            showZoom: true,
            showCompass: true
        });
        map.addControl(navControl);

        const spySetPitch = vi.spyOn(map, 'setPitch');
        const spySetBearing = vi.spyOn(map, 'setBearing');

        const navButton = map.getContainer().querySelector('.maplibregl-ctrl-compass');
        const navRect = navButton.getClientRects();

        const buttonX = (navRect.x ?? 0) + (navRect.width ?? 0) / 2;
        const buttonY = (navRect.y ?? 0) + (navRect.height ?? 0) / 2;

        simulate.touchstart(navButton, {touches: [{clientX: buttonX, clientY: buttonY}], targetTouches: [{clientX: buttonX, clientY: buttonY}]});
        simulate.touchmove(window, {touches: [{clientX: buttonX - 50, clientY: buttonY - 50}], targetTouches: [{clientX: buttonX - 50, clientY: buttonY - 50}]});
        simulate.touchmove(window, {touches: [{clientX: buttonX - 100, clientY: buttonY - 100}], targetTouches: [{clientX: buttonX - 100, clientY: buttonY - 100}]});
        simulate.touchend(window);

        map._renderTaskQueue.run();

        expect(spySetPitch).toHaveBeenCalled();
        expect(spySetBearing).toHaveBeenCalled();
    });

    test('zoom in button triggers map zoom in', () => {
        map.addControl(new NavigationControl());

        const spy = vi.spyOn(map, 'zoomIn');
        const zoomInButton = map.getContainer().querySelector('.maplibregl-ctrl-zoom-in');
        simulate.click(zoomInButton);

        expect(spy).toHaveBeenCalledTimes(1);
    });

    test('disables zoom out when the viewport constrains the minimum zoom', () => {
        const container = window.document.createElement('div');
        Object.defineProperty(container, 'clientWidth', {value: 560});
        Object.defineProperty(container, 'clientHeight', {value: 560});
        map.remove();
        map = globalCreateMap({container, minZoom: 0, zoom: 0});

        map.addControl(new NavigationControl());

        const zoomOutButton: HTMLButtonElement = map.getContainer().querySelector('.maplibregl-ctrl-zoom-out');
        expect(zoomOutButton.disabled).toBe(true);
    });

    test('disables zoom out after a resize raises the constrained minimum zoom', () => {
        const container = window.document.createElement('div');
        Object.defineProperty(container, 'clientWidth', {value: 512, configurable: true});
        Object.defineProperty(container, 'clientHeight', {value: 512, configurable: true});
        map.remove();
        map = globalCreateMap({container, minZoom: 0, zoom: 0.1});
        map.addControl(new NavigationControl());

        const zoomOutButton: HTMLButtonElement = map.getContainer().querySelector('.maplibregl-ctrl-zoom-out');
        expect(zoomOutButton.disabled).toBe(false);

        Object.defineProperty(container, 'clientWidth', {value: 560});
        Object.defineProperty(container, 'clientHeight', {value: 560});
        map.resize();

        expect(zoomOutButton.disabled).toBe(true);
    });

    test('enables zoom in after setMaxZoom raises the maximum above the current zoom', () => {
        map.remove();
        map = globalCreateMap({zoom: 10, maxZoom: 10});
        map.addControl(new NavigationControl());

        const zoomInButton: HTMLButtonElement = map.getContainer().querySelector('.maplibregl-ctrl-zoom-in');
        expect(zoomInButton.disabled).toBe(true);

        map.setMaxZoom(18);

        expect(map.getZoom()).toBe(10);
        expect(zoomInButton.disabled).toBe(false);
        expect(zoomInButton.getAttribute('aria-disabled')).toBe('false');
    });

    test('disables zoom in after setMaxZoom lowers the maximum to the current zoom', () => {
        map.remove();
        map = globalCreateMap({zoom: 10});
        map.addControl(new NavigationControl());

        const zoomInButton: HTMLButtonElement = map.getContainer().querySelector('.maplibregl-ctrl-zoom-in');
        expect(zoomInButton.disabled).toBe(false);

        map.setMaxZoom(10);

        expect(zoomInButton.disabled).toBe(true);
    });

    test('updates zoom out after setMinZoom changes the minimum without moving the map', () => {
        map.remove();
        map = globalCreateMap({zoom: 10});
        map.addControl(new NavigationControl());

        const zoomOutButton: HTMLButtonElement = map.getContainer().querySelector('.maplibregl-ctrl-zoom-out');
        expect(zoomOutButton.disabled).toBe(false);

        map.setMinZoom(10);
        expect(zoomOutButton.disabled).toBe(true);

        map.setMinZoom(null);
        expect(zoomOutButton.disabled).toBe(false);
    });

    test('stops updating the zoom buttons after it is removed', () => {
        map.remove();
        map = globalCreateMap({zoom: 10, maxZoom: 10});
        const control = new NavigationControl();
        map.addControl(control);

        map.removeControl(control);

        // A leftover listener would call into the removed control, which no longer has a map.
        expect(() => map.setMaxZoom(18)).not.toThrow();
    });

});
