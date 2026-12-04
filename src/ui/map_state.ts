import {createStore} from 'zustand/vanilla';
import {createCameraState} from '../camera/camera_state.ts';
import {createCameraViewState} from '../camera/camera_view_state.ts';
import {createStyleState} from '../style/style_state.ts';

import type {StoreApi} from 'zustand/vanilla';
import type {CameraState} from '../camera/camera_state.ts';
import type {StyleState} from '../style/style_state.ts';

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
    /** The state of the map's terrain, see `TerrainTileManager`. */
    readonly terrain: TerrainState;
    /**
     * Whether the WebGL context was lost under a style, which the map rebuilds from {@link MapState.style} once the
     * context is restored. The map changes it, and a style set while the context is lost leaves it as it is.
     */
    readonly styleLostWithContext: boolean;
};

/**
 * @internal
 * The state of the map's terrain, as plain data, in the `terrain` field of its {@link MapState}.
 */
type TerrainState = {
    /** Goes up by one each time a DEM tile of the terrain's source loads, see `TerrainTileManager.onDEMTileLoaded`. */
    readonly demRevision: number;
};

/**
 * @internal
 * The store that holds a {@link MapState}. Its listeners hear of every change of the whole state; a part of the map
 * that only follows its own field subscribes with {@link subscribeToSlice}.
 */
export type MapStore = StoreApi<MapState>;

/** @internal Creates the store of a new map, its camera at rest with no size yet and no DEM tile loaded. */
export function createMapStore(): MapStore {
    return createStore<MapState>()(() => ({
        camera: createCameraState(createCameraViewState()),
        style: createStyleState(),
        terrain: {demRevision: 0},
        styleLostWithContext: false
    }));
}

/**
 * @internal
 * Subscribes a listener to a slice of the map's state, such as `state => state.camera`: it hears only of the changes
 * that replace that slice, with the slice before each one.
 * @returns the function that unsubscribes the listener
 */
export function subscribeToSlice<T>(store: MapStore, select: (state: MapState) => T, listener: (slice: T, previous: T) => void): () => void {
    return store.subscribe((state, previousState) => {
        const slice = select(state);
        const previous = select(previousState);
        if (slice !== previous) listener(slice, previous);
    });
}
