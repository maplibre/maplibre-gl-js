import {describe, beforeEach, test, expect, vi} from 'vitest';
import {MercatorProjection} from '../../geo/projection/mercator_projection.ts';
import {createMap, beforeMapTest, createStyleSource, sleep} from '../../util/test/util.ts';
import simulate from '../../../test/unit/lib/simulate_interaction.ts';
import {Marker} from '../marker.ts';

import type {Map} from '../map.ts';
import type {WebGL2Context} from '../../webgl/context.ts';

function createDraggableMap(): Map {
    const map = createMap({interactive: true, clickTolerance: 0});
    window.document.body.appendChild(map.getContainer());
    return map;
}

beforeEach(() => {
    beforeMapTest();
    global.fetch = null;
});

describe('resize', () => {
    test('sets width and height from container clients', () => {
        const map = createMap(),
            container = map.getContainer();

        Object.defineProperty(container, 'clientWidth', {value: 250});
        Object.defineProperty(container, 'clientHeight', {value: 250});
        map.resize();

        expect(map._camera.renderedState.width).toBe(250);
        expect(map._camera.renderedState.height).toBe(250);

    });

    const expectedMovementEvents  = ['movestart', 'move', 'resize', 'moveend'] as const;
    test.each(expectedMovementEvents)('fires %s event on resize', (event) => {
        const map = createMap();
        const onEvent = vi.fn();
        map.on(event, onEvent);

        map.resize();
        expect(onEvent).toHaveBeenCalled();
    });

    test('does not interrupt a drag', () => {
        const map = createDraggableMap();
        const events: string[] = [];
        for (const type of ['dragstart', 'dragend', 'movestart', 'moveend', 'resize'] as const) {
            map.on(type, () => events.push(type));
        }
        simulate.mousedown(map.getCanvas());
        simulate.mousemove(map.getCanvas(), {buttons: 1, clientX: 10, clientY: 10});
        map._renderTaskQueue.run();

        map.resize();
        const {lng} = map.getCenter();
        simulate.mousemove(map.getCanvas(), {buttons: 1, clientX: 40, clientY: 10});
        map._renderTaskQueue.run();

        expect(events).toEqual(['movestart', 'dragstart', 'resize']);
        expect(map.getCenter().lng).toBeLessThan(lng);
        map.remove();
    });

    test('does not cancel a drag that has yet to move', () => {
        const map = createDraggableMap();
        const onDragStart = vi.fn();
        map.on('dragstart', onDragStart);
        simulate.mousedown(map.getCanvas());

        map.resize();
        simulate.mousemove(map.getCanvas(), {buttons: 1, clientX: 10, clientY: 10});
        map._renderTaskQueue.run();

        expect(onDragStart).toHaveBeenCalledTimes(1);
        map.remove();
    });

    test('fires movestart before move when a wheel zoom has just begun', () => {
        const map = createDraggableMap();
        const events: string[] = [];
        for (const type of ['movestart', 'move', 'resize', 'moveend', 'zoomstart'] as const) {
            map.on(type, () => events.push(type));
        }
        simulate.wheel(map.getCanvas(), {deltaY: -simulate.magicWheelZoomDelta});

        map.resize();
        map._renderTaskQueue.run();

        expect(events).toEqual(['movestart', 'move', 'resize', 'moveend', 'movestart', 'zoomstart', 'move']);
        map.remove();
    });

    test('keeps markers in place while a drag is held still', () => {
        const map = createDraggableMap();
        const marker = new Marker().setLngLat([0, 0]).addTo(map);
        simulate.mousedown(map.getCanvas());
        simulate.mousemove(map.getCanvas(), {buttons: 1, clientX: 10, clientY: 10});
        map._renderTaskQueue.run();
        const {x} = marker._pos;

        Object.defineProperty(map.getContainer(), 'clientWidth', {value: 100});
        map.resize();

        expect(marker._pos.x).toBeCloseTo(x - 50);
        map.remove();
    });

    test('releases the heatmap framebuffer and its texture on resize', async () => {
        const map = createMap({style: {
            version: 8,
            sources: {points: createStyleSource()},
            layers: [{id: 'heat', type: 'heatmap', source: 'points'}]
        }});
        await map.once('idle');
        Object.defineProperty(map.getContainer(), 'clientWidth', {value: 250});

        map.resize();

        const {gl} = map.painter.context as WebGL2Context;
        expect(gl.deleteFramebuffer).toHaveBeenCalledTimes(1);
        expect(gl.deleteTexture).toHaveBeenCalledTimes(1);
        await map.once('idle');
        expect(gl.createFramebuffer).toHaveBeenCalledTimes(2);
        map.remove();
    });

    test('listen to window resize event', () => {
        const spy = vi.fn();
        global.ResizeObserver = vi.fn(class {
            observe = spy;
        }) as any;

        createMap();

        expect(spy).toHaveBeenCalled();
    });

    test('do not resize if trackResize is false', () => {
        let observerCallback: Function = null;
        global.ResizeObserver = vi.fn(class {
            constructor(c) { observerCallback = c; }
            observe = () => { };
        }) as any;

        const map = createMap({trackResize: false});

        const spyA = vi.spyOn(map, 'stop');
        const spyB = vi.spyOn(map, '_update');
        const spyC = vi.spyOn(map, 'resize');

        observerCallback();

        expect(spyA).not.toHaveBeenCalled();
        expect(spyB).not.toHaveBeenCalled();
        expect(spyC).not.toHaveBeenCalled();
    });

    test('do resize if trackResize is true (default)', async () => {
        let observerCallback: Function = null;
        global.ResizeObserver = vi.fn(class {
            constructor(c) { observerCallback = c; }
            observe = () => { };
        }) as any;

        const map = createMap();

        map.style.projection = new MercatorProjection();
        const resizeSpy = vi.spyOn(map, 'resize');
        const redrawSpy = vi.spyOn(map, 'redraw');
        const renderSpy = vi.spyOn(map, '_render');

        // The initial "observe" event fired by ResizeObserver should be captured/muted
        // in the map constructor

        observerCallback();
        expect(resizeSpy).not.toHaveBeenCalled();
        expect(redrawSpy).not.toHaveBeenCalled();
        expect(renderSpy).not.toHaveBeenCalled();

        // The next "observe" event should fire a resize and redraw
        // Resizing canvas clears it immediately. This is why synchronous "redraw" is necessary

        observerCallback();
        expect(resizeSpy).toHaveBeenCalledTimes(1);
        expect(redrawSpy).toHaveBeenCalledTimes(1);
        expect(renderSpy).toHaveBeenCalledTimes(1);

        // Additional "observe" events should be throttled
        observerCallback();
        observerCallback();
        observerCallback();
        observerCallback();
        expect(resizeSpy).toHaveBeenCalledTimes(1);
        expect(redrawSpy).toHaveBeenCalledTimes(1);
        await sleep(100);
        expect(resizeSpy).toHaveBeenCalledTimes(2);
        expect(redrawSpy).toHaveBeenCalledTimes(2);
    });

    test('width and height correctly rounded', () => {
        const map = createMap();
        const container = map.getContainer();

        Object.defineProperty(container, 'clientWidth', {value: 250.6});
        Object.defineProperty(container, 'clientHeight', {value: 250.6});
        map.resize();

        expect(map.getCanvas().width).toBe(250);
        expect(map.getCanvas().height).toBe(250);
        expect(map.painter.width).toBe(250);
        expect(map.painter.height).toBe(250);
    });
});
