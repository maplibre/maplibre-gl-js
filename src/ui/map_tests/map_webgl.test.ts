import {beforeEach, afterEach, test, expect, vi} from 'vitest';
import {fakeServer} from 'nise';
import {createMap, beforeMapTest, sleep} from '../../util/test/util.ts';
import {GPUInitializationError} from '../../util/gpu_initialization_error.ts';
import {getGlobalWorkerPool} from '../../util/global_worker_pool.ts';

let originalGetContext: typeof HTMLCanvasElement.prototype.getContext;
beforeEach(() => {
    beforeMapTest();
    global.fetch = null;
    originalGetContext = HTMLCanvasElement.prototype.getContext;
});

afterEach(() => {
    HTMLCanvasElement.prototype.getContext = originalGetContext;
});

test('does not fire "webglcontextlost" after remove has been called', () => {
    const map = createMap();
    const canvas = map.getCanvas();
    const spy = vi.fn();
    map.on('webglcontextlost', spy);
    map.remove();
    // Dispatch the event manually because at the time of this writing, gl does not support
    // the WEBGL_lose_context extension.
    canvas.dispatchEvent(new window.Event('webglcontextlost'));
    expect(spy).not.toHaveBeenCalled();
});

test('handles "webglcontextlost" when map is created without style', () => {
    // This test verifies fix for #7022 - map should not throw when WebGL context
    // is lost before the style is loaded (i.e., when style is null/undefined)
    const map = createMap({deleteStyle: true});
    const canvas = map.getCanvas();
    const spy = vi.fn();
    map.on('webglcontextlost', spy);
    // Dispatch the event manually because at the time of this writing, gl does not support
    // the WEBGL_lose_context extension.
    expect(() => {
        canvas.dispatchEvent(new window.Event('webglcontextlost'));
    }).not.toThrow();
    expect(spy).toHaveBeenCalled();
    map.remove();
});

test('handles "webglcontextrestored" when map is created without style', async () => {
    const map = createMap({deleteStyle: true});
    const canvas = map.getCanvas();

    const contextLostPromise = map.once('webglcontextlost');
    canvas.dispatchEvent(new window.Event('webglcontextlost'));
    await contextLostPromise;

    expect(() => {
        canvas.dispatchEvent(new window.Event('webglcontextrestored'));
    }).not.toThrow();
    map.remove();
});

test('style methods do not throw after WebGL context loss', async () => {
    const map = createMap();
    const canvas = map.getCanvas();

    const contextLostPromise = map.once('webglcontextlost');
    canvas.dispatchEvent(new window.Event('webglcontextlost'));
    await contextLostPromise;

    expect(() => {
        map.getLayer('missing-layer');
        map.getSource('missing-source');
        map.getLayersOrder();
        map.listImages();
        map.setFilter('missing-layer', null);
        map.setPaintProperty('missing-layer', 'background-color', '#000000');
    }).not.toThrow();

    map.remove();
});

test('renders a style set while the WebGL context is lost without throwing', async () => {
    const map = createMap();
    await map.once('load');
    const canvas = map.getCanvas();
    vi.spyOn(map.painter.context.gl, 'isContextLost').mockReturnValue(true);
    canvas.dispatchEvent(new window.Event('webglcontextlost'));

    map.setStyle({version: 8, sources: {}, layers: []});
    await map.once('style.load');

    expect(() => map.redraw()).not.toThrow();
    map.remove();
});

test('loads a style URL that was still being fetched when the WebGL context was lost', async () => {
    const server = fakeServer.create();
    server.respondWith('style.json', JSON.stringify({
        version: 8,
        sources: {},
        layers: [{id: 'background', type: 'background'}]
    }));
    const map = createMap({style: 'style.json'});
    const canvas = map.getCanvas();

    const contextLostPromise = map.once('webglcontextlost');
    canvas.dispatchEvent(new window.Event('webglcontextlost'));
    await contextLostPromise;
    canvas.dispatchEvent(new window.Event('webglcontextrestored'));

    const styleLoadPromise = map.once('style.load');
    await sleep(0);
    server.respond();
    await styleLoadPromise;

    expect(map.getStyle().layers.map(layer => layer.id)).toEqual(['background']);
    map.remove();
    server.restore();
});

