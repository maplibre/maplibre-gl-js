import {describe, beforeEach, beforeAll, afterEach, afterAll, test, expect} from 'vitest';
import st from 'st';
import http, {type Server} from 'http';
import {sleep} from '../../../src/util/test/util.ts';
import {launchPuppeteer} from '../lib/puppeteer_config.ts';

import type {Page, Browser} from 'puppeteer';
import type {AddressInfo} from 'net';
import type {Map} from '../../../dist/maplibre-gl';
import type * as MapLibreGL from '../../../dist/maplibre-gl';

const testWidth = 800;
const testHeight = 600;
const deviceScaleFactor = 2;

let server: Server;
let browser: Browser;
let page: Page;
let map: Map;
let maplibregl: typeof MapLibreGL;

describe('Browser tests', () => {

    // start server
    beforeAll(async () => {
        server = http.createServer(
            st(process.cwd())
        );
        await new Promise<void>((resolve) => server.listen(resolve));

        browser = await launchPuppeteer();

    }, 40000);

    beforeEach(async () => {
        page = await browser.newPage();
        await page.setViewport({width: testWidth, height: testHeight, deviceScaleFactor});

        const port = (server.address() as AddressInfo).port;

        await page.goto(`http://localhost:${port}/test/integration/browser/fixtures/land.html`, {waitUntil: 'domcontentloaded'});

        await page.evaluate(() => {
            new Promise<void>((resolve, _reject) => {
                if (map.loaded()) {
                    resolve();
                } else {
                    map.once('load', () => resolve());
                }
            });
        });
    }, 40000);

    afterEach(async() => {
        page.close();
    }, 40000);

    afterAll(async () => {
        await browser.close();
        server?.close();
    }, 40000);

    test('restores worker-owned URL data after graphics context loss', async () => {
        const data = await page.evaluate(async () => {
            const container = document.createElement('div');
            container.style.cssText = 'width: 200px; height: 200px';
            document.body.appendChild(container);
            const testMap = new maplibregl.Map({container, keepGeoJSONUrlDataInWorker: true, style: {version: 8, sources: {}, layers: []}});
            try {
                await testMap.once('style.load');
                const url = `data:application/json,${encodeURIComponent(JSON.stringify({type: 'FeatureCollection', features: []}))}`;
                testMap.addSource('points', {type: 'geojson', data: url});
                const source = testMap.getSource<MapLibreGL.GeoJSONSource>('points');
                await source.getData();
                await source.updateData({add: [{type: 'Feature', id: 1, properties: {}, geometry: {type: 'Point', coordinates: [2, 3]}}]});
                const canvas = testMap.getCanvas();
                canvas.dispatchEvent(new Event('webglcontextlost', {cancelable: true}));
                const loaded = testMap.once('style.load');
                canvas.dispatchEvent(new Event('webglcontextrestored'));
                await loaded;
                return await testMap.getSource<MapLibreGL.GeoJSONSource>('points').getData();
            } finally {
                testMap.remove();
                container.remove();
            }
        });
        expect(data).toEqual({type: 'FeatureCollection', features: [{type: 'Feature', id: 1, properties: {}, geometry: {type: 'Point', coordinates: [2, 3]}}]});
    });

    test('restores worker-owned URL data after worker termination', {timeout: 20000}, async () => {
        await page.evaluateOnNewDocument(() => {
            const NativeWorker = window.Worker;
            (window as any).createdWorkers = [];
            window.Worker = class extends NativeWorker {
                constructor(url: string | URL, options?: WorkerOptions) {
                    super(url, options);
                    (window as any).createdWorkers.push(this);
                }
            };
        });
        await page.reload({waitUntil: 'domcontentloaded'});
        await page.waitForFunction(() => !!(window as any).maplibregl);
        const data = await page.evaluate(async () => {
            const container = document.createElement('div');
            container.style.cssText = 'width: 200px; height: 200px';
            document.body.appendChild(container);
            const testMap = new maplibregl.Map({container, keepGeoJSONUrlDataInWorker: true, style: {version: 8, sources: {}, layers: []}});
            try {
                await testMap.once('style.load');
                const url = `data:application/json,${encodeURIComponent(JSON.stringify({type: 'FeatureCollection', features: []}))}`;
                testMap.addSource('points', {type: 'geojson', data: url});
                const source = testMap.getSource<MapLibreGL.GeoJSONSource>('points');
                await source.getData();
                await source.updateData({add: [{type: 'Feature', id: 1, properties: {}, geometry: {type: 'Point', coordinates: [2, 3]}}]});
                for (const worker of (window as any).createdWorkers) worker.terminate();
                const loaded = testMap.once('style.load');
                await maplibregl.getGlobalDispatcher().ensureWorkers();
                await loaded;
                return await testMap.getSource<MapLibreGL.GeoJSONSource>('points').getData();
            } finally {
                testMap.remove();
                container.remove();
            }
        });
        expect(data).toEqual({type: 'FeatureCollection', features: [{type: 'Feature', id: 1, properties: {}, geometry: {type: 'Point', coordinates: [2, 3]}}]});
    });

    test('GeolocateControl events carry the browser position and error', async () => {
        const context = page.browserContext();
        const origin = new URL(page.url()).origin;
        const permission = {name: 'geolocation'} as const;
        await context.setPermission(origin, {permission, state: 'granted'});
        try {
            await page.setGeolocation({latitude: 10, longitude: 20, accuracy: 3});
            const control = await page.evaluateHandle(() => {
                const control = new maplibregl.GeolocateControl({});
                map.addControl(control);
                return control;
            });
            await page.waitForSelector('.maplibregl-ctrl-geolocate:not(:disabled)');

            for (const type of ['geolocate', 'outofmaxbounds'] as const) {
                const position = await control.evaluate(async (control, type) => {
                    if (type === 'outofmaxbounds') map.setMaxBounds([[-1, -1], [1, 1]]);
                    const event = control.once(type);
                    control.trigger();
                    const {coords, timestamp} = await event;
                    return {latitude: coords.latitude, longitude: coords.longitude, accuracy: coords.accuracy, timestamp};
                }, type);
                expect(position).toEqual({latitude: 10, longitude: 20, accuracy: 3, timestamp: expect.any(Number)});
            }

            await context.setPermission(origin, {permission, state: 'denied'});
            const error = await control.evaluate(async control => {
                const event = control.once('error');
                control.trigger();
                const {code, message} = await event;
                return {code, message};
            });
            expect(error).toEqual({code: 1, message: expect.stringMatching(/.+/)});
        } finally {
            await context.clearPermissionOverrides();
        }
    });

    test('Contextmenu event triggered during scrollzoom', {retry: 3, timeout: 20000}, async () => {
        const contextMenuEventFired = await page.evaluate(() => {
            return new Promise<string>((resolve, _reject) => {
                map.on('contextmenu', (e) => {resolve(e.type);});
                map.getCanvas().dispatchEvent(new MouseEvent('mousedown', {bubbles: true, button: 2, clientX: 10, clientY: 10}));
                map.getCanvas().dispatchEvent(new MouseEvent('contextmenu', {bubbles: true}));
                map.getCanvas().dispatchEvent(new WheelEvent('wheel', {deltaY: 120, bubbles: true}));
                map.getCanvas().dispatchEvent(new WheelEvent('wheel', {deltaY: 120, bubbles: true}));
                map.getCanvas().dispatchEvent(new WheelEvent('wheel', {deltaY: 120, bubbles: true}));
                map.getCanvas().dispatchEvent(new MouseEvent('mouseup', {bubbles: true, button: 2, clientX: 10, clientY: 10}));
            });
        });
        expect(contextMenuEventFired).toBe('contextmenu');
    });

    test('Mousemove events are fired during scrollzoom', {retry: 3, timeout: 20000}, async () => {
        const mouseMoveFired = await page.evaluate(() => {
            return new Promise<number[]>((resolve, _reject) => {
                let mouseMoveCount = 0;
                let wheelCount = 0;
                map.on('mousemove', () => {mouseMoveCount++;});
                map.on('wheel', () => {wheelCount++;});
                map.getCanvas().dispatchEvent(new WheelEvent('wheel', {deltaY: 120, bubbles: true}));
                map.getCanvas().dispatchEvent(new WheelEvent('wheel', {deltaY: 120, bubbles: true}));
                map.getCanvas().dispatchEvent(new MouseEvent('mousemove', {bubbles: true}));
                map.getCanvas().dispatchEvent(new WheelEvent('wheel', {deltaY: 120, bubbles: true}));
                map.getCanvas().dispatchEvent(new MouseEvent('mousemove', {bubbles: true}));
                map.getCanvas().dispatchEvent(new MouseEvent('mousemove', {bubbles: true}));
                map.getCanvas().dispatchEvent(new WheelEvent('wheel', {deltaY: 120, bubbles: true}));
                map.getCanvas().dispatchEvent(new MouseEvent('mousemove', {bubbles: true}));
                resolve([mouseMoveCount, wheelCount]);
            });
        });
        expect(mouseMoveFired[0]).toBe(4);
        expect(mouseMoveFired[1]).toBe(4);
    });

    test('Load should fire before resize and moveend', {retry: 3, timeout: 20000}, async () => {
        const firstFiredEvent = await page.evaluate(() => {
            const map2 = new maplibregl.Map({
                container: 'map',
                style: {version: 8, sources: {}, layers: [{id: 'background', type: 'background', paint: {'background-color': '#72d0f2'}}]},
                center: [10, 10],
                zoom: 10
            });
            return new Promise<string>((resolve, _reject) => {
                map2.once('resize', () => resolve('resize'));
                map2.once('moveend', () => resolve('moveend'));
                map2.once('load', () => resolve('load'));
            });
        });
        expect(firstFiredEvent).toBe('load');
    });

    test('Map created in a hidden container resizes when shown, see #8277', {retry: 3, timeout: 20000}, async () => {
        const dimensions = await page.evaluate(async () => {
            const host = document.createElement('div');
            host.style.display = 'none';

            const container = document.createElement('div');
            container.style.cssText = 'width: 640px; height: 480px';
            host.append(container);
            document.body.append(host);

            const hiddenMap = new maplibregl.Map({
                container,
                style: {version: 8, sources: {}, layers: []}
            });
            const canvas = hiddenMap.getCanvas();

            host.style.display = 'block';
            await new Promise((resolve) => setTimeout(resolve, 300));

            const result = {
                containerWidth: container.clientWidth,
                containerHeight: container.clientHeight,
                canvasWidth: canvas.clientWidth,
                canvasHeight: canvas.clientHeight
            };

            hiddenMap.remove();
            host.remove();
            return result;
        });

        expect(dimensions.containerWidth).toBe(640);
        expect(dimensions.containerHeight).toBe(480);
        expect(dimensions.canvasWidth).toBe(640);
        expect(dimensions.canvasHeight).toBe(480);
    });

    test('Should continue zooming from last mouse position after scroll and flyto, see #2709', {retry: 3, timeout: 20000}, async () => {
        const finalZoom = await page.evaluate(() => {
            return new Promise<number>((resolve, _reject) => {
                map.once('zoom', () => {
                    map.stop();
                    map.flyTo({
                        zoom: 9
                    });
                    setTimeout(() => {
                        map.getCanvas().dispatchEvent(new WheelEvent('wheel', {deltaY: 120, bubbles: true}));
                        map.once('idle', () => {
                            resolve(map.getZoom());
                        });
                    }, 1000);
                });
                map.getCanvas().dispatchEvent(new WheelEvent('wheel', {deltaY: 120, bubbles: true}));
            });
        });
        expect(finalZoom).toBeGreaterThan(2);
    });

    test('Drag to the left', {retry: 3, timeout: 20000}, async () => {
        const canvas = await page.$('.maplibregl-canvas');
        const canvasBB = await canvas?.boundingBox();

        const dragToLeft = async () => {
            await page.mouse.move(canvasBB.x, canvasBB.y);
            await page.mouse.down();
            await page.mouse.move(100, 0, {
                steps: 10
            });
            await page.mouse.up();
            await sleep(200);

            return page.evaluate(() => {
                return map.getCenter();
            });
        };

        await page.emulateMediaFeatures([
            {name: 'prefers-reduced-motion', value: 'reduce'},
        ]);
        const centerWithoutInertia = await dragToLeft();
        expect(centerWithoutInertia.lng).toBeCloseTo(-35.15625, 4);
        expect(centerWithoutInertia.lat).toBeCloseTo(0, 7);

        await page.emulateMediaFeatures([
            {name: 'prefers-reduced-motion', value: 'reduce'},
        ]);
        const centerWithInertia = await dragToLeft();
        expect(centerWithInertia.lng).toBeLessThan(-60);
        expect(centerWithInertia.lat).toBeCloseTo(0, 7);
    });

    test('Resize viewport (page)', {retry: 3, timeout: 20000}, async () => {

        await page.setViewport({width: 400, height: 400, deviceScaleFactor: 2});

        await sleep(200);

        const canvas = await page.$('.maplibregl-canvas');
        const canvasBB = await canvas?.boundingBox();
        expect(canvasBB?.width).toBeCloseTo(400);
        expect(canvasBB?.height).toBeCloseTo(400);
    });

    test('Resize div', {retry: 3, timeout: 20000}, async () => {

        await page.evaluate(() => {
            document.getElementById('map').style.width = '200px';
            document.getElementById('map').style.height = '200px';
        });
        await sleep(1000);

        const canvas = await page.$('.maplibregl-canvas');
        const canvasBB = await canvas?.boundingBox();
        expect(canvasBB.width).toBeCloseTo(200);
        expect(canvasBB.height).toBeCloseTo(200);
    });

    test('Zoom: Double click at the center', {retry: 3, timeout: 20000}, async () => {

        const canvas = await page.$('.maplibregl-canvas');
        const canvasBB = await canvas?.boundingBox();
        await page.mouse.click(canvasBB?.x, canvasBB?.y, {count: 2});

        // Wait until the map has settled, then report the zoom level back.
        const zoom = await page.evaluate(() => {
            return new Promise((resolve, _reject) => {
                map.once('idle', () => resolve(map.getZoom()));
            });
        });

        expect(zoom).toBe(2);
    });

    test('Marker scaled: correct drag', {retry: 3}, async () => {
        await page.evaluate(() => {
            document.getElementById('map').style.transform = 'scale(0.5)';
            const markerMapPosition = map.getCenter();
            (window as any).marker = new maplibregl.Marker({draggable: true})
                .setLngLat(markerMapPosition)
                .addTo(map);
            return map.getCenter();
        });
        const canvas = await page.$('.maplibregl-canvas');
        const canvasBB = await canvas?.boundingBox();
        const dragToLeft = async () => {
            await page.mouse.move(canvasBB.x + canvasBB.width / 2, canvasBB.y + canvasBB.height / 2);
            await page.mouse.down();
            await page.mouse.move(canvasBB.x, canvasBB.y, {
                steps: 100
            });
            await page.mouse.up();
            await sleep(200);

            return page.evaluate(() => {
                const afterMove = (window as any).marker.getLngLat();
                return map.project(afterMove);
            });
        };
        const newPosition = await dragToLeft();
        expect(newPosition.x).toBeCloseTo(0);
        expect(newPosition.y).toBeCloseTo(0);
    });

    test('Marker: correct position', {retry: 3, timeout: 20000}, async () => {
        const markerScreenPosition = await page.evaluate(() => {
            const markerMapPosition = [11.40, 47.30] as [number, number];
            const marker = new maplibregl.Marker()
                .setLngLat(markerMapPosition)
                .addTo(map);

            map.setPitch(52);
            map.fitBounds(
                [
                    [markerMapPosition[0], markerMapPosition[1] + 0.02],
                    [markerMapPosition[0], markerMapPosition[1] - 0.01]
                ]
                , {duration: 0}
            );

            map.setStyle({
                version: 8,
                sources: {
                    terrainSource: {
                        type: 'raster-dem',
                        tiles: [`${location.origin}/test/integration/assets/tiles/terrain-shading/{z}-{x}-{y}.terrain.png`],
                        maxzoom: 10,
                        tileSize: 256
                    }
                },
                layers: [],
                terrain: {
                    source: 'terrainSource',
                    exaggeration: 1
                }
            });

            return new Promise<any>((resolve) => {
                map.once('idle', () => {
                    map.once('idle', () => {
                        const markerBounding = marker.getElement().getBoundingClientRect();
                        resolve({
                            x: markerBounding.x,
                            y: markerBounding.y
                        });
                    });
                    map.setTerrain({source: 'terrainSource'});
                });
            });
        });

        expect(markerScreenPosition.x).toBeCloseTo(386.5);
        expect(markerScreenPosition.y).toBeCloseTo(377.5);
    });

    test('Fullscreen control should work in shadowdom as well', {retry: 3, timeout: 20000}, async () => {
        const fullscreenButtonTitle = await page.evaluate(async () => {
            function sleepInBrowser(milliseconds: number) {
                return new Promise(resolve => setTimeout(resolve, milliseconds));
            }

            let map: Map;
            class MapLibre extends HTMLElement {
                async connectedCallback() {
                    const maplibreCSS = await (await fetch('/../../../../dist/maplibre-gl.css')).text();
                    const styleSheet = new CSSStyleSheet();
                    await styleSheet.replace(`${maplibreCSS}
                      :host, .maplibregl-map {
                      height: 100%;
                      width: 100%;
                    }`);
                    const shadow = this.attachShadow({
                        mode: 'open'
                    });
                    shadow.adoptedStyleSheets.push(styleSheet);
                    const container = document.createElement('div');
                    shadow.appendChild(container);
                    map = new maplibregl.Map({
                        container,
                        style: {
                            version: 8,
                            sources: {
                                osm: {
                                    type: 'raster',
                                    tileSize: 256,
                                    tiles: [`${location.origin}/test/integration/assets/tiles/number/{z}.png`]
                                }
                            },
                            layers: [{
                                type: 'raster',
                                id: 'OpenStreetMap',
                                source: 'osm'
                            }]
                        }
                    });
                    map.addControl(new maplibregl.FullscreenControl());
                }
            }
            customElements.define('map-libre', MapLibre);
            document.body.innerHTML = '<map-libre></map-libre>';
            await sleepInBrowser(100);

            await map.once('idle');
            const fullscreenButton = document.getElementsByTagName('map-libre')[0].shadowRoot.querySelector<HTMLButtonElement>('.maplibregl-ctrl-fullscreen');
            fullscreenButton.click();
            await sleepInBrowser(1000);

            return fullscreenButton.title;
        });

        expect(fullscreenButtonTitle).toBe('Exit fullscreen');
    });

    test('Marker: correct opacity after resize with 3d terrain', {retry: 3, timeout: 20000}, async () => {
        const markerOpacity = await page.evaluate(() => {
            const marker = new maplibregl.Marker()
                .setLngLat(map.getCenter())
                .addTo(map);

            map.setStyle({
                version: 8,
                sources: {
                    osm: {
                        type: 'raster',
                        tiles: [`${location.origin}/test/integration/assets/tiles/number/{z}.png`],
                        tileSize: 256,
                        maxzoom: 19
                    },
                    terrainSource: {
                        type: 'raster-dem',
                        tiles: [`${location.origin}/test/integration/assets/tiles/zero-elevation-terrain-tile.png`],
                        tileSize: 256
                    }
                },
                layers: [{
                    id: 'osm',
                    type: 'raster',
                    source: 'osm'
                }],
                terrain: {
                    source: 'terrainSource',
                    exaggeration: 1
                }
            });

            return new Promise<any>((resolve) => {
                map.once('idle', () => {
                    map.once('idle', () => {
                        document.getElementById('map').style.width = '250px';
                        setTimeout(() => {
                            resolve(marker.getElement().style.opacity);
                        }, 100);
                    });
                    map.setTerrain({source: 'terrainSource'});
                });
            });
        });

        expect(markerOpacity).toBe('1');
    });

    test('Load map with RTL plugin should throw exception for invalid URL', async () => {

        const errorMessage = await page.evaluate(async () => {
            try {
                await maplibregl.setRTLTextPlugin('badURL', false);
                return null;
            } catch (e) {
                return (e as Error).message;
            }
        });

        expect(errorMessage).toMatch(/badURL|dynamically imported module/);

    }, 5000);

    test('Map loads on a page that enforces Trusted Types', {timeout: 20000}, async () => {
        const port = (server.address() as AddressInfo).port;
        await page.goto(`http://localhost:${port}/test/integration/browser/fixtures/trusted-types.html`, {waitUntil: 'domcontentloaded'});
        await page.waitForFunction(() => map.loaded());

        const attribution = await page.evaluate(() => map.getContainer().querySelector('.maplibregl-ctrl-attrib-inner').textContent);

        expect(attribution).toBe('Land | MapLibre');
    });

    test('Movement with transformCameraUpdate and terrain', {retry: 3, timeout: 20000}, async () => {
        await page.evaluate(async () => {
            map.setPitch(52)
                .setZoom(15)
                .setCenter([11.40, 47.30])
                .setStyle({
                    version: 8,
                    sources: {
                        terrainSource: {
                            type: 'raster-dem',
                            tiles: [`${location.origin}/test/integration/assets/tiles/terrain-shading/{z}-{x}-{y}.terrain.png`],
                            maxzoom: 10,
                            tileSize: 256
                        },
                    },
                    layers: [],
                    terrain: {
                        source: 'terrainSource',
                        exaggeration: 1
                    }
                });
            await map.once('idle');
            map.setTransformCameraUpdate(() => ({}));
        });

        const canvas = await page.$('.maplibregl-canvas');
        const canvasBB = await canvas?.boundingBox();
        await page.mouse.move(canvasBB.x, canvasBB.y);
        await page.mouse.down();
        await page.mouse.move(100, 0, {
            steps: 10,
        });
        await page.mouse.up();
        await sleep(200);

        const center = await page.evaluate(() => {
            return map.getCenter();
        });
        expect(center.lng).toBeCloseTo(11.39770);
        expect(center.lat).toBeCloseTo(47.29960);
    });

    test('Map canvas is not blank after context lost and restored', {retry: 3, timeout: 20000}, async () => {
        const pixel = await page.evaluate(async () => {
            function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
            const canvas = map.getCanvas();
            const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
            const ext = gl?.getExtension('WEBGL_lose_context');
            // Context loss and restore
            const restored: Promise<void> = new Promise(resolve => {
                const onRestored = () => {
                    canvas.removeEventListener('webglcontextrestored', onRestored);
                    resolve();
                };
                canvas.addEventListener('webglcontextrestored', onRestored);
            });
            ext.loseContext();
            await sleep(50);
            ext.restoreContext();
            await restored;
            await new Promise(res => map.once('render', res));

            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            gl.finish();

            // Read central pixel from the WebGL framebuffer
            const dpr = window.devicePixelRatio || 1;
            const width = canvas.width / dpr;
            const height = canvas.height / dpr;
            const x = Math.floor(width / 2);
            const y = Math.floor(height / 2);
            const readY = height - y - 1;
            const rgba = new Uint8Array(4);
            gl.readPixels(x, readY, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, rgba);

            return Array.from(rgba);
        });

        expect(pixel[0]).toBeGreaterThan(0);
        expect(pixel[1]).toBeGreaterThan(0);
        expect(pixel[2]).toBeGreaterThan(0);
        expect(pixel[3]).toBeGreaterThan(0);
    });

    test('Map does not log invalid WebGL warnings on context loss/restore', async () => {
        const warnings: string[] = [];
        page.on('console', msg => {
            if (msg.type() === 'warn' || msg.type() === 'error') {
                warnings.push(msg.text());
            }
        });

        // Simulate context loss
        await page.evaluate(() => {
            const canvas = map.getCanvas();
            const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
            const ext = gl?.getExtension('WEBGL_lose_context');
            if (ext) {
                ext.loseContext();
                setTimeout(() => ext.restoreContext(), 50);
            }
        });

        // Wait a bit to allow logs to arrive
        await sleep(500);

        const webglWarnings = warnings.filter(w => w.toLowerCase().includes('webgl'));
        expect(webglWarnings).to.not.contain('WebGL: INVALID_OPERATION: deleteVertexArray: object does not belong to this context');
        expect(webglWarnings).to.not.contain('WebGL: INVALID_OPERATION: bindBuffer: object does not belong to this context');
        expect(webglWarnings).to.not.contain('[.WebGL-0x3e1400107800] GL_INVALID_OPERATION: glDrawElements: Must have element array buffer bound.');
    });

    test('Map canvas is not blank after context lost, resize map and context restored', {retry: 3, timeout: 20000}, async () => {
        await page.evaluate(async () => {
            const canvas = map.getCanvas();
            const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
            const ext = gl?.getExtension('WEBGL_lose_context');
            (window as any).ext = ext;
            ext.loseContext();
        });

        await page.setViewport({width: 500, height: 500, deviceScaleFactor: 2});
        await page.setViewport({width: testWidth, height: testHeight, deviceScaleFactor: 2});

        const pixel = await page.evaluate(async () => {
            const canvas = map.getCanvas();
            const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
            const ext = (window as any).ext;
            ext.restoreContext();

            await new Promise(res => map.once('idle', res));

            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            gl.finish();

            // Read central pixel from the WebGL framebuffer
            const dpr = window.devicePixelRatio || 1;
            const width = canvas.width / dpr;
            const height = canvas.height / dpr;

            const x = Math.floor(width / 2);
            const y = Math.floor(height / 2);
            const readY = height - y - 1;
            const rgba = new Uint8Array(4);
            gl.readPixels(x, readY, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, rgba);

            return Array.from(rgba);
        });

        // pixel values when style is not well rendered
        expect(pixel[0]).toBeGreaterThan(0);
        expect(pixel[1]).toBeGreaterThan(0);
        expect(pixel[2]).toBeGreaterThan(0);
        expect(pixel[3]).toBeGreaterThan(0);
    });

    test('An icon that renders itself with WebGL paints its atlas slot', {retry: 3, timeout: 20000}, async () => {
        const pixel = await page.evaluate(async () => {
            const image = {
                width: 64,
                height: 64,
                data: {
                    renderWithWebGL({gl, texture, x, y, width, height}) {
                        const framebuffer = gl.createFramebuffer();
                        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
                        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
                        gl.enable(gl.SCISSOR_TEST);
                        gl.scissor(x, y, width, height);
                        gl.clearColor(1, 0, 0, 1);
                        gl.clear(gl.COLOR_BUFFER_BIT);
                        gl.disable(gl.SCISSOR_TEST);
                        gl.deleteFramebuffer(framebuffer);
                    }
                }
            };

            map.addImage('square', image);
            map.addSource('point', {type: 'geojson', data: {type: 'Point', coordinates: [0, 0]} as any});
            map.addLayer({id: 'point', type: 'symbol', source: 'point', layout: {'icon-image': 'square'}});
            await map.once('idle');

            const canvas = map.getCanvas();
            const gl = canvas.getContext('webgl2');
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            gl.finish();
            const rgba = new Uint8Array(4);
            gl.readPixels(canvas.width / 2, canvas.height / 2, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
            return Array.from(rgba);
        });

        expect(pixel).toEqual([255, 0, 0, 255]);
    });
});
