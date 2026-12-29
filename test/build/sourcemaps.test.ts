import {describe, test, expect} from 'vitest';
import {globSync} from 'glob';
import fs from 'node:fs/promises';
import {pathToFileURL} from 'url';

const distjs = globSync('dist/**/*.{js,mjs}', {ignore: ['dist/maplibre-gl-shared.mjs', 'dist/maplibre-gl-shared-dev.mjs']});

async function getSourceMapForFile(url: string|URL) {
    const content = await fs.readFile(url, {encoding: 'utf-8'});
    const result = new RegExp('^//# sourceMappingURL=(.*)$', 'm').exec(content);
    expect(result).toBeTruthy();
    const sourcemapUrl = result[1];
    expect(sourcemapUrl).toBeTruthy();
    const resolvedSourcemapURL = new URL(sourcemapUrl, url);
    const text = await fs.readFile(resolvedSourcemapURL, {encoding: 'utf-8'});
    return JSON.parse(text);
}

describe.each(distjs)('release file %s', (file) => {
    const sourceFileURL = pathToFileURL(file);

    test('should have a sourcemap', async () => {
        const j = await getSourceMapForFile(sourceFileURL);

        expect(j).toBeTruthy();
        expect(j).toHaveProperty('version', 3);
        expect(j).toHaveProperty('file');
        expect(j.file).toEqual(sourceFileURL.pathname.split('/').at(-1));
        expect(j.sources.length).toBeGreaterThan(0);
        expect(j.sourcesContent.length).toBeGreaterThan(0);
        // Worker may have no names
        expect(j.names.length).toBeGreaterThanOrEqual(0);
        expect(j.mappings).toBeTruthy();
    });
    test('should not reference test files', async () => {
        const j = await getSourceMapForFile(sourceFileURL);
        for (const f of j.sources) {
            expect(f).not.toMatch('[.]test[.]ts$');
            expect(f).not.toMatch('[.]bench[.]ts$');
            expect(f).not.toMatch('^test');
        }
    });
    test('should not reference dist files', async () => {
        const j = await getSourceMapForFile(sourceFileURL);
        for (const f of j.sources) {
            expect(f).not.toMatch('^dist');
        }
    });
});
