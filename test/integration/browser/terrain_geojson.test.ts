import {afterAll, beforeAll, describe, expect, test} from 'vitest';
import st from 'st';
import {createServer, type Server} from 'node:http';
import {launchPuppeteer} from '../lib/puppeteer_config.ts';

import type {AddressInfo} from 'node:net';
import type {Browser} from 'puppeteer';

describe('GeoJSON updates over terrain', () => {
    let server: Server;
    let browser: Browser;

    beforeAll(async () => {
        server = createServer(st(process.cwd()));
        await new Promise<void>(resolve => server.listen(resolve));
        browser = await launchPuppeteer();
    });

    afterAll(async () => {
        await browser?.close();
        server?.close();
    });

    test('redraws an overscaled GeoJSON source without moving the camera', {timeout: 30000}, async () => {
        const page = await browser.newPage();
        try {
            const {port} = server.address() as AddressInfo;
            await page.goto(`http://localhost:${port}/test/integration/browser/terrain-geojson.html`);
            await page.waitForFunction(() => 'result' in window);
            const result = await page.evaluate(() => (window as any).result);

            expect(result.error).toBeUndefined();
            expect(result.before).toEqual({pixel: [120, 180, 81, 255], error: 0});
            expect(result.added).toEqual({pixel: [255, 0, 0, 255], error: 0});
            expect(result.removed).toEqual(result.before);
            expect(result.finalCamera).toEqual(result.camera);
        } finally {
            await page.close();
        }
    });
});
