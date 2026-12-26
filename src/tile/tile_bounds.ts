import {LngLatBounds, type LngLatBoundsLike} from '../geo/lng_lat_bounds.ts';
import {lngLatBoxToWorldBox} from '../geo/projection/mercator_utils.ts';

import type {CanonicalTileID} from './tile_id.ts';
import type {WorldCoordinateHelper} from '../geo/world_types.ts';

export class TileBounds {
    bounds: LngLatBounds;
    minzoom: number;
    maxzoom: number;
    /** `bounds` in the world square of the map's projection, projected once since the bounds never change. */
    private _worldBoxes: Array<{minX: number; minY: number; maxX: number; maxY: number}>;

    constructor(bounds: [number, number, number, number], minzoom: number | null | undefined, maxzoom: number | null | undefined, worldCoordinateHelper: WorldCoordinateHelper) {
        this.bounds = LngLatBounds.convert(this.validateBounds(bounds));
        this.minzoom = minzoom || 0;
        this.maxzoom = maxzoom || 24;
        const west = this.bounds.getWest();
        const east = this.bounds.getEast();
        const south = this.bounds.getSouth();
        const north = this.bounds.getNorth();
        // A box whose west edge is east of its east edge crosses the antimeridian, the way LngLatBounds.intersects
        // reads it. A wrapping world repeats it, so it is the union of the boxes on either side of the antimeridian.
        // Longitudes past the valid range are left as one box: the crossing reading is only defined within it.
        if (worldCoordinateHelper.wraps && west > east && west <= 180 && east >= -180) {
            this._worldBoxes = [
                lngLatBoxToWorldBox(worldCoordinateHelper, west, south, 180, north),
                lngLatBoxToWorldBox(worldCoordinateHelper, -180, south, east, north)
            ];
        } else {
            this._worldBoxes = [lngLatBoxToWorldBox(worldCoordinateHelper, west, south, east, north)];
        }
    }

    validateBounds(bounds: [number, number, number, number]): LngLatBoundsLike {
        // make sure the bounds property contains valid longitude and latitudes
        if (!Array.isArray(bounds) || bounds.length !== 4) return [-180, -90, 180, 90];
        return [Math.max(-180, bounds[0]), Math.max(-90, bounds[1]), Math.min(180, bounds[2]), Math.min(90, bounds[3])];
    }

    contains(tileID: CanonicalTileID): boolean {
        const worldSize = Math.pow(2, tileID.z);
        for (const worldBox of this._worldBoxes) {
            const level = {
                minX: Math.floor(worldBox.minX * worldSize),
                minY: Math.floor(worldBox.minY * worldSize),
                maxX: Math.ceil(worldBox.maxX * worldSize),
                maxY: Math.ceil(worldBox.maxY * worldSize)
            };
            if (tileID.x >= level.minX && tileID.x < level.maxX && tileID.y >= level.minY && tileID.y < level.maxY) {
                return true;
            }
        }
        return false;
    }
}
