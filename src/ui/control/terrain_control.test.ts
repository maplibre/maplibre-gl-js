import {describe, beforeEach, afterEach, test, expect} from 'vitest';
import {TerrainControl} from './terrain_control.ts';
import {createMap as globalCreateMap, beforeMapTest} from '../../util/test/util.ts';

function createMap() {

    return globalCreateMap({
        attributionControl: false,
        style: {
            version: 8,
            sources: {
                terrain: {
                    type: 'raster-dem',
                    minzoom: 5,
                    maxzoom: 12,
                    attribution: 'MapLibre',
                    tiles: ['https://example.com/{z}/{x}/{y}.pngraw'],
                    bounds: [-47, -7, -45, -5]
                },
            },
            layers: [],
            metadata: {
                owner: 'maplibre',
                id: 'demotiles',
            },
        },
        hash: true
    });
}

let map;

beforeEach(() => {
    beforeMapTest();
    map = createMap();
});

afterEach(() => {
    map.remove();
});

describe('TerrainControl', () => {
    test('appears in top-right by default', () => {
        map.addControl(new TerrainControl({source: 'terrain'}));

        expect(
            map.getContainer().querySelectorAll('.maplibregl-ctrl-top-right .maplibregl-ctrl-terrain')
        ).toHaveLength(1);
    });

    test('appears in the position specified by the position option', () => {
        map.addControl(new TerrainControl({source: 'terrain'}), 'bottom-right');

        expect(
            map.getContainer().querySelectorAll('.maplibregl-ctrl-bottom-right .maplibregl-ctrl-terrain')
        ).toHaveLength(1);

        expect(
            map.getContainer().querySelectorAll('.maplibregl-ctrl-top-right .maplibregl-ctrl-terrain')
        ).toHaveLength(0);
    });

    test('sets the button aria-label from the same label as its title when toggled', async () => {
        await map.once('style.load');
        map.addControl(new TerrainControl({source: 'terrain'}));
        const button = map.getContainer().querySelector('.maplibregl-ctrl-terrain');

        expect(button.getAttribute('aria-label')).toBe('Enable terrain');
        expect(button.title).toBe('Enable terrain');

        button.click();
        expect(button.getAttribute('aria-label')).toBe('Disable terrain');
        expect(button.title).toBe('Disable terrain');

        button.click();
        expect(button.getAttribute('aria-label')).toBe('Enable terrain');
        expect(button.title).toBe('Enable terrain');
    });
});