test('does not fire "webglcontextrestored" after remove has been called', async () => {
    const map = createMap();
    const canvas = map.getCanvas();

    const contextLostPromise =  map.once('webglcontextlost');

    // Dispatch the event manually because at the time of this writing, gl does not support
    // the WEBGL_lose_context extension.
    canvas.dispatchEvent(new window.Event('webglcontextlost'));

    await contextLostPromise;
    const spy = vi.fn();
    map.on('webglcontextrestored', spy);
    map.remove();
    canvas.dispatchEvent(new window.Event('webglcontextrestored'));
    expect(spy).not.toHaveBeenCalled();
});

test('a WebGL style image is told to release its GPU resources on context loss, and survives it', async () => {
    const map = createMap();
    const canvas = map.getCanvas();
    await map.once('load');

    const userImage = {
        width: 2, height: 2,
        data: {renderWithWebGL: vi.fn()},
        onRemove: vi.fn()
    };
    map.addImage('gpu-image', userImage);
    const versionBeforeContextLoss = map.getImage('gpu-image').version;

    const contextLostPromise = map.once('webglcontextlost');
    canvas.dispatchEvent(new window.Event('webglcontextlost'));
    await contextLostPromise;

    expect(userImage.onRemove).toHaveBeenCalled();

    const contextRestoredPromise = map.once('webglcontextrestored');
    canvas.dispatchEvent(new window.Event('webglcontextrestored'));
    await contextRestoredPromise;

    expect(map.hasImage('gpu-image')).toBe(true);
    expect(map.getImage('gpu-image').userImage).toBe(userImage);
    expect(map.getImage('gpu-image').version).toBe(versionBeforeContextLoss + 1);

    map.remove();
});

test('a worker pool restart replaces the workers and rebuilds the style through the context-loss contract', async () => {
    const map = createMap();
    await map.once('load');
    map.addSource('points', {type: 'geojson', data: {type: 'FeatureCollection', features: []}});
    map.addLayer({id: 'points', type: 'circle', source: 'points'});
    const styleBeforeRestart = map.getStyle();
    const workersBeforeRestart = await getGlobalWorkerPool().start();
    const styleObjectBeforeRestart = map.style;
    const lostSpy = vi.fn();
    const restoredSpy = vi.fn();
    map.on('webglcontextlost', lostSpy);
    map.on('webglcontextrestored', restoredSpy);

    getGlobalWorkerPool().restart();
    await map.once('style.load');

    expect(lostSpy).toHaveBeenCalledTimes(1);
    expect(restoredSpy).toHaveBeenCalledTimes(1);
    expect(map.style).not.toBe(styleObjectBeforeRestart);
    expect(map.getStyle()).toEqual(styleBeforeRestart);
    const workersAfterRestart = await getGlobalWorkerPool().start();
    for (const worker of workersAfterRestart) {
        expect(workersBeforeRestart).not.toContain(worker);
    }
    map.remove();
});

test('a restart while the style is still loading rebuilds it once it loads', async () => {
    const map = createMap();
    const lostSpy = vi.fn();
    map.on('webglcontextlost', lostSpy);

    getGlobalWorkerPool().restart();
    expect(lostSpy).not.toHaveBeenCalled();

    await map.once('style.load');
    expect(lostSpy).toHaveBeenCalledTimes(1);
    map.remove();
});

