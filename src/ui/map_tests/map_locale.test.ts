import {describe, beforeEach, afterEach, test, expect} from 'vitest';
import {createMap, beforeMapTest} from '../../util/test/util.ts';
import {FullscreenControl} from '../control/fullscreen_control.ts';
import {LogoControl} from '../control/logo_control.ts';
import {TerrainControl} from '../control/terrain_control.ts';
import {Marker} from '../marker.ts';
import {Popup} from '../popup.ts';

import type {Map} from '../map.ts';

let map: Map;

beforeEach(() => {
    beforeMapTest();
    map = createMap();
});

afterEach(() => {
    map.remove();
});

describe('setLocale', () => {
    test('updates the title of the fullscreen button', () => {
        map.addControl(new FullscreenControl());

        map.setLocale({'FullscreenControl.Enter': 'Vollbild'});

        const button = map.getContainer().querySelector<HTMLElement>('.maplibregl-ctrl-fullscreen');
        expect(button.title).toBe('Vollbild');
    });

    test('updates the label of the logo until the control is removed', () => {
        const control = new LogoControl();
        map.addControl(control);
        const logo = map.getContainer().querySelector('.maplibregl-ctrl-logo');

        map.setLocale({'LogoControl.Title': 'MapLibre-Logo'});
        map.removeControl(control);
        map.setLocale({'LogoControl.Title': 'Logo de MapLibre'});

        expect(logo.getAttribute('aria-label')).toBe('MapLibre-Logo');
    });

    test('updates the title of the terrain button', () => {
        map.addControl(new TerrainControl({source: 'terrain'}));

        map.setLocale({'TerrainControl.Enable': 'Gelände einschalten'});

        const button = map.getContainer().querySelector<HTMLElement>('.maplibregl-ctrl-terrain');
        expect(button.title).toBe('Gelände einschalten');
    });

    test('updates the label of the close button of an open popup', () => {
        const popup = new Popup().setText('Test').setLngLat([0, 0]).addTo(map);

        map.setLocale({'Popup.Close': 'Popup schließen'});

        const button = popup.getElement().querySelector('.maplibregl-popup-close-button');
        expect(button.getAttribute('aria-label')).toBe('Popup schließen');
    });

    test('updates the label of a default marker', () => {
        const marker = new Marker().setLngLat([0, 0]).addTo(map);

        map.setLocale({'Marker.Title': 'Kartenmarkierung'});

        expect(marker.getElement().getAttribute('aria-label')).toBe('Kartenmarkierung');
    });

    test('keeps a marker label set by the application', () => {
        const marker = new Marker().setLngLat([0, 0]).addTo(map);
        marker.getElement().setAttribute('aria-label', 'Town hall');

        map.setLocale({'Marker.Title': 'Kartenmarkierung'});

        expect(marker.getElement().getAttribute('aria-label')).toBe('Town hall');
    });
});
