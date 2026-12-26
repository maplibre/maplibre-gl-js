import {DOM} from '../../util/dom.ts';
import {subscribeToSlice} from '../../store/map_state.ts';

import type {Map} from '../map.ts';
import type {MapStore} from '../../store/map_state.ts';
import type {Subscription} from '../../util/util.ts';
import type {IControl} from './control.ts';

/**
 * A `GlobeControl` control contains a button for toggling the map projection between "mercator" and "globe".
 *
 * @group Markers and Controls
 *
 * @example
 * ```ts
 * let map = new Map()
 *     .addControl(new GlobeControl());
 * ```
 *
 * @see [Display a globe with a fill extrusion layer](https://maplibre.org/maplibre-gl-js/docs/examples/display-a-globe-with-a-fill-extrusion-layer/)
 * @see [Sky, Fog, Terrain](https://maplibre.org/maplibre-gl-js/docs/examples/sky-fog-terrain/)
 */
export class GlobeControl implements IControl {
    _map: Map;
    _container: HTMLElement;
    _globeButton: HTMLButtonElement;
    _store: MapStore;
    _subscriptions: Subscription[] = [];

    /** {@inheritDoc IControl.onAdd} */
    onAdd(map: Map): HTMLElement {
        this._map = map;
        this._store = map._store;
        this._container = DOM.create('div', 'maplibregl-ctrl maplibregl-ctrl-group');
        this._globeButton = DOM.create('button', 'maplibregl-ctrl-globe', this._container);
        DOM.create('span', 'maplibregl-ctrl-icon', this._globeButton).setAttribute('aria-hidden', 'true');
        this._globeButton.type = 'button';
        this._globeButton.addEventListener('click', this._toggleProjection);

        this._updateGlobeIcon();
        this._map.on('styledata', this._updateGlobeIcon);
        this._map.on('projectiontransition', this._updateGlobeIcon);
        this._subscriptions.push(subscribeToSlice(this._store, state => state.locale, this._updateGlobeIcon));
        return this._container;
    }

    /** {@inheritDoc IControl.onRemove} */
    onRemove(): void {
        this._container.remove();
        this._map.off('styledata', this._updateGlobeIcon);
        this._map.off('projectiontransition', this._updateGlobeIcon);
        for (const subscription of this._subscriptions) subscription.unsubscribe();
        this._subscriptions = [];
        this._globeButton.removeEventListener('click', this._toggleProjection);
        this._map = undefined;
        this._store = undefined;
    }

    _toggleProjection = (): void => {
        const currentProjection = this._map.getProjection()?.type;
        if (currentProjection === 'mercator' || !currentProjection) {
            this._map.setProjection({type: 'globe'});
        } else {
            this._map.setProjection({type: 'mercator'});
        }
        this._updateGlobeIcon();
    };

    _updateGlobeIcon = (): void => {
        this._globeButton.classList.remove('maplibregl-ctrl-globe');
        this._globeButton.classList.remove('maplibregl-ctrl-globe-enabled');
        const isGlobe = this._map.getProjection()?.type === 'globe';
        if (isGlobe) {
            this._globeButton.classList.add('maplibregl-ctrl-globe-enabled');
        } else {
            this._globeButton.classList.add('maplibregl-ctrl-globe');
        }
        const title = this._store.getState().locale[isGlobe ? 'GlobeControl.Disable' : 'GlobeControl.Enable'];
        this._globeButton.title = title;
        this._globeButton.setAttribute('aria-label', title);
    };
}
