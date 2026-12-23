import {describe, beforeEach, afterEach, test, expect, vi} from 'vitest';
import {createMap, createTerrain, beforeMapTest, sleep} from '../../util/test/util.ts';
import {AttributionControl} from '../control/attribution_control.ts';
import {FullscreenControl} from '../control/fullscreen_control.ts';
import {GeolocateControl} from '../control/geolocate_control.ts';
import {GlobeControl} from '../control/globe_control.ts';
import {LogoControl} from '../control/logo_control.ts';
import {NavigationControl} from '../control/navigation_control.ts';
import {ScaleControl} from '../control/scale_control.ts';
import {TerrainControl} from '../control/terrain_control.ts';
import {Marker} from '../marker.ts';
import {Popup} from '../popup.ts';
vi.mock(import('../../util/geolocation_support'), () => (
    {
        checkGeolocationSupport: vi.fn()
    }
));
import {checkGeolocationSupport} from '../../util/geolocation_support.ts';

import type {IControl} from '../control/control.ts';
import type {Map} from '../map.ts';

let map: Map;

function getElement(selector: string): HTMLElement {
    return map.getContainer().querySelector<HTMLElement>(selector);
}

beforeEach(() => {
    beforeMapTest();
    map = createMap({attributionControl: false});
    vi.mocked(checkGeolocationSupport).mockResolvedValue(true);
});

afterEach(() => {
    map.remove();
});

describe('setLocale', () => {
    test('updates the label of the canvas', () => {
        map.setLocale({'Map.Title': 'Karte'});

        expect(map.getCanvas().getAttribute('aria-label')).toBe('Karte');
    });

    test.each<[string, () => IControl, string, string]>([
        ['AttributionControl', () => new AttributionControl(), 'AttributionControl.ToggleAttribution', '.maplibregl-ctrl-attrib-button'],
        ['FullscreenControl', () => new FullscreenControl(), 'FullscreenControl.Enter', '.maplibregl-ctrl-fullscreen'],
        ['GeolocateControl', () => new GeolocateControl({}), 'GeolocateControl.FindMyLocation', '.maplibregl-ctrl-geolocate'],
        ['NavigationControl zoom in', () => new NavigationControl(), 'NavigationControl.ZoomIn', '.maplibregl-ctrl-zoom-in'],
        ['NavigationControl zoom out', () => new NavigationControl(), 'NavigationControl.ZoomOut', '.maplibregl-ctrl-zoom-out'],
        ['NavigationControl compass', () => new NavigationControl({showZoom: false}), 'NavigationControl.ResetBearing', '.maplibregl-ctrl-compass']
    ])('updates the title and label of the %s button', async (_name, createControl, id, selector) => {
        map.addControl(createControl());
        await sleep(0);

        map.setLocale({[id]: 'Neuer Text'});

        expect(getElement(selector).title).toBe('Neuer Text');
        expect(getElement(selector).getAttribute('aria-label')).toBe('Neuer Text');
    });

    test('updates the title of the GeolocateControl button when the location is not available', async () => {
        vi.mocked(checkGeolocationSupport).mockResolvedValue(false);
        map.addControl(new GeolocateControl({}));
        await sleep(0);

        map.setLocale({'GeolocateControl.LocationNotAvailable': 'Standort nicht verfügbar'});

        expect(getElement('.maplibregl-ctrl-geolocate').title).toBe('Standort nicht verfügbar');
    });

    test('updates the title of the GlobeControl button', () => {
        map.addControl(new GlobeControl());

        map.setLocale({'GlobeControl.Enable': 'Globus einschalten'});

        expect(getElement('.maplibregl-ctrl-globe').title).toBe('Globus einschalten');
    });

    test('updates the title of the TerrainControl button', () => {
        map.addControl(new TerrainControl({source: 'terrain'}));

        map.setLocale({'TerrainControl.Enable': 'Gelände einschalten'});

        expect(getElement('.maplibregl-ctrl-terrain').title).toBe('Gelände einschalten');
    });

    test('updates the title of the TerrainControl button while the terrain is on', () => {
        map.terrain = createTerrain();
        map.addControl(new TerrainControl({source: 'terrain'}));

        map.setLocale({'TerrainControl.Disable': 'Gelände ausschalten'});

        expect(getElement('.maplibregl-ctrl-terrain-enabled').title).toBe('Gelände ausschalten');
        map.terrain = null;
    });

    test('updates the label of the LogoControl', () => {
        map.addControl(new LogoControl());

        map.setLocale({'LogoControl.Title': 'MapLibre-Logo'});

        expect(getElement('.maplibregl-ctrl-logo').getAttribute('aria-label')).toBe('MapLibre-Logo');
    });

    test('updates the unit of the ScaleControl', () => {
        map.addControl(new ScaleControl());

        map.setLocale({'ScaleControl.Kilometers': 'Kilometer'});

        expect(getElement('.maplibregl-ctrl-scale').textContent).toMatch(/Kilometer$/);
    });

    test('updates the label of the close button of an open popup', () => {
        new Popup().setText('Test').setLngLat([0, 0]).addTo(map);

        map.setLocale({'Popup.Close': 'Popup schließen'});

        expect(getElement('.maplibregl-popup-close-button').getAttribute('aria-label')).toBe('Popup schließen');
    });

    test('updates the label of a default marker', () => {
        const marker = new Marker().setLngLat([0, 0]).addTo(map);

        map.setLocale({'Marker.Title': 'Kartenmarkierung'});

        expect(marker.getElement().getAttribute('aria-label')).toBe('Kartenmarkierung');
    });

    test('updates the label of a default marker that is added again', () => {
        const marker = new Marker().setLngLat([0, 0]).addTo(map);
        marker.remove();

        map.setLocale({'Marker.Title': 'Kartenmarkierung'});
        marker.addTo(map);

        expect(marker.getElement().getAttribute('aria-label')).toBe('Kartenmarkierung');
    });

    test('keeps a marker label set by the application', () => {
        const marker = new Marker().setLngLat([0, 0]).addTo(map);
        marker.getElement().setAttribute('aria-label', 'Town hall');

        map.setLocale({'Marker.Title': 'Kartenmarkierung'});

        expect(marker.getElement().getAttribute('aria-label')).toBe('Town hall');
    });

    test('does not reach controls, markers and popups after they are removed', async () => {
        const controls = [
            new AttributionControl(), new FullscreenControl(), new GeolocateControl({}), new GlobeControl(),
            new LogoControl(), new NavigationControl(), new ScaleControl(), new TerrainControl({source: 'terrain'})
        ];
        for (const control of controls) map.addControl(control);
        const marker = new Marker().setLngLat([0, 0]).addTo(map);
        const popup = new Popup().setText('Test').setLngLat([0, 0]).addTo(map);
        await sleep(0);

        for (const control of controls) map.removeControl(control);
        marker.remove();
        popup.remove();

        // A leftover listener would call into a removed control or marker, which no longer has a map.
        expect(() => map.setLocale({'Marker.Title': 'Kartenmarkierung'})).not.toThrow();
        expect(marker.getElement().getAttribute('aria-label')).toBe('Map marker');
    });
});