test('Map constructor throws a structured GPUInitializationError when WebGL2 context creation fails', () => {
    HTMLCanvasElement.prototype.getContext = function (type: string) {
        if (type === 'webgl2') {
            const errorEvent = new Event('webglcontextcreationerror');
            (errorEvent as any).statusMessage = 'mocked webglcontextcreationerror message';
            (this as HTMLCanvasElement).dispatchEvent(errorEvent);
            return null;
        }
    };
    const container = window.document.createElement('div');
    let err: GPUInitializationError;
    try {
        createMap({container, canvasContextAttributes: {antialias: true}});
    } catch (error) {
        err = error;
    }
    expect(err).toBeInstanceOf(GPUInitializationError);
    expect(container.children).toHaveLength(0);
    expect(container.classList).not.toContain('maplibregl-map');
    expect(err.message).toBe('WebGL2 is required to display this map. We are sorry, but it seems that your browser does not support WebGL2, a technology for rendering 3D graphics on the web. Read more on https://wiki.openstreetmap.org/wiki/This_map_requires_WebGL');
    expect(err.statusMessage).toBe('mocked webglcontextcreationerror message');
    expect(err.requestedAttributes.antialias).toBe(true);
});

test('GPUInitializationError has null statusMessage when no webglcontextcreationerror is dispatched', () => {
    HTMLCanvasElement.prototype.getContext = function (_type: string) {
        return null;
    };
    let err: GPUInitializationError;
    try {
        createMap();
    } catch (error) {
        err = error;
    }
    expect(err).toBeInstanceOf(GPUInitializationError);
    expect(err.statusMessage).toBeNull();
});

/** Makes every WebGL2 context the map creates fail to compile shaders with the given info log. */
function failShaderCompilation(infoLog: string) {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type: string, attributes?: any) {
        const gl = getContext.call(this, type, attributes);
        if (type === 'webgl2') {
            gl.getShaderParameter = vi.fn(() => false);
            gl.getShaderInfoLog = vi.fn(() => infoLog);
        }
        return gl;
    };
}

test('Map constructor throws a GPUInitializationError when the WebGL2 context cannot compile GLSL ES 3.00 shaders', () => {
    failShaderCompilation('ERROR: 0:1: "300" : integer overflow');
    const container = window.document.createElement('div');
    let err: GPUInitializationError;
    try {
        createMap({container});
    } catch (error) {
        err = error;
    }
    expect(err).toBeInstanceOf(GPUInitializationError);
    expect(err.statusMessage).toBe('ERROR: 0:1: "300" : integer overflow');
    expect(container.children).toHaveLength(0);
});

test('Map constructor does not report a shader error when the context is lost during the compile check', () => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type: string, attributes?: any) {
        const gl = getContext.call(this, type, attributes);
        if (type === 'webgl2') {
            gl.getShaderParameter = vi.fn(() => 0);
            gl.isContextLost = vi.fn(() => true);
        }
        return gl;
    };
    expect(() => createMap()).not.toThrow();
});

test('context recreation fires ErrorEvent with GPUInitializationError when the restored context cannot compile GLSL ES 3.00 shaders', async () => {
    const map = createMap();
    const canvas = map.getCanvas();

    const contextLostPromise = map.once('webglcontextlost');
    canvas.dispatchEvent(new window.Event('webglcontextlost'));
    await contextLostPromise;

    failShaderCompilation('shader compile failure');
    const errorPromise = map.once('error');
    canvas.dispatchEvent(new window.Event('webglcontextrestored'));
    const {error} = await errorPromise;
    expect(error).toBeInstanceOf(GPUInitializationError);
    expect((error as GPUInitializationError).statusMessage).toBe('shader compile failure');

    HTMLCanvasElement.prototype.getContext = originalGetContext;
    map.remove();
});

test('context recreation failure after "webglcontextrestored" fires ErrorEvent with GPUInitializationError', async () => {
    const map = createMap();
    const canvas = map.getCanvas();

    const contextLostPromise = map.once('webglcontextlost');
    canvas.dispatchEvent(new window.Event('webglcontextlost'));
    await contextLostPromise;

    HTMLCanvasElement.prototype.getContext = function (_type: string) {
        return null;
    };
    const errorPromise = map.once('error');
    const restoredSpy = vi.fn();
    map.on('webglcontextrestored', restoredSpy);
    canvas.dispatchEvent(new window.Event('webglcontextrestored'));
    const {error} = await errorPromise;
    expect(error).toBeInstanceOf(GPUInitializationError);
    expect(restoredSpy).not.toHaveBeenCalled();

    HTMLCanvasElement.prototype.getContext = originalGetContext;
    map.remove();
});

