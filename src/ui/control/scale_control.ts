import {DOM} from '../../util/dom.ts';
import {subscribeToSlice} from '../../store/map_state.ts';

import type {Map} from '../map.ts';
import type {MapState, MapStore} from '../../store/map_state.ts';
import type {Subscription} from '../../util/util.ts';
import type {ControlPosition, IControl} from './control.ts';

/**
 * The unit type for length to use for the {@link ScaleControl}
 */
export type Unit = 'imperial' | 'metric' | 'nautical';

/**
 * The {@link ScaleControl} options object
 */
export type ScaleControlOptions = {
    /**
     * The maximum length of the scale control in pixels.
     * @defaultValue 100
     */
    maxWidth?: number;
    /**
     * Unit of the distance (`'imperial'`, `'metric'` or `'nautical'`).
     * @defaultValue 'metric'
     */
    unit?: Unit;
};

const defaultOptions: ScaleControlOptions = {
    maxWidth: 100,
    unit: 'metric'
};

/**
 * A `ScaleControl` control displays the ratio of a distance on the map to the corresponding distance on the ground.
 *
 * @group Markers and Controls
 *
 * @example
 * ```ts
 * let scale = new ScaleControl({
 *     maxWidth: 80,
 *     unit: 'imperial'
 * });
 * map.addControl(scale);
 *
 * scale.setUnit('metric');
 * ```
 */
export class ScaleControl implements IControl {
    _map: Map;
    _container: HTMLElement;
    _store: MapStore;
    _subscriptions: Subscription[] = [];
    options: ScaleControlOptions;

    /**
     * @param options - the control's options
     */
    constructor(options?: ScaleControlOptions) {
        this.options = {...defaultOptions, ...options};
    }

    getDefaultPosition(): ControlPosition {
        return 'bottom-left';
    }

    _onMove = (): void => {
        updateScale(this._map, this._container, this.options, this._store.getState().locale);
    };

    /** {@inheritDoc IControl.onAdd} */
    onAdd(map: Map): HTMLElement {
        this._map = map;
        this._store = map._store;
        this._container = DOM.create('div', 'maplibregl-ctrl maplibregl-ctrl-scale', map.getContainer());

        this._map.on('move', this._onMove);
        this._map.on('projectiontransition', this._onMove);
        this._subscriptions.push(subscribeToSlice(this._store, state => state.locale, this._onMove));
        this._onMove();

        return this._container;
    }

    /** {@inheritDoc IControl.onRemove} */
    onRemove(): void {
        this._container.remove();
        this._map.off('move', this._onMove);
        this._map.off('projectiontransition', this._onMove);
        for (const subscription of this._subscriptions) subscription.unsubscribe();
        this._subscriptions = [];
        this._map = undefined;
        this._store = undefined;
    }

    /**
     * Set the scale's unit of the distance
     *
     * @param unit - Unit of the distance (`'imperial'`, `'metric'` or `'nautical'`).
     */
    setUnit = (unit: Unit): void => {
        this.options.unit = unit;
        if (!this._map) return;
        updateScale(this._map, this._container, this.options, this._store.getState().locale);
    };
}

/**
 * A horizontal scale is imagined to be present at center of the map
 * container with maximum length (Default) as 100px.
 * Using spherical law of cosines approximation, the real distance is
 * found between the two coordinates and is rounded off to near pretty number.
 * Minimum maxWidth is calculated for the scale box.
 * In case the center of the screen is not pointing at the map, the previous scale is used.
 * 
 */
function updateScale(map: Map, container: HTMLElement, options: ScaleControlOptions, locale: MapState['locale']): void {
    const optWidth = options?.maxWidth || 100;
    const {width: containerWidth, height: containerHeight} = map._camera.renderedState;
    const y = containerHeight / 2;
    const x = containerWidth / 2;
    const left = map.unproject([x - optWidth / 2, y]);
    const right = map.unproject([x + optWidth / 2, y]);
    if (!left || !right) return;

    const globeWidth = Math.round(map.project(right).x - map.project(left).x);
    const maxWidth = Math.min(optWidth, globeWidth, containerWidth);

    const maxMeters = left.distanceTo(right);
    if (options?.unit === 'imperial') {
        const maxFeet = 3.2808 * maxMeters;
        if (maxFeet > 5280) {
            const maxMiles = maxFeet / 5280;
            setScale(container, maxWidth, maxMiles, locale['ScaleControl.Miles']);
        } else {
            setScale(container, maxWidth, maxFeet, locale['ScaleControl.Feet']);
        }
    } else if (options?.unit === 'nautical') {
        const maxNauticals = maxMeters / 1852;
        setScale(container, maxWidth, maxNauticals, locale['ScaleControl.NauticalMiles']);
    } else if (maxMeters >= 1000) {
        setScale(container, maxWidth, maxMeters / 1000, locale['ScaleControl.Kilometers']);
    } else {
        setScale(container, maxWidth, maxMeters, locale['ScaleControl.Meters']);
    }
}

function setScale(container: HTMLElement, maxWidth: number, maxDistance: number, unit: string): void {
    const distance = getRoundNum(maxDistance);
    const ratio = distance / maxDistance;
    container.style.width = `${maxWidth * ratio}px`;
    const label = `${distance}\u00a0${unit}`;
    if (container.textContent !== label) container.textContent = label;
}

/** Rounds a distance below 1 down to one significant digit, so that the scale never gets wider than its `maxWidth`. */
function getDecimalRoundNum(d) {
    const multiplier = Math.pow(10, Math.ceil(-Math.log(d) / Math.LN10));
    return Math.floor(d * multiplier) / multiplier;
}

function getRoundNum(num) {
    const pow10 = Math.pow(10, (`${Math.floor(num)}`).length - 1);
    let d = num / pow10;

    d = d >= 10 ? 10 :
        d >= 5 ? 5 :
            d >= 3 ? 3 :
                d >= 2 ? 2 :
                    d >= 1 ? 1 : getDecimalRoundNum(d);

    return pow10 * d;
}
