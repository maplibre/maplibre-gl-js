import {afterAll, beforeAll, describe, expect, test} from 'vitest';
import {createServer, type Server} from 'node:http';
import st from 'st';
import {launchPuppeteer} from '../lib/puppeteer_config.ts';

import type {AddressInfo} from 'node:net';
import type {Browser} from 'puppeteer';

describe('Terrain context restoration', () => {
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

    test('restores raster imagery and terrain through repeated context loss', {timeout: 30000}, async () => {
        const page = await browser.newPage();
        try {
            const {port} = server.address() as AddressInfo;
            await page.goto(`http://localhost:${port}/test/integration/browser/terrain-context.html`);
            await page.waitForFunction(() => 'result' in window);
            const result = await page.evaluate(() => (window as any).result);

            expect(result.error).toBeUndefined();
            expect(result.before).toEqual({pixel: [120, 180, 81, 255], error: 0});
            expect(result.restored).toHaveLength(3);
            for (const restored of result.restored) {
                expect(restored).toEqual({
                    ...result.before,
                    terrain: {source: 'ground', exaggeration: 2},
                    camera: result.camera
                });
            }
        } finally {
            await page.close();
        }
    });
});