test('Hit WebGL max drawing buffer limit', () => {
    // Simulate a device with MAX_TEXTURE_SIZE=16834 and max rendering area of ~32Mpx
    const container = window.document.createElement('div');
    Object.defineProperty(container, 'clientWidth', {value: 8000});
    Object.defineProperty(container, 'clientHeight', {value: 4500});
    const map = createMap({container, maxCanvasSize: [16834, 16834], pixelRatio: 1});
    vi.spyOn(map.painter.context.gl, 'drawingBufferWidth', 'get').mockReturnValue(7536);
    vi.spyOn(map.painter.context.gl, 'drawingBufferHeight', 'get').mockReturnValue(4239);
    map.resize();
    expect(map.getCanvas().width).toBe(7536);
    expect(map.getCanvas().height).toBe(4239);
    // Check if maxCanvasSize is updated
    expect(map._maxCanvasSize).toEqual([7536, 4239]);
});

test('keeps the canvas size after a resize lands before "webglcontextlost" is dispatched', async () => {
    const container = window.document.createElement('div');
    Object.defineProperty(container, 'clientWidth', {value: 400});
    Object.defineProperty(container, 'clientHeight', {value: 300});
    const map = createMap({container, pixelRatio: 2});
    const canvas = map.getCanvas();
    const gl = map.painter.context.gl;
    vi.spyOn(gl, 'isContextLost').mockReturnValue(true);
    vi.spyOn(gl, 'drawingBufferWidth', 'get').mockReturnValue(0);
    vi.spyOn(gl, 'drawingBufferHeight', 'get').mockReturnValue(0);
    map.resize();

    const contextLostPromise = map.once('webglcontextlost');
    canvas.dispatchEvent(new window.Event('webglcontextlost'));
    await contextLostPromise;
    vi.restoreAllMocks();

    const contextRestoredPromise = map.once('webglcontextrestored');
    canvas.dispatchEvent(new window.Event('webglcontextrestored'));
    await contextRestoredPromise;

    expect(canvas.width).toBe(800);
    expect(canvas.height).toBe(600);
    map.remove();
});

test('keeps the canvas size when the context is lost again while it is restored', async () => {
    const container = window.document.createElement('div');
    Object.defineProperty(container, 'clientWidth', {value: 400});
    Object.defineProperty(container, 'clientHeight', {value: 300});
    const map = createMap({container, pixelRatio: 2});
    const canvas = map.getCanvas();

    let contextLostPromise = map.once('webglcontextlost');
    canvas.dispatchEvent(new window.Event('webglcontextlost'));
    await contextLostPromise;

    // the restore creates a new gl context, which is lost again right away
    HTMLCanvasElement.prototype.getContext = function (...args) {
        const gl = originalGetContext.apply(this, args);
        vi.spyOn(gl, 'isContextLost').mockReturnValue(true);
        vi.spyOn(gl, 'drawingBufferWidth', 'get').mockReturnValue(0);
        vi.spyOn(gl, 'drawingBufferHeight', 'get').mockReturnValue(0);
        return gl;
    };
    let contextRestoredPromise = map.once('webglcontextrestored');
    canvas.dispatchEvent(new window.Event('webglcontextrestored'));
    await contextRestoredPromise;

    contextLostPromise = map.once('webglcontextlost');
    canvas.dispatchEvent(new window.Event('webglcontextlost'));
    await contextLostPromise;
    vi.restoreAllMocks();
    HTMLCanvasElement.prototype.getContext = originalGetContext;

    contextRestoredPromise = map.once('webglcontextrestored');
    canvas.dispatchEvent(new window.Event('webglcontextrestored'));
    await contextRestoredPromise;

    expect(canvas.width).toBe(800);
    expect(canvas.height).toBe(600);
    map.remove();
});
