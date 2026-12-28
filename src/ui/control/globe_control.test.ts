import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {GlobeControl} from './globe_control.ts';
import {createMap as globalCreateMap, beforeMapTest} from '../../util/test/util.ts';

function createMap() {
    return globalCreateMap({
        attributionControl: false,
        style: {
            version: 8,
            sources: {},
            layers: [],
            metadata: {
                owner: 'maplibre',
                id: 'basic',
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

describe('GlobeControl', () => {
    test('appears in top-right by default', () => {
        map.addControl(new GlobeControl());

        expect(
            map.getContainer().querySelectorAll('.maplibregl-ctrl-top-right .maplibregl-ctrl-globe')
        ).toHaveLength(1);
    });

    test('appears in the position specified by the position option', () => {
        map.addControl(new GlobeControl(), 'bottom-right');

        expect(
            map.getContainer().querySelectorAll('.maplibregl-ctrl-bottom-right .maplibregl-ctrl-globe')
        ).toHaveLength(1);

        expect(
            map.getContainer().querySelectorAll('.maplibregl-ctrl-top-right .maplibregl-ctrl-globe')
        ).toHaveLength(0);
    });

    test('toggles projection when clicked', async () => {
        await map.once('load');

        map.addControl(new GlobeControl());
        expect(map.style.projection.name).toBe('mercator');
        const button = map.getContainer().querySelector('.maplibregl-ctrl-globe');

        button.click();
        expect(map.style.projection.name).toBe('globe');

        button.click();
        expect(map.style.projection.name).toBe('mercator');
    });

    test('sets the button aria-label from the same label as its title when toggled', async () => {
        await map.once('load');
        map.addControl(new GlobeControl());
        const button = map.getContainer().querySelector('.maplibregl-ctrl-globe');

        expect(button.getAttribute('aria-label')).toBe('Enable globe');
        expect(button.title).toBe('Enable globe');

        button.click();
        expect(button.getAttribute('aria-label')).toBe('Disable globe');
        expect(button.title).toBe('Disable globe');

        button.click();
        expect(button.getAttribute('aria-label')).toBe('Enable globe');
        expect(button.title).toBe('Enable globe');
    });

    describe('updates control state when Map.setProjection is called', () => {
        beforeEach(async () => {
            map.addControl(new GlobeControl());
            await map.once('load');
        });

        test('default without call to setProjection', () => {
            const button = map.getContainer().querySelector('.maplibregl-ctrl-globe');
            expect(map.style.projection.name).toBe('mercator');
            expect(button.classList).toContain('maplibregl-ctrl-globe');
            expect(button.classList).not.toContain('maplibregl-ctrl-globe-enabled');
        });

        test('setProjection({type: "mercator" -> "globe")', () => {
            map.setProjection({type: 'mercator'});
            map.setProjection({type: 'globe'});

            // mercator = disabled state
            const button = map.getContainer().querySelector('.maplibregl-ctrl-globe-enabled');
            expect(map.style.projection.name).toBe('globe');
            expect(button).not.toBeNull();
            expect(button.classList).toContain('maplibregl-ctrl-globe-enabled');
            expect(button.classList).not.toContain('maplibregl-ctrl-globe');
        });

        test('setProjection({type: "globe" -> "mercator")', () => {
            map.setProjection({type: 'globe'});
            map.setProjection({type: 'mercator'});

            // mercator = disabled state
            const button = map.getContainer().querySelector('.maplibregl-ctrl-globe');
            expect(map.style.projection.name).toBe('mercator');
            expect(button.classList).toContain('maplibregl-ctrl-globe');
            expect(button.classList).not.toContain('maplibregl-ctrl-globe-enabled');
        });
    });
});
