import {OverscaledTileID} from '../../tile/tile_id.ts';

import type {CoveringTilesOptionsInternal} from '../../geo/projection/covering_tiles.ts';
import type {IBoundingVolume} from './bounding_volume.ts';

type BoundingVolumeFactory<T extends IBoundingVolume> = (tileID: {x: number; y: number; z: number}, wrap: number, elevation: number, options: CoveringTilesOptionsInternal, maxCullingElevation: number) => T;

/**
 * The key of a tile's bounding volume includes both fallback bounds and the tile's DEM bounds when available.
 * DEM bounds change when the tile's elevation data arrives.
 * The upper fallback is rounded because its content allowance can vary with pitch by less than a metre.
 */
function boundingVolumeKey(tileID: {x: number; y: number; z: number}, wrap: number, elevation: number, options: CoveringTilesOptionsInternal, maxCullingElevation: number): string {
    const key = `${tileID.z}_${tileID.x}_${tileID.y}_${Math.min(0, elevation)}_${Math.round(Math.max(0, maxCullingElevation))}`;
    if (!options?.terrain) return key;
    const {minElevation, maxElevation} = options.terrain.getMinMaxElevation(new OverscaledTileID(tileID.z, wrap, tileID.z, tileID.x, tileID.y));
    return `${key}_${minElevation}_${maxElevation}`;
}

/**
 * Keeps the bounding volumes computed for tiles, by what each was computed from, see {@link boundingVolumeKey}. A volume
 * depends on nothing else, so the cache is shared by every map, and it drops the volume used longest ago once it holds
 * more than its capacity.
 */
export class BoundingVolumeCache<T extends IBoundingVolume> {
    /** The volumes by key, in the order they were last used, the one used longest ago first. */
    private readonly _volumes: Map<string, T> = new Map();
    private readonly _capacity: number;
    private readonly _boundingVolumeFactory: BoundingVolumeFactory<T>;

    /**
     * @param boundingVolumeFactory - computes a tile's bounding volume
     * @param capacity - how many volumes the cache holds, a few frames' worth of tiles
     */
    constructor(boundingVolumeFactory: BoundingVolumeFactory<T>, capacity: number = 4096) {
        this._boundingVolumeFactory = boundingVolumeFactory;
        this._capacity = capacity;
    }

    /** Returns the bounding volume of a tile, computing it with the factory where the cache does not hold it. */
    getTileBoundingVolume(tileID: {x: number; y: number; z: number}, wrap: number, elevation: number, options: CoveringTilesOptionsInternal, maxCullingElevation: number = elevation): T {
        const key = boundingVolumeKey(tileID, wrap, elevation, options, maxCullingElevation);
        let volume = this._volumes.get(key);
        if (volume) {
            this._volumes.delete(key);
        } else {
            volume = this._boundingVolumeFactory(tileID, wrap, elevation, options, maxCullingElevation);
            if (this._volumes.size >= this._capacity) this._volumes.delete(this._volumes.keys().next().value);
        }
        this._volumes.set(key, volume);
        return volume;
    }
}
