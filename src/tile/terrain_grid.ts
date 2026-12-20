import {coveringTiles, type MinMaxElevationProvider} from '../geo/projection/covering_tiles.ts';

import type {OverscaledTileID} from './tile_id.ts';
import type {ProjectedCamera} from '../camera/projected_camera.ts';
import type {WorldCoordinateHelper} from '../geo/world_types.ts';

/**
 * raster-dem tiles will load for performance the actualZoom - deltaZoom zoom-level.
 */
export const TERRAIN_DELTA_ZOOM = 1;
/** The lowest zoom of the terrain's tiles. */
export const TERRAIN_MIN_ZOOM = 0;
/** The highest zoom of the terrain's tiles. */
export const TERRAIN_MAX_ZOOM = 22;

/**
 * @internal
 * The grid the terrain is drawn on: the terrain's tiles in view of a camera, whether or not its raster-dem source has
 * tiles there.
 */
export class TerrainGrid {
    /** The size of the terrain's tiles. */
    readonly tileSize: number;
    /** The terrain's elevations, which tell how far up into the view each of its tiles reaches. */
    private readonly _elevationProvider: MinMaxElevationProvider | undefined;
    /** The tiles as last searched for, and the view they were searched for. */
    private _found: {projectedCamera: ProjectedCamera; worldCoordinateHelper: WorldCoordinateHelper; tileIDs: OverscaledTileID[]} | undefined;

    /**
     * @param demTileSize - the size of the tiles of the terrain's raster-dem source
     * @param elevationProvider - the terrain's elevations, without which the tiles are searched for as on a flat map
     */
    constructor(demTileSize: number, elevationProvider?: MinMaxElevationProvider) {
        this.tileSize = demTileSize * 2 ** TERRAIN_DELTA_ZOOM;
        this._elevationProvider = elevationProvider;
    }

    /**
     * The terrain's tiles in view, nearest to the camera first. The search is kept for the view until {@link reset}.
     */
    getTileIDs(projectedCamera: ProjectedCamera, worldCoordinateHelper: WorldCoordinateHelper): OverscaledTileID[] {
        const found = this._found;
        if (found?.projectedCamera === projectedCamera && found.worldCoordinateHelper === worldCoordinateHelper) return found.tileIDs;

        const tileIDs = coveringTiles(projectedCamera, worldCoordinateHelper, {
            tileSize: this.tileSize,
            minzoom: TERRAIN_MIN_ZOOM,
            maxzoom: TERRAIN_MAX_ZOOM,
            reparseOverscaled: false,
            elevationProvider: this._elevationProvider
        });
        this._found = {projectedCamera, worldCoordinateHelper, tileIDs};
        return tileIDs;
    }

    /** Has the tiles searched for again, once the elevation they were picked with has changed. */
    reset(): void {
        this._found = undefined;
    }
}
