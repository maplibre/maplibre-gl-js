import {createStore} from 'zustand/vanilla';
import {createCameraState} from './camera_state.ts';
import {createCameraViewState} from './camera_view_state.ts';
import {createStyleState} from './style_state.ts';
import {defaultLocale} from '../ui/default_locale.ts';

import type {StoreApi} from 'zustand/vanilla';
import type {CameraState} from './camera_state.ts';
import type {StyleState} from './style_state.ts';
import type {TerrainState} from './terrain_state.ts';
import type {Subscription} from '../util/util.ts';
import type {TerrainSpecification} from '@maplibre/maplibre-gl-style-spec';

/**
 * @internal
 * The state of a {@link Map}, as immutable plain data, held in its {@link MapStore}. Each part of the map keeps its
 * state in a field of its own.
 */
export type MapState = {
    /** The state of the map's camera, see `Camera`. */
    readonly camera: CameraState;
    /** The state of the map's style, see `Style`, which the map also writes when it snapshots the style. */
    readonly style: StyleState;
    /** The state of the map's terrain, see `Terrain`. */
    readonly terrain: TerrainState;
    /**
     * Whether the WebGL context was lost under a style, which the map rebuilds from {@link MapState.style} once the
     * context is restored. The map changes it, and a style set while the context is lost leaves it as it is.
     */
    readonly styleLostWithContext: boolean;
    /** The map's UI strings by their IDs, see {@link Map.setLocale}. */
    readonly locale: Readonly<typeof defaultLocale>;
};

/**
 * @internal
 * The store that holds a {@link MapState}. Its listeners hear of every change of the whole state; a part of the map
 * that only follows its own field subscribes with {@link subscribeToSlice}.
 */
export type MapStore = StoreApi<MapState>;

/** @internal Creates the store of a new map, its camera at rest with no size yet, no DEM tile loaded and the default UI strings. */
export function createMapStore(): MapStore {
    return createStore<MapState>()(() => ({
        camera: createCameraState(createCameraViewState()),
        style: createStyleState(),
        terrain: {demRevision: 0, options: null},
        styleLostWithContext: false,
        locale: defaultLocale
    }));
}

/**
 * @internal
 * Sets the terrain of the map in its store, or removes it with null. The options are stored as a copy, so setting the
 * terrain replaces them also when they equal those it already has.
 */
export function setTerrainOptions(store: MapStore, options: TerrainSpecification | null): void {
    store.setState((state) => ({terrain: {...state.terrain, options: options ? {...options} : null}}));
}

/**
 * @internal
 * Subscribes a listener to a slice of the map's state, such as `state => state.camera`: it hears only of the changes
 * that replace that slice, with the slice before each one.
 * @returns the subscription, which unsubscribes the listener
 */
export function subscribeToSlice<T>(store: MapStore, select: (state: MapState) => T, listener: (slice: T, previous: T) => void): Subscription {
    const unsubscribe = store.subscribe((state, previousState) => {
        const slice = select(state);
        const previous = select(previousState);
        if (slice !== previous) listener(slice, previous);
    });
    return {unsubscribe};
}
